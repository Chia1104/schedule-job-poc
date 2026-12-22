# 排程調度 PoC

把「排程與派發」「訊息佇列」「執行」拆成三層，每一層都有幾種可以替換的實作。從前端調整架構、流量與參數，用同一把尺比較速度、準點程度、用量，以及當機時的表現。

![實驗頁](docs/images/lab.png)

## 啟動

需要 Node 24.6 以上、pnpm、Docker（記憶體至少 6 GB）。

```bash
pnpm install
pnpm infra:up     # Postgres、Redis、RabbitMQ、Kafka、ElasticMQ
pnpm dev          # 前端 http://127.0.0.1:5273，API http://127.0.0.1:4100
```

- **排程**頁：編輯 cron、固定間隔或單次排程，選一組架構讓它真的跑起來。運轉中也能改。
- **實驗**頁：選情境、勾選要比較的架構，依序執行並比較。

## 文件

- [架構設計](docs/architecture.md)：三層的分工、每種實作的取捨、如何保證不漏、怎麼加新的佇列
- [測試數據](docs/benchmarks.md)：八個情境加上 Kubernetes 的數字與解讀
- [最後的選擇](docs/decision.md)：建議的組合、什麼情況換別的、上線前要做的事
- [操作說明](docs/guide.md)：兩個頁面的用法、參數、指令列、Kubernetes、疑難排解

## 結論

**PG 輪詢 + RabbitMQ + 依佇列深度擴縮，整點前用 cron 預先擴容。** 完整理由與部署到 Azure 的取捨見[最後的選擇](docs/decision.md)。
