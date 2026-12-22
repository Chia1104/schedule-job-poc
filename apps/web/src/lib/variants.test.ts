import { defaultPipeline } from '@poc/contracts';
import { expect, it } from 'vitest';
import { labelVariant } from './variants.ts';

it('只有調整過、而且對該架構有作用的參數才出現在名稱裡', () => {
  const p = defaultPipeline();
  expect(labelVariant(p)).toBe('PG 輪詢 / RabbitMQ / 依佇列深度');
  p.workers.concurrency = 50;
  p.queue.partitions = 48;
  expect(labelVariant(p)).toBe('PG 輪詢 / RabbitMQ / 依佇列深度，並行 50');
  p.queue.kind = 'kafka';
  expect(labelVariant(p)).toBe('PG 輪詢 / Kafka / 依佇列深度，48 分區、並行 50');
});
