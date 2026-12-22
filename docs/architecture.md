# 架構設計

## 三層分工

```mermaid
flowchart TB
  UI["編輯介面與 API"] -- "排程設定" --> PG[("Postgres<br/>排程與執行結果")]
  PG -- "到期的排程" --> D["<b>派發層</b><br/>1–6 個節點"]
  D -- "展開成 Job" --> Q[["<b>佇列層</b><br/>七種可替換的佇列"]]
  Q -- "交付 Job" --> W["<b>執行層</b><br/>1–24 個 Worker"]
  W -- "寫入結果" --> PG
  Q -. "佇列深度" .-> S(["擴縮容"])
  S -. "增減數量" .-> W
```

| 層 | 負責 | 不負責 |
|---|---|---|
| 派發層 | 按時叫醒任務：找出到期的排程，寫進佇列 | 任何業務邏輯 |
| 佇列層 | 吸收整點突發，讓 Worker 依自己的速度消化 | 決定什麼時候該執行 |
| 執行層 | 執行 Job、記錄結果。無狀態，隨時可以增減 | 知道排程的存在 |

這樣拆的好處是**尖峰只會變成佇列裡的積壓**：派發節點只要寫得進佇列就不會被拖慢，執行能力則可以獨立擴充。

## 一個 Job 的旅程

```mermaid
sequenceDiagram
  participant P as Postgres
  participant D as 派發節點
  participant Q as 佇列
  participant W as Worker
  D->>P: 認領到期的排程
  D->>Q: 展開成 Job 並寫入
  Q-->>D: 確認已收下
  D->>P: 推進到下一次時間
  Q->>W: 交付 Job
  W->>W: 執行業務邏輯
  W->>P: 寫入結果
  W->>Q: 確認完成
```

兩個順序決定了「不會漏」：

1. **先寫佇列，後推進時間。** 派發節點在中間當機，排程仍是到期狀態，別的節點會再送一次。
2. **先寫結果，後確認訊息。** Worker 在中間當機，佇列會把 Job 交給別人重做。

代價是可能重複，也就是「至少一次」交付。介面上的三段延遲也對應這條路徑：

| 延遲 | 從 | 到 | 主要受什麼影響 |
|---|---|---|---|
| 派發 | 到期 | 寫入佇列 | 掃描間隔、每批排程數 |
| 排隊 | 寫入佇列 | 開始執行 | Worker 總並行數、擴容速度 |
| 執行 | 開始 | 完成 | Job 本身 |

## 派發層

三種策略共用同一段展開與推進邏輯，差別只在怎麼找到到期的排程。

| 策略 | 做法 | 優點 | 代價 |
|---|---|---|---|
| **PG 輪詢** | 每個節點每 200 ms 掃一次，用 `FOR UPDATE SKIP LOCKED` 各搶一批 | 元件最少，多節點同時工作 | 準點程度受掃描間隔限制 |
| **Redis 時間索引** | 到期時間放在 ZSET，用 Lua 原子認領，每秒從 Postgres 同步修改 | 掃描不打資料庫 | 多一份要同步的副本 |
| **PG 預載** | 用 advisory lock 選出 leader，把未來 5 秒的排程載入記憶體，準點發射 | 最準時 | 只有一個節點在派發，寫入較零碎 |

節點當機時的接手方式：

- **PG 輪詢**：交易回滾，鎖立即釋放，其他節點下一次掃描就會搶到。
- **Redis 時間索引**：認領紀錄 5 秒後過期，由其他節點重新認領。
- **PG 預載**：連線中斷時鎖就釋放，待命節點每 500 ms 嘗試一次成為 leader。

使用者改排程時會更新 `version`。派發節點推進時間前會核對 `version` 與到期時間，所以不會蓋掉剛改好的設定。

錯過的觸發不逐一補跑：恢復後補一次，再從當下計算下一次。若設定「遲到多久略過」，超過的連那一次也不補。

## 佇列層

| 佇列 | 確認寫入 | Worker 失聯後怎麼重送 | 特性 |
|---|---|---|---|
| RabbitMQ | publisher confirm | 斷線立即重送 | 推送模式，用 prefetch 控制並行 |
| Kafka | `acks=all` | session 逾時後整個分區換人 | 有效 Worker 數不超過分區數（預設 24） |
| Redis Streams | `XADD` 回覆 | 逾時後由其他 Worker `XAUTOCLAIM` | 不會自動續約 |
| BullMQ | `addBulk` 回覆 | 鎖過期後重送 | 執行中自動續約，內建重試與延遲 |
| SQS（ElasticMQ） | API 回覆 | 可見性逾時後重新出現 | 每次呼叫最多 10 筆，不會自動續約 |
| Postgres 佇列 | 交易提交 | `visible_at` 過期後重新可見 | 自己寫的一張表，對照組，不會自動續約 |
| pg-boss | 交易提交 | 心跳中斷後重送，最短 10 秒 | 用 NOTIFY 喚醒，保留完成紀錄 |

「不會自動續約」代表 Job 的執行時間必須短於「失聯後重送」的設定，否則還在跑的 Job 會被當成失聯而重複執行。

BullMQ 與 pg-boss 自己也有 cron 功能，這裡只用它們的佇列。排程一律由派發層負責，比較才有同樣的基準。

### pg-boss 的兩個關鍵設定

這兩項讓 1 萬筆的清空時間從 32 秒降到 4.1 秒，導入時要一起帶走：

- **`partition: true`**（32 秒 → 6.2 秒）。所有佇列預設共用一張表，新建立的佇列還沒有統計資料，查詢計畫會掃過整個佇列。
- **批次取件，一次 10 筆**（6.2 秒 → 4.1 秒）。交易數剩約三分之一。**只適合短而且時間相近的 Job**：整批做完才取下一批，呼叫 HTTP 這種快慢不一的工作要改成一次 1 筆，見[測試數據](benchmarks.md#pg-boss-的取件方式)。介面上的參數是「pg-boss 每次取件」。

### 加一種新的佇列

所有佇列都實作 [`Broker`](../packages/core/src/brokers/types.ts) 介面：`setup`、`publish`、`consume`、`depth`、`teardown`、`close`。

1. 在 [`packages/core/src/brokers/`](../packages/core/src/brokers) 寫一個 adapter，並在 `index.ts` 註冊。
2. 在 [`packages/contracts/src/pipeline.ts`](../packages/contracts/src/pipeline.ts) 的 `QUEUE_KINDS` 加上名稱與說明，介面和指令列就會出現這個選項。
3. 若用到新的容器，在 [`infra/docker-compose.yml`](../infra/docker-compose.yml) 加上服務，並在 [`infra-probe.ts`](../apps/api/src/pipeline/infra-probe.ts) 納入用量統計。
4. 執行 `pnpm test:integration`，新的佇列會自動跑同一組驗證。

## 執行層

Worker 的生命週期只有拉取、執行、寫結果、確認，因此任何時候都可以增減或強制終止。數量由擴縮容決定：

| 依據 | 需要的 Worker 數 |
|---|---|
| **佇列深度** | `ceil(深度 / 每個 Worker 的目標深度)`，預設目標 200 |
| CPU | `ceil(目前數量 × 平均 CPU / 目標 CPU)`，偏差 10% 內不動，與 Kubernetes HPA 相同 |
| 固定 | 不擴縮容 |

擴容立即生效；縮容要等冷卻時間內（預設 10 秒）的建議都低於現況，避免來回震盪。

Job 執行失敗時會再試，用完「最多嘗試」次數才記為「放棄」。沒有設定重試間隔時，Worker 直接把它放回佇列；有設定時交回資料庫，等待期間不占住 Worker。

## 排隊、跳過與延遲重試

這三種規則的狀態都放在 Postgres 的 `open_jobs` 表，**佇列只負責傳遞**。因此不需要佇列支援延遲訊息，換佇列也不用改規則。

```mermaid
stateDiagram-v2
  [*] --> active: 到期，前次已結束
  [*] --> waiting: 到期，前次未完成，設定排隊
  [*] --> 已跳過: 前次未完成，設定跳過，或已有一筆在排
  waiting --> active: 前次結束
  active --> retry: 失敗，還有次數
  retry --> active: 間隔時間到
  active --> 完成: 成功，或用完次數
```

- 只有設定了排隊或跳過、正在等待重試，或手動執行的 Job 才會進這張表，完成後刪除。其他 Job 沒有額外成本。
- 等待重試也算「前次未完成」。
- 派發節點每秒檢查一次，把可以執行的送進佇列，多個節點同時檢查也不會重複送。
- 手動執行直接新增一筆，所以停用中也能執行，不影響下次時間，也不受排隊或跳過限制。

## 冪等與重複

`executions` 表的主鍵是（範圍、排程、到期時間、序號）。同一個 Job 完成兩次時只會留下一筆，並累計次數，也就是結果裡的「重複」。

> **「重複」為 0 不代表目標系統只被呼叫一次。** Worker 呼叫完、還沒記錄就當機時，Job 會重做，但只完成一次，所以不計入。實測強制終止一個手上有 100 個 HTTP 呼叫的 Worker：「重複」顯示 0，目標系統實際多收到 100 次呼叫，RabbitMQ 與 pg-boss 都一樣。
>
> 寄信、扣款這類動作，業務端一定要有自己的冪等設計。HTTP 呼叫會帶 `x-execution-id`，同一次執行的重試都相同，可以用來去重。

## 本機怎麼模擬正式環境

| 正式環境 | 本機 |
|---|---|
| Kubernetes Deployment | API 裡的 supervisor 啟動真正的 OS 行程 |
| KEDA 加 HPA | supervisor 每秒檢查一次訊號 |
| 節點當機、OOMKilled | 真的 `SIGKILL` |
| 託管的資料庫與佇列 | Docker 容器，各限制 2 核心 |

supervisor 反應比 Kubernetes 快很多，因此擴縮容另外用[真的 KEDA 測過](benchmarks.md#kubernetes)。

## 程式結構

```
apps/web            React SPA：排程頁、實驗頁
apps/api            Nest：排程 CRUD、實驗執行器、supervisor
apps/dispatcher     派發層，獨立行程
apps/worker         執行層，獨立行程
apps/target         模擬被呼叫的目標系統，並記錄被重複呼叫的次數
packages/core       佇列 adapter、資料庫、下次觸發時間
packages/contracts  前後端共用的 schema、預設值、情境
infra               docker-compose 與 Kubernetes 映像檔
scripts             指令列測試：bench.ts、verify.ts、k8s-bench.ts
```

各服務版本：Postgres 18、Redis 8.4、RabbitMQ 4.2、Kafka 4.1、ElasticMQ、KEDA 2.19。
