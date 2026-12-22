import {
  ChangeMessageVisibilityCommand,
  CreateQueueCommand,
  DeleteMessageBatchCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  ReceiveMessageCommand,
  SQSClient,
  SendMessageBatchCommand,
} from '@aws-sdk/client-sqs';
import type { JobMessage } from '@poc/contracts';
import { MicroBatcher, Slots, chunk, mapLimit, sleep } from '../async.ts';
import { env } from '../env.ts';
import type { Broker, BrokerOptions, Consumer } from './types.ts';

/** SQS 每次 API 呼叫最多 10 筆 */
const SQS_BATCH = 10;

export function createSqsBroker({ queueName, redeliverySec }: BrokerOptions): Broker {
  const client = new SQSClient({
    endpoint: env.sqsEndpoint,
    region: 'elasticmq',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  });
  const QueueUrl = `${env.sqsEndpoint}/000000000000/${queueName}`;

  const acks = new MicroBatcher<string>(
    async (handles) => {
      const result = await client.send(
        new DeleteMessageBatchCommand({
          QueueUrl,
          Entries: handles.map((ReceiptHandle, i) => ({ Id: String(i), ReceiptHandle })),
        }),
      );
      if (result.Failed?.length) throw new Error(`SQS 刪除失敗 ${result.Failed.length} 筆`);
    },
    { maxBatch: SQS_BATCH, parallel: 8 },
  );

  return {
    depthIncludesInFlight: true,
    async setup() {
      await client.send(
        new CreateQueueCommand({ QueueName: queueName, Attributes: { VisibilityTimeout: String(redeliverySec) } }),
      );
    },
    async publish(messages) {
      await mapLimit(chunk(messages, SQS_BATCH), 16, async (batch) => {
        const result = await client.send(
          new SendMessageBatchCommand({
            QueueUrl,
            Entries: batch.map((m, i) => ({ Id: String(i), MessageBody: JSON.stringify(m) })),
          }),
        );
        if (result.Failed?.length) throw new Error(`SQS 寫入失敗 ${result.Failed.length} 筆`);
      });
    },
    async consume({ concurrency, handler }): Promise<Consumer> {
      const slots = new Slots(concurrency);
      let running = true;
      const loop = (async () => {
        while (running) {
          await slots.waitFree();
          try {
            const { Messages = [] } = await client.send(
              new ReceiveMessageCommand({
                QueueUrl,
                MaxNumberOfMessages: Math.min(SQS_BATCH, slots.free),
                WaitTimeSeconds: 1,
              }),
            );
            for (const { Body, ReceiptHandle } of Messages) {
              slots.run(async () => {
                try {
                  await handler(JSON.parse(Body!) as JobMessage);
                } catch {
                  await client.send(
                    new ChangeMessageVisibilityCommand({ QueueUrl, ReceiptHandle, VisibilityTimeout: 0 }),
                  );
                  return;
                }
                await acks.add(ReceiptHandle!);
              });
            }
          } catch (error) {
            console.error('[sqs] 讀取失敗', error);
            await sleep(200);
          }
        }
      })();
      return {
        async stop() {
          running = false;
          await loop;
          await slots.drain();
        },
      };
    },
    async depth() {
      const { Attributes } = await client.send(
        new GetQueueAttributesCommand({
          QueueUrl,
          AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
        }),
      );
      return (
        Number(Attributes?.ApproximateNumberOfMessages ?? 0) +
        Number(Attributes?.ApproximateNumberOfMessagesNotVisible ?? 0)
      );
    },
    async teardown() {
      await client.send(new DeleteQueueCommand({ QueueUrl }));
    },
    async close() {
      client.destroy();
    },
  };
}
