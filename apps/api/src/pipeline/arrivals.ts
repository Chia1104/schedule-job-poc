import type { Workload } from '@poc/contracts';

/** 每筆排程相對於起點的到期時間（ms），由小到大，第一筆一定是 0 */
export function arrivalOffsets({ pattern, schedules: n, durationSec, burstRatio }: Workload): number[] {
  const span = durationSec * 1000;
  const spread = (count: number) => Array.from({ length: count }, (_, i) => Math.floor((i * span) / count));
  switch (pattern) {
    case 'burst':
      return new Array<number>(n).fill(0);
    case 'steady':
      return spread(n);
    case 'steady-burst': {
      const burst = Math.min(n - 1, Math.round(n * burstRatio));
      const peak = new Array<number>(burst).fill(Math.floor(span / 2));
      return [...spread(n - burst), ...peak].sort((a, b) => a - b);
    }
  }
}
