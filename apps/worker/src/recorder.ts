import type { JobMessage } from '@poc/contracts';
import type { Pool } from '@poc/core';
import { MicroBatcher } from '@poc/core';

export interface ExecutionResult {
  message: JobMessage;
  status: 'succeeded' | 'dead';
  startedAt: number;
  finishedAt: number;
}

/**
 * 寫入執行結果。主鍵是 (scope, 排程, 到期時間, 序號)，
 * 所以同一個 Job 被重送時只會留下一筆，並累加 deliveries 供統計重複次數。
 */
export function createRecorder(pool: Pool, workerId: string) {
  const batcher = new MicroBatcher<ExecutionResult>(
    async (results) => {
      // 同一句 INSERT 不能兩次碰到同一列，批次內先合併
      const merged = new Map<string, ExecutionResult & { deliveries: number }>();
      for (const r of results) {
        const key = `${r.message.scheduleId}|${r.message.scheduledFor}|${r.message.seq}`;
        const seen = merged.get(key);
        if (seen) seen.deliveries += 1;
        else merged.set(key, { ...r, deliveries: 1 });
      }
      const rows = [...merged.values()];
      await pool.query(
        `INSERT INTO executions (scope, schedule_id, scheduled_for, seq, status, attempts, deliveries,
                                 dispatched_at, started_at, finished_at, worker_id)
         SELECT $1, v.sid, to_timestamp(v.sf / 1000.0), v.seq, v.status, v.att, v.del,
                to_timestamp(v.d / 1000.0), to_timestamp(v.s / 1000.0), to_timestamp(v.f / 1000.0), $2
         FROM unnest($3::bigint[], $4::float8[], $5::int[], $6::text[], $7::int[], $8::int[],
                     $9::float8[], $10::float8[], $11::float8[]) AS v(sid, sf, seq, status, att, del, d, s, f)
         ORDER BY v.sid, v.sf, v.seq
         ON CONFLICT (scope, schedule_id, scheduled_for, seq)
         DO UPDATE SET deliveries = executions.deliveries + excluded.deliveries`,
        [
          rows[0]!.message.scope,
          workerId,
          rows.map((r) => r.message.scheduleId),
          rows.map((r) => r.message.scheduledFor),
          rows.map((r) => r.message.seq),
          rows.map((r) => r.status),
          rows.map((r) => r.message.attempt),
          rows.map((r) => r.deliveries),
          rows.map((r) => r.message.dispatchedAt),
          rows.map((r) => r.startedAt),
          rows.map((r) => r.finishedAt),
        ],
      );
    },
    { maxBatch: 500 },
  );
  return (result: ExecutionResult) => batcher.add(result);
}
