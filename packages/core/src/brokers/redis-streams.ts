import type { JobMessage } from '@poc/contracts';
import { Redis } from 'ioredis';
import { MicroBatcher, Slots, sleep } from '../async.ts';
import { env } from '../env.ts';
import type { Broker, BrokerOptions, Consumer } from './types.ts';

const GROUP = 'workers';
type Entry = [id: string, fields: string[] | null];

export function createRedisStreamsBroker({ queueName, redeliverySec }: BrokerOptions): Broker {
  const key = `poc:stream:${queueName}`;
  const redis = new Redis(env.redisUrl);
  redis.on('error', (error) => console.error('[redis]', error.message));

  // 確認後直接 XDEL，stream 長度就等於未完成的訊息數
  const acks = new MicroBatcher<string>(
    async (ids) => {
      await redis.multi().xack(key, GROUP, ...ids).xdel(key, ...ids).exec();
    },
    { maxBatch: 500 },
  );

  return {
    depthIncludesInFlight: true,
    async setup() {
      await redis.xgroup('CREATE', key, GROUP, '0', 'MKSTREAM').catch((error: Error) => {
        if (!error.message.includes('BUSYGROUP')) throw error;
      });
    },
    async publish(messages) {
      const pipeline = redis.pipeline();
      for (const m of messages) pipeline.xadd(key, '*', 'm', JSON.stringify(m));
      const results = await pipeline.exec();
      const failed = results?.find(([error]) => error);
      if (failed) throw failed[0]!;
    },
    async consume({ concurrency, consumerName, handler }): Promise<Consumer> {
      const reader = redis.duplicate();
      reader.on('error', (error) => console.error('[redis reader]', error.message));
      const slots = new Slots(concurrency);
      const reclaimEveryMs = (redeliverySec * 1000) / 4;
      let running = true;
      let nextReclaim = Date.now() + reclaimEveryMs;

      const start = (entries: Entry[]) => {
        for (const [id, fields] of entries) {
          if (!fields) continue;
          slots.run(async () => {
            try {
              await handler(JSON.parse(fields[1]!) as JobMessage);
            } catch {
              // 重新排入尾端並確認舊的，效果等同立即重送
              await redis.multi().xadd(key, '*', 'm', fields[1]!).xack(key, GROUP, id).xdel(key, id).exec();
              return;
            }
            await acks.add(id);
          });
        }
      };

      const loop = (async () => {
        while (running) {
          await slots.waitFree();
          try {
            if (Date.now() >= nextReclaim) {
              nextReclaim = Date.now() + reclaimEveryMs;
              const claimed = await redis.xautoclaim(
                key, GROUP, consumerName, redeliverySec * 1000, '0', 'COUNT', slots.free,
              );
              start(claimed[1] as Entry[]);
              if (slots.free === 0) continue;
            }
            const reply = (await reader.xreadgroup(
              'GROUP', GROUP, consumerName, 'COUNT', slots.free, 'BLOCK', 200, 'STREAMS', key, '>',
            )) as [string, Entry[]][] | null;
            if (reply) start(reply[0]![1]);
          } catch (error) {
            if (!running) break;
            console.error('[redis-streams] 讀取失敗', error);
            await sleep(200);
          }
        }
      })();
      return {
        async stop() {
          running = false;
          await loop;
          await slots.drain();
          reader.disconnect();
        },
      };
    },
    depth: () => redis.xlen(key),
    async teardown() {
      await redis.del(key);
    },
    async close() {
      await redis.quit();
    },
  };
}
