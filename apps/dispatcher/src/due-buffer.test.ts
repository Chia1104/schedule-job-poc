import { taskSchema } from '@poc/contracts';
import { describe, expect, it } from 'vitest';
import { DueBuffer } from './due-buffer.ts';
import type { DueSchedule } from './schedules.ts';

const at = (id: number, dueAt: number, version = 1): DueSchedule => ({
  id, dueAt, version, kind: 'cron', expr: '* * * * *', timezone: 'UTC', fanout: 1, overlap: 'allow', task: taskSchema.parse({}),
});
const ids = (items: DueSchedule[]) => items.map((i) => i.id);

describe('DueBuffer', () => {
  it('依到期時間取出，尊重數量上限', () => {
    const b = new DueBuffer();
    b.append([at(1, 10), at(2, 20), at(3, 30)]);
    b.insert(at(4, 15));
    expect(ids(b.takeDue(25, 2))).toEqual([1, 4]);
    expect(ids(b.takeDue(25, 10))).toEqual([2]);
    expect(b.peek()).toBe(30);
  });

  it('使用者改時間後，舊的時間不會觸發', () => {
    const b = new DueBuffer();
    b.append([at(1, 10)]);
    b.apply({ ...at(1, 0, 2), dueAt: 50 }, 100);
    expect(b.takeDue(20, 10)).toEqual([]);
    expect(b.takeDue(50, 10)).toMatchObject([{ id: 1, version: 2 }]);
  });

  it('停用後不再觸發，重讀到舊版本也不會重複加入', () => {
    const b = new DueBuffer();
    b.append([at(1, 10), at(2, 10, 3)]);
    b.apply({ ...at(1, 0, 2), dueAt: null }, 100);
    b.apply({ ...at(2, 0, 3), dueAt: 10 }, 100);
    expect(ids(b.takeDue(10, 10))).toEqual([2]);
  });
});
