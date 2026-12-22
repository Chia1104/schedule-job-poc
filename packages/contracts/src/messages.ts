import type { PipelineConfig } from './pipeline.ts';
import type { Task } from './workload.ts';

export interface JobMessage {
  scope: string;
  scheduleId: number;
  scheduledFor: number;
  seq: number;
  dispatchedAt: number;
  attempt: number;
  task: Task;
  /** 在 open_jobs 有一筆進行中的紀錄，完成後要刪除 */
  tracked: boolean;
}

/** 由 supervisor 透過環境變數交給子行程 */
export interface ProcessConfig {
  runId: string;
  scope: string;
  name: string;
  queueName: string;
  pipeline: PipelineConfig;
}

export interface ProcessStats {
  cpuUs: number;
  rssBytes: number;
  /** dispatcher：累計派發；worker：累計完成 */
  processed: number;
  inFlight: number;
  /** pg-lookahead 的 leader，或任何正在派發的節點 */
  active: boolean;
}

export type ProcessMessage = { type: 'ready' } | ({ type: 'stats' } & ProcessStats) | { type: 'fatal'; error: string };
