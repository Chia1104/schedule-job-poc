import type { Schedule, ScheduleInput, ScheduleKind } from '@poc/contracts';
import { scheduleInputSchema, taskSchema } from '@poc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle, DialogTrigger } from '@ui-sdk/react/dialog';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import type { FormEvent } from 'react';
import { useDeferredValue, useState } from 'react';
import { api } from '../lib/api.ts';
import { OVERLAP_LABEL, dateTime } from '../lib/format.ts';
import { Button, buttonClass } from '../ui/button.tsx';
import { Switch } from '../ui/choices.tsx';
import { backdropClass, dialogTitleClass, panelClass } from '../ui/dialog.tsx';
import { DateTimeField, ErrorNote, NumberField, SelectField, TextField } from '../ui/fields.tsx';
import { TaskFields } from './WorkloadForm.tsx';

const KIND_LABEL: Record<ScheduleKind, string> = { cron: 'Cron 表達式', interval: '固定間隔', once: '只執行一次' };
const CRON_EXAMPLES: [string, string][] = [
  ['0 * * * *', '每個整點'],
  ['0 0 * * *', '每天午夜'],
  ['*/10 * * * * *', '每 10 秒'],
  ['0 9 * * 1-5', '平日早上 9 點'],
];
const ZONES = ['Asia/Taipei', 'Asia/Tokyo', 'UTC', 'Europe/London', 'America/New_York', 'America/Los_Angeles'];
const zoneOptions = (current: string) => Object.fromEntries([...new Set([current, ...ZONES])].map((z) => [z, z]));

const blank = (): ScheduleInput => ({
  name: '', kind: 'cron', expr: '*/10 * * * * *', timezone: 'Asia/Taipei', fanout: 1, overlap: 'allow', enabled: true, task: taskSchema.parse({}),
});

/** 日期欄位使用不帶時區的本地時間 */
const toLocal = (iso: string) => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
};

export function ScheduleDialog({ schedule }: { schedule?: Schedule }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {schedule ? (
        <DialogTrigger aria-label={`編輯 ${schedule.name}`} className={buttonClass('link')}>編輯</DialogTrigger>
      ) : (
        <DialogTrigger className={buttonClass('primary')}>新增排程</DialogTrigger>
      )}
      <DialogBackdrop className={backdropClass} />
      <DialogContent className={`${panelClass} w-[min(37.5rem,calc(100vw-2rem))]`}>
        <DialogTitle className={dialogTitleClass}>{schedule ? '編輯排程' : '新的排程'}</DialogTitle>
        <ScheduleForm schedule={schedule} onSaved={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function ScheduleForm({ schedule, onSaved }: { schedule?: Schedule; onSaved: () => void }) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState<ScheduleInput>(() => (schedule ? scheduleInputSchema.parse(schedule) : blank()));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (patch: Partial<ScheduleInput>) => setInput((prev) => ({ ...prev, ...patch }));

  const timing = useDeferredValue({ kind: input.kind, expr: input.expr, timezone: input.timezone });
  const preview = useQuery({
    queryKey: ['preview', timing],
    queryFn: () => api.schedules.preview(timing),
    enabled: timing.expr.trim() !== '',
    retry: false,
    placeholderData: (previous) => previous,
  });
  const save = useMutation({
    mutationFn: (value: ScheduleInput) => (schedule ? api.schedules.update(schedule.id, value) : api.schedules.create(value)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['schedules'] });
      onSaved();
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending) return;
    const result = scheduleInputSchema.safeParse(input);
    if (!result.success) {
      setErrors(Object.fromEntries(result.error.issues.map((i) => [i.path.join('.'), i.message])));
      return;
    }
    setErrors({});
    save.mutate(result.data);
  };

  const changeKind = (kind: ScheduleKind) => {
    const expr = { cron: '0 * * * *', interval: '30', once: new Date(Date.now() + 60_000).toISOString() }[kind];
    set({ kind, expr });
  };

  return (
    <form onSubmit={submit} noValidate className="mt-4 grid gap-4.5">
      <TextField label="名稱" required value={input.name} onChange={(name) => set({ name })} error={errors.name} placeholder="例如：每日對帳報表" />

      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="觸發方式" value={input.kind} options={KIND_LABEL} onChange={changeKind} />
        {input.kind === 'cron' && (
          <SelectField label="時區" value={input.timezone} options={zoneOptions(input.timezone)} onChange={(timezone) => set({ timezone })} />
        )}
        {input.kind === 'interval' && (
          <NumberField label="間隔" unit="秒" value={Number(input.expr) || 30} min={1} max={31_536_000} onChange={(v) => set({ expr: String(v) })} />
        )}
        {input.kind === 'once' && (
          <DateTimeField
            label="觸發時間"
            hint="以這台電腦的時區為準"
            error={errors.expr}
            value={toLocal(input.expr)}
            onChange={(value) => set({ expr: value ? new Date(value).toISOString() : '' })}
          />
        )}
      </div>
      {input.kind === 'cron' && (
        <div>
          <TextField label="Cron" code value={input.expr} onChange={(expr) => set({ expr })} error={errors.expr} hint="分 時 日 月 週；最前面可加一欄秒" />
          <div className="mt-1 flex flex-wrap gap-x-4 text-sm">
            {CRON_EXAMPLES.map(([expr, text]) => (
              <Button key={expr} variant="link" onClick={() => set({ expr })}>{text}</Button>
            ))}
          </div>
        </div>
      )}
      <div aria-live="polite" className="min-h-16 rounded-md bg-ground px-3.5 py-2.5 text-sm">
        {preview.error ? (
          <p className="text-critical">{preview.error.message}</p>
        ) : preview.data?.runs.length ? (
          <>
            <span className="text-muted">接下來</span>
            <ol className="flex flex-wrap gap-x-4">{preview.data.runs.map((r) => <li key={r}>{dateTime(r)}</li>)}</ol>
          </>
        ) : (
          <p className="text-muted">這個設定之後不會再觸發</p>
        )}
      </div>

      <div className="grid grid-cols-[repeat(auto-fill,minmax(8.25rem,1fr))] items-start gap-x-4 gap-y-3.5">
        <NumberField label="每次展開" unit="個 Job" value={input.fanout} min={1} max={10_000} onChange={(fanout) => set({ fanout })} hint="例如每個租戶各一個" />
        {input.kind !== 'once' && (
          <SelectField label="前次未完成" value={input.overlap} options={OVERLAP_LABEL} onChange={(overlap) => set({ overlap })} />
        )}
        <TaskFields task={input.task} onChange={(task) => set({ task })} />
      </div>
      <Field className="flex items-center gap-2.5">
        <Switch checked={input.enabled} onChange={(enabled) => set({ enabled })} />
        <FieldLabel className="cursor-pointer">儲存後啟用</FieldLabel>
      </Field>

      <ErrorNote error={save.error} />
      <footer className="flex justify-end gap-2">
        <DialogClose className={buttonClass()}>取消</DialogClose>
        <Button type="submit" variant="primary" disabled={save.isPending} focusableWhenDisabled>儲存排程</Button>
      </footer>
    </form>
  );
}
