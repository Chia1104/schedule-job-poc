import type { DispatchStrategyKind, PipelineConfig, QueueKind, ScalingMode } from '@poc/contracts';
import {
  DISPATCH_STRATEGIES, QUEUE_KINDS, QUEUE_LABEL, QUEUE_NOTE, SCALING_LABEL, SCALING_MODES, STRATEGY_LABEL, STRATEGY_NOTE,
} from '@poc/contracts';
import { FieldLegend, FieldSet } from '@ui-sdk/react/field';
import type { ReactNode } from 'react';
import { CheckboxChoices, RadioChoices } from '../ui/choices.tsx';
import { NumberField } from '../ui/fields.tsx';

export interface PipelineChoice {
  strategies: DispatchStrategyKind[];
  queues: QueueKind[];
  scalings: ScalingMode[];
}

const SCALING_NOTE: Record<ScalingMode, string> = {
  'queue-depth': '待處理的 Job 越多就開越多 Worker，直接反映積壓。',
  cpu: '依平均 CPU 使用率增減，等同一般的 HPA。',
  fixed: '不擴縮容，作為對照。',
};

/** 三層架構編輯器。multiple 時每層可選多個，用來展開成多組比較 */
export function PipelineEditor({ choice, onChoice, params, onParams, multiple, disabled }: {
  choice: PipelineChoice;
  onChoice: (choice: PipelineChoice) => void;
  params: PipelineConfig;
  onParams: (params: PipelineConfig) => void;
  multiple: boolean;
  disabled?: boolean;
}) {
  const { dispatcher, queue, workers } = params;
  const setDispatcher = (patch: Partial<PipelineConfig['dispatcher']>) => onParams({ ...params, dispatcher: { ...dispatcher, ...patch } });
  const setQueue = (patch: Partial<PipelineConfig['queue']>) => onParams({ ...params, queue: { ...queue, ...patch } });
  const setWorkers = (patch: Partial<PipelineConfig['workers']>) => onParams({ ...params, workers: { ...workers, ...patch } });
  const scales = choice.scalings.some((s) => s !== 'fixed');

  return (
    <FieldSet disabled={disabled} className="grid min-w-0 rounded-lg bg-surface data-disabled:opacity-60 md:grid-cols-3">
      <FieldLegend className="sr-only">架構設定</FieldLegend>
      <Layer
        title="派發層"
        note="按時叫醒任務，不執行業務邏輯"
        options={DISPATCH_STRATEGIES}
        labels={STRATEGY_LABEL}
        notes={STRATEGY_NOTE}
        selected={choice.strategies}
        onSelect={(strategies) => onChoice({ ...choice, strategies })}
        multiple={multiple}
      >
        <NumberField label="節點數" value={dispatcher.replicas} min={1} max={6} onChange={(replicas) => setDispatcher({ replicas })} />
        <NumberField label="每批排程數" value={dispatcher.batchSize} min={1} max={5000} onChange={(batchSize) => setDispatcher({ batchSize })} />
        <NumberField label="遲到多久略過" unit="秒" value={dispatcher.misfireSec} min={0} max={3600} onChange={(misfireSec) => setDispatcher({ misfireSec })} />
        {choice.strategies.some((s) => s !== 'pg-lookahead') && (
          <NumberField label="掃描間隔" unit="ms" value={dispatcher.tickMs} min={5} max={60_000} onChange={(tickMs) => setDispatcher({ tickMs })} />
        )}
        {choice.strategies.includes('pg-lookahead') && (
          <NumberField label="預載範圍" unit="ms" value={dispatcher.lookaheadMs} min={500} max={60_000} onChange={(lookaheadMs) => setDispatcher({ lookaheadMs })} />
        )}
      </Layer>
      <Layer
        title="佇列層"
        note="吸收整點突發的緩衝區"
        options={QUEUE_KINDS}
        labels={QUEUE_LABEL}
        notes={QUEUE_NOTE}
        selected={choice.queues}
        onSelect={(queues) => onChoice({ ...choice, queues })}
        multiple={multiple}
      >
        {choice.queues.includes('kafka') && (
          <NumberField label="Kafka 分區數" value={queue.partitions} min={1} max={128} onChange={(partitions) => setQueue({ partitions })} />
        )}
        {choice.queues.includes('pg-boss') && (
          <NumberField label="pg-boss 每次取件" value={queue.fetchSize} min={1} max={100} onChange={(fetchSize) => setQueue({ fetchSize })} />
        )}
        {choice.queues.some((q) => q !== 'rabbitmq') && (
          <NumberField label="失聯後重送" unit="秒" value={queue.redeliverySec} min={6} max={600} onChange={(redeliverySec) => setQueue({ redeliverySec })} />
        )}
      </Layer>
      <Layer
        title="執行層"
        note="無狀態的 Worker 集區"
        options={SCALING_MODES}
        labels={SCALING_LABEL}
        notes={SCALING_NOTE}
        selected={choice.scalings}
        onSelect={(scalings) => onChoice({ ...choice, scalings })}
        multiple={multiple}
      >
        <NumberField
          label={scales ? '最少 Worker' : 'Worker 數'}
          value={workers.min}
          min={1}
          max={scales ? workers.max : 24}
          onChange={(min) => setWorkers({ min, max: Math.max(min, workers.max) })}
        />
        {scales && (
          <NumberField label="最多 Worker" value={workers.max} min={workers.min} max={24} onChange={(max) => setWorkers({ max })} />
        )}
        <NumberField label="每個 Worker 並行" value={workers.concurrency} min={1} max={500} onChange={(concurrency) => setWorkers({ concurrency })} />
        {choice.scalings.includes('queue-depth') && (
          <NumberField label="每個 Worker 目標深度" value={workers.targetDepth} min={1} max={100_000} onChange={(targetDepth) => setWorkers({ targetDepth })} />
        )}
        {choice.scalings.includes('cpu') && (
          <NumberField label="目標 CPU" unit="%" value={workers.targetCpu} min={5} max={100} onChange={(targetCpu) => setWorkers({ targetCpu })} />
        )}
        {scales && (
          <NumberField label="縮容冷卻" unit="秒" value={workers.cooldownSec} min={1} max={600} onChange={(cooldownSec) => setWorkers({ cooldownSec })} />
        )}
      </Layer>
    </FieldSet>
  );
}

/** 三層是同一條軌道上的三站，軌道在寬螢幕橫向相連 */
function Layer<T extends string>({ title, note, options, labels, notes, selected, onSelect, multiple, children }: {
  title: string;
  note: string;
  options: readonly T[];
  labels: Record<T, string>;
  notes: Record<T, string>;
  selected: T[];
  onSelect: (selected: T[]) => void;
  multiple: boolean;
  children: ReactNode;
}) {
  const choices = options.map((value) => ({ value, label: labels[value], description: notes[value] }));
  return (
    <section className="group/layer flex min-w-0 flex-col px-6 pb-6">
      <header className="relative pt-9 pb-3 before:absolute before:top-5 before:right-0 before:left-0 before:h-0.5 before:bg-rail after:absolute after:top-[0.9375rem] after:left-0 after:size-3 after:rounded-full after:border-2 after:border-rail after:bg-surface md:not-group-first-of-type/layer:before:-left-6 md:not-group-last-of-type/layer:before:-right-6">
        <h3 className="font-condensed text-lg font-semibold">{title}</h3>
        <p className="text-sm text-muted">{note}</p>
      </header>
      <div className="mb-4 flex-1">
        {multiple ? (
          <CheckboxChoices aria-label={title} choices={choices} value={selected} onChange={onSelect} />
        ) : (
          <RadioChoices aria-label={title} choices={choices} value={selected[0]!} onChange={(value) => onSelect([value])} />
        )}
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(8.25rem,1fr))] items-end gap-x-4 gap-y-3.5 border-t border-rule pt-4 empty:hidden">{children}</div>
    </section>
  );
}
