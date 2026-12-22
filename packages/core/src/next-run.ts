import type { Timing } from '@poc/contracts';
import { Cron } from 'croner';

export class InvalidTimingError extends Error {}

/**
 * 回傳嚴格晚於 after 的下一次觸發時間。
 * 錯過的觸發不會逐一補跑：派發端補發最早那一次後，從「現在」重新計算。
 */
export function nextRun(timing: Timing, after: number, anchor?: number): number | null {
  switch (timing.kind) {
    case 'once': {
      const at = Date.parse(timing.expr);
      if (Number.isNaN(at)) throw new InvalidTimingError('單次時間必須是 ISO 8601 格式');
      return at > after ? at : null;
    }
    case 'interval': {
      const step = Number(timing.expr) * 1000;
      if (!Number.isFinite(step) || step < 1000) throw new InvalidTimingError('間隔至少為 1 秒');
      const base = anchor ?? after;
      // 對齊 anchor，處理延遲才不會讓間隔逐次飄移
      return Math.round(base + (Math.floor((after - base) / step) + 1) * step);
    }
    case 'cron': {
      try {
        return new Cron(timing.expr, { timezone: timing.timezone, paused: true }).nextRun(new Date(after))?.getTime() ?? null;
      } catch (error) {
        throw new InvalidTimingError(`Cron 表達式無效：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

export function previewRuns(timing: Timing, after: number, count: number): number[] {
  const runs: number[] = [];
  let cursor = after;
  while (runs.length < count) {
    const next = nextRun(timing, cursor, after);
    if (next === null) break;
    runs.push(next);
    cursor = next;
  }
  return runs;
}
