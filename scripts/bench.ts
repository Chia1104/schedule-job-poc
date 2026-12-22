/**
 * 不開瀏覽器跑一輪比較，結果同樣會出現在前端的「實驗」頁。
 *
 *   node scripts/bench.ts --scenario=top-of-hour --queues=rabbitmq,kafka --dispatchers=pg-poll --scaling=queue-depth,cpu
 */
import { parseArgs } from 'node:util';
import type { DispatchStrategyKind, Experiment, QueueKind, ScalingMode } from '../packages/contracts/src/index.ts';
import {
  ACTIVE_STATUSES, DISPATCH_STRATEGIES, QUEUE_KINDS, QUEUE_LABEL, SCALING_LABEL, SCALING_MODES, SCENARIOS,
  STRATEGY_LABEL, defaultPipeline,
} from '../packages/contracts/src/index.ts';

const API = process.env.API_URL ?? 'http://127.0.0.1:4100/api';
const { values } = parseArgs({
  options: {
    scenario: { type: 'string', default: 'top-of-hour' },
    queues: { type: 'string', default: QUEUE_KINDS.join(',') },
    dispatchers: { type: 'string', default: 'pg-poll' },
    scaling: { type: 'string', default: 'queue-depth' },
    schedules: { type: 'string' },
    redelivery: { type: 'string' },
  },
});

function pick<T extends string>(raw: string, allowed: readonly T[]): T[] {
  return raw.split(',').map((v) => {
    if (!allowed.includes(v as T)) throw new Error(`不支援 ${v}，可用的有 ${allowed.join(', ')}`);
    return v as T;
  });
}

const scenario = SCENARIOS.find((s) => s.id === values.scenario);
if (!scenario) throw new Error(`找不到情境 ${values.scenario}，可用的有 ${SCENARIOS.map((s) => s.id).join(', ')}`);
const queues: QueueKind[] = pick(values.queues, QUEUE_KINDS);
const dispatchers: DispatchStrategyKind[] = pick(values.dispatchers, DISPATCH_STRATEGIES);
const scalings: ScalingMode[] = pick(values.scaling, SCALING_MODES);

const variants = dispatchers.flatMap((strategy) =>
  queues.flatMap((kind) =>
    scalings.map((scaling) => {
      const pipeline = defaultPipeline();
      pipeline.dispatcher.strategy = strategy;
      pipeline.queue.kind = kind;
      pipeline.workers.scaling = scaling;
      if (values.redelivery) pipeline.queue.redeliverySec = Number(values.redelivery);
      const parts = [STRATEGY_LABEL[strategy], QUEUE_LABEL[kind]];
      if (scalings.length > 1) parts.push(SCALING_LABEL[scaling]);
      return { label: parts.join(' / '), pipeline };
    }),
  ),
);

async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

const workload = { ...scenario.workload };
if (values.schedules) workload.schedules = Number(values.schedules);
const { id } = await api<{ id: string }>('/experiments', { name: scenario.name, workload, variants });

let experiment: Experiment;
do {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  experiment = await api<Experiment>(`/experiments/${id}`);
} while (experiment.runs.some((r) => ACTIVE_STATUSES.includes(r.status)));

console.log(`\n${scenario.name}：${workload.schedules * workload.fanout} 個 Job`);
console.table(
  Object.fromEntries(
    experiment.runs.map(({ label, status, summary: s, error }) => [
      label,
      s
        ? {
            狀態: status,
            '清空(s)': +(s.drainMs / 1000).toFixed(2),
            'Job/s': Math.round(s.throughput),
            派發p99: Math.round(s.dispatchLag.p99),
            排隊p99: Math.round(s.queueWait.p99),
            端到端p50: Math.round(s.endToEnd.p50),
            端到端p99: Math.round(s.endToEnd.p99),
            Worker峰值: s.peakWorkers,
            Worker秒: +s.workerSeconds.toFixed(1),
            'CPU ms/Job': +s.cpuMsPerJob.toFixed(2),
            'PG交易': s.pgTransactions,
            重複: s.duplicates,
            遺失: s.lost,
          }
        : { 狀態: status, 錯誤: error },
    ]),
  ),
);
