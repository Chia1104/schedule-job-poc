import { once } from 'node:events';
import type { JobMessage } from '@poc/contracts';
import { connect } from 'amqplib';
import { Slots } from '../async.ts';
import { env } from '../env.ts';
import type { Broker, BrokerOptions, Consumer } from './types.ts';

export async function createRabbitmqBroker({ queueName }: BrokerOptions): Promise<Broker> {
  const connection = await connect(env.rabbitmqUrl);
  connection.on('error', (error: Error) => console.error('[rabbitmq]', error.message));
  const publisher = await connection.createConfirmChannel();
  const control = await connection.createChannel();

  return {
    // checkQueue 只回報等待投遞的數量，未確認的要另外加
    depthIncludesInFlight: false,
    async setup() {
      await control.assertQueue(queueName, { durable: true });
    },
    async publish(messages) {
      for (const m of messages) {
        const ok = publisher.sendToQueue(queueName, Buffer.from(JSON.stringify(m)), { persistent: true });
        if (!ok) await once(publisher, 'drain');
      }
      await publisher.waitForConfirms();
    },
    async consume({ concurrency, handler }): Promise<Consumer> {
      const channel = await connection.createChannel();
      await channel.prefetch(concurrency);
      const slots = new Slots(concurrency);
      const { consumerTag } = await channel.consume(queueName, (delivery) => {
        if (!delivery) return;
        slots.run(async () => {
          try {
            await handler(JSON.parse(delivery.content.toString()) as JobMessage);
          } catch {
            channel.nack(delivery, false, true);
            return;
          }
          channel.ack(delivery);
        });
      });
      return {
        async stop() {
          await channel.cancel(consumerTag);
          await slots.drain();
          await channel.close();
        },
      };
    },
    async depth() {
      return (await control.checkQueue(queueName)).messageCount;
    },
    async teardown() {
      await control.deleteQueue(queueName);
    },
    async close() {
      await connection.close();
    },
  };
}
