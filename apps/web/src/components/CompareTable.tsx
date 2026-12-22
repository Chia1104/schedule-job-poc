import type { Run, RunSummary } from '@poc/contracts';
import { Hint, HintArea } from '../ui/hint.tsx';
import { TableBox } from '../ui/layout.tsx';
import { STATUS_LABEL, duration, fixed, int } from '../lib/format.ts';

interface Metric {
  label: string;
  hint: string;
  value: (s: RunSummary) => number | null;
  format: (n: number) => string;
  better?: 'low' | 'high';
}

const total = (s: RunSummary, key: 'cpuSeconds' | 'peakMemMb') => s.usage.reduce((sum, u) => sum + u[key], 0);

const GROUPS: { title: string; metrics: Metric[] }[] = [
  {
    title: '速度',
    metrics: [
      { label: '清空時間', hint: '第一個 Job 到期到最後一個完成', value: (s) => s.drainMs, format: duration, better: 'low' },
      { label: 'Job/秒', hint: '完成數除以清空時間', value: (s) => s.throughput, format: int, better: 'high' },
      { label: '端到端 p99', hint: '到期到完成', value: (s) => s.endToEnd.p99, format: duration, better: 'low' },
    ],
  },
  {
    title: '卡在哪裡',
    metrics: [
      { label: '派發 p99', hint: '到期到寫入佇列', value: (s) => s.dispatchLag.p99, format: duration, better: 'low' },
      { label: '排隊 p99', hint: '寫入佇列到開始執行', value: (s) => s.queueWait.p99, format: duration, better: 'low' },
      { label: '深度峰值', hint: '同時未完成的 Job 數', value: (s) => s.peakDepth, format: int },
    ],
  },
  {
    title: '用量',
    metrics: [
      { label: 'Worker 峰值', hint: '同時就緒的 Worker 數', value: (s) => s.peakWorkers, format: int },
      { label: 'Worker 秒', hint: '每個 Worker 存活時間的總和，對應雲端計費', value: (s) => s.workerSeconds, format: (n) => fixed(n, 1), better: 'low' },
      { label: 'CPU/Job', hint: '所有行程與容器的 CPU 時間除以完成數', value: (s) => s.cpuMsPerJob, format: (n) => `${fixed(n, 2)} ms`, better: 'low' },
      { label: '記憶體', hint: '各元件峰值的總和', value: (s) => total(s, 'peakMemMb'), format: (n) => `${int(n)} MB`, better: 'low' },
      { label: 'PG 交易', hint: '含查詢與寫入', value: (s) => s.pgTransactions, format: int, better: 'low' },
      { label: 'Redis 指令', hint: '伺服器執行的指令數', value: (s) => s.redisCommands, format: int },
    ],
  },
  {
    title: '可靠度',
    metrics: [
      { label: '重複', hint: '同一個 Job 被多執行的次數', value: (s) => s.duplicates, format: int, better: 'low' },
      { label: '遺失', hint: '逾時前沒有完成的 Job', value: (s) => s.lost, format: int, better: 'low' },
      { label: '重試', hint: '執行失敗後重新排入的次數', value: (s) => s.retries, format: int },
      { label: '放棄', hint: '用完嘗試次數仍失敗', value: (s) => s.dead, format: int },
    ],
  },
];

/** 只有真的分得出高下時才標示最佳：差距在 5% 以內屬於量測誤差 */
function bestValue(metric: Metric, summaries: RunSummary[]): number | null {
  if (!metric.better || summaries.length < 2) return null;
  const values = summaries.map(metric.value).filter((v) => v !== null);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  if (high - low <= high * 0.05) return null;
  return metric.better === 'low' ? low : high;
}

export function CompareTable({ runs }: { runs: Run[] }) {
  const summaries = runs.flatMap((r) => (r.status === 'completed' && r.summary ? [r.summary] : []));
  return (
    <HintArea aria-label="欄位說明">
      <TableBox label="架構比較">
        <thead>
          <tr>
            <th rowSpan={2} scope="col" className="sticky left-0 z-10 bg-surface">架構</th>
            {GROUPS.map((g) => (
              <th key={g.title} colSpan={g.metrics.length} scope="colgroup" className="border-b-0! border-l pb-0! font-semibold! text-ink!">{g.title}</th>
            ))}
          </tr>
          <tr>
            {GROUPS.flatMap((g) => g.metrics.map((m, i) => (
              <th key={m.label} scope="col" className={`text-right ${i === 0 ? 'border-l' : ''}`}>
                <Hint text={m.hint} className="cursor-help rounded-sm underline decoration-edge decoration-dotted underline-offset-4">{m.label}</Hint>
              </th>
            )))}
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id}>
              <th scope="row" className="sticky left-0 z-10 min-w-36 bg-surface sm:min-w-48">
                {run.label}
                {run.status !== 'completed' && (
                  <small className={`block text-xs font-normal ${run.status === 'failed' || run.status === 'timeout' ? 'text-critical' : 'text-muted'}`}>
                    {run.error ?? STATUS_LABEL[run.status]}
                  </small>
                )}
              </th>
              {GROUPS.flatMap((g) => g.metrics.map((m, i) => {
                const value = run.summary ? m.value(run.summary) : null;
                const best = value !== null && run.status === 'completed' && value === bestValue(m, summaries);
                return (
                  <td key={m.label} className={`text-right whitespace-nowrap ${i === 0 ? 'border-l' : ''} ${best ? 'bg-wash font-semibold' : ''}`}>
                    {value === null ? '–' : m.format(value)}
                  </td>
                );
              }))}
            </tr>
          ))}
        </tbody>
      </TableBox>
    </HintArea>
  );
}
