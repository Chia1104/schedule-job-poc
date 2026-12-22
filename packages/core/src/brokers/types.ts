import type { JobMessage } from '@poc/contracts';

/** resolve 代表可以確認（ack）；reject 代表交還佇列重送 */
export type Handler = (message: JobMessage) => Promise<void>;

export interface Consumer {
  /** 停止拉取，等處理中的訊息完成並確認後才 resolve */
  stop(): Promise<void>;
}

export interface Broker {
  /** depth() 是否已包含「已送達但未確認」的訊息 */
  readonly depthIncludesInFlight: boolean;
  /** 建立 topic / queue，可重複呼叫 */
  setup(): Promise<void>;
  /** 佇列端確認持久化後才 resolve */
  publish(messages: readonly JobMessage[]): Promise<void>;
  consume(options: { concurrency: number; consumerName: string; handler: Handler }): Promise<Consumer>;
  depth(): Promise<number>;
  /** 刪除 topic / queue */
  teardown(): Promise<void>;
  close(): Promise<void>;
}

export interface BrokerOptions {
  queueName: string;
  redeliverySec: number;
  partitions: number;
  fetchSize: number;
}
