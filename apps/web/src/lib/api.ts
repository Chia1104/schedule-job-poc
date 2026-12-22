import type {
  Execution, Experiment, ExperimentInput, ExperimentListItem, InfraHealth, PipelineConfig, Run, Schedule,
  ScheduleInput, Timing, TimingPreview,
} from '@poc/contracts';

export class ApiError extends Error {}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('連不上 API，請確認 pnpm dev 還在執行');
  }
  const text = await response.text();
  if (!response.ok) throw new ApiError(readError(text) ?? `API 回應 ${response.status}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

function readError(text: string): string | null {
  try {
    const { message } = JSON.parse(text) as { message?: string | string[] };
    return Array.isArray(message) ? message.join('；') : (message ?? null);
  } catch {
    return null;
  }
}

export const api = {
  health: () => request<InfraHealth[]>('GET', '/system/health'),
  schedules: {
    list: () => request<Schedule[]>('GET', '/schedules'),
    create: (input: ScheduleInput) => request<Schedule>('POST', '/schedules', input),
    update: (id: number, input: ScheduleInput) => request<Schedule>('PUT', `/schedules/${id}`, input),
    remove: (id: number) => request<void>('DELETE', `/schedules/${id}`),
    trigger: (id: number) => request<Schedule>('POST', `/schedules/${id}/trigger`),
    preview: (timing: Timing) => request<TimingPreview>('POST', '/schedules/preview', timing),
    executions: () => request<Execution[]>('GET', '/schedules/executions'),
  },
  live: {
    get: () => request<{ run: Run | null }>('GET', '/live'),
    start: (pipeline: PipelineConfig) => request<Run>('POST', '/live/start', { pipeline }),
    stop: () => request<Run>('POST', '/live/stop'),
  },
  experiments: {
    list: () => request<ExperimentListItem[]>('GET', '/experiments'),
    get: (id: string) => request<Experiment>('GET', `/experiments/${id}`),
    create: (input: ExperimentInput) => request<{ id: string }>('POST', '/experiments', input),
    cancel: (id: string) => request<void>('POST', `/experiments/${id}/cancel`),
    remove: (id: string) => request<void>('DELETE', `/experiments/${id}`),
  },
};
