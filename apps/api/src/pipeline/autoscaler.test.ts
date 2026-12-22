import { defaultPipeline } from '@poc/contracts';
import { describe, expect, it } from 'vitest';
import { Autoscaler, recommend } from './autoscaler.ts';

const config = (over: Partial<ReturnType<typeof defaultPipeline>['workers']>) => ({ ...defaultPipeline().workers, ...over });

describe('recommend', () => {
  it('佇列深度除以每個 Worker 的目標，並限制在上下限內', () => {
    const c = config({ min: 1, max: 10, targetDepth: 100 });
    expect(recommend(c, { now: 0, depth: 0, workers: 3, cpuPercent: null })).toBe(1);
    expect(recommend(c, { now: 0, depth: 450, workers: 1, cpuPercent: null })).toBe(5);
    expect(recommend(c, { now: 0, depth: 99_999, workers: 1, cpuPercent: null })).toBe(10);
  });

  it('I/O 型任務塞滿佇列但 CPU 很低時，依 CPU 擴展不會擴容', () => {
    const c = config({ scaling: 'cpu', min: 1, max: 10, targetCpu: 60 });
    expect(recommend(c, { now: 0, depth: 50_000, workers: 1, cpuPercent: 8 })).toBe(1);
    expect(recommend(c, { now: 0, depth: 50_000, workers: 2, cpuPercent: 100 })).toBe(4);
  });
});

describe('Autoscaler', () => {
  it('立即擴容，冷卻時間過後才縮容', () => {
    const scaler = new Autoscaler(config({ min: 1, max: 10, targetDepth: 100, cooldownSec: 5 }));
    expect(scaler.decide({ now: 0, depth: 800, workers: 1, cpuPercent: null })).toBe(8);
    expect(scaler.decide({ now: 3000, depth: 0, workers: 8, cpuPercent: null })).toBe(8);
    expect(scaler.decide({ now: 6000, depth: 0, workers: 8, cpuPercent: null })).toBe(1);
  });
});
