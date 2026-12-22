import type { BeforeApplicationShutdown, OnApplicationBootstrap } from '@nestjs/common';
import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import type { ExperimentInput, PipelineConfig, Run, Workload } from '@poc/contracts';
import type { Pool } from '@poc/core';
import { createBroker, createRedis, sleep } from '@poc/core';
import { arrivalOffsets } from '../pipeline/arrivals.ts';
import { InfraProbe } from '../pipeline/infra-probe.ts';
import { PipelineSupervisor, queueNameOf } from '../pipeline/supervisor.ts';
import { LIVE_SCOPE } from '../schedules/schedules.service.ts';
import { PG } from '../system/infra.module.ts';
import { RunsRepository } from './runs.repository.ts';
import { buildSummary } from './summary.ts';

/** 從寫入排程到第一個到期，留給派發節點啟動與載入的時間 */
const PREPARE_MS = 3000;
const PREPARE_MS_PER_SCHEDULE = 0.1;
const BASELINE_LEAD_MS = 300;
const SETTLE_MS = 1000;

interface Active {
  run: Run;
  supervisor: PipelineSupervisor;
  cancelled: boolean;
}

/** 同一時間只跑一組架構，避免互搶 CPU 讓數字失真 */
@Injectable()
export class RunnerService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(RunnerService.name);
  private readonly queue: Run[] = [];
  private active: Active | null = null;
  private live: Active | null = null;
  private draining = false;
  private shuttingDown = false;

  constructor(
    private readonly repository: RunsRepository,
    private readonly probe: InfraProbe,
    @Inject(PG) private readonly pool: Pool,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    for (const { id, pipeline } of await this.repository.closeInterrupted()) {
      await this.removeQueue(id, pipeline).catch((error: unknown) =>
        this.logger.warn(`清除 ${id} 遺留的佇列失敗：${messageOf(error)}`),
      );
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    this.queue.length = 0;
    if (this.active) this.active.cancelled = true;
    await Promise.all([this.active?.supervisor.shutdown(), this.live?.supervisor.shutdown()]);
  }

  async enqueue(input: ExperimentInput): Promise<{ id: string }> {
    if (this.live) throw new ConflictException('即時模式執行中，請先停止再開始實驗');
    const { id, runs } = await this.repository.createExperiment(input);
    this.queue.push(...runs);
    void this.drain();
    return { id };
  }

  async cancel(experimentId: string): Promise<void> {
    for (const run of this.queue.filter((r) => r.experimentId === experimentId)) {
      this.queue.splice(this.queue.indexOf(run), 1);
      await this.repository.save({ ...run, status: 'cancelled', finishedAt: Date.now() });
    }
    if (this.active?.run.experimentId === experimentId) this.active.cancelled = true;
  }

  isBusyWith(experimentId: string): boolean {
    return this.active?.run.experimentId === experimentId || this.queue.some((r) => r.experimentId === experimentId);
  }

  /** 執行中的資料只在記憶體裡，讀取時蓋過資料庫的版本 */
  withLiveState(run: Run): Run {
    const active = [this.active, this.live].find((a) => a?.run.id === run.id);
    return active ? snapshot(active) : run;
  }

  async startLive(pipeline: PipelineConfig): Promise<Run> {
    if (this.live) throw new ConflictException('即時模式已經在執行');
    if (this.active || this.queue.length > 0) throw new ConflictException('實驗執行中，請等它結束或先取消');
    const active = this.activate(await this.repository.createLiveRun(pipeline), LIVE_SCOPE);
    this.live = active;
    const { run, supervisor } = active;
    try {
      run.status = 'preparing';
      await this.repository.dropActiveJobs(LIVE_SCOPE);
      await supervisor.startWorkers();
      await supervisor.startDispatchers();
      run.startedAt = Date.now();
      await supervisor.beginMeasuring(run.startedAt);
      run.status = 'running';
    } catch (error) {
      run.status = 'failed';
      run.error = messageOf(error);
      await this.finishLive();
      throw error;
    }
    return snapshot(active);
  }

  async stopLive(): Promise<Run> {
    const active = this.live;
    if (!active || active.cancelled) throw new ConflictException('即時模式沒有在執行');
    active.cancelled = true;
    const { run, supervisor } = active;
    if (run.startedAt !== null) {
      const usage = await supervisor.endMeasuring();
      const pgTransactions = await supervisor.stopProcesses();
      run.summary = await buildSummary(this.pool, {
        scope: LIVE_SCOPE, since: run.startedAt, expected: null, usage, pgTransactions, timeline: supervisor.timeline,
      });
    }
    run.status = 'completed';
    return this.finishLive();
  }

  private async finishLive(): Promise<Run> {
    const active = this.live!;
    await active.supervisor.shutdown();
    await this.clearRedisIndex(active.run.id);
    const result = { ...snapshot(active), finishedAt: Date.now() };
    await this.repository.save(result);
    this.live = null;
    return result;
  }

  private activate(run: Run, scope: string): Active {
    const supervisor = new PipelineSupervisor({ runId: run.id, scope, pipeline: run.pipeline, probe: this.probe });
    return { run, supervisor, cancelled: false };
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (let run = this.queue.shift(); run; run = this.queue.shift()) await this.execute(run);
    } catch (error) {
      this.logger.error(messageOf(error), error instanceof Error ? error.stack : undefined);
    } finally {
      this.draining = false;
    }
  }

  private async execute(queued: Run): Promise<void> {
    const active = this.activate(queued, queued.id);
    this.active = active;
    const { run, supervisor } = active;
    this.logger.log(`開始 ${run.label}`);
    try {
      await this.benchmark(active, run.workload!);
    } catch (error) {
      if (this.shuttingDown) return;
      this.logger.error(`${run.label} 失敗：${messageOf(error)}`, error instanceof Error ? error.stack : undefined);
      run.status = 'failed';
      run.error = messageOf(error);
    }
    if (this.shuttingDown) return;
    await supervisor.shutdown().catch((error: unknown) => this.logger.error(`關閉失敗：${messageOf(error)}`));
    await this.clearRedisIndex(run.id);
    await this.repository.deleteWorkload(run.id);
    await this.repository.save({ ...snapshot(active), finishedAt: Date.now() });
    this.active = null;
    this.logger.log(`結束 ${run.label}（${run.status}）`);
    await sleep(SETTLE_MS);
  }

  private async benchmark(active: Active, workload: Workload): Promise<void> {
    const { run, supervisor } = active;
    run.status = 'preparing';
    await this.repository.save(run);
    await this.repository.vacuum();
    await supervisor.startWorkers();

    const offsets = arrivalOffsets(workload);
    const t0 = Date.now() + PREPARE_MS + Math.ceil(workload.schedules * PREPARE_MS_PER_SCHEDULE);
    await this.repository.insertWorkload(run.id, {
      dueAt: offsets.map((o) => t0 + o),
      fanout: workload.fanout,
      task: JSON.stringify(workload.task),
    });
    await supervisor.startDispatchers();
    const lead = t0 - Date.now();
    if (lead < BASELINE_LEAD_MS) throw new Error(`準備時間不足：派發節點就緒時距離到期只剩 ${lead}ms`);
    await sleep(lead - BASELINE_LEAD_MS);
    await supervisor.beginMeasuring(t0);
    run.startedAt = t0;
    run.status = 'running';

    const expected = workload.schedules * workload.fanout;
    const deadline = t0 + workload.timeoutSec * 1000;
    let chaosPending = workload.chaos !== 'none';
    let completed = 0;
    while (!active.cancelled && completed < expected && Date.now() < deadline) {
      if (chaosPending && Date.now() >= t0 + workload.chaosAtMs) {
        chaosPending = false;
        supervisor.killOne(workload.chaos === 'kill-worker' ? 'worker' : 'dispatcher');
      }
      await sleep(chaosPending ? 100 : 400);
      completed = await this.repository.countExecutions(run.id);
    }

    const usage = await supervisor.endMeasuring();
    // Job 都完成後，佇列裡剩下的就是重送的重複訊息；等它們處理完，重複次數才準
    if (completed >= expected) {
      const settleBy = Date.now() + (run.pipeline.queue.redeliverySec + 5) * 1000;
      while (!active.cancelled && Date.now() < settleBy && (await supervisor.depth()) > 0) await sleep(250);
    }
    const pgTransactions = await supervisor.stopProcesses();
    run.summary = await buildSummary(this.pool, {
      scope: run.id, since: 0, expected, usage, pgTransactions, timeline: supervisor.timeline,
    });
    run.status = active.cancelled ? 'cancelled' : completed >= expected ? 'completed' : 'timeout';
  }

  private async removeQueue(runId: string, pipeline: PipelineConfig): Promise<void> {
    const broker = await createBroker({ queueName: queueNameOf(runId), pipeline });
    try {
      await broker.setup();
      await broker.teardown();
    } finally {
      await broker.close();
    }
    await this.clearRedisIndex(runId);
  }

  private async clearRedisIndex(runId: string): Promise<void> {
    const redis = createRedis('cleanup');
    await redis.del(...['due', 'claimed', 'data', 'version'].map((k) => `poc:sched:${runId}:${k}`));
    await redis.quit();
  }
}

function snapshot({ run, supervisor }: Active): Run {
  return { ...run, timeline: [...supervisor.timeline], events: [...supervisor.events] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
