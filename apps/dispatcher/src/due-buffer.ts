import type { ChangedSchedule, DueSchedule } from './schedules.ts';

/** 依到期時間排序的記憶體緩衝。被更新或移除的項目留在陣列裡，取出時再略過 */
export class DueBuffer {
  #sorted: DueSchedule[] = [];
  #head = 0;
  #current = new Map<number, DueSchedule>();

  get size(): number {
    return this.#current.size;
  }

  /** items 必須已依 dueAt 排序，且不早於緩衝裡已有的項目 */
  append(items: readonly DueSchedule[]): void {
    for (const item of items) {
      if (this.#current.has(item.id)) continue;
      this.#current.set(item.id, item);
      this.#sorted.push(item);
    }
  }

  insert(item: DueSchedule): void {
    this.#current.set(item.id, item);
    let low = this.#head;
    let high = this.#sorted.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.#sorted[mid]!.dueAt <= item.dueAt) low = mid + 1;
      else high = mid;
    }
    this.#sorted.splice(low, 0, item);
  }

  /** 套用使用者的修改，只處理比緩衝版本新的 */
  apply(change: ChangedSchedule, horizon: number): void {
    const known = this.#current.get(change.id);
    if (known && known.version >= change.version) return;
    this.#current.delete(change.id);
    if (change.dueAt !== null && change.dueAt <= horizon) this.insert({ ...change, dueAt: change.dueAt });
  }

  takeDue(now: number, limit: number): DueSchedule[] {
    const due: DueSchedule[] = [];
    while (this.#head < this.#sorted.length && due.length < limit) {
      const item = this.#sorted[this.#head]!;
      if (this.#current.get(item.id) !== item) {
        this.#head += 1;
        continue;
      }
      if (item.dueAt > now) break;
      this.#head += 1;
      this.#current.delete(item.id);
      due.push(item);
    }
    if (this.#head > 10_000) {
      this.#sorted = this.#sorted.slice(this.#head);
      this.#head = 0;
    }
    return due;
  }

  /** 下一個項目的到期時間；可能是已失效的項目，最多只是讓迴圈早醒一次 */
  peek(): number | null {
    return this.#sorted[this.#head]?.dueAt ?? null;
  }
}
