import type { ProcessConfig, QueueKind } from '@poc/contracts';
import type { Broker, BrokerOptions } from './types.ts';

// 動態載入：每個行程只載入用得到的 client，記憶體與啟動時間才有可比性。
const factories: Record<QueueKind, (options: BrokerOptions) => Promise<Broker>> = {
  rabbitmq: async (o) => (await import('./rabbitmq.ts')).createRabbitmqBroker(o),
  kafka: async (o) => (await import('./kafka.ts')).createKafkaBroker(o),
  'redis-streams': async (o) => (await import('./redis-streams.ts')).createRedisStreamsBroker(o),
  bullmq: async (o) => (await import('./bullmq.ts')).createBullmqBroker(o),
  sqs: async (o) => (await import('./sqs.ts')).createSqsBroker(o),
  postgres: async (o) => (await import('./postgres.ts')).createPostgresBroker(o),
  'pg-boss': async (o) => (await import('./pg-boss.ts')).createPgBossBroker(o),
};

export function createBroker({ queueName, pipeline }: Pick<ProcessConfig, 'queueName' | 'pipeline'>): Promise<Broker> {
  const { kind, redeliverySec, partitions } = pipeline.queue;
  return factories[kind]({ queueName, redeliverySec, partitions });
}

export type { Broker, Consumer, Handler } from './types.ts';
