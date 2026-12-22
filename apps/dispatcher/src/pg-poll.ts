import type { ProcessConfig } from '@poc/contracts';
import type { Broker, Pool } from '@poc/core';
import { advance, claimDue, computeAdvance, publishDue } from './schedules.ts';
import type { DispatchStrategy } from './types.ts';

/**
 * 每個節點都在交易中搶一批到期排程。先寫佇列、後 commit：
 * 中途當機時交易回滾，下個節點會重送同一批，寧可重複也不遺失。
 */
export function createPgPoll({ scope, pipeline }: ProcessConfig, pool: Pool, broker: Broker): DispatchStrategy {
  const { batchSize, tickMs } = pipeline.dispatcher;
  return {
    async init() {},
    isActive: () => true,
    async tick() {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const due = await claimDue(client, scope, Date.now(), batchSize);
        let dispatched = 0;
        if (due.length > 0) {
          dispatched = await publishDue(broker, scope, due);
          await advance(client, computeAdvance(due, Date.now()));
        }
        await client.query('COMMIT');
        return { dispatched, waitMs: due.length === batchSize ? 0 : tickMs };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async close() {},
  };
}
