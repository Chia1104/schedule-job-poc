import type { Percentiles, RunSummary, TimelineSample, TraceLine } from '@poc/contracts';
import type { Pool } from '@poc/core';
import type { Usage } from '../pipeline/supervisor.ts';

const TRACE_LINES = 140;

type PercentileRow = [number, number, number, number];
interface StatsRow {
  completed: number;
  dead: number;
  retries: number;
  duplicates: number;
  firstMs: number | null;
  lastMs: number | null;
  dispatchLag: PercentileRow | null;
  queueWait: PercentileRow | null;
  execution: PercentileRow | null;
  endToEnd: PercentileRow | null;
}

const percentiles = (from: string, to: string) =>
  `percentile_cont(ARRAY[0.5, 0.95, 0.99, 1]) WITHIN GROUP (ORDER BY extract(epoch FROM ${to} - ${from}) * 1000)`;

const toPercentiles = (row: PercentileRow | null): Percentiles => {
  const [p50, p95, p99, max] = row ?? [0, 0, 0, 0];
  return { p50, p95, p99, max };
};

export async function buildSummary(
  pool: Pool,
  options: {
    scope: string;
    since: number;
    expected: number | null;
    usage: Usage;
    pgTransactions: number;
    timeline: readonly TimelineSample[];
  },
): Promise<RunSummary> {
  const { scope, since, expected, usage, pgTransactions, timeline } = options;
  const filter = `scope = $1 AND status <> 'skipped' AND finished_at >= to_timestamp($2::float8 / 1000.0)`;
  const { rows } = await pool.query<StatsRow>(
    `SELECT count(*) AS completed,
            count(*) FILTER (WHERE status = 'dead') AS dead,
            coalesce(sum(attempts - 1), 0) AS retries,
            coalesce(sum(deliveries - 1), 0) AS duplicates,
            (extract(epoch FROM min(scheduled_for)) * 1000)::float8 AS "firstMs",
            (extract(epoch FROM max(finished_at)) * 1000)::float8 AS "lastMs",
            ${percentiles('scheduled_for', 'dispatched_at')} AS "dispatchLag",
            ${percentiles('dispatched_at', 'started_at')} AS "queueWait",
            ${percentiles('started_at', 'finished_at')} AS execution,
            ${percentiles('scheduled_for', 'finished_at')} AS "endToEnd"
     FROM executions WHERE ${filter}`,
    [scope, since],
  );
  const stats = rows[0]!;
  const origin = stats.firstMs ?? since;
  const drainMs = Math.max(0, (stats.lastMs ?? origin) - origin);

  const at = (column: string) => `(extract(epoch FROM ${column}) * 1000 - $3::float8)::float8`;
  const trace = await pool.query<{ line: TraceLine }>(
    `SELECT ARRAY[${['scheduled_for', 'dispatched_at', 'started_at', 'finished_at'].map(at).join(', ')}] AS line
     FROM (
       SELECT *, row_number() OVER (ORDER BY scheduled_for, finished_at) AS rn, count(*) OVER () AS n
       FROM executions WHERE ${filter}
     ) e
     WHERE rn = 1 OR rn = n OR rn % greatest(n / $4::int, 1) = 0
     ORDER BY rn`,
    [scope, since, origin, TRACE_LINES],
  );

  const cpuSeconds = usage.components.reduce((sum, c) => sum + c.cpuSeconds, 0);
  return {
    expected,
    completed: stats.completed,
    dead: stats.dead,
    lost: expected === null ? null : expected - stats.completed,
    duplicates: Number(stats.duplicates),
    retries: Number(stats.retries),
    drainMs,
    throughput: drainMs > 0 ? stats.completed / (drainMs / 1000) : 0,
    dispatchLag: toPercentiles(stats.dispatchLag),
    queueWait: toPercentiles(stats.queueWait),
    execution: toPercentiles(stats.execution),
    endToEnd: toPercentiles(stats.endToEnd),
    peakDepth: Math.max(0, ...timeline.map((s) => s.depth)),
    peakWorkers: Math.max(0, ...timeline.map((s) => s.workers)),
    workerSeconds: usage.workerSeconds,
    usage: usage.components,
    cpuMsPerJob: stats.completed > 0 ? (cpuSeconds * 1000) / stats.completed : 0,
    pgTransactions,
    redisCommands: usage.redisCommands,
    trace: trace.rows.map((r) => r.line),
  };
}
