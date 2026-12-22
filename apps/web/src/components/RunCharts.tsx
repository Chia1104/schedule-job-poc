import type { Run } from '@poc/contracts';
import { COMPONENT_GROUPS } from '../charts/components.ts';
import { SERIES } from '../charts/colors.ts';
import { TimeSeries } from '../charts/TimeSeries.tsx';
import { fixed, int } from '../lib/format.ts';

/** 單一架構隨時間的變化。即時模式與實驗結果共用 */
export function RunCharts({ run, maxTime }: { run: Run; maxTime?: number }) {
  const { timeline } = run;
  if (timeline.length === 0) return <p className="max-w-[60ch] py-8 text-muted">開始執行後，這裡會每半秒更新一次。</p>;
  const times = timeline.map((s) => s.t);
  const groups = COMPONENT_GROUPS.filter((g) => timeline.some((s) => g.members.some((m) => s.cpu[m] !== undefined)));
  return (
    <div className="grid items-end gap-8 rounded-lg bg-surface px-6 py-5 lg:grid-cols-3">
      <TimeSeries title="佇列深度" times={times} maxTime={maxTime} format={int} integer area
        series={[{ label: '未完成的 Job', color: SERIES[0], values: timeline.map((s) => s.depth) }]} />
      <TimeSeries title="Worker 數" times={times} maxTime={maxTime} format={int} integer step
        series={[
          { label: '已就緒', color: SERIES[0], values: timeline.map((s) => s.workers) },
          { label: '目標', color: SERIES[1], values: timeline.map((s) => s.desired) },
        ]} />
      <TimeSeries title="CPU（核心數）" times={times} maxTime={maxTime} format={(n) => fixed(n, 1)}
        series={groups.map((g) => ({
          label: g.label,
          color: g.color,
          values: timeline.map((s) => g.members.reduce((sum, m) => sum + (s.cpu[m] ?? 0), 0)),
        }))} />
    </div>
  );
}

export function EventLog({ run }: { run: Run }) {
  if (run.events.length === 0) return null;
  return (
    <ol className="mt-4 max-h-56 overflow-y-auto text-sm">
      {run.events.map((e, i) => (
        <li key={i} className="py-0.5"><time className="inline-block w-18 text-muted">{fixed(e.t / 1000, 1)} s</time>{e.message}</li>
      ))}
    </ol>
  );
}
