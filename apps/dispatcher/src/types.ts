export interface TickResult {
  dispatched: number;
  /** 距離下一次 tick 的毫秒數；0 代表還有工作，立刻繼續 */
  waitMs: number;
}

export interface DispatchStrategy {
  init(): Promise<void>;
  tick(): Promise<TickResult>;
  /** 是否正在負責派發（待命節點為 false） */
  isActive(): boolean;
  close(): Promise<void>;
}
