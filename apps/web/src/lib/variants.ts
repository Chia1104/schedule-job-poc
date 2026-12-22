import type { PipelineConfig } from '@poc/contracts';
import { QUEUE_LABEL, SCALING_LABEL, STRATEGY_LABEL, defaultPipeline } from '@poc/contracts';

/** 架構名稱：先寫三層的選擇，再列出與預設值不同的參數，讓同架構不同參數也能分辨 */
export function labelVariant({ dispatcher: d, queue: q, workers: w }: PipelineConfig): string {
  const base = defaultPipeline();
  const parts = [STRATEGY_LABEL[d.strategy], QUEUE_LABEL[q.kind], SCALING_LABEL[w.scaling]];
  const tweaks: string[] = [];
  if (d.replicas !== base.dispatcher.replicas) tweaks.push(`派發×${d.replicas}`);
  if (d.tickMs !== base.dispatcher.tickMs && d.strategy !== 'pg-lookahead') tweaks.push(`掃描 ${d.tickMs}ms`);
  if (d.batchSize !== base.dispatcher.batchSize) tweaks.push(`批次 ${d.batchSize}`);
  if (d.misfireSec !== base.dispatcher.misfireSec) tweaks.push(`遲到 ${d.misfireSec}s 略過`);
  if (d.lookaheadMs !== base.dispatcher.lookaheadMs && d.strategy === 'pg-lookahead') tweaks.push(`預載 ${d.lookaheadMs}ms`);
  if (q.partitions !== base.queue.partitions && q.kind === 'kafka') tweaks.push(`${q.partitions} 分區`);
  if (q.fetchSize !== base.queue.fetchSize && q.kind === 'pg-boss') tweaks.push(`取件 ${q.fetchSize}`);
  if (q.redeliverySec !== base.queue.redeliverySec && q.kind !== 'rabbitmq') tweaks.push(`重送 ${q.redeliverySec}s`);
  if (w.scaling === 'fixed') tweaks.push(`${w.min} 個`);
  else if (w.min !== base.workers.min || w.max !== base.workers.max) tweaks.push(`${w.min}–${w.max} 個`);
  if (w.concurrency !== base.workers.concurrency) tweaks.push(`並行 ${w.concurrency}`);
  if (w.scaling === 'queue-depth' && w.targetDepth !== base.workers.targetDepth) tweaks.push(`深度 ${w.targetDepth}`);
  if (w.scaling === 'cpu' && w.targetCpu !== base.workers.targetCpu) tweaks.push(`CPU ${w.targetCpu}%`);
  return [parts.join(' / '), tweaks.join('、')].filter(Boolean).join('，').slice(0, 60);
}
