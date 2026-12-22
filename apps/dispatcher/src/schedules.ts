import type { JobMessage, ScheduleKind, Task } from '@poc/contracts';
import type { Broker, Queryable } from '@poc/core';
import { chunk, nextRun } from '@poc/core';

export interface DueSchedule {
  id: number;
  kind: ScheduleKind;
  expr: string;
  timezone: string;
  fanout: number;
  task: Task;
  version: number;
  dueAt: number;
}

export interface ChangedSchedule extends Omit<DueSchedule, 'dueAt'> {
  /** null 代表已停用、刪除或沒有下一次 */
  dueAt: number | null;
}

export interface Advance {
  id: number;
  version: number;
  dueAt: number;
  next: number | null;
}

const COLUMNS = `id, kind, expr, timezone, fanout, task, version`;
const MS = (column: string) => `(extract(epoch FROM ${column}) * 1000)::float8`;
export const ts = (param: string) => `to_timestamp(${param} / 1000.0)`;

export async function claimDue(db: Queryable, scope: string, now: number, limit: number): Promise<DueSchedule[]> {
  const { rows } = await db.query<DueSchedule>(
    `SELECT ${COLUMNS}, ${MS('next_run_at')} AS "dueAt" FROM schedules
     WHERE scope = $1 AND enabled AND next_run_at <= ${ts('$2::float8')}
     ORDER BY next_run_at LIMIT $3 FOR UPDATE SKIP LOCKED`,
    [scope, now, limit],
  );
  return rows;
}

/** 讀取 (from, to] 之間到期的排程 */
export async function listWindow(db: Queryable, scope: string, from: number, to: number): Promise<DueSchedule[]> {
  const { rows } = await db.query<DueSchedule>(
    `SELECT ${COLUMNS}, ${MS('next_run_at')} AS "dueAt" FROM schedules
     WHERE scope = $1 AND enabled AND next_run_at > ${ts('$2::float8')} AND next_run_at <= ${ts('$3::float8')}
     ORDER BY next_run_at`,
    [scope, from, to],
  );
  return rows;
}

/** 讀取 since 之後被使用者改過的排程。派發端自己推進時間不會更新 updated_at */
export async function listChanged(db: Queryable, scope: string, since: number): Promise<ChangedSchedule[]> {
  const { rows } = await db.query<ChangedSchedule>(
    `SELECT ${COLUMNS}, CASE WHEN enabled THEN ${MS('next_run_at')} END AS "dueAt" FROM schedules
     WHERE scope = $1 AND updated_at >= ${ts('$2::float8')}`,
    [scope, since],
  );
  return rows;
}

/** 推進到下一次。version 與 dueAt 都吻合才寫入，避免蓋掉使用者剛改好的時間 */
export async function advance(db: Queryable, rows: readonly Advance[]): Promise<void> {
  await db.query(
    `UPDATE schedules s SET next_run_at = ${ts('v.next')}, last_run_at = ${ts('v.due')}
     FROM unnest($1::bigint[], $2::int[], $3::float8[], $4::float8[]) AS v(id, version, due, next)
     WHERE s.id = v.id AND s.version = v.version AND s.next_run_at = ${ts('v.due')}`,
    [rows.map((r) => r.id), rows.map((r) => r.version), rows.map((r) => r.dueAt), rows.map((r) => r.next)],
  );
}

export function computeAdvance(schedules: readonly DueSchedule[], now: number): Advance[] {
  return schedules.map((s) => ({
    id: s.id,
    version: s.version,
    dueAt: s.dueAt,
    // 錯過的觸發不逐一補跑：從現在起算下一次
    next: nextRun(s, Math.max(now, s.dueAt), s.dueAt),
  }));
}

const PUBLISH_CHUNK = 1000;

/** 展開 fanout 並寫入佇列，全部確認後才 resolve */
export async function publishDue(broker: Broker, scope: string, schedules: readonly DueSchedule[]): Promise<number> {
  const messages: JobMessage[] = [];
  const dispatchedAt = Date.now();
  for (const s of schedules) {
    for (let seq = 0; seq < s.fanout; seq += 1) {
      messages.push({ scope, scheduleId: s.id, scheduledFor: s.dueAt, seq, dispatchedAt, attempt: 1, task: s.task });
    }
  }
  for (const part of chunk(messages, PUBLISH_CHUNK)) {
    const at = Date.now();
    for (const m of part) m.dispatchedAt = at;
    await broker.publish(part);
  }
  return messages.length;
}
