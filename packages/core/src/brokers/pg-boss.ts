import type { JobMessage } from '@poc/contracts';
import type { Job, JobResult } from 'pg-boss';
import { PgBoss } from 'pg-boss';
import { env } from '../env.ts';
import type { Broker, BrokerOptions, Consumer, Handler } from './types.ts';

/** pg-boss 允許的最短心跳 */
const MIN_HEARTBEAT_SEC = 10;
const FALLBACK_POLL_SEC = 2;
/** 一次取件的筆數。整批完成才會取下一批，太大會被批次中最慢的 Job 拖住 */
const BATCH_SIZE = 10;

export function createPgBossBroker({ queueName, redeliverySec }: BrokerOptions): Broker {
  const checkSec = Math.max(1, Math.floor(redeliverySec / 4));
  const boss = new PgBoss({
    connectionString: env.databaseUrl,
    application_name: 'poc-pg-boss',
    max: 4,
    useListenNotify: true,
    schedule: false,
    // 失聯檢查預設 60 秒一次；多個行程同時開啟時，pg-boss 會在資料庫協調成一個執行
    superviseIntervalSeconds: checkSec,
    monitorIntervalSeconds: checkSec,
  });
  boss.on('error', (error) => console.error('[pg-boss]', error.message));
  let started: Promise<PgBoss> | null = null;
  const start = () => (started ??= boss.start());

  return {
    depthIncludesInFlight: true,
    async setup() {
      await start();
      await boss.createQueue(queueName, {
        notify: true,
        // 共用表的統計認不得剛建立的佇列名稱，查詢計畫會掃過整個佇列；獨立分割表沒有這個問題
        partition: true,
        heartbeatSeconds: Math.max(MIN_HEARTBEAT_SEC, redeliverySec),
        // 業務重試由 Worker 決定；這裡只處理交還與失聯，不能因為次數用完而丟失
        retryLimit: 1000,
      });
    },
    async publish(messages) {
      await start();
      await boss.insert(queueName, messages.map((data) => ({ data })));
    },
    async consume({ concurrency, handler }): Promise<Consumer> {
      await start();
      const work = (batchSize: number, localConcurrency: number) =>
        boss.work(
          queueName,
          {
            batchSize,
            localConcurrency,
            perJobResults: true,
            burstWhenBatchFull: true,
            pollingIntervalSeconds: FALLBACK_POLL_SEC,
            notifyPollingIntervalSeconds: FALLBACK_POLL_SEC,
          },
          (jobs: Job<JobMessage>[]) => Promise.all(jobs.map((job) => settle(handler, job))),
        );
      const lanes = Math.floor(concurrency / BATCH_SIZE);
      const rest = concurrency % BATCH_SIZE;
      if (lanes > 0) await work(BATCH_SIZE, lanes);
      if (rest > 0) await work(rest, 1);
      return { stop: () => boss.offWork(queueName, { wait: true }) };
    },
    async depth() {
      await start();
      // getQueueStats 有快取，擴縮容需要即時的數字
      const { rows } = await boss
        .getDb()
        .executeSql(`SELECT count(*)::int AS n FROM pgboss.job WHERE name = $1 AND state < 'completed'`, [queueName]);
      return (rows[0] as { n: number }).n;
    },
    async teardown() {
      await start();
      await boss.deleteQueue(queueName);
    },
    async close() {
      if (started) await boss.stop();
    },
  };
}

async function settle(handler: Handler, { id, data }: Job<JobMessage>): Promise<JobResult> {
  const ok = await handler(data).then(
    () => true,
    () => false,
  );
  return { id, status: ok ? 'completed' : 'failed' };
}
