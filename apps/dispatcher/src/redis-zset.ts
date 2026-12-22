import type { ProcessConfig } from '@poc/contracts';
import type { Broker, Pool } from '@poc/core';
import { chunk, createRedis } from '@poc/core';
import type { ChangedSchedule, DueSchedule } from './schedules.ts';
import { publishDue } from './publish.ts';
import { advance, computeAdvance, listChanged } from './schedules.ts';
import type { DispatchStrategy } from './types.ts';

/** 認領後這麼久沒有完成，視為節點當機，其他節點可以重新認領 */
const CLAIM_LEASE_MS = 5000;
const SYNC_INTERVAL_MS = 1000;
const SYNC_OVERLAP_MS = 5000;

// KEYS: due, claimed, data, version
const CLAIM = `
local now, limit = ARGV[1], tonumber(ARGV[2])
for _, member in ipairs(redis.call('ZRANGE', KEYS[2], '-inf', now, 'BYSCORE', 'LIMIT', 0, limit)) do
  local id, due = string.match(member, '^(%d+)|(.+)$')
  redis.call('ZREM', KEYS[2], member)
  redis.call('ZADD', KEYS[1], 'NX', due, id)
end
local due = redis.call('ZRANGE', KEYS[1], '-inf', now, 'BYSCORE', 'LIMIT', 0, limit, 'WITHSCORES')
local out = {}
for i = 1, #due, 2 do
  local id, score = due[i], due[i + 1]
  redis.call('ZREM', KEYS[1], id)
  redis.call('ZADD', KEYS[2], ARGV[3], id .. '|' .. score)
  out[#out + 1] = score
  out[#out + 1] = redis.call('HGET', KEYS[3], id)
end
return out`;

// ARGV: (id, due, version, next | '') 重複
const COMPLETE = `
for i = 1, #ARGV, 4 do
  local id, due, version, next = ARGV[i], ARGV[i + 1], ARGV[i + 2], ARGV[i + 3]
  redis.call('ZREM', KEYS[2], id .. '|' .. due)
  if next ~= '' and redis.call('HGET', KEYS[4], id) == version then
    redis.call('ZADD', KEYS[1], next, id)
  end
end`;

// ARGV: (id, version, due | '', json) 重複；只接受比目前新的版本
const SYNC = `
for i = 1, #ARGV, 4 do
  local id, version, due, data = ARGV[i], tonumber(ARGV[i + 1]), ARGV[i + 2], ARGV[i + 3]
  local current = tonumber(redis.call('HGET', KEYS[4], id) or '-1')
  if version > current then
    redis.call('HSET', KEYS[4], id, version)
    redis.call('HSET', KEYS[3], id, data)
    if due == '' then redis.call('ZREM', KEYS[1], id) else redis.call('ZADD', KEYS[1], due, id) end
  end
end`;

export function createRedisZset(config: ProcessConfig, pool: Pool, broker: Broker): DispatchStrategy {
  const { scope, runId, pipeline } = config;
  const { batchSize, tickMs, misfireSec } = pipeline.dispatcher;
  const redis = createRedis('dispatcher');
  const keys = ['due', 'claimed', 'data', 'version'].map((k) => `poc:sched:${runId}:${k}`);
  let lastSync = 0;

  const sync = async (since: number) => {
    const startedAt = Date.now();
    const changed = await listChanged(pool, scope, since);
    for (const part of chunk(changed, 500)) await redis.eval(SYNC, keys.length, ...keys, ...part.flatMap(toSyncArgs));
    lastSync = startedAt;
  };

  return {
    init: () => sync(0),
    isActive: () => true,
    async tick() {
      if (Date.now() - lastSync >= SYNC_INTERVAL_MS) await sync(lastSync - SYNC_OVERLAP_MS);
      const now = Date.now();
      const reply = (await redis.eval(
        CLAIM, keys.length, ...keys, now, batchSize, now + CLAIM_LEASE_MS,
      )) as string[];
      if (reply.length === 0) return { dispatched: 0, waitMs: tickMs };

      const due: DueSchedule[] = [];
      for (let i = 0; i < reply.length; i += 2) {
        due.push({ ...(JSON.parse(reply[i + 1]!) as Omit<DueSchedule, 'dueAt'>), dueAt: Number(reply[i]) });
      }
      const dispatched = await publishDue(broker, pool, scope, due, misfireSec);
      const advances = computeAdvance(due, Date.now());
      // 先寫 Postgres 再放行 Redis：順序反過來的話，中途當機會讓兩邊時間永遠對不上
      await advance(pool, advances);
      await redis.eval(
        COMPLETE, keys.length, ...keys, ...advances.flatMap((a) => [a.id, a.dueAt, a.version, a.next ?? '']),
      );
      return { dispatched, waitMs: due.length === batchSize ? 0 : tickMs };
    },
    async close() {
      await redis.quit();
    },
  };
}

function toSyncArgs({ dueAt, ...data }: ChangedSchedule): (string | number)[] {
  return [data.id, data.version, dueAt ?? '', JSON.stringify(data)];
}
