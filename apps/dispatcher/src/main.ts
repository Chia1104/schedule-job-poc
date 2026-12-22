import { setTimeout as sleep } from 'node:timers/promises';
import type { DispatchStrategyKind, ProcessConfig } from '@poc/contracts';
import type { Broker, Pool } from '@poc/core';
import { createBroker, createPool, runChildProcess } from '@poc/core';
import { releasePending } from './publish.ts';
import type { DispatchStrategy, TickResult } from './types.ts';

const strategies: Record<
  DispatchStrategyKind,
  (config: ProcessConfig, pool: Pool, broker: Broker) => Promise<DispatchStrategy>
> = {
  'pg-poll': async (...args) => (await import('./pg-poll.ts')).createPgPoll(...args),
  'redis-zset': async (...args) => (await import('./redis-zset.ts')).createRedisZset(...args),
  'pg-lookahead': async (...args) => (await import('./pg-lookahead.ts')).createPgLookahead(...args),
};

/** 等待重試與排隊的 Job 多久檢查一次 */
const PENDING_TICK_MS = 1000;

/** 派發節點只做一件事：把到期的排程變成佇列訊息。這裡不會有任何業務邏輯。 */
await runChildProcess(async ({ config, ready }) => {
  const pool = createPool(3, 'poc-dispatcher');
  const broker = await createBroker(config);
  const strategy = await strategies[config.pipeline.dispatcher.strategy](config, pool, broker);
  await strategy.init();
  ready();

  let running = true;
  let processed = 0;
  const stopping = new AbortController();
  const { batchSize } = config.pipeline.dispatcher;
  const repeat = async (tick: () => Promise<TickResult>) => {
    while (running) {
      const { dispatched, waitMs } = await tick();
      processed += dispatched;
      // 關閉時會中斷等待，不必理會它的例外
      if (waitMs > 0 && running) await sleep(waitMs, undefined, { signal: stopping.signal }).catch(() => {});
    }
  };
  const loops = Promise.all([
    repeat(() => strategy.tick()),
    repeat(async () => {
      const dispatched = await releasePending(pool, broker, config.scope, batchSize);
      return { dispatched, waitMs: dispatched === batchSize ? 0 : PENDING_TICK_MS };
    }),
  ]);

  return {
    stats: () => ({ processed, inFlight: 0, active: strategy.isActive() }),
    async stop() {
      running = false;
      stopping.abort();
      await loops;
      await strategy.close();
      await broker.close();
      await pool.end();
    },
  };
});
