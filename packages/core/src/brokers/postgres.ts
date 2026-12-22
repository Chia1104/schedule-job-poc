import type { JobMessage } from '@poc/contracts';
import { MicroBatcher, Slots, sleep } from '../async.ts';
import { createPool } from '../db.ts';
import type { Broker, BrokerOptions, Consumer, Handler } from './types.ts';

export function createPostgresBroker({ queueName, redeliverySec }: BrokerOptions): Broker {
  const pool = createPool(4, 'poc-queue');
  const acks = new MicroBatcher<number>(
    async (ids) => void (await pool.query('DELETE FROM queue_messages WHERE id = ANY($1::bigint[])', [ids])),
    { maxBatch: 500 },
  );

  const claim = async (limit: number) => {
    const now = Date.now();
    const { rows } = await pool.query<{ id: number; body: JobMessage }>(
      `UPDATE queue_messages q SET visible_at = to_timestamp($3 / 1000.0)
       FROM (
         SELECT id FROM queue_messages
         WHERE queue = $1 AND visible_at <= to_timestamp($2 / 1000.0)
         ORDER BY visible_at LIMIT $4 FOR UPDATE SKIP LOCKED
       ) c WHERE q.id = c.id RETURNING q.id, q.body`,
      [queueName, now, now + redeliverySec * 1000, limit],
    );
    return rows;
  };

  return {
    depthIncludesInFlight: true,
    async setup() {},
    async publish(messages) {
      await pool.query(
        `INSERT INTO queue_messages (queue, body, visible_at)
         SELECT $1, body, to_timestamp($2 / 1000.0) FROM unnest($3::jsonb[]) AS body`,
        [queueName, Date.now(), messages.map((m) => JSON.stringify(m))],
      );
    },
    async consume({ concurrency, handler }): Promise<Consumer> {
      const slots = new Slots(concurrency);
      let running = true;
      const loop = (async () => {
        let idle = 0;
        while (running) {
          await slots.waitFree();
          const rows = await claim(slots.free).catch((error: unknown) => {
            console.error('[postgres] 認領訊息失敗', error);
            return [];
          });
          for (const row of rows) slots.run(() => handle(handler, row));
          idle = rows.length > 0 ? 0 : Math.min(idle + 1, 5);
          if (idle > 0) await sleep(20 * idle);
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
      const { rows } = await pool.query<{ n: number }>('SELECT count(*) AS n FROM queue_messages WHERE queue = $1', [
        queueName,
      ]);
      return rows[0]!.n;
    },
    async teardown() {
      await pool.query('DELETE FROM queue_messages WHERE queue = $1', [queueName]);
    },
    close: () => pool.end(),
  };

  async function handle(handler: Handler, row: { id: number; body: JobMessage }) {
    try {
      await handler(row.body);
    } catch {
      await pool.query('UPDATE queue_messages SET visible_at = to_timestamp($2 / 1000.0) WHERE id = $1', [
        row.id,
        Date.now(),
      ]);
      return;
    }
    await acks.add(row.id);
  }
}
