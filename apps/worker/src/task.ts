import { createHash } from 'node:crypto';
import type { JobMessage } from '@poc/contracts';
import { env, sleep } from '@poc/core';

const BLOCK = Buffer.alloc(64 * 1024, 7);
/** 每「毫秒」固定做這麼多次雜湊。工作量固定，CPU 不夠用時執行時間會如實變長 */
const HASHES_PER_MS = 32;

function burn(ms: number): void {
  for (let i = 0; i < ms * HASHES_PER_MS; i += 1) createHash('sha256').update(BLOCK).digest();
}

/** 真的呼叫 HTTP。回應時間與成敗由目標系統決定；同一次執行的重試帶同一個 id，讓對方可以去重 */
async function callTarget({ scope, scheduleId, scheduledFor, seq, attempt, task }: JobMessage, ms: number): Promise<void> {
  const response = await fetch(`${env.targetUrl}/work?ms=${Math.round(ms)}&fail=${task.failureRate}`, {
    method: 'POST',
    headers: { 'x-scope': scope, 'x-execution-id': `${scheduleId}/${scheduledFor}/${seq}`, 'x-attempt': String(attempt) },
    signal: AbortSignal.timeout(task.timeoutMs),
  });
  await response.arrayBuffer();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

/** http 呼叫 apps/target；其餘在 Worker 內模擬：io 等待、cpu 占用執行緒、mixed 各半 */
export async function runTask(message: JobMessage): Promise<void> {
  const { task } = message;
  const duration = task.durationMs * (1 + (Math.random() * 2 - 1) * task.jitter);
  if (task.kind === 'http') return callTarget(message, duration);
  if (task.kind === 'io') await sleep(duration);
  else if (task.kind === 'cpu') burn(duration);
  else {
    burn(duration / 2);
    await sleep(duration / 2);
  }
  if (Math.random() < task.failureRate) throw new Error('模擬的執行失敗');
}
