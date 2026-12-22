import type { Experiment, Run, RunSummary } from '@poc/contracts';
import { ACTIVE_STATUSES } from '@poc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Progress, ProgressIndicator, ProgressLabel, ProgressTrack } from '@ui-sdk/react/progress';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { JourneyDiagram } from '../charts/JourneyDiagram.tsx';
import { UsageBars } from '../charts/UsageBars.tsx';
import { CompareTable } from '../components/CompareTable.tsx';
import { EventLog, RunCharts } from '../components/RunCharts.tsx';
import { api } from '../lib/api.ts';
import { Button } from '../ui/button.tsx';
import { ConfirmDelete } from '../ui/dialog.tsx';
import { ErrorNote, SelectBox } from '../ui/fields.tsx';
import { SectionHead } from '../ui/layout.tsx';
import { STATUS_LABEL, describeWorkload, duration, fixed, int } from '../lib/format.ts';

const isActive = (run: Run) => ACTIVE_STATUSES.includes(run.status);

export function ExperimentPage() {
  const { id = '' } = useParams();
  const { data, error } = useQuery({
    queryKey: ['experiment', id],
    queryFn: () => api.experiments.get(id),
    refetchInterval: ({ state }) => (state.data?.runs.some(isActive) ? 1000 : false),
  });
  if (error) return <ErrorNote error={error} />;
  if (!data) return null;
  return <Results key={id} experiment={data} />;
}

function Results({ experiment }: { experiment: Experiment }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { id, name, workload, runs } = experiment;
  const [selected, setSelected] = useState<string | null>(null);
  const activeRun = runs.find((r) => r.status === 'running' || r.status === 'preparing');
  const pending = runs.some(isActive);
  const finished = runs.filter((r): r is Run & { summary: RunSummary } => !!r.summary);
  const done = runs.filter((r) => !isActive(r)).length;
  const detail = runs.find((r) => r.id === selected) ?? activeRun ?? finished[0];
  const maxMs = Math.max(1, ...finished.map((r) => r.summary.drainMs));

  const cancel = useMutation({
    mutationFn: () => api.experiments.cancel(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['experiment', id] }),
  });
  const rerun = useMutation({
    mutationFn: () => api.experiments.create({ name, workload, variants: runs.map(({ label, pipeline }) => ({ label, pipeline })) }),
    onSuccess: (next) => navigate(`/experiments/${next.id}`),
  });
  const remove = async () => {
    await api.experiments.remove(id);
    await queryClient.invalidateQueries({ queryKey: ['experiments'] });
    navigate('/experiments');
  };

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <Link to="/experiments" className="text-sm text-rail underline underline-offset-3">所有實驗</Link>
          <h1 className="font-condensed text-3xl font-semibold">{name}</h1>
          <p className="max-w-[84ch] text-muted">{describeWorkload(workload)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {pending ? (
            <Button disabled={cancel.isPending} focusableWhenDisabled onClick={() => cancel.mutate()}>取消實驗</Button>
          ) : (
            <>
              <ConfirmDelete label="刪除" name="刪除這個實驗" variant="danger" title="刪除這個實驗？" description="所有架構的結果與執行過程都會一併移除。" action={remove} />
              <Button disabled={rerun.isPending} focusableWhenDisabled onClick={() => rerun.mutate()}>用相同設定再跑一次</Button>
            </>
          )}
        </div>
        <div className="w-full empty:hidden">
          <ErrorNote error={cancel.error ?? rerun.error} />
          {pending && (
            <Progress value={done} max={runs.length} className="flex flex-wrap items-center gap-3">
              <ProgressTrack className="h-1.5 w-50 overflow-hidden rounded-full bg-rule">
                <ProgressIndicator className="h-full bg-rail transition-[width] motion-reduce:transition-none" />
              </ProgressTrack>
              <ProgressLabel className="text-muted">
                {activeRun ? `${STATUS_LABEL[activeRun.status]}：${activeRun.label}` : '等待前一個實驗結束'}（{done}/{runs.length}）
              </ProgressLabel>
            </Progress>
          )}
        </div>
      </header>

      {finished.length > 0 && (
        <>
          <section>
            <SectionHead title="Job 的旅程" description="每條線是抽樣的一個 Job，由上往下走過四站，橫向是時間。線在哪兩站之間拉平，時間就花在哪裡。" />
            <div className="grid gap-0.5 overflow-hidden rounded-lg lg:grid-cols-2">
              {finished.map((run) => (
                <figure key={run.id} className="min-w-0 bg-surface px-5 pt-4 pb-3 only:col-span-full">
                  <figcaption className="mb-2 flex flex-wrap justify-between gap-x-4">
                    <span className="font-medium">{run.label}</span>
                    <span className="text-muted">{duration(run.summary.drainMs)} 清空</span>
                  </figcaption>
                  <JourneyDiagram summary={run.summary} maxMs={maxMs} label={run.label} />
                </figure>
              ))}
            </div>
          </section>

          <section>
            <SectionHead title="比較" description="粗體是該欄最佳；差距在 5% 以內不標示。單次結果會有起伏，重要結論請多跑幾次。" />
            <CompareTable runs={runs} />
          </section>

          <section className="grid gap-0.5 overflow-hidden rounded-lg lg:grid-cols-2">
            <UsageBars title="CPU 時間（秒）" rows={finished.map((r) => ({ id: r.id, label: r.label, usage: r.summary.usage }))} value={(u) => u.cpuSeconds} format={(n) => fixed(n, 2)} />
            <UsageBars title="記憶體峰值（MB）" rows={finished.map((r) => ({ id: r.id, label: r.label, usage: r.summary.usage }))} value={(u) => u.peakMemMb} format={int} />
          </section>
        </>
      )}

      {detail && (
        <section>
          <SectionHead title="執行過程" description="擴縮容、故障與資源用量隨時間的變化。">
            <div className="w-full sm:w-88">
              <SelectBox aria-label="顯示哪一組架構" value={detail.id} onChange={setSelected} options={runs.map((r) => ({ value: r.id, label: r.label }))} />
            </div>
          </SectionHead>
          {detail.error && <ErrorNote error={new Error(detail.error)} />}
          <RunCharts run={detail} />
          <EventLog run={detail} />
        </section>
      )}
    </>
  );
}
