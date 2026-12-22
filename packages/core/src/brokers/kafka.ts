import type { JobMessage } from '@poc/contracts';
import {
  Admin,
  ConfigResourceTypes,
  Consumer as KafkaConsumer,
  IncrementalAlterConfigOperationTypes,
  ListOffsetTimestamps,
  MessagesStreamFallbackModes,
  MessagesStreamModes,
  ProduceAcks,
  Producer,
  stringDeserializers,
  stringSerializers,
} from '@platformatic/kafka';
import { Slots, sleep } from '../async.ts';
import { env } from '../env.ts';
import { OffsetTracker } from './offset-tracker.ts';
import type { Broker, BrokerOptions, Consumer } from './types.ts';

const COMMIT_INTERVAL_MS = 100;

export function createKafkaBroker({ queueName: topic, redeliverySec, partitions }: BrokerOptions): Broker {
  const group = `${topic}-workers`;
  const base = { clientId: 'schedule-poc', bootstrapBrokers: env.kafkaBrokers };
  const admin = new Admin(base);
  const producer = new Producer({ ...base, serializers: stringSerializers, acks: ProduceAcks.ALL });
  let cursor = Math.floor(Math.random() * partitions);

  const publish = async (messages: readonly JobMessage[]) => {
    await producer.send({
      // 輪流放入各分區，讓負載平均；這些 Job 彼此沒有順序要求
      messages: messages.map((m) => ({ topic, partition: cursor++ % partitions, value: JSON.stringify(m) })),
    });
  };

  return {
    depthIncludesInFlight: true,
    async setup() {
      await admin.createTopics({ topics: [topic], partitions, replicas: 1 }).catch((error: unknown) => {
        if (!JSON.stringify(error, errorKeys).includes('TOPIC_ALREADY_EXISTS')) throw error;
      });
      await admin.incrementalAlterConfigs({
        resources: [
          {
            resourceType: ConfigResourceTypes.GROUP,
            resourceName: group,
            configs: [
              {
                name: 'consumer.session.timeout.ms',
                configOperation: IncrementalAlterConfigOperationTypes.SET,
                value: String(redeliverySec * 1000),
              },
            ],
          },
        ],
      });
    },
    publish,
    async consume({ concurrency, handler }): Promise<Consumer> {
      const consumer = new KafkaConsumer({
        ...base,
        groupId: group,
        deserializers: stringDeserializers,
        // KIP-848：由 broker 逐步搬移分區，擴縮容時沒有搬動的分區不中斷
        groupProtocol: 'consumer',
      });
      const tracker = new OffsetTracker();
      const slots = new Slots(concurrency);
      /** 每次都讀 client 的現況：快取一旦過期，屬於自己的訊息會被誤丟而永遠不處理 */
      const ownedPartitions = () => consumer.assignments?.find((a) => a.topic === topic)?.partitions ?? [];

      const stream = await consumer.consume({
        topics: [topic],
        mode: MessagesStreamModes.COMMITTED,
        fallbackMode: MessagesStreamFallbackModes.EARLIEST,
        autocommit: false,
        maxWaitTime: 500,
      });
      let running = true;

      const commit = async () => {
        tracker.retain(new Set(ownedPartitions()));
        const offsets = tracker.committable();
        if (offsets.length === 0) return;
        await consumer.commit({ offsets: offsets.map((o) => ({ topic, ...o, leaderEpoch: -1 })) });
        tracker.markCommitted(offsets);
      };
      // 交出分區前先提交做完的部分，新的 owner 才不會重做
      consumer.on('consumer:group:rebalance', () => void commit().catch(() => {}));
      const committer = (async () => {
        while (running) {
          await sleep(COMMIT_INTERVAL_MS);
          // rebalance 期間提交會失敗；之後的提交會涵蓋這次的位置，最壞情況是重複執行
          await commit().catch((error: Error) => console.warn('[kafka] commit 失敗，下一輪重試：', error.message));
        }
      })();

      const loop = (async () => {
        for await (const message of stream) {
          if (!running) break;
          const { partition, offset, value } = message;
          await slots.waitFree();
          // 分區被收回後，緩衝裡剩下的訊息會由新的 owner 重讀，在這裡處理只會造成重複
          if (!ownedPartitions().includes(partition)) continue;
          if (!tracker.start(partition, offset)) continue;
          slots.run(async () => {
            const job = JSON.parse(value) as JobMessage;
            try {
              await handler(job);
            } catch {
              // Kafka 沒有單筆 nack，重新寫入尾端後再放行這個 offset
              await publish([job]);
            }
            tracker.done(partition, offset);
          });
        }
      })().catch((error: unknown) => {
        if (running) throw error;
      });

      return {
        async stop() {
          running = false;
          await slots.drain();
          await committer;
          await commit().catch((error: Error) => console.error('[kafka] 最後一次 commit 失敗', error.message));
          await stream.close();
          await loop;
          await consumer.close(true);
        },
      };
    },
    async depth() {
      const [latest, committed] = await Promise.all([
        admin.listOffsets({
          topics: [
            {
              name: topic,
              partitions: Array.from({ length: partitions }, (_, partitionIndex) => ({
                partitionIndex,
                timestamp: ListOffsetTimestamps.LATEST,
              })),
            },
          ],
        }),
        // group 還沒有任何成員時查詢會失敗，視為尚未消費
        admin.listConsumerGroupOffsets({ groups: [group] }).catch(() => []),
      ]);
      const done = new Map<number, bigint>();
      for (const p of committed[0]?.topics.find((t) => t.name === topic)?.partitions ?? []) {
        if (p.committedOffset >= 0n) done.set(p.partitionIndex, p.committedOffset);
      }
      let total = 0n;
      for (const p of latest[0]?.partitions ?? []) total += p.offset - (done.get(p.partitionIndex) ?? 0n);
      return Number(total);
    },
    async teardown() {
      await admin.deleteTopics({ topics: [topic] });
      await admin.deleteGroups({ groups: [group] }).catch(() => {});
    },
    async close() {
      await producer.close();
      await admin.close();
    },
  };
}

/** Error 的欄位預設不可列舉，展開成可搜尋的字串 */
function errorKeys(_key: string, value: unknown): unknown {
  if (!(value instanceof Error)) return typeof value === 'bigint' ? String(value) : value;
  return Object.fromEntries(Object.getOwnPropertyNames(value).filter((k) => k !== 'stack').map((k) => [k, Reflect.get(value, k)]));
}
