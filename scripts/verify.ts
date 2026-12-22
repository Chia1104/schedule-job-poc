/**
 * 端到端驗收：真的派發節點、佇列、Worker 與 HTTP 呼叫。需要 `pnpm dev` 正在執行，而且沒有其他實驗。
 *
 *   node scripts/verify.ts rabbitmq
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { QueueKind, Run, Schedule, ScheduleInput } from '../packages/contracts/src/index.ts';
import { QUEUE_KINDS, defaultPipeline, scheduleInputSchema } from '../packages/contracts/src/index.ts';
import { createPool } from '../packages/core/src/index.ts';

const API = process.env.API_URL ?? 'http://127.0.0.1:4100/api';
const TARGET = process.env.TARGET_URL ?? 'http://127.0.0.1:4200';
const kind = (process.argv[2] ?? 'rabbitmq') as QueueKind;
if (!QUEUE_KINDS.includes(kind)) throw new Error(`可用的佇列：${QUEUE_KINDS.join(', ')}`);

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(`${method} ${path}：${response.status} ${await response.text()}`);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

const created: number[] = [];
type Timing = Pick<ScheduleInput, 'kind' | 'expr'>;
async function schedule(name: string, timing: Timing, task: Partial<ScheduleInput['task']>, extra: Partial<ScheduleInput> = {}) {
  const input = scheduleInputSchema.parse({ name: `驗收 ${name}`, ...timing, task: { kind: 'http', jitter: 0, ...task }, ...extra });
  const { id } = await api<Schedule>('POST', '/schedules', input);
  created.push(id);
  return id;
}
const every = (seconds: number): Timing => ({ kind: 'interval', expr: String(seconds) });
const once = (afterMs: number): Timing => ({ kind: 'once', expr: new Date(Date.now() + afterMs).toISOString() });

const pool = createPool(1, 'poc-verify');
interface Row { status: string; attempts: number; due: number; started: number; finished: number }
async function executions(id: number): Promise<Row[]> {
  const ms = (column: string) => `(extract(epoch FROM ${column}) * 1000)::float8`;
  const { rows } = await pool.query<Row>(
    `SELECT status, attempts, ${ms('scheduled_for')} AS due, ${ms('started_at')} AS started, ${ms('finished_at')} AS finished
     FROM executions WHERE scope = 'live' AND schedule_id = $1 ORDER BY started_at`, [id]);
  return rows;
}
/** 同一個排程最多有幾個 Job 重疊執行 */
const overlap = (rows: Row[]) => Math.max(0, ...rows.map((r) => rows.filter((o) => o.started <= r.started && o.finished > r.started).length));
const count = (rows: Row[], status: string) => rows.filter((r) => r.status === status).length;

const results: Record<string, { 結果: string; 觀察: string }> = {};
const check = (name: string, ok: boolean, detail: string) => void (results[name] = { 結果: ok ? '通過' : '失敗', 觀察: detail });

const pipeline = defaultPipeline();
pipeline.queue = { ...pipeline.queue, kind, redeliverySec: 10 };
pipeline.dispatcher.misfireSec = 3;
const start = () => api<Run>('POST', '/live/start', { pipeline });
const stop = () => api<Run>('POST', '/live/stop');

let run = await start();
try {
  const [allow, queue, skip] = await Promise.all([
    schedule('同時執行', every(2), { durationMs: 5000 }, { overlap: 'allow' }),
    schedule('排隊', every(2), { durationMs: 5000 }, { overlap: 'queue' }),
    schedule('跳過', every(2), { durationMs: 5000 }, { overlap: 'skip' }),
  ]);
  const retry = await schedule('延遲重試', once(1500), { durationMs: 50, failureRate: 1, maxAttempts: 3, retryDelaySec: 4 });
  const timeout = await schedule('HTTP 逾時', once(1500), { durationMs: 5000, timeoutMs: 500, maxAttempts: 1 });
  const manual = await schedule('停用中手動執行', every(3600), { durationMs: 50 }, { enabled: false });
  await api('POST', `/schedules/${manual}/trigger`);
  await sleep(24_000);

  const [a, q, s, r, t, m] = await Promise.all([allow, queue, skip, retry, timeout, manual].map(executions));
  check('同時執行', overlap(a!) >= 2 && count(a!, 'skipped') === 0, `最多同時 ${overlap(a!)} 個，跳過 ${count(a!, 'skipped')}`);
  const gaps = q!.filter((x) => x.status === 'succeeded').slice(1).map((x, i, list) => x.started - (i === 0 ? q!.find((y) => y.status === 'succeeded')! : list[i - 1]!).finished);
  check('排隊', overlap(q!.filter((x) => x.status !== 'skipped')) === 1 && count(q!, 'skipped') > 0,
    `最多同時 ${overlap(q!.filter((x) => x.status !== 'skipped'))} 個，跳過 ${count(q!, 'skipped')}，前次結束後 ${Math.round(Math.max(...gaps))} ms 內接續`);
  check('跳過', overlap(s!.filter((x) => x.status !== 'skipped')) === 1 && count(s!, 'skipped') > 0,
    `最多同時 ${overlap(s!.filter((x) => x.status !== 'skipped'))} 個，跳過 ${count(s!, 'skipped')}`);
  const span = r![0] ? (r![0].finished - r![0].due) / 1000 : 0;
  check('延遲重試', r![0]?.status === 'dead' && r![0].attempts === 3 && span >= 8, `嘗試 ${r![0]?.attempts} 次，隔 4 秒兩次，共 ${span.toFixed(1)} 秒`);
  check('HTTP 逾時', t![0]?.status === 'dead' && t![0].finished - t![0].started < 1000, `等 ${Math.round((t![0]?.finished ?? 0) - (t![0]?.started ?? 0))} ms 後放棄`);
  check('停用中手動執行', m!.length === 1, `執行 ${m!.length} 次`);
  const stats = (await (await fetch(`${TARGET}/stats?scope=live`)).json()) as { calls: number; repeated: number };
  check('目標系統沒有被重複呼叫', stats.repeated === 0, `收到 ${stats.calls} 次呼叫，重複 ${stats.repeated}`);

  // 停機：停止期間到期的觸發不補跑
  for (const id of [allow, queue, skip]) await api('DELETE', `/schedules/${id}`);
  const steady = await schedule('停機不補跑', every(10), { durationMs: 50 });
  await sleep(1000);
  await stop();
  await sleep(14_000);
  const resumedAt = Date.now();
  run = await start();
  await sleep(9_000);
  const rows = await executions(steady);
  check('停機不補跑', rows.length > 0 && rows.every((x) => x.due > resumedAt - 3000), `停機 14 秒，恢復後執行 ${rows.length} 次，最早到期在恢復後 ${((rows[0]?.due ?? 0) - resumedAt) / 1000} 秒`);
} finally {
  await stop().catch((error: Error) => console.error(error.message));
  for (const id of created) await api('DELETE', `/schedules/${id}`).catch(() => {});
  await pool.query(`DELETE FROM executions WHERE scope = 'live' AND schedule_id = ANY($1::bigint[])`, [created]);
  await pool.query(`DELETE FROM open_jobs WHERE scope = 'live' AND schedule_id = ANY($1::bigint[])`, [created]);
  await pool.end();
}
console.log(`\n${run.label}`);
console.table(results);
if (Object.values(results).some((r) => r.結果 === '失敗')) process.exitCode = 1;
