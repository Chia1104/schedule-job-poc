import { expect, it } from 'vitest';
import { niceTicks } from './scale.ts';

it.each([[7], [2470], [0.8], [5000], [12]])('niceTicks(%d) 從 0 開始並涵蓋最大值', (max) => {
  const ticks = niceTicks(max);
  expect(ticks[0]).toBe(0);
  expect(ticks.at(-1)).toBeGreaterThanOrEqual(max);
  expect(ticks.length).toBeLessThanOrEqual(6);
});

it.each([[1, [0, 1]], [2, [0, 1, 2]], [4, [0, 2, 4]]])('計數型的 niceTicks(%d) 只有整數刻度', (max, expected) => {
  expect(niceTicks(max, 3, 1)).toEqual(expected);
});
