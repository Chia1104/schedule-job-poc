import { workloadSchema } from '@poc/contracts';
import { describe, expect, it } from 'vitest';
import { arrivalOffsets } from './arrivals.ts';

describe('arrivalOffsets', () => {
  it.each(['burst', 'steady', 'steady-burst'] as const)('%s 的筆數正確且從 0 開始遞增', (pattern) => {
    const offsets = arrivalOffsets(workloadSchema.parse({ pattern, schedules: 1000, durationSec: 10 }));
    expect(offsets).toHaveLength(1000);
    expect(offsets[0]).toBe(0);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    expect(offsets.at(-1)).toBeLessThan(10_000);
  });

  it('steady-burst 依比例集中在中間點', () => {
    const offsets = arrivalOffsets(
      workloadSchema.parse({ pattern: 'steady-burst', schedules: 100, durationSec: 10, burstRatio: 0.6 }),
    );
    expect(offsets.filter((o) => o === 5000).length).toBeGreaterThanOrEqual(60);
  });
});
