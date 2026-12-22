import { createHash } from 'node:crypto';
import type { Task } from '@poc/contracts';
import { sleep } from '@poc/core';

const BLOCK = Buffer.alloc(64 * 1024, 7);
/** 每「毫秒」固定做這麼多次雜湊。工作量固定，CPU 不夠用時執行時間會如實變長 */
const HASHES_PER_MS = 32;

function burn(ms: number): void {
  for (let i = 0; i < ms * HASHES_PER_MS; i += 1) createHash('sha256').update(BLOCK).digest();
}

/** 模擬業務邏輯。io 等待、cpu 占用執行緒、mixed 各半 */
export async function runTask(task: Task): Promise<void> {
  const duration = task.durationMs * (1 + (Math.random() * 2 - 1) * task.jitter);
  if (task.kind === 'io') await sleep(duration);
  else if (task.kind === 'cpu') burn(duration);
  else {
    burn(duration / 2);
    await sleep(duration / 2);
  }
  if (Math.random() < task.failureRate) throw new Error('模擬的執行失敗');
}
