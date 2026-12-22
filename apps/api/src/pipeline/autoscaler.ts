import type { PipelineConfig } from '@poc/contracts';

type WorkerConfig = PipelineConfig['workers'];

export interface ScaleSignal {
  now: number;
  /** 佇列裡尚未完成的訊息數 */
  depth: number;
  workers: number;
  /** 每個 Worker 的平均 CPU（%）；剛啟動還沒有數據時為 null */
  cpuPercent: number | null;
}

/** 與 Kubernetes HPA 相同：偏差在 10% 以內不調整，避免來回震盪 */
const CPU_TOLERANCE = 0.1;

/** 依當下訊號算出需要幾個 Worker，尚未考慮冷卻時間 */
export function recommend(config: WorkerConfig, signal: ScaleSignal): number {
  const clamp = (n: number) => Math.min(config.max, Math.max(config.min, n));
  switch (config.scaling) {
    case 'fixed':
      return config.min;
    case 'queue-depth':
      return clamp(Math.ceil(signal.depth / config.targetDepth));
    case 'cpu': {
      if (signal.cpuPercent === null) return clamp(signal.workers);
      const ratio = signal.cpuPercent / config.targetCpu;
      if (Math.abs(ratio - 1) <= CPU_TOLERANCE) return clamp(signal.workers);
      return clamp(Math.ceil(signal.workers * ratio));
    }
  }
}

/** 擴容立即生效；縮容要等冷卻時間內的建議都低於現況 */
export class Autoscaler {
  #history: { at: number; value: number }[] = [];
  readonly #config: WorkerConfig;

  constructor(config: WorkerConfig) {
    this.#config = config;
  }

  decide(signal: ScaleSignal): number {
    const value = recommend(this.#config, signal);
    if (this.#config.scaling === 'fixed') return value;
    this.#history.push({ at: signal.now, value });
    const cutoff = signal.now - this.#config.cooldownSec * 1000;
    this.#history = this.#history.filter((h) => h.at >= cutoff);
    if (value >= signal.workers) return value;
    const highest = Math.max(...this.#history.map((h) => h.value));
    return Math.min(signal.workers, highest);
  }
}
