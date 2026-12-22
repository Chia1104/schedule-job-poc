import type { JobMessage, Task } from '@poc/contracts';
import type { Broker, Pool, Queryable } from '@poc/core';
import { chunk } from '@poc/core';
import { admit } from './open-jobs.ts';
import type { DueSchedule } from './schedules.ts';

/** 決定哪些要執行、展開 fanout 並寫入佇列，全部確認後才 resolve */
export async function publishDue(
  broker: Broker, db: Queryable, scope: string, schedules: readonly DueSchedule[], misfireSec: number,
): Promise<number> {
  const now = Date.now();
  const onTime = misfireSec > 0 ? schedules.filter((s) => now - s.dueAt <= misfireSec * 1000) : schedules;
  const guarded = onTime.filter((s) => s.overlap !== 'allow');
  const admitted = guarded.length > 0 ? await admit(db, scope, guarded, now) : null;

  const messages: JobMessage[] = [];
  for (const s of onTime) {
    const tracked = s.overlap !== 'allow';
    if (tracked && !admitted!.has(s.id)) continue;
    for (let seq = 0; seq < s.fanout; seq += 1) {
      messages.push({ scope, scheduleId: s.id, scheduledFor: s.dueAt, seq, dispatchedAt: now, attempt: 1, task: s.task, tracked });
    }
  }
  await publishAll(broker, messages);
  return messages.length;
}

type PendingRow = Pick<JobMessage, 'scheduleId' | 'scheduledFor' | 'seq' | 'attempt'> & { task: Task };

/** 把時間到了的重試，以及前次已經結束的排隊 Job 送進佇列。先寫佇列、後 commit，理由同 pg-poll */
export async function releasePending(pool: Pool, broker: Broker, scope: string, limit: number): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<PendingRow>(
      `SELECT schedule_id AS "scheduleId", (extract(epoch FROM scheduled_for) * 1000)::float8 AS "scheduledFor", seq, attempt, task
       FROM open_jobs o
       WHERE scope = $1 AND (
         (state = 'retry' AND run_at <= to_timestamp($2::float8 / 1000.0)) OR
         (state = 'waiting' AND NOT EXISTS (
           SELECT 1 FROM open_jobs p WHERE p.scope = o.scope AND p.schedule_id = o.schedule_id AND p.scheduled_for <> o.scheduled_for
         )))
       ORDER BY run_at NULLS FIRST LIMIT $3 FOR UPDATE SKIP LOCKED`,
      [scope, Date.now(), limit],
    );
    if (rows.length > 0) {
      await publishAll(broker, rows.map((r) => ({ ...r, scope, dispatchedAt: 0, tracked: true })));
      await client.query(
        `UPDATE open_jobs o SET state = 'active' FROM unnest($2::bigint[], $3::float8[], $4::int[]) AS v(id, due, seq)
         WHERE o.scope = $1 AND o.schedule_id = v.id AND o.scheduled_for = to_timestamp(v.due / 1000.0) AND o.seq = v.seq`,
        [scope, rows.map((r) => r.scheduleId), rows.map((r) => r.scheduledFor), rows.map((r) => r.seq)],
      );
    }
    await client.query('COMMIT');
    return rows.length;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const PUBLISH_CHUNK = 1000;

async function publishAll(broker: Broker, messages: readonly JobMessage[]): Promise<void> {
  for (const part of chunk(messages, PUBLISH_CHUNK)) {
    const at = Date.now();
    for (const m of part) m.dispatchedAt = at;
    await broker.publish(part);
  }
}
