import { Redis } from 'ioredis';
import { env } from './env.ts';

export function createRedis(name: string): Redis {
  const redis = new Redis(env.redisUrl);
  redis.on('error', (error) => console.error(`[redis ${name}]`, error.message));
  return redis;
}
