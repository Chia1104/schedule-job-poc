import type { Execution, Schedule } from '@poc/contracts';
import { ACTIVE_STATUSES, scheduleInputSchema } from '@poc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LivePanel, useLiveRun } from '../components/LivePanel.tsx';
import { ScheduleDialog } from '../components/ScheduleDialog.tsx';
import { api } from '../lib/api.ts';
import { OVERLAP_LABEL, dateTime, describeTask, duration, int, time } from '../lib/format.ts';
import { Button } from '../ui/button.tsx';
import { Switch } from '../ui/choices.tsx';
import { ConfirmDelete } from '../ui/dialog.tsx';
import { ErrorNote } from '../ui/fields.tsx';
import { SectionHead, TableBox } from '../ui/layout.tsx';

const timingText = (s: Schedule) =>
  s.kind === 'cron' ? s.expr : s.kind === 'interval' ? `每 ${int(Number(s.expr))} 秒` : dateTime(Date.parse(s.expr));

const RESULT_LABEL: Record<Execution['status'], string> = { succeeded: '成功', dead: '放棄', skipped: '已跳過' };
const SUB = 'block text-xs font-normal text-muted';

export function SchedulesPage() {
  const { data: live } = useLiveRun();
  const running = !!live?.run && ACTIVE_STATUSES.includes(live.run.status);
  const queryClient = useQueryClient();
  const schedules = useQuery({ queryKey: ['schedules'], queryFn: api.schedules.list, refetchInterval: running ? 1000 : false });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['schedules'] });
  const toggle = useMutation({
    mutationFn: ({ schedule, enabled }: { schedule: Schedule; enabled: boolean }) =>
      api.schedules.update(schedule.id, { ...scheduleInputSchema.parse(schedule), enabled }),
    onMutate: ({ schedule, enabled }) =>
      queryClient.setQueryData<Schedule[]>(['schedules'], (list) => list?.map((s) => (s.id === schedule.id ? { ...s, enabled } : s))),
    onSettled: refresh,
  });
  const trigger = useMutation({ mutationFn: (s: Schedule) => api.schedules.trigger(s.id), onSettled: refresh });

  return (
    <>
      <LivePanel />
      <section>
        <SectionHead title="排程" description="修改後最慢約一秒生效，運轉中也可以編輯。"><ScheduleDialog /></SectionHead>
        <ErrorNote error={schedules.error ?? toggle.error ?? trigger.error} />
        {schedules.data?.length === 0 ? (
          <p className="max-w-[60ch] py-8 text-muted">還沒有排程。新增一筆「每 10 秒、展開 200 個 Job」的排程，開始運轉後就能看到佇列起伏。</p>
        ) : (
          <TableBox label="排程清單">
            <thead>
              <tr><th>名稱</th><th>觸發時間</th><th>下次執行</th><th className="text-right">展開</th><th>工作內容</th><th>啟用</th><th><span className="sr-only">操作</span></th></tr>
            </thead>
            <tbody>
              {schedules.data?.map((s) => (
                <tr key={s.id} className={`whitespace-nowrap ${s.enabled ? '' : 'text-muted'}`}>
                  <th scope="row">{s.name}</th>
                  <td>
                    <span className={s.kind === 'cron' ? 'font-mono text-sm' : undefined}>{timingText(s)}</span>
                    {s.kind === 'cron' && <small className={SUB}>{s.timezone}</small>}
                  </td>
                  <td>{s.enabled && s.nextRunAt ? dateTime(s.nextRunAt) : '–'}</td>
                  <td className="text-right">{int(s.fanout)}</td>
                  <td>
                    {describeTask(s.task)}
                    {s.overlap !== 'allow' && <small className={SUB}>前次未完成：{OVERLAP_LABEL[s.overlap]}</small>}
                  </td>
                  <td><Switch aria-label={`啟用 ${s.name}`} checked={s.enabled} onChange={(enabled) => toggle.mutate({ schedule: s, enabled })} /></td>
                  <td>
                    <div className="flex justify-end gap-4">
                      <Button variant="link" aria-label={`立即執行 ${s.name}`} disabled={!running} onClick={() => trigger.mutate(s)}>立即執行</Button>
                      <ScheduleDialog schedule={s} />
                      <ConfirmDelete
                        label="刪除"
                        name={`刪除 ${s.name}`}
                        variant="danger-link"
                        title={`刪除「${s.name}」？`}
                        description="之後不會再觸發，已經進入佇列的 Job 仍會執行完。"
                        action={async () => {
                          await api.schedules.remove(s.id);
                          await refresh();
                        }}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </TableBox>
        )}
        {!running && !!schedules.data?.length && <p className="mt-2 text-xs text-muted">開始運轉後才能立即執行。</p>}
      </section>
      <Executions running={running} />
    </>
  );
}

function Executions({ running }: { running: boolean }) {
  const { data } = useQuery({ queryKey: ['executions', running], queryFn: api.schedules.executions, refetchInterval: running ? 1000 : false });
  if (!data?.length) return null;
  return (
    <section>
      <SectionHead title="最近執行" description="最新 50 筆，每筆拆成三段延遲。" />
      <TableBox label="最近執行" className="max-h-105">
        <thead className="sticky top-0 bg-surface">
          <tr><th>排程</th><th>到期</th><th className="text-right">派發</th><th className="text-right">排隊</th><th className="text-right">執行</th><th>結果</th><th>Worker</th></tr>
        </thead>
        <tbody>
          {data.map((e) => (
            <tr key={`${e.scheduleId}-${e.scheduledFor}-${e.seq}`} className="whitespace-nowrap">
              <th scope="row">{e.scheduleName ?? '已刪除'}{e.seq > 0 && <small className={SUB}>第 {int(e.seq + 1)} 個</small>}</th>
              <td>{time(e.scheduledFor)}</td>
              {[e.dispatchedAt - e.scheduledFor, e.startedAt - e.dispatchedAt, e.finishedAt - e.startedAt].map((ms, i) => (
                <td key={i} className="text-right">{e.status === 'skipped' ? '–' : duration(ms)}</td>
              ))}
              <td>{RESULT_LABEL[e.status]}{e.attempts > 1 && `，第 ${e.attempts} 次`}</td>
              <td>{e.workerId}</td>
            </tr>
          ))}
        </tbody>
      </TableBox>
    </section>
  );
}
