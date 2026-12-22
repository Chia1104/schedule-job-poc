import type { ChildProcess } from 'node:child_process';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { ProcessConfig, ProcessMessage, ProcessStats } from '@poc/contracts';

const ENTRY = {
  dispatcher: fileURLToPath(import.meta.resolve('@poc/dispatcher/main')),
  worker: fileURLToPath(import.meta.resolve('@poc/worker/main')),
};
const READY_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 15_000;

export class ManagedProcess {
  readonly name: string;
  readonly ready: Promise<void>;
  readonly exited: Promise<void>;
  readonly spawnedAt = Date.now();
  exitedAt: number | null = null;
  stopping = false;
  isReady = false;
  stats: ProcessStats = { cpuUs: 0, rssBytes: 0, processed: 0, inFlight: 0, active: false };
  /** 最近一次回報期間的 CPU 使用率（%） */
  cpuPercent: number | null = null;
  #statsAt = 0;
  #child: ChildProcess;

  constructor(role: keyof typeof ENTRY, config: ProcessConfig, onUnexpectedExit: (p: ManagedProcess, reason: string) => void) {
    this.name = config.name;
    this.#child = fork(ENTRY[role], { env: { ...process.env, POC_CONFIG: JSON.stringify(config) } });
    let fatal: string | null = null;

    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.name} 啟動逾時`)), READY_TIMEOUT_MS);
      this.#child.on('message', (message: ProcessMessage) => {
        if (message.type === 'ready') {
          clearTimeout(timer);
          this.isReady = true;
          resolve();
        } else if (message.type === 'stats') this.#onStats(message);
        else fatal = message.error;
      });
      this.#child.once('exit', () => {
        clearTimeout(timer);
        reject(new Error(`${this.name} 啟動失敗：${fatal ?? '行程提前結束'}`));
      });
    });
    // 擴容途中的失敗由 onUnexpectedExit 處理，不一定有人 await ready
    this.ready.catch(() => {});

    this.exited = new Promise((resolve) => {
      this.#child.once('exit', (code, signal) => {
        this.exitedAt = Date.now();
        this.stats = { ...this.stats, rssBytes: 0, inFlight: 0, active: false };
        if (!this.stopping) onUnexpectedExit(this, fatal ?? signal ?? `exit ${code}`);
        resolve();
      });
    });
  }

  get alive(): boolean {
    return this.exitedAt === null;
  }

  kill(): void {
    this.#child.kill('SIGKILL');
  }

  async stop(): Promise<void> {
    if (!this.alive) return;
    this.stopping = true;
    this.#child.kill('SIGTERM');
    const timer = setTimeout(() => this.kill(), STOP_TIMEOUT_MS);
    await this.exited;
    clearTimeout(timer);
  }

  #onStats(stats: ProcessStats): void {
    const now = Date.now();
    if (this.#statsAt > 0) {
      this.cpuPercent = (stats.cpuUs - this.stats.cpuUs) / 10 / (now - this.#statsAt);
    }
    this.stats = stats;
    this.#statsAt = now;
  }
}
