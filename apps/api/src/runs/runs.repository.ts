import { randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Experiment, ExperimentInput, ExperimentListItem, PipelineConfig, Run } from '@poc/contracts';
import { ACTIVE_STATUSES, describePipeline } from '@poc/contracts';
import type { Pool } from '@poc/core';
import { queueNameOf } from '../pipeline/supervisor.ts';
import { PG } from '../system/infra.module.ts';

const MS = (c: string) => `(extract(epoch FROM ${c}) * 1000)::float8`;
const RUN_COLUMNS = `id, experiment_id AS "experimentId", kind, label, workload, pipeline, status, error, summary,
  timeline, events, ${MS('created_at')} AS "createdAt", ${MS('started_at')} AS "startedAt", ${MS('finished_at')} AS "finishedAt"`;
const LIVE_HISTORY = 20;

@Injectable()
export class RunsRepository {
  constructor(@Inject(PG) private readonly pool: Pool) {}

  async createExperiment(input: ExperimentInput): Promise<{ id: string; runs: Run[] }> {
    const id = randomUUID();
    const now = Date.now();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO experiments (id, name, workload, created_at) VALUES ($1, $2, $3, to_timestamp($4::float8 / 1000.0))',
        [id, input.name, JSON.stringify(input.workload), now],
      );
      const runs: Run[] = [];
      for (const [position, variant] of input.variants.entries()) {
        const { rows } = await client.query<Run>(
          `INSERT INTO runs (id, experiment_id, position, kind, label, workload, pipeline, status, created_at)
           VALUES ($1, $2, $3, 'benchmark', $4, $5, $6, 'queued', to_timestamp($7::float8 / 1000.0)) RETURNING ${RUN_COLUMNS}`,
          [randomUUID(), id, position, variant.label, JSON.stringify(input.workload), JSON.stringify(variant.pipeline), now],
        );
        runs.push(rows[0]!);
      }
      await client.query('COMMIT');
      return { id, runs };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async createLiveRun(pipeline: PipelineConfig): Promise<Run> {
    const { rows } = await this.pool.query<Run>(
      `INSERT INTO runs (id, position, kind, label, pipeline, status, created_at)
       VALUES ($1, 0, 'live', $2, $3, 'queued', to_timestamp($4::float8 / 1000.0)) RETURNING ${RUN_COLUMNS}`,
      [randomUUID(), describePipeline(pipeline), JSON.stringify(pipeline), Date.now()],
    );
    await this.pool.query(
      `DELETE FROM runs WHERE kind = 'live' AND id NOT IN
         (SELECT id FROM runs WHERE kind = 'live' ORDER BY created_at DESC LIMIT $1)`,
      [LIVE_HISTORY],
    );
    return rows[0]!;
  }

  async save(run: Run): Promise<void> {
    await this.pool.query(
      `UPDATE runs SET status = $2, error = $3, summary = $4, timeline = $5, events = $6,
         started_at = to_timestamp($7::float8 / 1000.0), finished_at = to_timestamp($8::float8 / 1000.0) WHERE id = $1`,
      [
        run.id, run.status, run.error, run.summary && JSON.stringify(run.summary), JSON.stringify(run.timeline),
        JSON.stringify(run.events), run.startedAt, run.finishedAt,
      ],
    );
  }

  async listExperiments(): Promise<ExperimentListItem[]> {
    const { rows } = await this.pool.query<ExperimentListItem>(
      `SELECT e.id, e.name, e.workload, ${MS('e.created_at')} AS "createdAt",
              json_agg(json_build_object('id', r.id, 'label', r.label, 'status', r.status) ORDER BY r.position) AS runs
       FROM experiments e JOIN runs r ON r.experiment_id = e.id GROUP BY e.id ORDER BY e.created_at DESC LIMIT 100`,
    );
    return rows;
  }

  async getExperiment(id: string): Promise<Experiment> {
    const [experiment, runs] = await Promise.all([
      this.pool.query<Omit<Experiment, 'runs'>>(
        `SELECT id, name, workload, ${MS('created_at')} AS "createdAt" FROM experiments WHERE id = $1`,
        [id],
      ),
      this.pool.query<Run>(`SELECT ${RUN_COLUMNS} FROM runs WHERE experiment_id = $1 ORDER BY position`, [id]),
    ]);
    if (!experiment.rows[0]) throw new NotFoundException('找不到這個實驗');
    return { ...experiment.rows[0], runs: runs.rows };
  }

  async latestLiveRun(): Promise<Run | null> {
    const { rows } = await this.pool.query<Run>(
      `SELECT ${RUN_COLUMNS} FROM runs WHERE kind = 'live' ORDER BY created_at DESC LIMIT 1`,
    );
    return rows[0] ?? null;
  }

  async deleteExperiment(id: string): Promise<void> {
    const { rowCount } = await this.pool.query('DELETE FROM experiments WHERE id = $1', [id]);
    if (!rowCount) throw new NotFoundException('找不到這個實驗');
  }

  /** 上次 API 結束時還沒跑完的紀錄，連同它們的測試資料一併收掉 */
  async closeInterrupted(): Promise<Pick<Run, 'id' | 'pipeline'>[]> {
    const { rows } = await this.pool.query<Pick<Run, 'id' | 'pipeline'>>(
      `UPDATE runs SET status = 'failed', error = 'API 重新啟動，執行中斷', finished_at = to_timestamp($2::float8 / 1000.0)
       WHERE status = ANY($1) RETURNING id, pipeline`,
      [ACTIVE_STATUSES, Date.now()],
    );
    for (const { id } of rows) await this.deleteWorkload(id);
    return rows;
  }

  async insertWorkload(scope: string, options: { dueAt: number[]; fanout: number; task: string }): Promise<void> {
    await this.pool.query(
      `INSERT INTO schedules (scope, name, kind, expr, timezone, fanout, task, enabled, next_run_at, updated_at)
       SELECT $1, 'bench', 'once', to_char(to_timestamp(d / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
              'UTC', $3, $4, true, to_timestamp(d / 1000.0), to_timestamp($5::float8 / 1000.0)
       FROM unnest($2::float8[]) AS d`,
      [scope, options.dueAt, options.fanout, options.task, Date.now()],
    );
  }

  async deleteWorkload(scope: string): Promise<void> {
    await this.pool.query('DELETE FROM schedules WHERE scope = $1', [scope]);
    await this.pool.query('DELETE FROM executions WHERE scope = $1', [scope]);
    await this.pool.query('DELETE FROM open_jobs WHERE scope = $1', [scope]);
    await this.pool.query('DELETE FROM queue_messages WHERE queue = $1', [queueNameOf(scope)]);
  }

  /** 上次運轉停止時，已在佇列裡的 Job 隨佇列一起消失；等待重試與排隊中的不受影響，會繼續 */
  async dropActiveJobs(scope: string): Promise<void> {
    await this.pool.query(`DELETE FROM open_jobs WHERE scope = $1 AND state = 'active'`, [scope]);
  }

  /** 清掉前一輪留下的 dead tuples，讓每一輪的起點相同 */
  async vacuum(): Promise<void> {
    await this.pool.query('VACUUM (ANALYZE)');
  }

  async countExecutions(scope: string): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>('SELECT count(*) AS n FROM executions WHERE scope = $1', [scope]);
    return rows[0]!.n;
  }
}
