import { z } from 'zod';
import { taskSchema } from './workload.ts';

export const SCHEDULE_KINDS = ['cron', 'interval', 'once'] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const timingSchema = z.object({
  kind: z.enum(SCHEDULE_KINDS),
  /** cron：cron 表達式（5 或 6 欄）；interval：秒數；once：ISO 時間 */
  expr: z.string().trim().min(1, '請填寫觸發時間').max(120),
  timezone: z.string().refine(isTimeZone, '無法辨識的時區').default('Asia/Taipei'),
});
export type Timing = z.infer<typeof timingSchema>;

export const scheduleInputSchema = timingSchema.extend({
  name: z.string().trim().min(1, '請填寫名稱').max(80),
  fanout: z.number().int().min(1).max(10_000).default(1),
  task: taskSchema,
  enabled: z.boolean().default(true),
});
export type ScheduleInput = z.infer<typeof scheduleInputSchema>;

export interface Schedule extends ScheduleInput {
  id: number;
  version: number;
  nextRunAt: number | null;
  lastRunAt: number | null;
}

export interface TimingPreview {
  /** 接下來幾次觸發的 epoch ms */
  runs: number[];
}

export interface Execution {
  scheduleId: number;
  scheduleName: string | null;
  scheduledFor: number;
  seq: number;
  status: 'succeeded' | 'dead';
  attempts: number;
  deliveries: number;
  dispatchedAt: number;
  startedAt: number;
  finishedAt: number;
  workerId: string;
}
