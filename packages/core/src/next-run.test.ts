import { describe, expect, it } from 'vitest';
import { InvalidTimingError, nextRun, previewRuns } from './next-run.ts';

const utc = (iso: string) => Date.parse(`${iso}Z`);

describe('nextRun', () => {
  it('cron 依指定時區計算', () => {
    const timing = { kind: 'cron', expr: '0 0 * * *', timezone: 'Asia/Taipei' } as const;
    expect(nextRun(timing, utc('2026-03-01T10:00:00'))).toBe(utc('2026-03-01T16:00:00'));
  });

  it('夏令時間切換日仍在當地午夜觸發', () => {
    const timing = { kind: 'cron', expr: '0 0 * * *', timezone: 'America/New_York' } as const;
    // 2026-03-08 凌晨 2 點起進入夏令時間，當天只有 23 小時
    expect(previewRuns(timing, utc('2026-03-08T00:00:00'), 2)).toEqual([
      utc('2026-03-08T05:00:00'),
      utc('2026-03-09T04:00:00'),
    ]);
  });

  it('interval 對齊原本的節奏，延遲或錯過都不會飄移', () => {
    const timing = { kind: 'interval', expr: '10', timezone: 'UTC' } as const;
    expect(nextRun(timing, 10_350, 10_000)).toBe(20_000);
    expect(nextRun(timing, 47_000, 10_000)).toBe(50_000);
  });

  it('once 過期後沒有下一次', () => {
    const timing = { kind: 'once', expr: '2026-01-01T00:00:00Z', timezone: 'UTC' } as const;
    expect(nextRun(timing, utc('2025-12-31T00:00:00'))).toBe(utc('2026-01-01T00:00:00'));
    expect(nextRun(timing, utc('2026-01-01T00:00:00'))).toBeNull();
  });

  it.each(['* * *', '61 * * * *', 'abc'])('拒絕無效的 cron：%s', (expr) => {
    expect(() => nextRun({ kind: 'cron', expr, timezone: 'UTC' }, 0)).toThrow(InvalidTimingError);
  });
});
