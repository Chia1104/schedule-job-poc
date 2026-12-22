export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Group commit：上一批還在寫入時先累積，寫完立刻送出下一批。
 * 低流量時沒有額外延遲，高流量時自然合併成大批次。
 */
export class MicroBatcher<T> {
  #pending: { item: T; resolve: () => void; reject: (error: unknown) => void }[] = [];
  #active = 0;
  readonly #flush: (items: T[]) => Promise<void>;
  readonly #maxBatch: number;
  readonly #parallel: number;

  constructor(flush: (items: T[]) => Promise<void>, options: { maxBatch: number; parallel?: number }) {
    this.#flush = flush;
    this.#maxBatch = options.maxBatch;
    this.#parallel = options.parallel ?? 1;
  }

  add(item: T): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#pending.push({ item, resolve, reject });
      // 同一輪 event loop 進來的項目合併成一批
      setImmediate(() => this.#pump());
    });
  }

  #pump(): void {
    while (this.#active < this.#parallel && this.#pending.length > 0) {
      const batch = this.#pending.splice(0, this.#maxBatch);
      this.#active += 1;
      this.#flush(batch.map((p) => p.item))
        .then(
          () => batch.forEach((p) => p.resolve()),
          (error: unknown) => batch.forEach((p) => p.reject(error)),
        )
        .finally(() => {
          this.#active -= 1;
          this.#pump();
        });
    }
  }
}

/** 限制同時處理數，並能等到全部處理完。拉取式佇列靠 free 決定一次拿幾筆。 */
export class Slots {
  readonly #size: number;
  #used = 0;
  #waiters: (() => void)[] = [];

  constructor(size: number) {
    this.#size = size;
  }

  get free(): number {
    return this.#size - this.#used;
  }

  /** 啟動工作並占用一個位置；fn 自己要處理錯誤 */
  run(fn: () => Promise<void>): void {
    this.#used += 1;
    fn()
      .catch((error: unknown) => console.error('[slots] 未處理的錯誤', error))
      .finally(() => {
        this.#used -= 1;
        this.#wake();
      });
  }

  async waitFree(): Promise<void> {
    while (this.free <= 0) await this.#changed();
  }

  async drain(): Promise<void> {
    while (this.#used > 0) await this.#changed();
  }

  #changed(): Promise<void> {
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  #wake(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
  }
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

export async function mapLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  const lane = async () => {
    while (index < items.length) await fn(items[index++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}
