# 操作說明

- [啟動](#啟動)
- [排程頁：讓排程真的跑起來](#排程頁讓排程真的跑起來)
- [實驗頁：比較不同架構](#實驗頁比較不同架構)
- [參數說明](#參數說明)
- [用指令列跑](#用指令列跑)
- [在 Kubernetes 上跑](#在-kubernetes-上跑)
- [停止與清除](#停止與清除)
- [疑難排解](#疑難排解)

## 啟動

需要 Node 24.6 以上、pnpm、Docker（記憶體至少 6 GB）。

```bash
pnpm install
pnpm infra:up     # Postgres、Redis、RabbitMQ、Kafka、ElasticMQ
pnpm dev          # 前端、API 與模擬的目標系統
```

打開 <http://127.0.0.1:5273>。右上角顯示「5 個基礎服務正常」就可以開始；有服務連不上時，那裡會寫是哪一個。

| 服務 | 位址 | 帳號 |
|---|---|---|
| 前端 | <http://127.0.0.1:5273> | |
| API | <http://127.0.0.1:4100/api> | |
| 模擬的目標系統 | <http://127.0.0.1:4200/stats> | |
| RabbitMQ 管理介面 | <http://127.0.0.1:25674> | poc / poc |
| Postgres | `127.0.0.1:25432`，資料庫 poc | poc / poc |
| Redis | `127.0.0.1:26379` | |
| Kafka | `127.0.0.1:29092` | |
| ElasticMQ | `127.0.0.1:29324` | |

所有服務都只開給本機。

## 排程頁：讓排程真的跑起來

這一頁用你自己編輯的排程，持續運轉**一組**架構，適合觀察行為。

![排程頁](images/schedules.png)

### 1. 新增排程

按「新增排程」。

![新增排程](images/schedule-dialog.png)

| 欄位 | 說明 |
|---|---|
| 觸發方式 | Cron 表達式、固定間隔、只執行一次 |
| Cron | 五欄（分 時 日 月 週），最前面可再加一欄秒。下方的灰色區塊會即時列出接下來五次觸發 |
| 每次展開 | 觸發一次產生幾個 Job，例如每個租戶各一個 |
| 前次未完成 | 前一次還沒結束（含等待重試）又到期時：同時執行、排隊一筆，或跳過 |
| 工作類型 | `HTTP 呼叫` 真的呼叫模擬的目標系統，`I/O 等待` 只在 Worker 內等待，`CPU 運算` 會真的吃滿一個核心，`混合` 各半 |
| 執行時間 | 每個 Job 的長度，實際會在 ±20% 之間浮動 |
| 失敗率、最多嘗試、重試間隔 | 模擬執行失敗與重試。間隔 0 代表立刻重試 |

想快速看到佇列起伏，建立一筆「每 10 秒、展開 800 個、I/O 等待 200 ms」就很明顯。

### 2. 選架構並開始運轉

在上方三層各選一種，需要時調整參數，再按「開始運轉」。

![運轉中](images/live-run.png)

- 最上面四站是累計派發、目前積壓、Worker 數、累計完成。
- 三張圖每半秒取樣一次，下方列出擴縮容與異常事件。
- **運轉中可以新增、編輯、停用排程**，最慢約一秒生效。
- 「立即執行」馬上多跑一次，停用中的排程也可以，不影響下次執行時間。只有運轉中能用。
- 架構在運轉中不能換。先按「停止運轉」，改完再開始。

### 3. 看最近執行

最下方列出最新 50 筆，每筆拆成派發、排隊、執行三段，可以看出時間花在哪裡。

![最近執行](images/executions.png)

## 實驗頁：比較不同架構

這一頁用固定的流量，依序跑**多組**架構並比較，適合得出結論。

### 1. 選情境與架構

![實驗頁](images/lab.png)

1. **選情境。** 每個情境對應一個要回答的問題，選了會帶入流量設定，之後可以再改。
2. **勾選架構。** 每一層都可以複選，會展開成所有組合。右側「比較清單」隨時顯示會跑哪幾組。
3. **按「開始實驗」。** 一次最多 16 組、每組最多 20 萬個 Job。

想比較**同一架構的不同參數**（例如並行 20 對 50）：先按「加入目前的 N 組」，改完參數再加入一次。清單會標出和預設值不同的參數。

| 情境 | 流量 | 要回答的問題 |
|---|---|---|
| 整點突發 | 5,000 個同時到期 | 佇列能不能吸收、多久清空？ |
| 平穩流量 | 15 秒內 3,000 個 | 準點程度和基礎用量是多少？ |
| 日常流量加尖峰 | 15 秒內 6,000 個，60% 集中在中間 | 尖峰會不會拖慢原本準時的 Job？ |
| 慢速 I/O | 2,000 個，每個等 400 ms | 依 CPU 擴展會發生什麼事？ |
| CPU 密集 | 3,000 個，每個約 10 ms 運算 | 兩種擴展依據差多少？ |
| 少量排程大量展開 | 10 筆 × 500 個 | 和 5,000 筆獨立排程有何不同？ |
| Worker 當機 | 12 秒內 3,000 個，第 4 秒終止一個 Worker | Job 會不會遺失或重複？ |
| 派發節點當機 | 12 秒內 3,000 個，第 4 秒終止一個派發節點 | 多久接手？ |

比較當機情境時，建議把「失聯後重送」調到 10 秒，不用等 30 秒才看到重送。

### 2. 等待執行

一次只跑一組，每組連同準備約 10–25 秒。跑完的會先顯示，不必等全部結束。

![實驗執行中](images/experiment-running.png)

### 3. 讀結果

**Job 的旅程**：每條線是抽樣的一個 Job，由上往下走過到期、派發、開始、完成，橫向是時間。**線在哪兩站之間拉平，時間就花在那裡。** 下圖的線都在「派發」到「開始」之間拉平，代表 Job 在佇列裡等 Worker。

![Job 的旅程](images/result-journey.png)

**比較表**：粗體是該欄最佳，差距 5% 以內不標示。滑鼠移到欄位名稱上會顯示定義。表格可以往右捲，「可靠度」（重複、遺失、重試、放棄）在最右邊。

![比較表](images/result-compare.png)

**用量**：CPU 時間與記憶體依元件拆開，可以看出成本落在 Worker、資料庫還是佇列。

![用量](images/result-usage.png)

**執行過程**：在最下方選一組架構，看佇列深度、Worker 數、CPU 隨時間的變化，以及擴容與故障事件。

「用相同設定再跑一次」會建立新的實驗，不會覆蓋舊的。**單次結果會有起伏，重要結論請跑三次取中位數。**

## 參數說明

| 層 | 參數 | 預設 | 調整的效果 |
|---|---|---|---|
| 派發 | 節點數 | 2 | 多節點分擔派發。PG 預載只有一個在工作，其餘待命 |
| | 每批排程數 | 500 | 每次認領的排程數 |
| | 掃描間隔 | 200 ms | 調低更準時，資料庫查詢變多。PG 預載不使用 |
| | 預載範圍 | 5,000 ms | 只有 PG 預載使用 |
| | 遲到多久略過 | 0 秒 | 停機恢復後，遲到超過這個時間就不補跑。0 代表一律補一次 |
| 佇列 | Kafka 分區數 | 24 | 同時是有效 Worker 數的上限 |
| | 失聯後重送 | 30 秒 | 調低可以更快重做。Redis Streams、SQS、Postgres 佇列的 Job 要短於這個值。RabbitMQ 不使用；pg-boss 最短 10 秒 |
| | pg-boss 每次取件 | 10 | HTTP 這種快慢不一的 Job 要設為 1；短而一致的 Job 調高較省資料庫 |
| 執行 | 最少／最多 Worker | 1／12 | 調高最少值可以消除擴容空窗，對應常駐或預先擴容 |
| | 每個 Worker 並行 | 20 | I/O 型可以調高；CPU 型調高沒有幫助 |
| | 每個 Worker 目標深度 | 200 | 調低會更積極擴容 |
| | 目標 CPU | 60% | 只有依 CPU 擴展使用 |
| | 縮容冷卻 | 10 秒 | 調低較省 Worker 秒，但可能來回震盪 |

## 用指令列跑

需要 `pnpm dev` 正在執行。結果會印成表格，同時出現在實驗頁。

```bash
pnpm bench                                                        # 整點突發，七種佇列
pnpm bench --scenario=slow-io --queues=rabbitmq --scaling=queue-depth,cpu
pnpm bench --scenario=steady --queues=rabbitmq --dispatchers=pg-poll,redis-zset,pg-lookahead
pnpm bench --scenario=kill-worker --redelivery=10
pnpm bench --schedules=30000
```

| 選項 | 可用的值 |
|---|---|
| `--scenario` | `top-of-hour`（預設）、`steady`、`steady-burst`、`slow-io`、`cpu-heavy`、`fanout`、`kill-worker`、`kill-dispatcher` |
| `--queues` | `rabbitmq`、`kafka`、`redis-streams`、`bullmq`、`sqs`、`postgres`、`pg-boss`，預設全部 |
| `--dispatchers` | `pg-poll`（預設）、`redis-zset`、`pg-lookahead` |
| `--scaling` | `queue-depth`（預設）、`cpu`、`fixed` |
| `--schedules` | 覆蓋情境的排程筆數 |
| `--redelivery` | 失聯後重送的秒數 |
| `--task`、`--ms`、`--jitter` | 工作類型（`http`、`io`、`cpu`、`mixed`）、執行毫秒數、浮動比例 0–1 |
| `--seconds` | 平均分布類情境的持續秒數 |
| `--workers`、`--concurrency` | Worker 數（`12` 或 `1,12`）、每個 Worker 並行 |
| `--fetch` | pg-boss 每次取件的筆數 |

多個值用逗號分隔，會展開成所有組合。

驗收排隊、跳過、延遲重試、逾時與停機不補跑的規則，約 1 分鐘：

```bash
pnpm verify rabbitmq    # 可以換成任何一種佇列
```

其他指令：

```bash
pnpm test               # 單元測試
pnpm test:integration   # 七種佇列對真實服務跑同一組驗證，需要 infra:up
pnpm typecheck
```

## 在 Kubernetes 上跑

派發節點與 Worker 會成為真的 Pod，由真的 KEDA 擴縮；資料庫與佇列仍用 `pnpm infra:up` 的容器。

需要一個本機叢集（預設用 OrbStack，先在它的設定開啟 Kubernetes）與 `kubectl`。

```bash
pnpm infra:up
pnpm k8s:setup           # 安裝 KEDA 2.19，並建置映像檔 schedule-poc:local
pnpm k8s:bench scale     # 整點突發：六種擴容設定，約 1.5 分鐘
pnpm k8s:bench disrupt   # 縮容、滾動更新、SIGKILL、寬限期，約 1.5 分鐘
```

只跑名稱符合的幾組：`pnpm k8s:bench disrupt pg-boss`。

| 環境變數 | 預設 | 用途 |
|---|---|---|
| `KUBE_CONTEXT` | `orbstack` | 使用哪個叢集 |
| `IMAGE` | `schedule-poc:local` | 映像檔 |
| `INFRA_HOST` | `host.docker.internal` | Pod 連回資料庫與佇列的位址 |

測試結束會自動刪除 Pod 與測試資料。KEDA 和 `schedule-poc` 這個 namespace 會留著，不需要時：

```bash
kubectl --context orbstack delete ns schedule-poc
kubectl --context orbstack delete -f https://github.com/kedacore/keda/releases/download/v2.19.0/keda-2.19.0.yaml
```

> 刪除 KEDA 會影響叢集裡所有使用它的專案。若叢集上還有別人的 `ScaledObject`，不要執行第二行。

## 停止與清除

| 想做的事 | 指令 |
|---|---|
| 停止前端與 API | 在 `pnpm dev` 的終端機按 Ctrl+C |
| 停止容器，保留 Postgres 的排程與實驗紀錄 | `pnpm infra:down` |
| 連同所有排程與實驗紀錄一起刪除 | `pnpm infra:reset` |

## 疑難排解

| 狀況 | 處理 |
|---|---|
| 右上角顯示「連不上 …」 | 執行 `pnpm infra:up` |
| 「即時模式執行中，請先停止再開始實驗」 | 到排程頁按「停止運轉」。即時運轉與實驗不能同時進行 |
| 「實驗執行中，請等它結束或先取消」 | 到該實驗按「取消實驗」 |
| 「立即執行」不能按 | 要先開始運轉 |
| 實驗顯示「逾時未完成」 | Worker 消化不完。提高最多 Worker、並行，或拉長情境的「逾時」 |
| 實驗顯示「API 重新啟動，執行中斷」 | 執行途中 API 被重啟，重新跑一次 |
| 改了 `packages/core` 沒有生效 | 重啟 `pnpm dev`。API 只監看自己的編譯結果 |
| 數字和文件差很多 | 關閉其他吃 CPU 的程式再跑，並重複幾次取中位數 |
| 5273 或 4100 已被占用 | 關閉占用的程式。前端的 4100 寫在 `apps/web/vite.config.ts` |
