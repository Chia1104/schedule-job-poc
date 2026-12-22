import type { ArrivalPattern, ChaosKind, Task, Workload } from '@poc/contracts';
import { MAX_TOTAL_JOBS } from '@poc/contracts';
import { TASK_LABEL } from '../lib/format.ts';
import { NumberField, SelectField } from '../ui/fields.tsx';

const PATTERN_LABEL: Record<ArrivalPattern, string> = {
  burst: '同時到期',
  steady: '平均分布',
  'steady-burst': '平均分布加尖峰',
};
const CHAOS_LABEL: Record<ChaosKind, string> = {
  none: '不注入故障',
  'kill-worker': '終止一個 Worker',
  'kill-dispatcher': '終止一個派發節點',
};

export function TaskFields({ task, onChange }: { task: Task; onChange: (task: Task) => void }) {
  const set = (patch: Partial<Task>) => onChange({ ...task, ...patch });
  return (
    <>
      <SelectField label="工作類型" value={task.kind} options={TASK_LABEL} onChange={(kind) => set({ kind })} />
      <NumberField label="執行時間" unit="ms" value={task.durationMs} min={0} max={60_000} onChange={(durationMs) => set({ durationMs })} />
      {task.kind === 'http' && (
        <NumberField label="HTTP 逾時" unit="ms" value={task.timeoutMs} min={100} max={300_000} onChange={(timeoutMs) => set({ timeoutMs })} />
      )}
      <NumberField label="失敗率" unit="%" value={Math.round(task.failureRate * 100)} min={0} max={100} onChange={(v) => set({ failureRate: v / 100 })} />
      <NumberField label="最多嘗試" unit="次" value={task.maxAttempts} min={1} max={10} onChange={(maxAttempts) => set({ maxAttempts })} />
      <NumberField label="重試間隔" unit="秒" value={task.retryDelaySec} min={0} max={3600} onChange={(retryDelaySec) => set({ retryDelaySec })} />
    </>
  );
}

export function WorkloadForm({ workload, onChange }: { workload: Workload; onChange: (workload: Workload) => void }) {
  const set = (patch: Partial<Workload>) => onChange({ ...workload, ...patch });
  return (
    <div className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] items-start gap-x-4 gap-y-3.5">
      <SelectField label="到期方式" value={workload.pattern} options={PATTERN_LABEL} onChange={(pattern) => set({ pattern })} />
      <NumberField label="排程筆數" value={workload.schedules} min={1} max={100_000} onChange={(schedules) => set({ schedules })} />
      <NumberField label="每筆展開" unit="個 Job" value={workload.fanout} min={1} max={10_000} onChange={(fanout) => set({ fanout })} />
      {workload.pattern !== 'burst' && (
        <NumberField label="持續時間" unit="秒" value={workload.durationSec} min={1} max={300} onChange={(durationSec) => set({ durationSec })} />
      )}
      {workload.pattern === 'steady-burst' && (
        <NumberField label="尖峰比例" unit="%" value={Math.round(workload.burstRatio * 100)} min={0} max={100} onChange={(v) => set({ burstRatio: v / 100 })} />
      )}
      <TaskFields task={workload.task} onChange={(task) => set({ task })} />
      <SelectField label="故障注入" value={workload.chaos} options={CHAOS_LABEL} onChange={(chaos) => set({ chaos })} />
      {workload.chaos !== 'none' && (
        <NumberField label="故障時間" unit="ms" value={workload.chaosAtMs} min={0} max={300_000} onChange={(chaosAtMs) => set({ chaosAtMs })} hint="從第一個 Job 到期起算" />
      )}
      <NumberField label="逾時" unit="秒" value={workload.timeoutSec} min={5} max={900} onChange={(timeoutSec) => set({ timeoutSec })} />
      {workload.schedules * workload.fanout > MAX_TOTAL_JOBS && (
        <p role="alert" className="col-span-full text-xs text-critical">總 Job 數上限為 {MAX_TOTAL_JOBS.toLocaleString('en-US')}，請減少排程筆數或展開數</p>
      )}
    </div>
  );
}
