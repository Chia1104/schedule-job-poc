import type { Schedule, ScheduleInput } from '@poc/contracts';
import { taskSchema } from '@poc/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { beforeEach, expect, test, vi } from 'vitest';
import { api } from '../lib/api.ts';
import { renderPage } from '../test/render.tsx';
import { SchedulesPage } from './SchedulesPage.tsx';

vi.mock('../lib/api.ts');

const report: Schedule = {
  id: 1, version: 1, name: '每日對帳', kind: 'cron', expr: '0 0 * * *', timezone: 'Asia/Taipei', fanout: 5,
  task: taskSchema.parse({}), overlap: 'allow', enabled: true, nextRunAt: Date.UTC(2026, 0, 1), lastRunAt: null,
};
let stored: Schedule[];

beforeEach(() => {
  vi.resetAllMocks();
  stored = [report];
  vi.mocked(api.live.get).mockResolvedValue({ run: null });
  vi.mocked(api.schedules.list).mockImplementation(async () => stored);
  vi.mocked(api.schedules.executions).mockResolvedValue([]);
  vi.mocked(api.schedules.preview).mockResolvedValue({ runs: [Date.UTC(2026, 0, 1)] });
  vi.mocked(api.schedules.create).mockImplementation(async (input: ScheduleInput) => ({ ...report, ...input, id: 2 }));
  vi.mocked(api.schedules.update).mockImplementation(async (id, input) => {
    stored = stored.map((s) => (s.id === id ? { ...s, ...input } : s));
    return stored[0]!;
  });
  vi.mocked(api.schedules.remove).mockImplementation(async (id) => {
    stored = stored.filter((s) => s.id !== id);
  });
});

test('新增排程：空白名稱擋下並說明原因，補上後送出並關閉', async () => {
  const user = userEvent.setup();
  renderPage(<SchedulesPage />);
  const open = screen.getByRole('button', { name: '新增排程' });
  await user.click(open);
  const dialog = await screen.findByRole('dialog', { name: '新的排程' });

  await user.click(within(dialog).getByRole('button', { name: '儲存排程' }));
  expect(await within(dialog).findByText('請填寫名稱')).toBeTruthy();
  expect(api.schedules.create).not.toHaveBeenCalled();

  await user.type(within(dialog).getByLabelText('名稱'), '租戶彙整');
  const fanout = within(dialog).getByLabelText('每次展開');
  await user.clear(fanout);
  await user.type(fanout, '800{Enter}');
  await waitFor(() => expect(api.schedules.create).toHaveBeenCalled());
  expect(vi.mocked(api.schedules.create).mock.calls[0]![0]).toMatchObject({ name: '租戶彙整', fanout: 800, kind: 'cron' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.activeElement).toBe(open);
});

test('取消編輯不會送出，再打開時是原本的內容', async () => {
  const user = userEvent.setup();
  renderPage(<SchedulesPage />);
  await user.click(await screen.findByRole('button', { name: '編輯 每日對帳' }));
  const dialog = await screen.findByRole('dialog', { name: '編輯排程' });
  await user.type(within(dialog).getByLabelText('名稱'), '改壞了');
  await user.click(within(dialog).getByRole('button', { name: '取消' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.schedules.update).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: '編輯 每日對帳' }));
  expect((await screen.findByLabelText<HTMLInputElement>('名稱')).value).toBe('每日對帳');
});

test('單次排程以本地時間編輯，送出 ISO 時間', async () => {
  const user = userEvent.setup();
  stored = [{ ...report, kind: 'once', expr: '2030-05-06T07:08:09.000Z' }];
  renderPage(<SchedulesPage />);
  await user.click(await screen.findByRole('button', { name: '編輯 每日對帳' }));
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByRole('spinbutton', { name: /second|秒/ }), '30');
  await user.click(within(dialog).getByRole('button', { name: '儲存排程' }));
  await waitFor(() => expect(api.schedules.update).toHaveBeenCalled());
  expect(vi.mocked(api.schedules.update).mock.calls[0]![1].expr).toBe('2030-05-06T07:08:30.000Z');
});

test('用空白鍵切換啟用狀態', async () => {
  const user = userEvent.setup();
  renderPage(<SchedulesPage />);
  const toggle = await screen.findByRole('switch', { name: '啟用 每日對帳' });
  toggle.focus();
  await user.keyboard(' ');
  await waitFor(() => expect(api.schedules.update).toHaveBeenCalledWith(1, expect.objectContaining({ enabled: false })));
  expect(toggle.getAttribute('aria-checked')).toBe('false');
});

test('刪除前要確認；失敗時留在原地說明，可以再試', async () => {
  const user = userEvent.setup();
  vi.mocked(api.schedules.remove).mockRejectedValueOnce(new Error('連不上 API'));
  renderPage(<SchedulesPage />);
  const remove = await screen.findByRole('button', { name: '刪除 每日對帳' });

  await user.click(remove);
  await user.click(await screen.findByRole('button', { name: '取消' }));
  expect(api.schedules.remove).not.toHaveBeenCalled();

  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  await user.click(remove);
  await user.click(await screen.findByRole('button', { name: '永久移除' }));
  expect(await screen.findByText('連不上 API')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '永久移除' }));
  expect(await screen.findByText(/還沒有排程/)).toBeTruthy();
});

test('agent 找得到每個控制項，刪除需要人同意', async () => {
  let approve = false;
  const agent = createAgent({ allow: (step) => !step.confirm || approve });
  renderPage(<SchedulesPage />);
  await screen.findByRole('switch', { name: '啟用 每日對帳' });

  const entries = agent.snapshot().filter((e) => !e.offPage && e.component !== 'more' && e.component !== 'closed');
  for (const e of entries) expect(e.label, `${e.component} ${e.ref} 沒有名稱`).toBeTruthy();
  const labels = entries.map((e) => e.label);
  for (const label of ['派發層', '佇列層', '執行層', '節點數', '開始運轉', '啟用 每日對帳']) expect(labels).toContain(label);

  const edit = await agent.act({
    steps: [
      { ref: '佇列層', action: 'setValue', args: ['Kafka'] },
      { ref: 'Kafka 分區數', action: 'setValue', args: [48] },
      { ref: '開始運轉', action: 'press' },
    ],
  });
  expect(edit.ok, edit.error?.message).toBe(true);
  await waitFor(() => expect(api.live.start).toHaveBeenCalled());
  expect(vi.mocked(api.live.start).mock.calls[0]![0].queue).toMatchObject({ kind: 'kafka', partitions: 48 });

  const remove = { steps: [{ ref: '刪除 每日對帳', action: 'press', args: ['永久移除'] }] };
  expect((await agent.act(remove)).ok).toBe(false);
  expect(api.schedules.remove).not.toHaveBeenCalled();
  approve = true;
  const removed = await agent.act(remove);
  expect(removed.ok, removed.error?.message).toBe(true);
  await waitFor(() => expect(api.schedules.remove).toHaveBeenCalledWith(1));
});
