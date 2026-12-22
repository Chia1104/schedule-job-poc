import type { ExperimentInput, PipelineConfig, Workload } from '@poc/contracts';
import { ACTIVE_STATUSES, SCENARIOS, defaultPipeline, experimentInputSchema } from '@poc/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { PipelineChoice } from '../components/PipelineEditor.tsx';
import { PipelineEditor } from '../components/PipelineEditor.tsx';
import { WorkloadForm } from '../components/WorkloadForm.tsx';
import { api } from '../lib/api.ts';
import { STATUS_LABEL, dateTime, describeWorkload } from '../lib/format.ts';
import { labelVariant } from '../lib/variants.ts';
import { Button } from '../ui/button.tsx';
import { RadioChoices } from '../ui/choices.tsx';
import { ErrorNote } from '../ui/fields.tsx';
import { SectionHead, panelBox } from '../ui/layout.tsx';

const MAX_VARIANTS = 16;
const SCENARIO_CHOICES = SCENARIOS.map((s) => ({ value: s.id, label: s.name, description: s.question }));

const expand = (choice: PipelineChoice, params: PipelineConfig): PipelineConfig[] =>
  choice.strategies.flatMap((strategy) =>
    choice.queues.flatMap((kind) =>
      choice.scalings.map((scaling) => ({
        dispatcher: { ...params.dispatcher, strategy },
        queue: { ...params.queue, kind },
        workers: { ...params.workers, scaling },
      })),
    ),
  );

export function LabPage() {
  const navigate = useNavigate();
  const [scenarioId, setScenarioId] = useState(SCENARIOS[0]!.id);
  const [workload, setWorkload] = useState<Workload>(SCENARIOS[0]!.workload);
  const [choice, setChoice] = useState<PipelineChoice>({
    strategies: ['pg-poll'], queues: ['rabbitmq', 'kafka', 'redis-streams'], scalings: ['queue-depth'],
  });
  const [params, setParams] = useState(defaultPipeline);
  const [variants, setVariants] = useState<ExperimentInput['variants']>([]);
  const [invalid, setInvalid] = useState<Error | null>(null);
  const scenario = SCENARIOS.find((s) => s.id === scenarioId)!;

  const create = useMutation({
    mutationFn: api.experiments.create,
    onSuccess: ({ id }) => navigate(`/experiments/${id}`),
  });

  const draft = expand(choice, params)
    .map((pipeline) => ({ label: labelVariant(pipeline), pipeline }))
    .filter((d) => !variants.some((v) => v.label === d.label));
  const add = () => setVariants([...variants, ...draft].slice(0, MAX_VARIANTS));
  const start = () => {
    // 還沒加入清單就按開始，代表要比較目前勾選的組合
    const input = { name: scenario.name, workload, variants: variants.length > 0 ? variants : draft };
    const result = experimentInputSchema.safeParse(input);
    setInvalid(result.success ? null : new Error(result.error.issues[0]!.message));
    if (result.success) create.mutate(result.data);
  };
  const count = variants.length || draft.length;

  return (
    <div className="grid items-start gap-12 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="grid min-w-0 gap-12">
        <section>
          <SectionHead title="情境" description="選一個要回答的問題，再依需要調整流量。" />
          <RadioChoices
            aria-label="情境"
            className="grid gap-x-8 md:grid-cols-2"
            choices={SCENARIO_CHOICES}
            value={scenarioId}
            onChange={(id) => {
              setScenarioId(id);
              setWorkload(SCENARIOS.find((s) => s.id === id)!.workload);
            }}
          />
          <WorkloadForm workload={workload} onChange={setWorkload} />
        </section>

        <section>
          <SectionHead title="架構" description="每一層都可以複選，會展開成所有組合。想比較不同參數，先加入清單，改完參數再加一次。" />
          <PipelineEditor choice={choice} onChoice={setChoice} params={params} onParams={setParams} multiple />
        </section>
      </div>

      <aside className="grid min-w-0 gap-12 xl:sticky xl:top-6">
        <section className={`${panelBox} p-5`}>
          <h2 className="font-condensed text-xl font-semibold">比較清單</h2>
          <p className="mt-1 mb-3 text-sm text-muted">{describeWorkload(workload)}</p>
          <ol className={`mb-4 max-h-80 divide-y divide-rule overflow-y-auto border-t border-rule text-sm ${variants.length > 0 ? '' : 'text-muted'}`}>
            {variants.length > 0
              ? variants.map((v) => (
                <li key={v.label} className="flex justify-between gap-3 py-1.5">
                  <span>{v.label}</span>
                  <Button variant="link" className="self-start" aria-label={`移除 ${v.label}`} onClick={() => setVariants(variants.filter((x) => x !== v))}>移除</Button>
                </li>
              ))
              : draft.slice(0, MAX_VARIANTS).map((v) => <li key={v.label} className="py-1.5">{v.label}</li>)}
          </ol>
          <ErrorNote error={invalid ?? create.error} />
          <div className="grid gap-2">
            <Button disabled={draft.length === 0 || variants.length >= MAX_VARIANTS} onClick={add}>
              {draft.length > 0 ? `加入目前的 ${draft.length} 組` : '目前組合已在清單'}
            </Button>
            <Button variant="primary" disabled={count === 0 || create.isPending} focusableWhenDisabled onClick={start}>開始實驗（{Math.min(count, MAX_VARIANTS)} 組）</Button>
          </div>
          <p className="mt-2 text-xs text-muted">一次只跑一組，避免互搶 CPU。</p>
        </section>
        <History />
      </aside>
    </div>
  );
}

function History() {
  const { data } = useQuery({
    queryKey: ['experiments'],
    queryFn: api.experiments.list,
    refetchInterval: ({ state }) => (state.data?.some((e) => e.runs.some((r) => ACTIVE_STATUSES.includes(r.status))) ? 2000 : false),
  });
  if (!data?.length) return null;
  return (
    <section>
      <h2 className="font-condensed text-xl font-semibold">過去的實驗</h2>
      <ul className="mt-2 max-h-105 divide-y divide-rule overflow-y-auto border-t border-rule">
        {data.map((e) => {
          const active = e.runs.find((r) => ACTIVE_STATUSES.includes(r.status));
          const bad = e.runs.filter((r) => r.status !== 'completed' && !ACTIVE_STATUSES.includes(r.status)).length;
          return (
            <li key={e.id}>
              <Link to={`/experiments/${e.id}`} className="group block py-2 -outline-offset-2!">
                <strong className="font-medium group-hover:underline">{e.name}</strong>
                <small className="block text-xs text-muted">{dateTime(e.createdAt)}，{e.runs.length} 組{active ? `，${STATUS_LABEL[active.status]}` : bad > 0 ? `，${bad} 組未完成` : ''}</small>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
