import { execFile } from 'node:child_process';
import http from 'node:http';
import { promisify } from 'node:util';
import type { Component, PipelineConfig } from '@poc/contracts';
import type { Pool } from '@poc/core';
import { createRedis, env } from '@poc/core';

export interface ContainerSnapshot {
  /** 容器回報的取樣時間 */
  at: number;
  cpuSeconds: number;
  memMb: number;
  netMb: number;
}
export type InfraSnapshot = Partial<Record<Component, ContainerSnapshot>>;

interface DockerStats {
  read: string;
  cpu_stats: { cpu_usage: { total_usage: number } };
  memory_stats: { usage?: number; stats?: { inactive_file?: number } };
  networks?: Record<string, { rx_bytes: number; tx_bytes: number }>;
}

/** 這組架構實際用到的容器 */
export function infraComponents({ dispatcher, queue }: PipelineConfig): Component[] {
  const used = new Set<Component>(['postgres']);
  if (dispatcher.strategy === 'redis-zset' || queue.kind === 'redis-streams' || queue.kind === 'bullmq') used.add('redis');
  if (queue.kind === 'rabbitmq' || queue.kind === 'kafka' || queue.kind === 'sqs') used.add(queue.kind);
  return [...used];
}

/** 透過 Docker API 讀取累計 CPU，比 docker stats 顯示的瞬間百分比準確 */
export class InfraProbe {
  readonly #pool: Pool;
  readonly #redis = createRedis('probe');
  #socket: Promise<string> | null = null;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async snapshot(components: readonly Component[]): Promise<InfraSnapshot> {
    const entries = await Promise.all(
      components.map(async (component) => {
        const name = `${env.composeProject}-${component}-1`;
        const s = await this.#get<DockerStats>(`/containers/${name}/stats?stream=false&one-shot=true`);
        const net = Object.values(s.networks ?? {}).reduce((sum, n) => sum + n.rx_bytes + n.tx_bytes, 0);
        const snapshot: ContainerSnapshot = {
          at: Date.parse(s.read),
          cpuSeconds: s.cpu_stats.cpu_usage.total_usage / 1e9,
          memMb: ((s.memory_stats.usage ?? 0) - (s.memory_stats.stats?.inactive_file ?? 0)) / 1e6,
          netMb: net / 1e6,
        };
        return [component, snapshot] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  /** 各連線最慢要到閒置 10 秒或關閉時才彙整，所以結算前必須先關閉連線 */
  async pgTransactions(): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>(
      'SELECT (xact_commit + xact_rollback) AS n FROM pg_stat_database WHERE datname = current_database()',
    );
    return rows[0]!.n;
  }

  async redisCommands(): Promise<number> {
    const info = await this.#redis.info('stats');
    return Number(/total_commands_processed:(\d+)/.exec(info)?.[1] ?? 0);
  }

  async close(): Promise<void> {
    await this.#redis.quit();
  }

  async #get<T>(path: string): Promise<T> {
    this.#socket ??= findDockerSocket();
    const socketPath = await this.#socket;
    return new Promise((resolve, reject) => {
      const request = http.get({ socketPath, path, timeout: 5000 }, (response) => {
        const parts: Buffer[] = [];
        response.on('data', (part: Buffer) => parts.push(part));
        response.on('end', () => {
          const body = Buffer.concat(parts).toString();
          if (response.statusCode === 200) resolve(JSON.parse(body) as T);
          else reject(new Error(`Docker API ${response.statusCode}: ${body.trim()}`));
        });
      });
      request.on('timeout', () => request.destroy(new Error('Docker API 逾時')));
      request.on('error', reject);
    });
  }
}

async function findDockerSocket(): Promise<string> {
  const fromEnv = process.env.DOCKER_HOST;
  const host =
    fromEnv ??
    (await promisify(execFile)('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])).stdout.trim();
  if (!host.startsWith('unix://')) throw new Error(`只支援 unix socket 的 Docker，目前是 ${host}`);
  return host.slice('unix://'.length);
}
