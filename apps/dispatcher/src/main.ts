import type { DispatchStrategyKind, ProcessConfig } from '@poc/contracts';
import type { Broker, Pool } from '@poc/core';
import { createBroker, createPool, runChildProcess, sleep } from '@poc/core';
import type { DispatchStrategy } from './types.ts';

const strategies: Record<
  DispatchStrategyKind,
  (config: ProcessConfig, pool: Pool, broker: Broker) => Promise<DispatchStrategy>
> = {
  'pg-poll': async (...args) => (await import('./pg-poll.ts')).createPgPoll(...args),
  'redis-zset': async (...args) => (await import('./redis-zset.ts')).createRedisZset(...args),
  'pg-lookahead': async (...args) => (await import('./pg-lookahead.ts')).createPgLookahead(...args),
};

/** 派發節點只做一件事：把到期的排程變成佇列訊息。這裡不會有任何業務邏輯。 */
await runChildProcess(async ({ config, ready }) => {
  const pool = createPool(3, 'poc-dispatcher');
  const broker = await createBroker(config);
  const strategy = await strategies[config.pipeline.dispatcher.strategy](config, pool, broker);
  await strategy.init();
  ready();

  let running = true;
  let processed = 0;
  let wake = () => {};
  const loop = (async () => {
    while (running) {
      const { dispatched, waitMs } = await strategy.tick();
      processed += dispatched;
      if (waitMs > 0 && running) await Promise.race([sleep(waitMs), new Promise<void>((resolve) => (wake = resolve))]);
    }
  })();

  return {
    stats: () => ({ processed, inFlight: 0, active: strategy.isActive() }),
    async stop() {
      running = false;
      wake();
      await loop;
      await strategy.close();
      await broker.close();
      await pool.end();
    },
  };
});
