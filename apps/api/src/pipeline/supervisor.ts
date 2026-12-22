import type {
  Component,
  ComponentUsage,
  PipelineConfig,
  ProcessConfig,
  RunEvent,
  TimelineSample,
} from '@poc/contracts';
import type { Broker } from '@poc/core';
import { createBroker, sleep } from '@poc/core';
import { Autoscaler } from './autoscaler.ts';
import type { InfraProbe, InfraSnapshot } from './infra-probe.ts';
import { infraComponents } from './infra-probe.ts';
import { ManagedProcess } from './process-group.ts';

const SAMPLE_MS = 500;
const SCALE_MS = 1000;
const DISPATCHER_RESTART_MS = 1000;
/** 即時模式可能開很久，只保留最近十分鐘 */
const MAX_SAMPLES = 1200;

export const queueNameOf = (runId: string) => `poc-${runId}`;

export interface Usage {
  components: ComponentUsage[];
  redisCommands: number;
  workerSeconds: number;
}

/**
 * 管理一組架構的生命週期：啟動派發節點與 Worker、依訊號擴縮容、取樣、注入故障。
 * 對應到正式環境，就是 Kubernetes Deployment 加 KEDA 的角色。
 */
export class PipelineSupervisor {
  readonly timeline: TimelineSample[] = [];
  readonly events: RunEvent[] = [];
  readonly #config: Omit<ProcessConfig, 'name'>;
  readonly #probe: InfraProbe;
  readonly #infra: Component[];
  readonly #autoscaler: Autoscaler;
  readonly #dispatchers: ManagedProcess[] = [];
  readonly #workers: ManagedProcess[] = [];
  #broker: Broker | null = null;
  #seq = { dispatcher: 0, worker: 0 };
  #desired: number;
  #running = true;
  #loops: Promise<void>[] = [];
  #origin = Date.now();
  #baseline: {
    infra: InfraSnapshot;
    pgTransactions: number;
    redisCommands: number;
    cpuUs: Map<string, number>;
  } | null = null;
  #latestInfra: InfraSnapshot = {};
  #infraCpu: Partial<Record<Component, number>> = {};
  #peakMem: Partial<Record<Component, number>> = {};

  constructor(options: { runId: string; scope: string; pipeline: PipelineConfig; probe: InfraProbe }) {
    const { runId, scope, pipeline, probe } = options;
    this.#config = { runId, scope, pipeline, queueName: queueNameOf(runId) };
    this.#probe = probe;
    this.#infra = infraComponents(pipeline);
    this.#autoscaler = new Autoscaler(pipeline.workers);
    this.#desired = pipeline.workers.min;
  }

  async startWorkers(): Promise<void> {
    this.#broker = await createBroker(this.#config);
    await this.#broker.setup();
    for (let i = 0; i < this.#desired; i += 1) this.#spawnWorker();
    await Promise.all(this.#workers.map((w) => w.ready));
  }

  async startDispatchers(): Promise<void> {
    for (let i = 0; i < this.#config.pipeline.dispatcher.replicas; i += 1) this.#spawnDispatcher();
    await Promise.all(this.#dispatchers.map((d) => d.ready));
  }

  /** 從這一刻起計算用量；origin 是時間軸的零點 */
  async beginMeasuring(origin: number): Promise<void> {
    this.#origin = origin;
    const [infra, pgTransactions, redisCommands] = await Promise.all([
      this.#probe.snapshot(this.#infra),
      this.#probe.pgTransactions(),
      this.#probe.redisCommands(),
    ]);
    this.#baseline = {
      infra,
      pgTransactions,
      redisCommands,
      cpuUs: new Map([...this.#dispatchers, ...this.#workers].map((p) => [p.name, p.stats.cpuUs])),
    };
    this.#latestInfra = infra;
    this.#loops.push(this.#every(SAMPLE_MS, () => this.#sample()));
    this.#loops.push(this.#every(SCALE_MS, () => this.#sampleInfra()));
    this.#loops.push(this.#every(SCALE_MS, () => this.#scale()));
  }

  /** 停止取樣與擴縮容並結算用量；行程繼續運作，讓重送的訊息可以收尾 */
  async endMeasuring(): Promise<Usage> {
    const end = Date.now();
    const baseline = this.#baseline;
    if (!baseline) throw new Error('尚未開始量測');
    this.#running = false;
    const [infra, redisCommands] = await Promise.all([
      this.#probe.snapshot(this.#infra),
      this.#probe.redisCommands(),
    ]);
    await Promise.all(this.#loops);
    // 等各行程送出最後一次 CPU 數字
    await sleep(600);

    const processUsage = (component: Component, list: ManagedProcess[]): ComponentUsage => ({
      component,
      cpuSeconds: list.reduce((sum, p) => sum + p.stats.cpuUs - (baseline.cpuUs.get(p.name) ?? 0), 0) / 1e6,
      peakMemMb: this.#peakMem[component] ?? 0,
      netMb: null,
    });
    const components = [processUsage('dispatcher', this.#dispatchers), processUsage('worker', this.#workers)];
    for (const component of this.#infra) {
      const before = baseline.infra[component]!;
      const after = infra[component]!;
      components.push({
        component,
        cpuSeconds: after.cpuSeconds - before.cpuSeconds,
        peakMemMb: Math.max(this.#peakMem[component] ?? 0, before.memMb, after.memMb),
        netMb: after.netMb - before.netMb,
      });
    }
    return {
      components,
      // 扣掉結算時探針自己下的 INFO
      redisCommands: Math.max(0, redisCommands - baseline.redisCommands - 1),
      workerSeconds: this.#workers.reduce((sum, w) => {
        const from = Math.max(w.spawnedAt, this.#origin);
        return sum + Math.max(0, Math.min(w.exitedAt ?? end, end) - from) / 1000;
      }, 0),
    };
  }

  /** 尚未完成的訊息數，一律包含處理中的 */
  async depth(): Promise<number> {
    if (!this.#broker) return 0;
    const depth = await this.#broker.depth();
    return this.#broker.depthIncludesInFlight ? depth : depth + this.#inFlight();
  }

  killOne(role: 'worker' | 'dispatcher'): void {
    const list = role === 'worker' ? this.#workers : this.#dispatchers;
    const victim = list.find((p) => p.alive && p.isReady && p.stats.active) ?? list.find((p) => p.alive);
    if (!victim) return;
    this.log(`強制終止 ${victim.name}（處理中 ${victim.stats.inFlight} 個 Job）`);
    victim.kill();
  }

  log(message: string): void {
    this.events.push({ t: Date.now() - this.#origin, message });
  }

  /** 關閉所有行程並回傳這一輪的 PG 交易數 */
  async stopProcesses(): Promise<number> {
    this.#running = false;
    await Promise.all(this.#loops);
    await Promise.all(this.#dispatchers.map((d) => d.stop()));
    await Promise.all(this.#workers.map((w) => w.stop()));
    return (await this.#probe.pgTransactions()) - (this.#baseline?.pgTransactions ?? 0);
  }

  async shutdown(): Promise<void> {
    await this.stopProcesses();
    if (this.#broker) {
      await this.#broker.teardown().catch((error: Error) => console.error('刪除佇列失敗', error.message));
      await this.#broker.close();
    }
  }

  #inFlight(): number {
    return this.#workers.reduce((sum, w) => sum + w.stats.inFlight, 0);
  }

  #spawnWorker(): void {
    const name = `worker-${(this.#seq.worker += 1)}`;
    this.#workers.push(
      // 不必在這裡補位：下一輪擴縮容會發現數量不足
      new ManagedProcess('worker', { ...this.#config, name }, (p, reason) => this.log(`${p.name} 意外結束（${reason}）`)),
    );
  }

  #spawnDispatcher(): void {
    const name = `dispatcher-${(this.#seq.dispatcher += 1)}`;
    this.#dispatchers.push(
      new ManagedProcess('dispatcher', { ...this.#config, name }, (p, reason) => {
        this.log(`${p.name} 意外結束（${reason}）`);
        setTimeout(() => {
          if (!this.#running) return;
          this.#spawnDispatcher();
          this.log(`啟動 dispatcher-${this.#seq.dispatcher} 補位`);
        }, DISPATCHER_RESTART_MS);
      }),
    );
  }

  async #scale(): Promise<void> {
    const current = this.#workers.filter((w) => w.alive && !w.stopping);
    const measured = current.filter((w) => w.cpuPercent !== null);
    const next = this.#autoscaler.decide({
      now: Date.now(),
      depth: await this.depth(),
      workers: current.length,
      cpuPercent: measured.length ? measured.reduce((sum, w) => sum + w.cpuPercent!, 0) / measured.length : null,
    });
    if (next !== this.#desired) this.log(`Worker ${this.#desired} → ${next}`);
    this.#desired = next;
    for (let i = current.length; i < next; i += 1) this.#spawnWorker();
    // 先停最新的，讓分區與連線較穩定的 Worker 留下
    for (const worker of current.slice(next)) void worker.stop();
  }

  async #sample(): Promise<void> {
    const depth = await this.depth();
    const nodeUsage = (list: ManagedProcess[]) => ({
      cores: list.reduce((sum, p) => sum + (p.alive ? (p.cpuPercent ?? 0) : 0), 0) / 100,
      memMb: list.reduce((sum, p) => sum + p.stats.rssBytes, 0) / 1e6,
    });
    const dispatcher = nodeUsage(this.#dispatchers);
    const worker = nodeUsage(this.#workers);
    const memMb: Partial<Record<Component, number>> = { dispatcher: dispatcher.memMb, worker: worker.memMb };
    for (const c of this.#infra) memMb[c] = this.#latestInfra[c]?.memMb ?? 0;
    for (const [c, mb] of Object.entries(memMb) as [Component, number][]) {
      this.#peakMem[c] = Math.max(this.#peakMem[c] ?? 0, mb);
    }
    const processed = (list: ManagedProcess[]) => list.reduce((sum, p) => sum + p.stats.processed, 0);
    this.timeline.push({
      t: Date.now() - this.#origin,
      depth,
      inFlight: this.#inFlight(),
      workers: this.#workers.filter((w) => w.alive && w.isReady).length,
      desired: this.#desired,
      dispatched: processed(this.#dispatchers),
      completed: processed(this.#workers),
      cpu: { dispatcher: dispatcher.cores, worker: worker.cores, ...this.#infraCpu },
      memMb,
    });
    if (this.timeline.length > MAX_SAMPLES) this.timeline.shift();
  }

  async #sampleInfra(): Promise<void> {
    const next = await this.#probe.snapshot(this.#infra);
    for (const component of this.#infra) {
      const a = this.#latestInfra[component];
      const b = next[component]!;
      if (a && b.at > a.at) this.#infraCpu[component] = ((b.cpuSeconds - a.cpuSeconds) * 1000) / (b.at - a.at);
    }
    this.#latestInfra = next;
  }

  async #every(ms: number, fn: () => Promise<void>): Promise<void> {
    while (this.#running) {
      const startedAt = Date.now();
      await fn().catch((error: unknown) => console.error('[supervisor]', error));
      await sleep(Math.max(0, ms - (Date.now() - startedAt)));
    }
  }
}
