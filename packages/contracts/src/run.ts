import { z } from 'zod';
import type { PipelineConfig } from './pipeline.ts';
import { pipelineConfigSchema } from './pipeline.ts';
import type { Workload } from './workload.ts';
import { workloadSchema } from './workload.ts';

export const COMPONENTS = ['dispatcher', 'worker', 'postgres', 'redis', 'rabbitmq', 'kafka', 'sqs'] as const;
export type Component = (typeof COMPONENTS)[number];

export interface Percentiles {
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface ComponentUsage {
  component: Component;
  cpuSeconds: number;
  peakMemMb: number;
  /** 容器收發的網路量；Node 行程沒有這個數字 */
  netMb: number | null;
}

/** 一個取樣點。t 是距離第一個到期時間的毫秒數 */
export interface TimelineSample {
  t: number;
  depth: number;
  inFlight: number;
  workers: number;
  desired: number;
  dispatched: number;
  completed: number;
  /** 各元件用掉的 CPU 核心數 */
  cpu: Partial<Record<Component, number>>;
  memMb: Partial<Record<Component, number>>;
}

/** [到期, 派發, 開始, 完成]，單位為距離第一個到期時間的毫秒數 */
export type TraceLine = [number, number, number, number];

export interface RunSummary {
  /** 即時模式沒有預期數量 */
  expected: number | null;
  completed: number;
  dead: number;
  lost: number | null;
  duplicates: number;
  retries: number;
  /** 第一個到期到最後一個完成 */
  drainMs: number;
  throughput: number;
  dispatchLag: Percentiles;
  queueWait: Percentiles;
  execution: Percentiles;
  endToEnd: Percentiles;
  peakDepth: number;
  peakWorkers: number;
  workerSeconds: number;
  usage: ComponentUsage[];
  cpuMsPerJob: number;
  pgTransactions: number;
  redisCommands: number;
  trace: TraceLine[];
}

export type RunStatus = 'queued' | 'preparing' | 'running' | 'completed' | 'timeout' | 'cancelled' | 'failed';
export const ACTIVE_STATUSES: readonly RunStatus[] = ['queued', 'preparing', 'running'];

export interface RunEvent {
  t: number;
  message: string;
}

export interface Run {
  id: string;
  experimentId: string | null;
  kind: 'benchmark' | 'live';
  label: string;
  workload: Workload | null;
  pipeline: PipelineConfig;
  status: RunStatus;
  error: string | null;
  summary: RunSummary | null;
  timeline: TimelineSample[];
  events: RunEvent[];
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export const experimentInputSchema = z.object({
  name: z.string().trim().min(1, '請填寫實驗名稱').max(80),
  workload: workloadSchema,
  variants: z
    .array(z.object({ label: z.string().trim().min(1, '請填寫架構名稱').max(60), pipeline: pipelineConfigSchema }))
    .min(1, '至少選一個架構')
    .max(16, '一次最多比較 16 個架構'),
});
export type ExperimentInput = z.infer<typeof experimentInputSchema>;

export interface ExperimentListItem {
  id: string;
  name: string;
  workload: Workload;
  createdAt: number;
  runs: { id: string; label: string; status: RunStatus }[];
}

export interface Experiment extends Omit<ExperimentListItem, 'runs'> {
  runs: Run[];
}

export const liveStartSchema = z.object({ pipeline: pipelineConfigSchema });

export interface InfraHealth {
  component: Component;
  ok: boolean;
  detail: string;
}

export interface Machine {
  cpus: number;
  memGb: number;
  dockerCpus: number | null;
}
