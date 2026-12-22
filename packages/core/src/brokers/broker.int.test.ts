import { randomUUID } from 'node:crypto';
import type { JobMessage } from '@poc/contracts';
import { QUEUE_KINDS, defaultPipeline, taskSchema } from '@poc/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPool, migrate } from '../db.ts';
import type { Broker } from './index.ts';
import { createBroker } from './index.ts';

const job = (seq: number): JobMessage => ({
  scope: 'test',
  scheduleId: 1,
  scheduledFor: 0,
  seq,
  dispatchedAt: 0,
  attempt: 1,
  task: taskSchema.parse({}),
  tracked: false,
});
const jobs = (n: number) => Array.from({ length: n }, (_, i) => job(i));

beforeAll(async () => {
  const pool = createPool(1, 'test');
  await migrate(pool);
  await pool.end();
});

describe.each(QUEUE_KINDS)('%s 佇列', (kind) => {
  let broker: Broker;
  beforeAll(async () => {
    const pipeline = defaultPipeline();
    pipeline.queue = { kind, partitions: 4, redeliverySec: 6, fetchSize: 10 };
    broker = await createBroker({ queueName: `test-${randomUUID()}`, pipeline });
    await broker.setup();
  });
  afterAll(async () => {
    await broker.teardown();
    await broker.close();
  });

  it('回報深度、遵守並行上限、失敗會重送，最後清空', async () => {
    await broker.publish(jobs(300));
    await vi.waitFor(async () => expect(await broker.depth()).toBe(300), 5000);

    const deliveries = new Map<number, number>();
    let active = 0;
    let peak = 0;
    const consumer = await broker.consume({
      concurrency: 13,
      consumerName: 'c1',
      handler: async ({ seq }) => {
        const n = (deliveries.get(seq) ?? 0) + 1;
        deliveries.set(seq, n);
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 2));
        active -= 1;
        if (seq === 7 && n === 1) throw new Error('第一次刻意失敗');
      },
    });
    await vi.waitFor(() => {
      expect(deliveries.size).toBe(300);
      expect(deliveries.get(7)).toBe(2);
    }, 15_000);
    await consumer.stop();

    expect(peak).toBeLessThanOrEqual(13);
    expect(peak).toBeGreaterThan(1);
    await vi.waitFor(async () => expect(await broker.depth()).toBe(0), 5000);
  }, 40_000);

  it('停止消費會等處理中的 Job 完成並確認', async () => {
    let finished = 0;
    const consumer = await broker.consume({
      concurrency: 5,
      consumerName: 'c2',
      handler: async () => {
        await new Promise((r) => setTimeout(r, 300));
        finished += 1;
      },
    });
    await broker.publish(jobs(4));
    await new Promise((r) => setTimeout(r, 200));
    await consumer.stop();
    const remaining = await broker.depth();
    expect(finished + remaining).toBe(4);
  }, 40_000);
});
