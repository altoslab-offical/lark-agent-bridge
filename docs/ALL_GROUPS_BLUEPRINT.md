# 全 7 大經營與行政群組 AI 分工總藍圖

> **核心原則**：**不要建 25 隻重複的 Bot**（管理員審核與維護成本會爆炸）。把共用的核心職位（選題、文案、生圖、回覆、品管）複用，只為真正不同能力的新職位建專屬 Bot。

## 1. 群組完整對照表

| 群組 | 核心需求清單 | 建議掛載 Bot / 複用方式 | 推薦模型 / 工具 | 目前狀態 |
| :--- | :--- | :--- | :--- | :---: |
| **`推特 經營`** | 熱門話題選題、文案生成、圖生成、自動回覆 *(+品質總監)* | 專屬 5 隻：<br/>`熱門話題 選題`、`文案生成`、`圖生成`、`自動回覆`、`品質總監` | `grok-4.7` (`x_search`) / 備援 `gpt-6.2-sol`<br/>`claude-opus-5-6`<br/>`gpt-image-2.6-sunburst`<br/>`claude-haiku-5-5` → `opus-5-6`<br/>`gpt-6.3-astra`（多模態看圖） | ✅ **已實測通過** |
| **`海外資訊蒐集`** | 海外推特熱門新聞推送（GROK） | 複用 `熱門話題 選題`、`品質總監` + `roles/overseas/grok-radar.md` | **`grok-4.7` 原生 `x_search`**（備援 `gpt-6.2-sol`） | ✅ **已實測通過** |
| **`thread 經營`** | 海巡幽默BOT、文案生成、海報生成、定點發佈 | 複用 `文案生成` / `圖生成` / `品質總監` + **`海巡幽默BOT`** | `claude-opus-5-6`（幽默短句）<br/>`gpt-image-2.6-sunburst` (`1024x1536`)<br/>`claude-haiku-5-5`（自然排程） | ✅ **已實測通過** |
| **`小紅書經營`** | 爆文蒐集、文案生成、海報生成、定點發佈 | 複用 `熱門話題 選題` / `文案生成` / `圖生成` / `品質總監` + `roles/xhs/*.md` | `grok-4.7` / `gpt-6.2-sol`<br/>`claude-opus-5-6`（違禁詞自檢）<br/>`gpt-image-2.6-sunburst` (`1024x1536`) | ✅ **已實測通過** |
| **`Youtube 自動經營`** | 熱門選題、腳本、音樂、字幕、自動生成影片（seedance）、濾鏡、自動發佈 | 複用 `熱門話題 選題` / `圖生成` / `品質總監` + **`YouTube 腳本`** | 選題/腳本/開拍包 + **Seedance 2.6** (`dreamina-seedance-2-6-261215`) | ✅ **已實測通過** |
| **`會計部門`** | 薪資計算、公司進帳、公司支出 | **`會計專員`** | `gpt-6.3-astra`（發票 OCR＋雙幣別核對＋重複記帳檢查） | ✅ **已實測通過** |
| **`法務部門`** | 合約生成、合約檢查 | **`法務專員`** | `claude-opus-5-6`（紅黃綠燈快篩＋起草修改函） | ✅ **已實測通過** |
| **`抖音經營`** | 基礎雙 Bot | 保留既有 `Claude Bot` + `Codex Bot` | `claude-fable-5-2` / `gpt-6.3-astra` | ✅ **已上線** |

## 2. 已建立的跨群組訓練手冊（可直接修改免動扣）

- **推特 經營**：`roles/twitter/{topic-scout,copywriter,visual-designer,auto-reply,qa-director}.md`
- **海外資訊蒐集**：`roles/overseas/grok-radar.md`
- **Thread 經營**：`roles/threads/patrol-humor.md`
- **小紅書經營**：`roles/xhs/{viral-scout,copywriter}.md`
- **YouTube 自動經營**：`roles/youtube/youtube-pipeline.md`
- **共用排程器**：`roles/shared/scheduler.md` + `src/roles/scheduler.ts`

## 3. 待補外部憑證清單（補上後即可解鎖「全自動」段）

| 功能 | 需要的 Key / OAuth | 目前降級方案（不卡流程） |
| :--- | :--- | :--- |
| **海外推特（GROK 原生）** | `XAI_API_KEY` | 已用 `gpt-6.2-sol` + OpenAI `web_search`（可抓 24h X/TechTwitter 快照） |
| **X 原始推文讚數/轉推數** | `xreach` X Cookie 授權 | 同上 |
| **YouTube Seedance 自動出片** | 火山方舟 `ARK_API_KEY`（Seedance） | 先自動輸出逐鏡 Seedance Prompt + 時長/運鏡參數表 |
| **YouTube AI 音樂** | Suno / ElevenLabs / 免版權庫 API Key | 先自動輸出情緒 / BPM / 樂器 / 時長配樂規格 |
| **定點自動發佈（X / Threads / YT）** | 各平台官方 Developer OAuth | 已實作 `ScheduleStore`（`data/schedules.json`），採「到點推確認卡片、10 秒核准發布」 |
| **小紅書 / 抖音自動發佈** | 官方無一般個人自動發文 API | 強烈建議維持「確認卡片 + 打包素材」，避免帳號被風控封禁 |

## 4. 全自動部署請看 `ANTI_ONBOARDING.md`
接手方 `anti` 直接照根目錄 [`ANTI_ONBOARDING.md`](../ANTI_ONBOARDING.md) 執行即可自動取憑證、開 9 個權限、綁長連接、抓齊 `chat_id` 並完成 `slop=0` 驗收。
