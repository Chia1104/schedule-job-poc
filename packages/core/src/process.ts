import type { ProcessConfig, ProcessMessage, ProcessStats } from '@poc/contracts';

const STATS_INTERVAL_MS = 500;

export interface ChildRuntime {
  config: ProcessConfig;
  ready(): void;
}

/**
 * dispatcher 與 worker 共用的行程外殼：讀設定、回報用量、處理關閉訊號。
 * 正式環境中這是 Kubernetes 加 metrics exporter 的工作，PoC 用 IPC 代替。
 */
export async function runChildProcess(
  start: (runtime: ChildRuntime) => Promise<{
    stats(): Pick<ProcessStats, 'processed' | 'inFlight' | 'active'>;
    stop(): Promise<void>;
  }>,
): Promise<void> {
  const raw = process.env.POC_CONFIG;
  if (!raw) throw new Error('缺少 POC_CONFIG，這個行程應由 API 啟動');
  const config = JSON.parse(raw) as ProcessConfig;
  // 在 Kubernetes 裡所有 Pod 共用同一份設定，名稱改用 Pod 名稱
  config.name = process.env.POD_NAME ?? config.name;
  const send = (message: ProcessMessage) =>
    new Promise<void>((resolve) => {
      if (!process.connected) return resolve();
      process.send!(message, undefined, undefined, () => resolve());
    });

  const fail = async (error: unknown) => {
    console.error(`[${config.name}]`, error);
    await send({ type: 'fatal', error: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  };
  process.on('uncaughtException', (e) => void fail(e));
  process.on('unhandledRejection', (e) => void fail(e));
  // API 消失時跟著結束，不留下孤兒行程
  process.on('disconnect', () => process.exit(0));

  const app = await start({ config, ready: () => void send({ type: 'ready' }) });

  const report = () => {
    const { user, system } = process.cpuUsage();
    return send({ type: 'stats', cpuUs: user + system, rssBytes: process.memoryUsage.rss(), ...app.stats() });
  };
  const timer = setInterval(() => void report(), STATS_INTERVAL_MS);

  let stopping = false;
  process.on('SIGTERM', () => {
    if (stopping) return;
    stopping = true;
    app
      .stop()
      .then(async () => {
        clearInterval(timer);
        await report();
        process.exit(0);
      })
      .catch(fail);
  });
}
