import type { JobMessage } from '@poc/contracts';
import { Queue, Worker } from 'bullmq';
import { env } from '../env.ts';
import type { Broker, BrokerOptions, Consumer } from './types.ts';

const PREFIX = 'poc:bull';
/** 業務重試由 Worker 決定；這裡只處理交還與失聯，不能因為次數用完而丟失 */
const MAX_DELIVERIES = 1000;

export function createBullmqBroker({ queueName, redeliverySec }: BrokerOptions): Broker {
  const connection = { url: env.redisUrl };
  const queue = new Queue<JobMessage>(queueName, {
    connection,
    prefix: PREFIX,
    defaultJobOptions: { attempts: MAX_DELIVERIES, removeOnComplete: true },
  });
  queue.on('error', (error) => console.error('[bullmq]', error.message));

  return {
    depthIncludesInFlight: true,
    async setup() {
      await queue.waitUntilReady();
    },
    async publish(messages) {
      await queue.addBulk(messages.map((data) => ({ name: 'job', data })));
    },
    async consume({ concurrency, consumerName, handler }): Promise<Consumer> {
      const worker = new Worker<JobMessage>(queueName, (job) => handler(job.data), {
        connection,
        prefix: PREFIX,
        name: consumerName,
        concurrency,
        // 執行中會自動續約，所以只有真正失聯的 Worker 會逾時
        lockDuration: redeliverySec * 1000,
        stalledInterval: (redeliverySec * 1000) / 4,
        maxStalledCount: MAX_DELIVERIES,
      });
      worker.on('error', (error) => console.error('[bullmq worker]', error.message));
      await worker.waitUntilReady();
      return { stop: () => worker.close() };
    },
    depth: () => queue.getJobCountByTypes('waiting', 'active', 'delayed'),
    teardown: () => queue.obliterate({ force: true }),
    close: () => queue.close(),
  };
}
