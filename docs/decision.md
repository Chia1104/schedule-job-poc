# 最後的選擇

## 建議

**PG 輪詢 + RabbitMQ + 依佇列深度擴縮，整點前用 cron 預先擴容。**

| 層 | 選擇 | 理由 | 依據 |
|---|---|---|---|
| 執行層 | **依佇列深度** | 慢速 I/O 下 5.2 秒清空，依 CPU 要 41.1 秒，Worker 用量卻相近 | [擴展依據](benchmarks.md#擴展依據影響最大) |
| 擴容時機 | **整點前 cron 預擴，平時依深度** | KEDA 預設約 20 秒清空，預擴 4.5 秒 | [Kubernetes](benchmarks.md#整點突發) |
| 派發層 | **PG 輪詢** | 元件最少，p99 約 0.2 秒，節點當機沒有遺失 | [派發策略](benchmarks.md#派發策略影響準點程度) |
| 佇列層 | **RabbitMQ** | 速度在前段，Worker 斷線立即重送，最慢的 Job 只有 2.4 秒 | [當機](benchmarks.md#當機) |

前三項的差距明確，可以直接定案。佇列層的差距最小，**維運成本和團隊熟悉度比速度重要**。

## 佇列在 Azure 上怎麼放

RabbitMQ 在 Azure 沒有第一方託管服務，所以部署時還要從下面三條路選一條：

| 做法 | 好處 | 代價 | 測過嗎 |
|---|---|---|---|
| **在 AKS 上自己架 RabbitMQ** | 和業務資料庫隔離，流量成長有餘裕，斷線立即重送 | 叢集、升級、備份都要自己管 | 單節點完整測過；三節點 quorum queue 測過效能 |
| **Service Bus** | 託管，有死信佇列、去重和延遲投遞 | 要寫 adapter，效能未知 | **沒有**，目前決定先不做 |
| **pg-boss** | 只要 Postgres，不多一個服務，可以和業務資料同一筆交易 | 佇列負載落在業務資料庫：同樣流量下 Postgres CPU 約為 RabbitMQ 的 2–4 倍，並行高時更多 | 本機與 Kubernetes 都測過 |

建議的判斷方式：

- **用 RabbitMQ**：佇列會給多個系統共用、尖峰會超過一萬筆、資料庫已經吃緊，或 Job 都是慢 API 而需要很高的並行。
- **用 pg-boss**：只有單一系統使用、尖峰在幾千筆以內，而且沒有人能維運 RabbitMQ。要依[取件方式](benchmarks.md#pg-boss-的取件方式)調整設定，否則流量很小也會吃掉近一個核心。
- **用 Service Bus**：想要隔離又不想自己維運，但要先寫 adapter 並補測。

三者共用同一個 `Broker` 介面，之後要換，派發層和執行層都不用改。

## 什麼情況換別的

| 情況 | 改用 | 原因 |
|---|---|---|
| 需要準點到毫秒 | 派發層用 PG 預載 | p99 從 216 ms 降到 1 ms，資料庫交易數約 6 倍 |
| 已經在用 Redis，又需要重試、優先序 | BullMQ | 速度接近 Redis Streams，功能內建。失聯要等逾時才重送 |
| 事件要重播，或有多個系統要讀同一份 | Kafka | 只拿來排 Job 不划算：Worker 當機時 p99 拉長到 13 秒，重複 34 筆 |
| Job 幾乎都是 CPU 運算 | 仍用佇列深度 | 依 CPU 較省 Worker 秒（32 對 42），但清空時間是 1.6 倍 |

沒有選的還有：

- **Redis 時間索引**：和 PG 輪詢一樣快，卻多一份資料要同步。排程多到掃描會拖累資料庫時才值得。
- **Redis Streams**：最快，但沒有自動續約、重試和延遲，這些都要自己寫。
- **自製 Postgres 佇列**：對照組。要用 Postgres 就用 pg-boss，不必自己維護。

## 上線前要做的事

**擴縮容**

- KEDA 同時掛兩個 trigger：佇列深度，以及整點前的 cron。
- 節點也要預留。Pod 開得再快，沒有節點可以放仍要等新 VM。
- 不要對整點敏感的工作縮到 0，實測要 23–34 秒才清空。

**可靠度**

- 業務端做好冪等。當機時做到一半的呼叫一定會重做，可以用（排程、到期時間、序號）當冪等鍵。
- `terminationGracePeriodSeconds` 設得比最長的 Job 還久，否則每次部署都會讓它從頭來過。
- 不能等的 Job 放在獨立的佇列，不要和整點批次排在一起。

**各佇列的設定**

| 用到 | 注意 |
|---|---|
| RabbitMQ | 用三節點 quorum queue；預設 30 分鐘沒有確認就會斷開，更長的 Job 要調整 `consumer_timeout` |
| pg-boss | 開 `partition: true`；HTTP 呼叫一次取 1 筆，並行高時不要開 NOTIFY；LISTEN/NOTIFY 要直連 5432，不能走 6432 的 PgBouncer transaction 模式；完成紀錄會佔空間 |
| BullMQ、Redis Streams | Azure Managed Redis 預設是叢集：BullMQ 的 prefix 要改成 `{…}` hash tag，淘汰政策要是 `noeviction` |
| Kafka | Event Hubs 的 Kafka 端點要 Standard 以上；本專案用新版 consumer 協定（KIP-848），官方文件沒有寫明支援，需實測 |
| Service Bus | 模擬器最多 10 個連線、不保存資料，只夠驗證功能，效能要用真的 namespace 測 |

## 還沒驗證的

1. **Service Bus**：依功能相近推論可以取代 RabbitMQ，沒有數據。
2. **真正的 AKS**：節點擴充、映像檔下載、跨節點網路延遲。
3. **長時間運轉**：每一輪最長約一分鐘，沒有測過數小時的穩定度與資料表膨脹。
