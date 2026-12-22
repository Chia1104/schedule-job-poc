import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { beforeEach, expect, test, vi } from 'vitest';
import { api } from '../lib/api.ts';
import { renderPage } from '../test/render.tsx';
import { LabPage } from './LabPage.tsx';

vi.mock('../lib/api.ts');
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.experiments.list).mockResolvedValue([]);
  vi.mocked(api.experiments.create).mockResolvedValue({ id: 'x' });
});
const submitted = async () => {
  await waitFor(() => expect(api.experiments.create).toHaveBeenCalled());
  return vi.mocked(api.experiments.create).mock.calls[0]![0];
};

test('勾選展開成所有組合，改參數後可以再加一組比較', async () => {
  const user = userEvent.setup();
  renderPage(<LabPage />);
  await user.click(screen.getByLabelText('Kafka'));
  await user.click(screen.getByLabelText('Redis Streams'));
  await user.click(screen.getByRole('button', { name: '加入目前的 1 組' }));
  const concurrency = screen.getByLabelText('每個 Worker 並行');
  await user.clear(concurrency);
  await user.type(concurrency, '50');
  await user.click(screen.getByRole('button', { name: '加入目前的 1 組' }));
  await user.click(screen.getByRole('button', { name: /開始實驗（2 組）/ }));

  const { variants } = await submitted();
  expect(variants.map((v) => v.pipeline.workers.concurrency)).toEqual([20, 50]);
  expect(variants[1]!.label).toBe('PG 輪詢 / RabbitMQ / 依佇列深度，並行 50');
});

test('每一層至少保留一個選項', async () => {
  const user = userEvent.setup();
  renderPage(<LabPage />);
  const only = screen.getByRole('checkbox', { name: 'PG 輪詢' });
  only.focus();
  await user.keyboard(' ');
  expect(only.getAttribute('aria-checked')).toBe('true');
});

test('輸入上限的途中不會誤改下限', async () => {
  const user = userEvent.setup();
  renderPage(<LabPage />);
  const min = screen.getByLabelText<HTMLInputElement>('最少 Worker');
  await user.clear(min);
  await user.type(min, '6');
  const max = screen.getByLabelText<HTMLInputElement>('最多 Worker');
  await user.clear(max);
  await user.type(max, '18');
  await user.tab();
  expect([min.value, max.value]).toEqual(['6', '18']);
  await user.clear(max);
  await user.tab();
  expect(max.value).toBe('18');
});

test('選情境會帶入流量設定，agent 也能完成整個流程', async () => {
  const agent = createAgent();
  renderPage(<LabPage />);
  const entries = agent.snapshot().filter((e) => !e.offPage && e.component !== 'more' && e.component !== 'closed');
  for (const e of entries) expect(e.label, `${e.component} ${e.ref} 沒有名稱`).toBeTruthy();

  const result = await agent.act({
    steps: [
      { ref: '情境', action: 'setValue', args: ['慢速 I/O'] },
      { ref: '排程筆數', action: 'setValue', args: [1234] },
      { ref: '到期方式', action: 'setValue', args: ['平均分布'] },
    ],
  });
  expect(result.ok, result.error?.message).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: /開始實驗/ }));
  const { name, workload } = await submitted();
  expect(name).toBe('慢速 I/O');
  expect(workload).toMatchObject({ schedules: 1234, pattern: 'steady', task: { durationMs: 400 } });
});
