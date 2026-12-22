import type { Queryable } from '@poc/core';
import type { DueSchedule } from './schedules.ts';

/**
 * 依「前次未完成」的設定決定到期的排程能不能執行，回傳可以執行的排程 id。
 * 不能執行的，排隊（最多一筆）或在執行紀錄寫入「已跳過」。
 * 重複呼叫的結果相同：派發節點中途當機後，接手的節點會用同一個到期時間再問一次。
 */
export async function admit(db: Queryable, scope: string, due: readonly DueSchedule[], now: number): Promise<Set<number>> {
  const { rows } = await db.query<{ id: number }>(
    `WITH d AS (
       SELECT v.id, to_timestamp(v.due / 1000.0) AS due, v.fanout, v.overlap, v.task
       FROM unnest($2::bigint[], $3::float8[], $4::int[], $5::text[], $6::jsonb[]) AS v(id, due, fanout, overlap, task)
     ), seen AS (
       SELECT d.id,
              min(o.state) FILTER (WHERE o.scheduled_for = d.due) AS mine,
              coalesce(bool_or(o.scheduled_for <> d.due), false) AS busy,
              coalesce(bool_or(o.scheduled_for <> d.due AND o.state = 'waiting'), false) AS queued
       FROM d LEFT JOIN open_jobs o ON o.scope = $1 AND o.schedule_id = d.id GROUP BY d.id
     ), decided AS (
       SELECT d.*, CASE
         WHEN mine = 'waiting' THEN 'waiting'
         WHEN mine IS NOT NULL OR NOT busy THEN 'active'
         WHEN overlap = 'queue' AND NOT queued THEN 'waiting'
         ELSE 'skipped' END AS decision
       FROM d JOIN seen USING (id)
     ), opened AS (
       INSERT INTO open_jobs (scope, schedule_id, scheduled_for, seq, state, attempt, task)
       SELECT $1, id, due, seq, decision, 1, task FROM decided, generate_series(0, fanout - 1) AS seq
       WHERE decision <> 'skipped' ON CONFLICT DO NOTHING
     ), skipped AS (
       INSERT INTO executions (scope, schedule_id, scheduled_for, seq, status, attempts, dispatched_at, started_at, finished_at, worker_id)
       SELECT $1, id, due, 0, 'skipped', 0, at, at, at, '' FROM decided, to_timestamp($7::float8 / 1000.0) AS at
       WHERE decision = 'skipped' ON CONFLICT DO NOTHING
     )
     SELECT id FROM decided WHERE decision = 'active'`,
    [
      scope, due.map((s) => s.id), due.map((s) => s.dueAt), due.map((s) => s.fanout), due.map((s) => s.overlap),
      due.map((s) => JSON.stringify(s.task)), now,
    ],
  );
  return new Set(rows.map((r) => r.id));
}
