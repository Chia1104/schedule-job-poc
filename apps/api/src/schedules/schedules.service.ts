import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Execution, Schedule, ScheduleInput, Timing, TimingPreview } from '@poc/contracts';
import type { Pool } from '@poc/core';
import { InvalidTimingError, nextRun, previewRuns } from '@poc/core';
import { PG } from '../system/infra.module.ts';

export const LIVE_SCOPE = 'live';

const MS = (c: string) => `(extract(epoch FROM ${c}) * 1000)::float8`;
const COLUMNS = `id, name, kind, expr, timezone, fanout, task, enabled, version,
  ${MS('next_run_at')} AS "nextRunAt", ${MS('last_run_at')} AS "lastRunAt"`;

@Injectable()
export class SchedulesService {
  constructor(@Inject(PG) private readonly pool: Pool) {}

  async list(): Promise<Schedule[]> {
    const { rows } = await this.pool.query<Schedule>(
      `SELECT ${COLUMNS} FROM schedules WHERE scope = $1 AND deleted_at IS NULL ORDER BY id`,
      [LIVE_SCOPE],
    );
    return rows;
  }

  async create(input: ScheduleInput): Promise<Schedule> {
    const now = Date.now();
    const { rows } = await this.pool.query<Schedule>(
      `INSERT INTO schedules (scope, name, kind, expr, timezone, fanout, task, enabled, next_run_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, to_timestamp($9::float8 / 1000.0), to_timestamp($10::float8 / 1000.0))
       RETURNING ${COLUMNS}`,
      [LIVE_SCOPE, ...toParams(input), firstRun(input, now), now],
    );
    return rows[0]!;
  }

  async update(id: number, input: ScheduleInput): Promise<Schedule> {
    const now = Date.now();
    const { rows } = await this.pool.query<Schedule>(
      `UPDATE schedules SET name = $3, kind = $4, expr = $5, timezone = $6, fanout = $7, task = $8, enabled = $9,
         next_run_at = to_timestamp($10::float8 / 1000.0), updated_at = to_timestamp($11::float8 / 1000.0),
         version = version + 1
       WHERE scope = $1 AND id = $2 AND deleted_at IS NULL RETURNING ${COLUMNS}`,
      [LIVE_SCOPE, id, ...toParams(input), firstRun(input, now), now],
    );
    return found(rows[0]);
  }

  /** 讓派發端立刻撿起這筆排程；之後仍照原本的規則繼續 */
  async trigger(id: number): Promise<Schedule> {
    const now = Date.now();
    const { rows } = await this.pool.query<Schedule>(
      `UPDATE schedules SET next_run_at = to_timestamp($3::float8 / 1000.0), updated_at = to_timestamp($3::float8 / 1000.0),
         version = version + 1
       WHERE scope = $1 AND id = $2 AND enabled AND deleted_at IS NULL RETURNING ${COLUMNS}`,
      [LIVE_SCOPE, id, now],
    );
    return found(rows[0]);
  }

  async remove(id: number): Promise<void> {
    const { rowCount } = await this.pool.query(
      // 軟刪除：Redis 與記憶體裡的副本要靠這次更新得知它已不存在
      `UPDATE schedules SET enabled = false, deleted_at = to_timestamp($3::float8 / 1000.0),
         updated_at = to_timestamp($3::float8 / 1000.0), version = version + 1
       WHERE scope = $1 AND id = $2 AND deleted_at IS NULL`,
      [LIVE_SCOPE, id, Date.now()],
    );
    if (!rowCount) throw new NotFoundException('找不到這筆排程');
  }

  preview(timing: Timing): TimingPreview {
    return { runs: rejectInvalid(() => previewRuns(timing, Date.now(), 5)) };
  }

  async recentExecutions(limit: number): Promise<Execution[]> {
    const { rows } = await this.pool.query<Execution>(
      `SELECT e.schedule_id AS "scheduleId", s.name AS "scheduleName", e.seq, e.status, e.attempts, e.deliveries,
              e.worker_id AS "workerId", ${MS('e.scheduled_for')} AS "scheduledFor", ${MS('e.dispatched_at')} AS "dispatchedAt",
              ${MS('e.started_at')} AS "startedAt", ${MS('e.finished_at')} AS "finishedAt"
       FROM executions e LEFT JOIN schedules s ON s.id = e.schedule_id
       WHERE e.scope = $1 ORDER BY e.finished_at DESC LIMIT $2`,
      [LIVE_SCOPE, limit],
    );
    return rows;
  }
}

function toParams(input: ScheduleInput) {
  return [input.name, input.kind, input.expr, input.timezone, input.fanout, JSON.stringify(input.task), input.enabled];
}

function firstRun(input: ScheduleInput, now: number): number | null {
  const next = rejectInvalid(() => nextRun(input, now));
  if (next === null && input.enabled) throw new BadRequestException('這個時間已經過去，不會再觸發');
  return next;
}

function rejectInvalid<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof InvalidTimingError) throw new BadRequestException(error.message);
    throw error;
  }
}

function found(schedule: Schedule | undefined): Schedule {
  if (!schedule) throw new NotFoundException('找不到這筆排程，或它目前是停用狀態');
  return schedule;
}
