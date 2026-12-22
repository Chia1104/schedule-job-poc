import type { ProcessConfig } from '@poc/contracts';
import type { Broker, Pool, PoolClient } from '@poc/core';
import { DueBuffer } from './due-buffer.ts';
import { publishDue } from './publish.ts';
import { advance, computeAdvance, listChanged, listWindow } from './schedules.ts';
import type { DispatchStrategy } from './types.ts';

const STANDBY_RETRY_MS = 500;
const MAX_REFRESH_MS = 1000;
const SYNC_OVERLAP_MS = 2000;

/**
 * 以 Postgres advisory lock 選出 leader，把即將到期的排程載入記憶體。
 * 到期瞬間不需要查資料庫；代價是單一節點派發，而且使用者的修改最慢要一個刷新週期才生效。
 */
export function createPgLookahead(config: ProcessConfig, pool: Pool, broker: Broker): DispatchStrategy {
  const { scope, runId, pipeline } = config;
  const { batchSize, lookaheadMs, misfireSec } = pipeline.dispatcher;
  const refreshMs = Math.min(MAX_REFRESH_MS, lookaheadMs / 2);
  const buffer = new DueBuffer();
  let lockClient: PoolClient | null = null;
  let isLeader = false;
  let horizon = 0;
  let refreshedAt = 0;
  /** 推進時間的寫入排在背景依序執行，不擋下一批派發 */
  let writeback: Promise<void> = Promise.resolve();

  const elect = async () => {
    lockClient ??= await pool.connect();
    const { rows } = await lockClient.query<{ ok: boolean }>('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok', [
      runId,
    ]);
    isLeader = rows[0]!.ok;
    // 鎖跟著連線走；連線中斷代表已失去 leader 身分，直接結束行程由 supervisor 重啟
    if (isLeader) lockClient.on('error', (error) => { throw error; });
  };

  const refresh = async () => {
    // 先等先前的推進寫完，否則會把剛派發的排程又讀回來
    await writeback;
    const now = Date.now();
    const to = now + lookaheadMs;
    if (refreshedAt > 0) {
      for (const change of await listChanged(pool, scope, refreshedAt - SYNC_OVERLAP_MS)) buffer.apply(change, horizon);
    }
    buffer.append(await listWindow(pool, scope, horizon, to));
    horizon = to;
    refreshedAt = now;
  };

  return {
    async init() {
      await elect();
      if (isLeader) await refresh();
    },
    isActive: () => isLeader,
    async tick() {
      if (!isLeader) {
        await elect();
        if (!isLeader) return { dispatched: 0, waitMs: STANDBY_RETRY_MS };
      }
      if (Date.now() - refreshedAt >= refreshMs) await refresh();

      const due = buffer.takeDue(Date.now(), batchSize);
      if (due.length === 0) {
        const now = Date.now();
        const untilRefresh = refreshedAt + refreshMs - now;
        const untilDue = (buffer.peek() ?? Infinity) - now;
        return { dispatched: 0, waitMs: Math.max(1, Math.min(untilRefresh, untilDue)) };
      }
      const dispatched = await publishDue(broker, pool, scope, due, misfireSec);
      const advances = computeAdvance(due, Date.now());
      advances.forEach((a, i) => {
        if (a.next !== null && a.next <= horizon) buffer.insert({ ...due[i]!, dueAt: a.next });
      });
      writeback = writeback.then(() => advance(pool, advances));
      return { dispatched, waitMs: 0 };
    },
    async close() {
      await writeback;
      lockClient?.release(true);
    },
  };
}
