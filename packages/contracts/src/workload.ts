import { z } from 'zod';

export const TASK_KINDS = ['http', 'io', 'cpu', 'mixed'] as const;
export const ARRIVAL_PATTERNS = ['burst', 'steady', 'steady-burst'] as const;
export const CHAOS_KINDS = ['none', 'kill-worker', 'kill-dispatcher'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export type ArrivalPattern = (typeof ARRIVAL_PATTERNS)[number];
export type ChaosKind = (typeof CHAOS_KINDS)[number];

export const taskSchema = z.object({
  kind: z.enum(TASK_KINDS).default('io'),
  durationMs: z.number().int().min(0).max(60_000).default(50),
  /** 0.2 代表執行時間在 ±20% 之間浮動 */
  jitter: z.number().min(0).max(1).default(0.2),
  failureRate: z.number().min(0).max(1).default(0),
  maxAttempts: z.number().int().min(1).max(10).default(3),
  /** 失敗後隔多久再試；0 代表立刻重新排入佇列 */
  retryDelaySec: z.number().int().min(0).max(3600).default(0),
  /** http：等待回應的上限，超過視為失敗 */
  timeoutMs: z.number().int().min(100).max(300_000).default(60_000),
});
export type Task = z.infer<typeof taskSchema>;

export const MAX_TOTAL_JOBS = 200_000;

export const workloadSchema = z
  .object({
    pattern: z.enum(ARRIVAL_PATTERNS).default('burst'),
    /** 排程筆數 */
    schedules: z.number().int().min(1).max(100_000).default(5000),
    /** 每筆排程觸發時展開的 Job 數 */
    fanout: z.number().int().min(1).max(10_000).default(1),
    /** steady / steady-burst 的流量持續時間 */
    durationSec: z.number().int().min(1).max(300).default(15),
    /** steady-burst：集中在中間點同時觸發的比例 */
    burstRatio: z.number().min(0).max(1).default(0.6),
    task: taskSchema.prefault({}),
    chaos: z.enum(CHAOS_KINDS).default('none'),
    /** 第一個 Job 到期後多久注入故障 */
    chaosAtMs: z.number().int().min(0).max(300_000).default(3000),
    timeoutSec: z.number().int().min(5).max(900).default(120),
  })
  .refine((w) => w.schedules * w.fanout <= MAX_TOTAL_JOBS, {
    message: `總 Job 數上限為 ${MAX_TOTAL_JOBS.toLocaleString('en-US')}`,
    path: ['schedules'],
  });
export type Workload = z.infer<typeof workloadSchema>;

export interface ScenarioPreset {
  id: string;
  name: string;
  question: string;
  workload: Workload;
}

const preset = (id: string, name: string, question: string, input: z.input<typeof workloadSchema>): ScenarioPreset => ({
  id,
  name,
  question,
  workload: workloadSchema.parse(input),
});

export const SCENARIOS: ScenarioPreset[] = [
  preset('top-of-hour', '整點突發', '大量 Job 在同一秒到期，佇列能不能吸收、多久清空？', {
    pattern: 'burst',
    schedules: 5000,
    task: { kind: 'io', durationMs: 50 },
  }),
  preset('steady', '平穩流量', '沒有尖峰時，各架構的準點程度和基礎用量是多少？', {
    pattern: 'steady',
    schedules: 3000,
    durationSec: 15,
    task: { kind: 'io', durationMs: 30 },
  }),
  preset('steady-burst', '日常流量加尖峰', '尖峰會不會拖慢原本準時的 Job？', {
    pattern: 'steady-burst',
    schedules: 6000,
    durationSec: 15,
    burstRatio: 0.6,
    task: { kind: 'io', durationMs: 50 },
  }),
  preset('slow-io', '慢速 I/O', 'Job 都在等外部 API、CPU 很閒，依 CPU 擴展會發生什麼事？', {
    pattern: 'burst',
    schedules: 2000,
    task: { kind: 'io', durationMs: 400 },
  }),
  preset('cpu-heavy', 'CPU 密集', '運算型任務下，兩種擴展依據差多少？', {
    pattern: 'burst',
    schedules: 3000,
    task: { kind: 'cpu', durationMs: 10 },
  }),
  preset('fanout', '少量排程大量展開', '10 筆排程各展開 500 個 Job，和 5,000 筆獨立排程有何不同？', {
    pattern: 'burst',
    schedules: 10,
    fanout: 500,
    task: { kind: 'io', durationMs: 50 },
  }),
  preset('kill-worker', 'Worker 當機', '執行中的 Worker 突然消失，Job 會不會遺失或重複？', {
    pattern: 'steady',
    schedules: 3000,
    durationSec: 12,
    task: { kind: 'io', durationMs: 200 },
    chaos: 'kill-worker',
    chaosAtMs: 4000,
  }),
  preset('kill-dispatcher', '派發節點當機', '派發節點在流量中被強制終止，多久接手？', {
    pattern: 'steady',
    schedules: 3000,
    durationSec: 12,
    task: { kind: 'io', durationMs: 30 },
    chaos: 'kill-dispatcher',
    chaosAtMs: 4000,
  }),
];
