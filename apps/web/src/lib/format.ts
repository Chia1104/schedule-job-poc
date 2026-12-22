import type { OverlapPolicy, RunStatus, Task, Workload } from '@poc/contracts';

const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
export const int = (n: number) => integer.format(n);
export const fixed = (n: number, digits = 1) =>
  n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** 1 秒以下用 ms，以上用 s */
export const duration = (ms: number) => (ms < 1000 ? `${int(ms)} ms` : `${fixed(ms / 1000, 2)} s`);

const clock = new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const dateClock = new Intl.DateTimeFormat('zh-TW', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
export const time = (ms: number) => clock.format(ms);
export const dateTime = (ms: number) => dateClock.format(ms);

export const STATUS_LABEL: Record<RunStatus, string> = {
  queued: '排隊中',
  preparing: '準備中',
  running: '執行中',
  completed: '完成',
  timeout: '逾時未完成',
  cancelled: '已取消',
  failed: '失敗',
};

export const TASK_LABEL: Record<Task['kind'], string> = { http: 'HTTP 呼叫', io: 'I/O 等待', cpu: 'CPU 運算', mixed: '混合' };
export const OVERLAP_LABEL: Record<OverlapPolicy, string> = { allow: '同時執行', queue: '排隊，最多一筆', skip: '跳過' };

export function describeTask(task: Task): string {
  const failure = task.failureRate > 0 ? `，失敗率 ${int(task.failureRate * 100)}%` : '';
  const retry = task.retryDelaySec > 0 ? `，隔 ${int(task.retryDelaySec)} 秒重試` : '';
  return `${TASK_LABEL[task.kind]} ${task.durationMs} ms${failure}${retry}`;
}

export function describeWorkload(w: Workload): string {
  const total = `${int(w.schedules * w.fanout)} 個 Job `;
  const arrival = {
    burst: '同時到期',
    steady: `平均分布在 ${w.durationSec} 秒內`,
    'steady-burst': `分布在 ${w.durationSec} 秒內，其中 ${int(w.burstRatio * 100)}% 集中在中間`,
  }[w.pattern];
  const chaos = { none: '', 'kill-worker': '，途中終止一個 Worker', 'kill-dispatcher': '，途中終止派發節點' }[w.chaos];
  return `${total}${arrival}，每個 ${describeTask(w.task)}${chaos}`;
}
