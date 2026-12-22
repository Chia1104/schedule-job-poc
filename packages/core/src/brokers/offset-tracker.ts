/**
 * Kafka 只能提交「到這裡為止都做完了」。並行處理時完成順序會亂，
 * 所以只提交到最小的未完成 offset，否則當機會遺失前面還沒做完的訊息。
 */
export class OffsetTracker {
  #partitions = new Map<number, { inFlight: Set<bigint>; highest: bigint; committed: bigint }>();

  /**
   * 回傳 false 代表這筆已經交付過，不必再處理。分區指派更新時，
   * client 偶爾會退回上次提交的位置重讀，即使分區一直屬於同一個 consumer。
   */
  start(partition: number, offset: bigint): boolean {
    let state = this.#partitions.get(partition);
    if (!state) {
      state = { inFlight: new Set(), highest: -1n, committed: offset };
      this.#partitions.set(partition, state);
    }
    if (offset <= state.highest) return false;
    state.inFlight.add(offset);
    state.highest = offset;
    return true;
  }

  done(partition: number, offset: bigint): void {
    this.#partitions.get(partition)?.inFlight.delete(offset);
  }

  /** 可以往前提交、但還沒提交成功的位置（下一個要讀的 offset） */
  committable(): { partition: number; offset: bigint }[] {
    const result: { partition: number; offset: bigint }[] = [];
    for (const [partition, state] of this.#partitions) {
      let next = state.highest + 1n;
      for (const offset of state.inFlight) if (offset < next) next = offset;
      if (next > state.committed) result.push({ partition, offset: next });
    }
    return result;
  }

  /** 提交成功後才呼叫；失敗時不呼叫，下一輪自然會再試 */
  markCommitted(offsets: readonly { partition: number; offset: bigint }[]): void {
    for (const { partition, offset } of offsets) {
      const state = this.#partitions.get(partition);
      if (state && offset > state.committed) state.committed = offset;
    }
  }

  /** 分區被收回後忘掉它的進度，重新取得時從 group 已提交的位置開始 */
  retain(partitions: ReadonlySet<number>): void {
    for (const partition of this.#partitions.keys()) {
      if (!partitions.has(partition)) this.#partitions.delete(partition);
    }
  }
}
