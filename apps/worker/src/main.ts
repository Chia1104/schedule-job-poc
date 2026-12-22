import { createBroker, createPool, runChildProcess } from '@poc/core';
import { createRecorder } from './recorder.ts';
import { runTask } from './task.ts';

/** 無狀態 Worker：拉取、執行、寫入結果、確認。任何時候都可以增減或強制終止。 */
await runChildProcess(async ({ config, ready }) => {
  const pool = createPool(2, 'poc-worker');
  const broker = await createBroker(config);
  const recorder = createRecorder(pool, config.name);
  let processed = 0;
  let inFlight = 0;

  const consumer = await broker.consume({
    concurrency: config.pipeline.workers.concurrency,
    consumerName: config.name,
    handler: async (message) => {
      inFlight += 1;
      try {
        const startedAt = Date.now();
        const succeeded = await runTask(message).then(
          () => true,
          () => false,
        );
        if (!succeeded && message.attempt < message.task.maxAttempts) {
          if (message.task.retryDelaySec > 0) await recorder.defer(message);
          else await broker.publish([{ ...message, attempt: message.attempt + 1 }]);
          return;
        }
        // 結果寫入成功後才確認訊息；寫入失敗會丟出例外，訊息交還佇列
        await recorder.record({ message, status: succeeded ? 'succeeded' : 'dead', startedAt, finishedAt: Date.now() });
        processed += 1;
      } finally {
        inFlight -= 1;
      }
    },
  });
  ready();

  return {
    stats: () => ({ processed, inFlight, active: true }),
    async stop() {
      await consumer.stop();
      await broker.close();
      await pool.end();
    },
  };
});
