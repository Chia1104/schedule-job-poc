import pg from 'pg';
import { env } from './env.ts';

// bigint 主鍵在這個 PoC 裡遠小於 2^53，直接用 number 比較省事。
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;
export type Queryable = Pick<pg.Pool, 'query'>;

export function createPool(max: number, applicationName: string): Pool {
  const pool = new pg.Pool({ connectionString: env.databaseUrl, max, application_name: applicationName });
  pool.on('error', (error) => console.error(`[${applicationName}] 閒置的 PG 連線中斷`, error.message));
  return pool;
}

/** 時間一律由應用端以 epoch ms 傳入，避免容器與主機時鐘不同步。 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schedules (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope        text        NOT NULL,
  name         text        NOT NULL,
  kind         text        NOT NULL CHECK (kind IN ('cron', 'interval', 'once')),
  expr         text        NOT NULL,
  timezone     text        NOT NULL,
  fanout       int         NOT NULL,
  task         jsonb       NOT NULL,
  enabled      boolean     NOT NULL,
  version      int         NOT NULL DEFAULT 1,
  next_run_at  timestamptz,
  last_run_at  timestamptz,
  updated_at   timestamptz NOT NULL,
  deleted_at   timestamptz
);
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS overlap text NOT NULL DEFAULT 'allow';
CREATE INDEX IF NOT EXISTS schedules_due ON schedules (scope, next_run_at) WHERE enabled AND next_run_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS schedules_changed ON schedules (scope, updated_at);

CREATE TABLE IF NOT EXISTS executions (
  scope         text        NOT NULL,
  schedule_id   bigint      NOT NULL,
  scheduled_for timestamptz NOT NULL,
  seq           int         NOT NULL,
  status        text        NOT NULL,
  attempts      int         NOT NULL,
  deliveries    int         NOT NULL DEFAULT 1,
  dispatched_at timestamptz NOT NULL,
  started_at    timestamptz NOT NULL,
  finished_at   timestamptz NOT NULL,
  worker_id     text        NOT NULL,
  PRIMARY KEY (scope, schedule_id, scheduled_for, seq)
);
CREATE INDEX IF NOT EXISTS executions_recent ON executions (scope, finished_at);

-- 需要追蹤的 Job：設定了排隊或跳過、等待重試，或手動執行。完成後刪除。
-- 狀態都在這裡，佇列只負責傳遞，所以任何一種佇列都能用同一套規則。
CREATE TABLE IF NOT EXISTS open_jobs (
  scope         text        NOT NULL,
  schedule_id   bigint      NOT NULL,
  scheduled_for timestamptz NOT NULL,
  seq           int         NOT NULL,
  state         text        NOT NULL CHECK (state IN ('active', 'waiting', 'retry')),
  attempt       int         NOT NULL,
  run_at        timestamptz,
  task          jsonb       NOT NULL,
  PRIMARY KEY (scope, schedule_id, scheduled_for, seq)
);
CREATE INDEX IF NOT EXISTS open_jobs_pending ON open_jobs (scope, state, run_at) WHERE state <> 'active';

CREATE TABLE IF NOT EXISTS queue_messages (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  queue      text        NOT NULL,
  body       jsonb       NOT NULL,
  visible_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS queue_messages_visible ON queue_messages (queue, visible_at);

CREATE TABLE IF NOT EXISTS experiments (
  id         uuid PRIMARY KEY,
  name       text        NOT NULL,
  workload   jsonb       NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id            uuid PRIMARY KEY,
  experiment_id uuid REFERENCES experiments (id) ON DELETE CASCADE,
  position      int         NOT NULL,
  kind          text        NOT NULL,
  label         text        NOT NULL,
  workload      jsonb,
  pipeline      jsonb       NOT NULL,
  status        text        NOT NULL,
  error         text,
  summary       jsonb,
  timeline      jsonb       NOT NULL DEFAULT '[]',
  events        jsonb       NOT NULL DEFAULT '[]',
  created_at    timestamptz NOT NULL,
  started_at    timestamptz,
  finished_at   timestamptz
);
CREATE INDEX IF NOT EXISTS runs_experiment ON runs (experiment_id, position);
`;

export async function migrate(db: Queryable): Promise<void> {
  await db.query(SCHEMA_SQL);
}
