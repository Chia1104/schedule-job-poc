import { describe, expect, it } from 'vitest';
import { OffsetTracker } from './offset-tracker.ts';

describe('OffsetTracker', () => {
  it('只提交到最小的未完成 offset', () => {
    const t = new OffsetTracker();
    for (const o of [10n, 11n, 12n]) t.start(0, o);
    t.done(0, 11n);
    t.done(0, 12n);
    expect(t.committable()).toEqual([]);
    t.done(0, 10n);
    expect(t.committable()).toEqual([{ partition: 0, offset: 13n }]);
  });

  it('提交失敗時保留位置，成功後才往前', () => {
    const t = new OffsetTracker();
    t.start(0, 5n);
    t.done(0, 5n);
    const offsets = t.committable();
    expect(t.committable()).toEqual(offsets);
    t.markCommitted(offsets);
    expect(t.committable()).toEqual([]);
  });

  it('同一個分區退回重讀時略過已交付的，收回再取得後則重新接受', () => {
    const t = new OffsetTracker();
    expect(t.start(0, 5n)).toBe(true);
    expect(t.start(0, 6n)).toBe(true);
    expect(t.start(0, 5n)).toBe(false);
    expect(t.start(0, 7n)).toBe(true);
    t.retain(new Set());
    expect(t.start(0, 5n)).toBe(true);
  });

  it('分區被收回後不再提交', () => {
    const t = new OffsetTracker();
    t.start(0, 1n);
    t.start(1, 1n);
    t.done(0, 1n);
    t.done(1, 1n);
    t.retain(new Set([1]));
    expect(t.committable()).toEqual([{ partition: 1, offset: 2n }]);
  });
});
