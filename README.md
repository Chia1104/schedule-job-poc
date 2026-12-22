# 排程調度 PoC

把「排程與派發」「訊息佇列」「執行」拆成三層，每一層都有幾種可以替換的實作。從前端調整架構、流量與參數，用同一把尺比較速度、準點程度、用量，以及當機時的表現。

## 啟動

需要 Node 24.6 以上、pnpm、Docker（記憶體至少 6 GB）。

```bash
pnpm install
pnpm infra:up     # Postgres、Redis、RabbitMQ、Kafka、ElasticMQ
pnpm dev          # 前端 http://127.0.0.1:5273，API http://127.0.0.1:4100
```

- **排程**頁：編輯 cron、固定間隔或單次排程，選一組架構讓它真的跑起來。運轉中也能改。
- **實驗**頁：選情境、勾選要比較的架構，依序執行並比較。

不開瀏覽器也能跑，結果同樣會出現在實驗頁：

```bash
pnpm bench --scenario=slow-io --queues=rabbitmq --scaling=queue-depth,cpu
```

其他指令：`pnpm test`（單元測試）、`pnpm test:integration`（七種佇列對真實服務跑同一組測試）、`pnpm infra:down`（停止）、`pnpm infra:reset`（連資料一起刪除）。

## 架構

```
apps/web         React SPA。src/ui 是加上 Tailwind 樣式的 ui-sdk 元件，頁面只負責組合
apps/api         Nest：排程 CRUD、實驗執行器、supervisor（啟動行程、擴縮容、量測）
apps/dispatcher  派發層，獨立行程，1–6 個節點
apps/worker      執行層，獨立行程，1–24 個
packages/core       佇列 adapter、資料庫、下次觸發時間
packages/contracts  前後端共用的 zod schema、預設值、情境
```

`apps/api` 裡的 supervisor 扮演正式環境中 Kubernetes 加 KEDA 的角色：派發節點與 Worker 都是真正的 OS 行程，擴容時會付出真實的啟動成本，故障注入也是真的 `SIGKILL`。

### 派發層

| 策略 | 做法 | 取捨 |
|---|---|---|
| PG 輪詢 | 每個節點用 `FOR UPDATE SKIP LOCKED` 搶一批到期排程 | 元件最少、多節點同時工作；精度受掃描間隔限制 |
| Redis 時間索引 | 到期時間放 ZSET，Lua 原子認領，Postgres 是真實來源 | 掃描不打資料庫；多一份需要同步的副本 |
| PG 預載 | advisory lock 選出 leader，提前載入記憶體、準點發射 | 最準時；只有一個節點在派發 |

### 佇列層

RabbitMQ、Kafka、SQS（以 ElasticMQ 模擬），以及 Redis 和 Postgres 各兩種：

| | 自己實作 | 現成的 Job 函式庫 |
|---|---|---|
| Redis | Redis Streams | BullMQ |
| Postgres | Postgres 佇列（一張表加 `SKIP LOCKED`） | pg-boss |

BullMQ 與 pg-boss 自己也有 cron 功能，這裡只用它們的佇列，排程仍由派發層負責，比較才有同樣的基準。

全部實作 [`Broker`](packages/core/src/brokers/types.ts) 這個介面，要加新的佇列只需要再寫一個 adapter。

### 執行層

| 擴展依據 | 規則 |
|---|---|
| 佇列深度 | `ceil(深度 / 每個 Worker 的目標深度)` |
| CPU | `ceil(目前數量 × 平均 CPU / 目標 CPU)`，與 HPA 相同 |
| 固定 | 不擴縮容 |

擴容立即生效；縮容要等冷卻時間內的建議都低於現況。

### 交付保證

至少一次，加上冪等寫入：

- 派發端先寫佇列、佇列確認後才推進下次時間。中途當機會重送，不會漏掉。
- Worker 先寫入結果、成功後才確認訊息。
- `executions` 的主鍵是（排程、到期時間、序號），重送只留一筆，並累計次數，也就是結果裡的「重複」。重複代表業務邏輯真的多跑了一次，所以業務端仍需要自己的冪等設計。
- 錯過的觸發不逐一補跑：恢復後補一次，再從當下計算下一次。

## 量測方式

- 一次只跑一組。每輪之前先 `VACUUM`，等 Worker 和派發節點就緒才開始計時。
- CPU 是累計值的差：Node 行程取自 `process.cpuUsage()`，容器取自 Docker API。API 本身不計入。
- 每個容器限制 2 核心。healthcheck 只在啟動期執行，否則 RabbitMQ 與 Kafka 的檢查指令會一直啟動 VM，把 CPU 算進佇列。
- 「Worker 秒」是每個 Worker 存活時間的總和，最接近雲端帳單。

## 本機結果

Apple Silicon 12 核心，2026-12-22，預設參數（每個 Worker 並行 20、最多 12 個 Worker）。除了 5,000 筆突發是三次的中位數，其餘都是單次結果。

### 擴展依據：差距最大的一項

2,000 個 Job 同時到期，每個等待 400 ms（RabbitMQ、PG 輪詢）：

| 依據 | 清空 | Worker 峰值 | Worker 秒 |
|---|---|---|---|
| 佇列深度 | **5.2 s** | 10 | 46.9 |
| CPU | 41.1 s | 1 | 41.3 |

Job 都在等 I/O，CPU 很低，所以依 CPU 擴展從頭到尾沒有擴容。兩者付出的 Worker 秒相近，等待時間卻差 8 倍。換成 CPU 密集的 Job（3,000 個，約 10 ms），差距縮小為 3.8 s 對 6.0 s。

### 派發策略：影響準點程度

15 秒內平均到期 3,000 個 Job（RabbitMQ）：

| 策略 | 派發 p99 | 端到端 p50 | PG 交易 |
|---|---|---|---|
| PG 輪詢（200 ms） | 216 ms | 164 ms | 975 |
| Redis 時間索引（200 ms） | 217 ms | 164 ms | 954 |
| PG 預載 | **1 ms** | **31 ms** | 5,834 |

輪詢的延遲上限就是掃描間隔。預載幾乎準點，代價是到期時間分散時無法合併寫入，交易數約 6 倍。Redis 時間索引在這個規模沒有優勢，因為瓶頸是掃描間隔，不是查詢。

派發節點被強制終止時，三種策略都沒有遺失，派發 p99 維持在 205–220 ms。

### 佇列：整點突發

| 佇列 | 5,000 個：清空 | 30,000 個：清空 | CPU/Job（30,000） | PG 交易（30,000） | 重複 |
|---|---|---|---|---|---|
| RabbitMQ | 2.1 s | 7.7 s | 0.67 ms | 22,565 | 0 |
| Redis Streams | 2.1 s | 7.4 s | 0.61 ms | 23,150 | 0 |
| Postgres 佇列 | 2.2 s | 8.3 s | 0.88 ms | 59,772 | 0 |
| BullMQ | 2.3 s | 8.6 s | 0.79 ms | 19,308 | 0 |
| pg-boss | 2.7 s | 11.1 s | 0.93 ms | 22,797 | 0 |
| SQS (ElasticMQ) | 2.3 s | 9.2 s | 1.88 ms | 16,128 | 0 |
| Kafka | 3.2 s | 8.9 s | 0.61 ms | 20,462 | 約 20 |

在這個規模，瓶頸是 Worker 的總並行數，不是佇列。Kafka 每次擴容多花約 1 秒搬移分區，量越大占比越小。Postgres 佇列的速度跟得上，但資料庫交易數約 2.6 倍。

BullMQ 比直接用 Redis Streams 慢一成左右，換到內建的重試、延遲、優先序和自動續約。pg-boss 在 30,000 筆時最慢，但 Postgres 的 CPU 與自製佇列相近（16.5 s 對 15.4 s）。突發剛開始時 Postgres 的 2 核心用滿，派發 p99 拉長到 2.1 s；後段降到約 1.2 核心，推測是整批取件讓部分並行閒置。它也會保留完成紀錄（預設 7 天），資料表要預留空間。

pg-boss 的兩個設定影響很大，導入時要留意：

- **大型佇列開 `partition: true`**。所有佇列預設共用一張表，新建立的佇列還沒有統計資料，查詢計畫會掃過整個佇列。1 萬筆從 32 s 降到 6.2 s。
- **批次取件（`batchSize: 10`）**。再從 6.2 s 降到 4.1 s，交易數剩約三分之一。代價是整批做完才取下一批，Job 時間差異大時並行會閒置，Worker 當機時重複的 Job 也較多。

### Worker 當機

流量進行中 `SIGKILL` 一個 Worker（「失聯後重送」設為 10 秒）：

| 佇列 | 端到端 p99 | 重複 | 遺失 |
|---|---|---|---|
| RabbitMQ | 2.3 s | 1 | 0 |
| Redis Streams | 2.3 s | 0 | 0 |
| Postgres 佇列 | 2.0 s | 0 | 0 |
| BullMQ | 1.9 s | 0 | 0 |
| pg-boss | 2.6 s | 8 | 0 |
| Kafka | 13.0 s | 34 | 0 |

RabbitMQ 靠斷線偵測，立即重送。其他佇列要等逾時，但只有當機 Worker 手上的約 20 個 Job 受影響。Kafka 不同：該 Worker 擁有的整個分區都停住，直到 session 逾時。

## 部署到 Azure

| 本專案 | Azure 對應 | 注意 |
|---|---|---|
| SQS | **Service Bus** 佇列，或較陽春的 Storage Queue | 需要新的 adapter |
| RabbitMQ | 沒有第一方託管服務，自己架在 AKS 或改用 Service Bus | |
| Kafka | Event Hubs 的 Kafka 端點（Standard 以上） | 本專案用 KIP-848，官方文件沒有寫明支援，需實測 |
| BullMQ、Redis Streams | Azure Managed Redis | 預設是叢集。BullMQ 的 prefix 要改成 `{…}` hash tag，淘汰政策要是 `noeviction` |
| pg-boss、Postgres 佇列 | Azure Database for PostgreSQL | LISTEN/NOTIFY 要直連 5432，不能走 6432 的 PgBouncer transaction 模式 |
| supervisor | AKS 的 KEDA 附加元件 | 反應比本專案慢很多，見下方「在 Kubernetes 上驗證」 |

Service Bus 模擬器最多 10 個連線，也不保存資料，只夠驗證功能。效能要用真的 namespace 測。

## 在 Kubernetes 上驗證

派發節點與 Worker 是真的 Pod，由真的 KEDA 擴縮；資料庫與佇列留在叢集外，對應 Azure 的託管服務。

```bash
pnpm k8s:setup           # 安裝 KEDA 2.19（與 AKS 1.36 的附加元件同版）並建置映像檔
pnpm k8s:bench scale     # 約 1.5 分鐘
pnpm k8s:bench disrupt   # 約 1.5 分鐘
```

預設使用 `orbstack` context，可用環境變數 `KUBE_CONTEXT`、`IMAGE`、`INFRA_HOST` 更換。

### 整點突發

2,000 個 Job 同時到期，每個等待 400 ms，最多 10 個 Worker。各跑兩次：

| 設定 | RabbitMQ 清空 | pg-boss 清空 | 開始擴容 |
|---|---|---|---|
| 本專案的 supervisor（對照） | 5.2 s | | 約 1 s |
| KEDA 預設，常駐 1 個 | 19.8–20.8 s | 22.1 s | 12–13 s |
| 平時縮到 0 | 22.9–34.4 s | | 12–13 s |
| 放寬 HPA 擴容速度 | 15.8–16.3 s | | 12 s |
| **整點前用 cron trigger 預先擴容** | **4.5 s** | **5.0–5.1 s** | 已就緒 |

- HPA 每 15 秒才同步一次，所以要等 12–13 秒才開始擴容，Pod 啟動只占 2–3 秒。KEDA 的 `pollingInterval` 只影響 0 到 1，調低它幫不上 1 到 N。
- 預設每 15 秒最多翻倍或加 4 個 Pod，取較大者，所以 1 個 Worker 不會直接跳到 10 個。`behavior.scaleUp` 可以放寬。
- 整點流量可以預期，同時掛佇列深度與 cron 兩個 trigger 效果最好。KEDA 會取兩者中較大的數量。

### Pod 中斷

| 情況 | RabbitMQ | pg-boss |
|---|---|---|
| 流量中縮容 6→1 | 無遺失、無重複 | 無遺失、無重複 |
| 流量中滾動更新 | 最慢 0.9 s，無重複 | 最慢 0.9 s，無重複 |
| `SIGKILL` 一個 Pod | 最慢 0.9 s | 最慢 12.6 s，偶有重複 |
| 25 s 的 Job，寬限期 5 s，中途更新 | 47.5–47.8 s（中斷後重做） | 56.6–58.2 s（中斷後重做） |
| 25 s 的 Job，寬限期 60 s，中途更新 | 29.6–30.2 s | 29.9–30.4 s |

`terminationGracePeriodSeconds` 要大於最長的 Job（預設 30 秒），否則每次部署或縮容都會讓它從頭來過。

本機測不到的：節點不足時開新 VM 的時間、從 ACR 拉映像檔的時間、跨節點網路延遲。

## 解讀時的限制

- 所有東西在同一台機器上，沒有網路延遲，也沒有多副本。Kafka 與 RabbitMQ 叢集的複寫成本不在數字裡。
- SQS 是 ElasticMQ 模擬的。批次與可見性逾時的行為相同，延遲、吞吐量與費用都不代表 AWS。
- Worker 啟動約需數百毫秒。換成 Pod 通常是數秒到數十秒，擴容的空窗會更明顯，可以調高「最少 Worker」觀察差異。
- Kafka 使用 4.x 的新版 consumer group 協定（KIP-848）。「失聯後重送」對應它的 session timeout。
- Redis Streams、SQS、Postgres 佇列的重送時限不會自動延長，Job 的執行時間要短於「失聯後重送」，否則會重複執行。RabbitMQ 靠連線，Kafka、BullMQ、pg-boss 靠心跳或自動續約，不受此限。pg-boss 的心跳最短 10 秒，設得更低時以 10 秒計。
