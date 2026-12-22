import { z } from 'zod';

export const DISPATCH_STRATEGIES = ['pg-poll', 'redis-zset', 'pg-lookahead'] as const;
export const QUEUE_KINDS = ['rabbitmq', 'kafka', 'redis-streams', 'bullmq', 'sqs', 'postgres', 'pg-boss'] as const;
export const SCALING_MODES = ['queue-depth', 'cpu', 'fixed'] as const;

export type DispatchStrategyKind = (typeof DISPATCH_STRATEGIES)[number];
export type QueueKind = (typeof QUEUE_KINDS)[number];
export type ScalingMode = (typeof SCALING_MODES)[number];

const count = (min: number, max: number) => z.number().int().min(min).max(max);

export const dispatcherConfigSchema = z.object({
  strategy: z.enum(DISPATCH_STRATEGIES).default('pg-poll'),
  replicas: count(1, 6).default(2),
  /** 沒有到期任務時，兩次掃描之間的間隔 */
  tickMs: count(5, 60_000).default(200),
  /** 每次認領的排程數 */
  batchSize: count(1, 5000).default(500),
  /** 只有 pg-lookahead 使用：提前多久把排程載入記憶體 */
  lookaheadMs: count(500, 60_000).default(5000),
  /** 遲到超過這麼久就略過，不補跑；0 代表一律補跑一次 */
  misfireSec: count(0, 3600).default(0),
});

export const queueConfigSchema = z.object({
  kind: z.enum(QUEUE_KINDS).default('rabbitmq'),
  /** 只有 Kafka 使用：同時也是有效 Worker 數的上限 */
  partitions: count(1, 128).default(24),
  /** Worker 失聯多久後，訊息會交給別人重做。RabbitMQ 靠斷線偵測，不使用此值 */
  redeliverySec: count(6, 600).default(30),
  /** 只有 pg-boss 使用：一次取件的筆數，整批做完才取下一批 */
  fetchSize: count(1, 100).default(10),
});

export const workerConfigSchema = z
  .object({
    scaling: z.enum(SCALING_MODES).default('queue-depth'),
    min: count(1, 24).default(1),
    max: count(1, 24).default(12),
    /** 每個 Worker 同時處理的 Job 數 */
    concurrency: count(1, 500).default(20),
    /** queue-depth：每個 Worker 分攤的目標深度 */
    targetDepth: count(1, 100_000).default(200),
    /** cpu：目標 CPU 使用率（%） */
    targetCpu: count(5, 100).default(60),
    /** 需求下降多久後才縮容 */
    cooldownSec: count(1, 600).default(10),
  })
  .refine((w) => w.min <= w.max, { message: '最少 Worker 數不能大於上限', path: ['min'] });

export const pipelineConfigSchema = z.object({
  dispatcher: dispatcherConfigSchema.prefault({}),
  queue: queueConfigSchema.prefault({}),
  workers: workerConfigSchema.prefault({}),
});
export type PipelineConfig = z.infer<typeof pipelineConfigSchema>;

export const defaultPipeline = (): PipelineConfig => pipelineConfigSchema.parse({});

export const STRATEGY_LABEL = {
  'pg-poll': 'PG 輪詢',
  'redis-zset': 'Redis 時間索引',
  'pg-lookahead': 'PG 預載',
} as const satisfies Record<DispatchStrategyKind, string>;

export const STRATEGY_NOTE = {
  'pg-poll': '每個節點都用 FOR UPDATE SKIP LOCKED 搶到期排程。元件最少，精度受掃描間隔限制。',
  'redis-zset': '到期時間放在 Redis ZSET，由 Lua 原子認領，Postgres 仍是真實來源。',
  'pg-lookahead': '選出一個 leader，提前把排程載入記憶體並準點發射，其餘節點待命。',
} as const satisfies Record<DispatchStrategyKind, string>;

export const QUEUE_LABEL = {
  rabbitmq: 'RabbitMQ',
  kafka: 'Kafka',
  'redis-streams': 'Redis Streams',
  bullmq: 'BullMQ',
  sqs: 'SQS (ElasticMQ)',
  postgres: 'Postgres 佇列',
  'pg-boss': 'pg-boss',
} as const satisfies Record<QueueKind, string>;

export const QUEUE_NOTE = {
  rabbitmq: '推送模式加 publisher confirm，Worker 斷線時立即重送。',
  kafka: '分區日誌，有效 Worker 數不超過分區數，擴縮容會觸發 rebalance。',
  'redis-streams': 'Consumer group，未確認的訊息逾時後由其他 Worker 認領。',
  bullmq: 'Redis 上的 Job 函式庫，內建重試、延遲與優先序，執行中自動續約。',
  sqs: '本機用 ElasticMQ 模擬，每批最多 10 筆。延遲數字不代表 AWS。',
  postgres: '自己寫的一張表加 SKIP LOCKED，作為不加新元件的對照組。',
  'pg-boss': 'Postgres 上的 Job 函式庫，用 NOTIFY 喚醒並保留完成紀錄。失聯判定最短 10 秒。',
} as const satisfies Record<QueueKind, string>;

export const SCALING_LABEL = {
  'queue-depth': '依佇列深度',
  cpu: '依 CPU',
  fixed: '固定數量',
} as const satisfies Record<ScalingMode, string>;

export function describePipeline(p: PipelineConfig): string {
  const { workers: w } = p;
  const pool = w.scaling === 'fixed' ? `固定 ${w.min} 個` : `${SCALING_LABEL[w.scaling]} ${w.min}–${w.max}`;
  return `${STRATEGY_LABEL[p.dispatcher.strategy]} / ${QUEUE_LABEL[p.queue.kind]} / ${pool}`;
}
