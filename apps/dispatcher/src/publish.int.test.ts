import { randomUUID } from 'node:crypto';
import type { JobMessage, OverlapPolicy } from '@poc/contracts';
import { taskSchema } from '@poc/contracts';
import type { Broker } from '@poc/core';
import { createPool, migrate } from '@poc/core';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { publishDue, releasePending } from './publish.ts';
import type { DueSchedule } from './schedules.ts';

const pool = createPool(3, 'test');
const sent: JobMessage[] = [];
const broker = { publish: vi.fn(async (messages: readonly JobMessage[]) => void sent.push(...messages)) } as unknown as Broker;
let scope: string;

const due = (overlap: OverlapPolicy, dueAt: number, fanout = 1): DueSchedule => ({
  id: 1, kind: 'interval', expr: '1', timezone: 'UTC', fanout, task: taskSchema.parse({}), overlap, version: 1, dueAt,
});
const fire = async (schedule: DueSchedule, misfireSec = 0) => {
  sent.length = 0;
  await publishDue(broker, pool, scope, [schedule], misfireSec);
  return sent.length;
};
const release = async () => {
  sent.length = 0;
  await releasePending(pool, broker, scope, 100);
  return sent.map((m) => ({ due: m.scheduledFor, attempt: m.attempt }));
};
const finish = (dueAt: number) =>
  pool.query('DELETE FROM open_jobs WHERE scope = $1 AND scheduled_for = to_timestamp($2::float8 / 1000.0)', [scope, dueAt]);
const skipped = async () => {
  const { rows } = await pool.query<{ n: number }>(`SELECT count(*) AS n FROM executions WHERE scope = $1 AND status = 'skipped'`, [scope]);
  return rows[0]!.n;
};

beforeAll(() => migrate(pool));
beforeEach(() => void (scope = `test-${randomUUID()}`));
afterAll(async () => {
  await pool.query(`DELETE FROM open_jobs WHERE scope LIKE 'test-%'`);
  await pool.query(`DELETE FROM executions WHERE scope LIKE 'test-%'`);
  await pool.end();
});

it('同時執行：不管前次，也不留下追蹤紀錄', async () => {
  expect([await fire(due('allow', 1000)), await fire(due('allow', 2000))]).toEqual([1, 1]);
  expect(await release()).toEqual([]);
});

it('跳過：前次未完成就記一筆已跳過，完成後恢復執行', async () => {
  expect([await fire(due('skip', 1000)), await fire(due('skip', 2000)), await skipped()]).toEqual([1, 0, 1]);
  await finish(1000);
  expect(await fire(due('skip', 3000))).toBe(1);
});

it('排隊：只留一筆，其餘跳過，前次結束後才放行', async () => {
  expect([await fire(due('queue', 1000)), await fire(due('queue', 2000)), await fire(due('queue', 3000))]).toEqual([1, 0, 0]);
  expect(await skipped()).toBe(1);
  expect(await release()).toEqual([]);
  await finish(1000);
  expect(await release()).toEqual([{ due: 2000, attempt: 1 }]);
  expect(await release()).toEqual([]);
});

it('展開成多個 Job 時，全部做完才算結束', async () => {
  expect([await fire(due('queue', 1000, 3)), await fire(due('queue', 2000, 3))]).toEqual([3, 0]);
  await pool.query('DELETE FROM open_jobs WHERE scope = $1 AND seq < 2 AND scheduled_for = to_timestamp(1)', [scope]);
  expect(await release()).toHaveLength(0);
  await finish(1000);
  expect(await release()).toHaveLength(3);
});

it('派發節點當機後重問同一個到期時間，結果相同', async () => {
  expect([await fire(due('skip', 1000)), await fire(due('skip', 1000)), await skipped()]).toEqual([1, 1, 0]);
  expect([await fire(due('queue', 2000)), await fire(due('queue', 2000)), await skipped()]).toEqual([0, 0, 0]);
});

it('等待重試也算前次未完成；時間到才放行，兩個節點同時搶只送一次', async () => {
  await fire(due('skip', 1000));
  const retry = (runAt: number) =>
    pool.query(`UPDATE open_jobs SET state = 'retry', attempt = 2, run_at = to_timestamp($2::float8 / 1000.0) WHERE scope = $1`, [scope, runAt]);
  await retry(Date.now() + 60_000);
  expect(await release()).toEqual([]);
  expect(await fire(due('skip', 2000))).toBe(0);
  await retry(Date.now() - 1);
  sent.length = 0;
  await Promise.all([releasePending(pool, broker, scope, 100), releasePending(pool, broker, scope, 100)]);
  expect(sent).toMatchObject([{ scheduledFor: 1000, attempt: 2, tracked: true }]);
});

it('遲到太久就略過，預設則補跑一次', async () => {
  const late = Date.now() - 5000;
  expect([await fire(due('allow', late), 3), await fire(due('allow', late), 10), await fire(due('allow', late))]).toEqual([0, 1, 1]);
});
