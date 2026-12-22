import type { PipelineConfig, Run } from '@poc/contracts';
import { ACTIVE_STATUSES, QUEUE_LABEL, SCALING_LABEL, STRATEGY_LABEL, defaultPipeline, pipelineConfigSchema } from '@poc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api.ts';
import { duration, int } from '../lib/format.ts';
import type { PipelineChoice } from './PipelineEditor.tsx';
import { PipelineEditor } from './PipelineEditor.tsx';
import { EventLog, RunCharts } from './RunCharts.tsx';
import { Button } from '../ui/button.tsx';
import { ErrorNote } from '../ui/fields.tsx';
import { SectionHead } from '../ui/layout.tsx';

export const useLiveRun = () =>
  useQuery({
    queryKey: ['live'],
    queryFn: api.live.get,
    refetchInterval: ({ state }) => (isActive(state.data?.run) ? 1000 : 5000),
  });

const isActive = (run: Run | null | undefined): run is Run => !!run && ACTIVE_STATUSES.includes(run.status);

/** 用目前的排程持續運轉一組架構 */
export function LivePanel() {
  const { data } = useLiveRun();
  // 讀到上次的設定之後才掛載，編輯器就能從那裡接續
  return data ? <LoadedPanel key={isActive(data.run) ? data.run.id : 'idle'} run={data.run} /> : <section className="min-h-52" />;
}

function LoadedPanel({ run }: { run: Run | null }) {
  const queryClient = useQueryClient();
  const [params, setParams] = useState<PipelineConfig>(() => (run ? pipelineConfigSchema.parse(run.pipeline) : defaultPipeline()));
  const choice: PipelineChoice = {
    strategies: [params.dispatcher.strategy], queues: [params.queue.kind], scalings: [params.workers.scaling],
  };
  const onChoice = ({ strategies, queues, scalings }: PipelineChoice) =>
    setParams({
      dispatcher: { ...params.dispatcher, strategy: strategies[0]! },
      queue: { ...params.queue, kind: queues[0]! },
      workers: { ...params.workers, scaling: scalings[0]! },
    });
  const refresh = (next: Run) => queryClient.setQueryData(['live'], { run: next });
  const start = useMutation({ mutationFn: () => api.live.start(params), onSuccess: refresh });
  const stop = useMutation({ mutationFn: api.live.stop, onSuccess: refresh });
  const active = isActive(run);
  const last = run?.timeline.at(-1);

  return (
    <section>
      <SectionHead title="即時運轉" description={active ? '派發節點與 Worker 正在執行下方的排程。' : '選擇一組架構，讓下方的排程真的跑起來。'}>
        {active ? (
          <Button disabled={stop.isPending} focusableWhenDisabled onClick={() => stop.mutate()}>{stop.isPending ? '停止中…' : '停止運轉'}</Button>
        ) : (
          <Button variant="primary" disabled={start.isPending} focusableWhenDisabled onClick={() => start.mutate()}>{start.isPending ? '啟動中…' : '開始運轉'}</Button>
        )}
      </SectionHead>
      <ErrorNote error={start.error ?? stop.error} />

      {active && last ? (
        <>
          <dl className="mt-2 mb-8 grid grid-cols-2 gap-y-5 md:grid-cols-4">
            <Stop name="派發" via={STRATEGY_LABEL[run.pipeline.dispatcher.strategy]} value={int(last.dispatched)} unit="已派發" />
            <Stop name="佇列" via={QUEUE_LABEL[run.pipeline.queue.kind]} value={int(last.depth)} unit="未完成" />
            <Stop name="執行" via={SCALING_LABEL[run.pipeline.workers.scaling]} value={int(last.workers)} unit="個 Worker" />
            <Stop name="完成" via="Postgres" value={int(last.completed)} unit="已完成" />
          </dl>
          <RunCharts run={run} />
          <EventLog run={run} />
        </>
      ) : (
        <>
          {run?.summary && (
            <p className="mb-4 text-muted">
              上次運轉完成 {int(run.summary.completed)} 個 Job，端到端 p99 {duration(run.summary.endToEnd.p99)}，平均每個 Job 用 {run.summary.cpuMsPerJob.toFixed(1)} ms CPU。
            </p>
          )}
          <PipelineEditor choice={choice} onChoice={onChoice} params={params} onParams={setParams} multiple={false} disabled={start.isPending} />
        </>
      )}
    </section>
  );
}

function Stop({ name, via, value, unit }: { name: string; via: string; value: string; unit: string }) {
  return (
    <div className="relative pt-6 pr-4 before:absolute before:inset-x-0 before:top-[0.3125rem] before:h-0.5 before:bg-rail after:absolute after:top-0 after:left-0 after:size-3 after:rounded-full after:border-2 after:border-rail after:bg-ground last:before:right-auto last:before:w-3">
      <dt className="font-medium">{name}<small className="ml-2 text-xs font-normal text-muted">{via}</small></dt>
      <dd className="text-muted"><strong className="font-condensed text-3xl font-semibold text-ink">{value}</strong> {unit}</dd>
    </div>
  );
}
