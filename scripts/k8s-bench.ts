/**
 * 在 Kubernetes 上驗證擴縮容與 Pod 中斷。派發節點和 Worker 是真的 Pod，由 KEDA 擴縮；
 * 資料庫與佇列留在叢集外（docker compose），對應 Azure 上的託管服務。
 *
 *   node scripts/k8s-bench.ts scale    整點突發：不同擴容設定要多久清空
 *   node scripts/k8s-bench.ts disrupt  流量中縮容、滾動更新、SIGKILL、Job 超過寬限期
 *
 * 同一批的各組會同時執行。Job 都是 I/O 等待，CPU 不會互相影響。
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PipelineConfig, QueueKind } from '../packages/contracts/src/index.ts';
import { QUEUE_LABEL, defaultPipeline, taskSchema } from '../packages/contracts/src/index.ts';
import { createBroker, createPool, migrate } from '../packages/core/src/index.ts';

const CONTEXT = process.env.KUBE_CONTEXT ?? 'orbstack';
const IMAGE = process.env.IMAGE ?? 'schedule-poc:local';
const HOST = process.env.INFRA_HOST ?? 'host.docker.internal';
const NS = 'schedule-poc';
const MAX_WORKERS = 10;
const TARGET_DEPTH = 200;

const POD_ENV = {
  DATABASE_URL: `postgres://poc:poc@${HOST}:25432/poc?sslmode=disable`,
  RABBITMQ_URL: `amqp://poc:poc@${HOST}:25673`,
  RABBITMQ_HTTP_URL: `http://poc:poc@${HOST}:25674/`,
};

interface Variant {
  label: string;
  queue: QueueKind;
  workers: number;
  jobs: number;
  jobMs: number;
  spreadMs: number;
  scaling?: { min: number; prewarm?: boolean; fastScaleUp?: boolean };
  graceSec?: number;
  disrupt?: { atMs: number; run: (name: string) => Promise<unknown> };
}

function kubectl(args: string[], input?: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'kubectl',
      ['--context', CONTEXT, '-n', NS, ...args],
      { maxBuffer: 64e6 },
      (error, stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve(stdout)),
    );
    child.stdin!.end(input === undefined ? undefined : JSON.stringify(input));
  });
}

const burst = { workers: 1, jobs: 2000, jobMs: 400, spreadMs: 0 };
const steady = { workers: 6, jobs: 3000, jobMs: 400, spreadMs: 30_000 };
const SCALE: Variant[] = [
  { ...burst, label: 'RabbitMQ，KEDA 預設', queue: 'rabbitmq', scaling: { min: 1 } },
  { ...burst, label: 'RabbitMQ，從 0 開始', queue: 'rabbitmq', workers: 0, scaling: { min: 0 } },
  { ...burst, label: 'RabbitMQ，放寬擴容速度', queue: 'rabbitmq', scaling: { min: 1, fastScaleUp: true } },
  { ...burst, label: 'RabbitMQ，整點前預先擴容', queue: 'rabbitmq', scaling: { min: 1, prewarm: true } },
  { ...burst, label: 'pg-boss，KEDA 預設', queue: 'pg-boss', scaling: { min: 1 } },
  { ...burst, label: 'pg-boss，整點前預先擴容', queue: 'pg-boss', scaling: { min: 1, prewarm: true } },
];
const scaleIn = (name: string) => kubectl(['scale', `deploy/${name}-worker`, '--replicas=1']);
const rollout = (name: string) => kubectl(['rollout', 'restart', `deploy/${name}-worker`]);
const DISRUPT: Variant[] = (['rabbitmq', 'pg-boss'] as const).flatMap((queue): Variant[] => {
  const q = QUEUE_LABEL[queue];
  const long = { queue, workers: 2, jobs: 40, jobMs: 25_000, spreadMs: 0 };
  return [
    { ...steady, label: `${q}，縮容 6→1`, queue, disrupt: { atMs: 10_000, run: scaleIn } },
    { ...steady, label: `${q}，滾動更新`, queue, disrupt: { atMs: 10_000, run: rollout } },
    { ...steady, label: `${q}，SIGKILL 一個 Pod`, queue, disrupt: { atMs: 10_000, run: killOne } },
    { ...long, label: `${q}，Job 比寬限期長`, graceSec: 5, disrupt: { atMs: 8000, run: rollout } },
    { ...long, label: `${q}，Job 比寬限期短`, graceSec: 60, disrupt: { atMs: 8000, run: rollout } },
  ];
});

/** 直接在節點上殺掉容器，等同 OOMKilled 或節點當機，沒有機會收尾 */
async function killOne(name: string): Promise<void> {
  const pods = JSON.parse(await kubectl(['get', 'pods', '-l', `app=${name}-worker`, '-o', 'json'])) as PodList;
  const id = pods.items[0]!.status.containerStatuses![0]!.containerID.split('://')[1]!;
  await new Promise<void>((resolve, reject) => execFile('docker', ['kill', id], (e) => (e ? reject(e) : resolve())));
}

interface PodList {
  items: {
    metadata: { name: string; creationTimestamp: string; labels: Record<string, string> };
    status: { containerStatuses?: { ready: boolean; containerID: string }[] };
  }[];
}

function manifests(name: string, v: Variant, pipeline: PipelineConfig) {
  const config = JSON.stringify({ runId: name, scope: name, name, queueName: name, pipeline });
  const labels = (role: string) => ({ app: `${name}-${role}`, run: name });
  const deployment = (role: 'worker' | 'dispatcher', replicas: number, grace: number) => ({
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name: `${name}-${role}`, namespace: NS, labels: labels(role) },
    spec: {
      replicas,
      selector: { matchLabels: { app: `${name}-${role}` } },
      template: {
        metadata: { labels: labels(role) },
        spec: {
          terminationGracePeriodSeconds: grace,
          containers: [
            {
              name: role,
              image: IMAGE,
              imagePullPolicy: 'IfNotPresent',
              args: [`apps/${role}/src/main.ts`],
              env: [
                { name: 'POC_CONFIG', value: config },
                { name: 'POD_NAME', valueFrom: { fieldRef: { fieldPath: 'metadata.name' } } },
                ...Object.entries(POD_ENV).map(([key, value]) => ({ name: key, value })),
              ],
              resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '384Mi' } },
            },
          ],
        },
      },
    },
  });
  const items: object[] = [deployment('dispatcher', 1, 30), deployment('worker', v.workers, v.graceSec ?? 30)];
  if (v.scaling) items.push(scaledObject(name, v));
  return { apiVersion: 'v1', kind: 'List', items };
}

function scaledObject(name: string, { queue, scaling }: Variant) {
  const { min, prewarm, fastScaleUp } = scaling!;
  const depth =
    queue === 'rabbitmq'
      ? // http 才會把處理中的訊息算進去；amqp 只看得到等待中的
        { type: 'rabbitmq', metadata: { protocol: 'http', hostFromEnv: 'RABBITMQ_HTTP_URL', queueName: name, mode: 'QueueLength', value: `${TARGET_DEPTH}` } }
      : {
          type: 'postgresql',
          metadata: {
            connectionFromEnv: 'DATABASE_URL',
            query: `SELECT count(*) FROM pgboss.job WHERE name = '${name}' AND state < 'completed'`,
            targetQueryValue: `${TARGET_DEPTH}`,
          },
        };
  const cron = (offsetMin: number) => {
    const at = new Date(Date.now() + offsetMin * 60_000);
    return `${at.getUTCMinutes()} ${at.getUTCHours()} * * *`;
  };
  return {
    apiVersion: 'keda.sh/v1alpha1',
    kind: 'ScaledObject',
    metadata: { name, namespace: NS, labels: { run: name } },
    spec: {
      scaleTargetRef: { name: `${name}-worker` },
      minReplicaCount: min,
      maxReplicaCount: MAX_WORKERS,
      ...(fastScaleUp && {
        advanced: {
          horizontalPodAutoscalerConfig: {
            behavior: { scaleUp: { policies: [{ type: 'Pods', value: MAX_WORKERS, periodSeconds: 15 }] } },
          },
        },
      }),
      triggers: [
        depth,
        ...(prewarm
          ? [{ type: 'cron', metadata: { timezone: 'Etc/UTC', start: cron(-2), end: cron(30), desiredReplicas: `${MAX_WORKERS}` } }]
          : []),
      ],
    },
  };
}

const mode = process.argv[2];
const variants = mode === 'scale' ? SCALE : mode === 'disrupt' ? DISRUPT : null;
if (!variants) throw new Error('用法：node scripts/k8s-bench.ts scale | disrupt');
const only = process.argv[3];
const picked = variants.filter((v) => !only || v.label.includes(only));
/** 預先擴容要等 HPA 同步一輪加上 Pod 啟動 */
const LEAD_MS = mode === 'scale' ? 50_000 : 20_000;
const TIMEOUT_MS = 120_000;

const pool = createPool(4, 'poc-k8s-bench');
await migrate(pool);
await kubectl(['apply', '-f', '-'], { apiVersion: 'v1', kind: 'Namespace', metadata: { name: NS } });

const runs = await Promise.all(
  picked.map(async (v, i) => {
    const name = `k8s-${i}-${randomUUID().slice(0, 8)}`;
    const pipeline = defaultPipeline();
    pipeline.queue = { ...pipeline.queue, kind: v.queue, redeliverySec: 10 };
    const broker = await createBroker({ queueName: name, pipeline });
    await broker.setup();
    return { v, name, pipeline, broker };
  }),
);

try {
  const t0 = Date.now() + LEAD_MS;
  await Promise.all(
    runs.map(async ({ v, name, pipeline }) => {
      const task = taskSchema.parse({ kind: 'io', durationMs: v.jobMs });
      await pool.query(
        `INSERT INTO schedules (scope, name, kind, expr, timezone, fanout, task, enabled, next_run_at, updated_at)
         SELECT $1, 'k8s', 'once', to_char(to_timestamp(d / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'UTC', 1, $3, true, to_timestamp(d / 1000.0), now() FROM unnest($2::float8[]) AS d`,
        [name, Array.from({ length: v.jobs }, (_, i) => t0 + (i / v.jobs) * v.spreadMs), JSON.stringify(task)],
      );
      await kubectl(['apply', '-f', '-'], manifests(name, v, pipeline));
    }),
  );
  console.log(`${runs.length} 組已部署，${Math.round((t0 - Date.now()) / 1000)} 秒後到期`);

  const created = new Map<string, number>();
  const ready = new Map<string, number[]>(runs.map((r) => [r.name, []]));
  let finished = false;
  const sampling = (async () => {
    while (!finished) {
      const startedAt = Date.now();
      const pods = JSON.parse(await kubectl(['get', 'pods', '-l', 'run', '-o', 'json'])) as PodList;
      for (const { name } of runs) {
        const mine = pods.items.filter((p) => p.metadata.labels.app === `${name}-worker`);
        for (const p of mine) created.set(p.metadata.name, Date.parse(p.metadata.creationTimestamp));
        if (startedAt >= t0) ready.get(name)!.push(mine.filter((p) => p.status.containerStatuses?.[0]?.ready).length);
      }
      await sleep(Math.max(0, 1000 - (Date.now() - startedAt)));
    }
  })();

  const disruptions = runs.map(async ({ v, name }) => {
    if (!v.disrupt) return;
    await sleep(t0 + v.disrupt.atMs - Date.now());
    await v.disrupt.run(name);
  });

  const table: Record<string, object> = {};
  await Promise.all(
    runs.map(async ({ v, name, broker }) => {
      const deadline = t0 + TIMEOUT_MS;
      let done = 0;
      while (done < v.jobs && Date.now() < deadline) {
        await sleep(500);
        const { rows } = await pool.query<{ n: number }>('SELECT count(*) AS n FROM executions WHERE scope = $1', [name]);
        done = rows[0]!.n;
      }
      const drained = ready.get(name)!.slice();
      // 等逾時重送的訊息出現，才算得到重複
      if (mode === 'disrupt') while ((await broker.depth()) > 0 && Date.now() < deadline) await sleep(500);
      const { rows } = await pool.query<{ drain: number; p50: number; p99: number; max: number; dup: number }>(
        `SELECT (extract(epoch FROM max(finished_at)) * 1000 - $2)::float8 AS drain,
                (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - scheduled_for)))::float8 AS p50,
                (percentile_cont(0.99) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - scheduled_for)))::float8 AS p99,
                (extract(epoch FROM max(finished_at - scheduled_for)))::float8 AS max,
                coalesce(sum(deliveries - 1), 0)::int AS dup
         FROM executions WHERE scope = $1`,
        [name, t0],
      );
      const starts = await pool.query<{ worker_id: string; at: number }>(
        `SELECT worker_id, (extract(epoch FROM min(started_at)) * 1000)::float8 AS at FROM executions WHERE scope = $1 GROUP BY 1`,
        [name],
      );
      // 只看到期後才建立的 Pod：從建立到開始處理第一個 Job
      const boot = starts.rows
        .filter((r) => (created.get(r.worker_id) ?? 0) >= t0)
        .map((r) => (r.at - created.get(r.worker_id)!) / 1000)
        .sort((a, b) => a - b);
      const grew = drained.findIndex((n) => n > v.workers);
      const s = rows[0]!;
      table[v.label] = {
        '清空(s)': +(s.drain / 1000).toFixed(1),
        'p50(s)': +s.p50.toFixed(1),
        'p99(s)': +s.p99.toFixed(1),
        '最慢(s)': +s.max.toFixed(1),
        ...(v.scaling && {
          '首次擴容(s)': grew < 0 ? '-' : grew,
          'Pod啟動(s)': boot.length ? +boot[Math.floor(boot.length / 2)]!.toFixed(1) : '-',
          就緒Pod每5秒: drained.filter((_, i) => i % 5 === 0).join(' '),
        }),
        遺失: v.jobs - done,
        重複: s.dup,
      };
    }),
  );
  await Promise.all(disruptions);
  finished = true;
  await sampling;
  console.table(Object.fromEntries(picked.map((v) => [v.label, table[v.label]])));
} finally {
  await kubectl(['delete', 'scaledobject,deploy', '-l', 'run', '--wait=true']).catch((e: Error) => console.error(e.message));
  await kubectl(['wait', '--for=delete', 'pod', '-l', 'run', '--timeout=70s']).catch(() => {});
  for (const { name, broker } of runs) {
    await broker.teardown();
    await broker.close();
    await pool.query('DELETE FROM schedules WHERE scope = $1', [name]);
    await pool.query('DELETE FROM executions WHERE scope = $1', [name]);
  }
  await pool.end();
}
