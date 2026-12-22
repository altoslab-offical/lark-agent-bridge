# lark-agent-bridge

在本地 **Mac mini** 同時把 **Lark（國際版）**、**飛書（Feishu 國內版）** 與 **釘釘（DingTalk Stream 模式）** 透過長連線接上 **Claude Agent SDK** 與 **OpenAI Codex SDK**（純 API 模式，免公網 IP、免 ngrok、免網域）。

> **要完整交接給別人或從零創建 Bot？**
> 請直接看 [**HANDOVER.md**](./HANDOVER.md)（含三平台從零建 Bot 圖文步驟、雙獨立 Bot 模式、權限 JSON、移機停舊機清單、`.env` 完整對照表、驗收測試矩陣與 15 項實戰踩坑表）。
>
> **要交給對方的 Claude Code 接手設定？**
> 直接請對方在專案目錄打開 Claude Code，說「**請照著 `HANDOVER.md` 與 `CLAUDE.md` 幫我在這台 Mac mini 完成設定並啟動**」即可。

## 架構亮點

- **三平台隔離並跑**：單一服務同時掛載 Lark 國際版（`open.larksuite.com`）、飛書國內版（`open.feishu.cn`）與釘釘（`open-dev.dingtalk.com`）。
- **雙獨立 Bot / 單 Bot 雙模式**：
  - **雙獨立 Bot（推薦）**：每個平台各自建 `Claude Bot` 與 `Codex Bot`（`*_CLAUDE_*` / `*_CODEX_*`），各自進群、獨立 session 與 FIFO 佇列。
  - **單一 Bot**：單一入口內用 `/claude`、`/codex` 切換，或 `/dual <任務>` 跑 **Claude 實作 → Codex 盲審**。
- **工作小助手人設**：內建 [`assistant-persona.ts`](./src/agents/assistant-persona.ts)，可正確回答目前使用模型與能力；`settingSources: []` 不會讀取本機個人私有筆記或 `~/.claude/CLAUDE.md`。
- **串流打字機輸出 + 自動降級**：飛書 / Lark 優先 CardKit 2.0（自動降級 `im.v1.message.patch`）；釘釘支援 AI 卡片串流（超過 2.4KB 自動補發完整 Markdown，未設模板時自動改用 `sessionWebhook` Markdown）。
- **按鈕 + 文字雙軌權限審批**：預設 `APPROVAL_MODE=card`，寫檔/執行指令前要求確認（Lark / 飛書按鈕卡片 + 全平台通用 `/allow` `/deny`，僅限發起人本人）。
- **安全隔離**：`buildSanitizedAgentEnv()` 隔離平台 Secret 與跨家 API Key；`/cwd` 受 `ALLOWED_WORK_DIRS` 與 `realpath` 防逃逸限制；白名單鎖死 `ALLOW_OPEN_IDS`。
- **Mac mini 一鍵維運**：內建 `npm run setup`、`npm run doctor`（零 Token 體檢，支援 `--offline` / `--json`）、`./scripts/launchd.sh`（開機常駐 LaunchAgent）。

## 快速上手

```bash
npm install
npm run typecheck && npm run build && npm test

mkdir -p ~/workspace
cp .env.example .env && chmod 600 .env
# 填入 API Key 與平台 Bot 憑證（完整欄位與雙 Bot 教學見 HANDOVER.md）

npm run doctor    # 驗證憑證與 API Key（零 Token 消耗）
npm start         # 先啟動連上 WS，再去後台儲存長連接並私聊 /whoami
```

設定完成並鎖定 `ALLOW_OPEN_IDS`（維持 `ALLOW_ALL_USERS=false`）後安裝 Mac mini 開機常駐：

```bash
./scripts/launchd.sh install
./scripts/launchd.sh status
./scripts/launchd.sh logs
```

## 文件導覽

| 文件 | 用途 |
| :--- | :--- |
| [HANDOVER.md](./HANDOVER.md) | 完整交接手冊：三平台從零創建 Bot、雙 Bot 教學、驗收矩陣、安全清單、故障排除 |
| [CLAUDE.md](./CLAUDE.md) | 給接手設定這台 Mac mini 的 Claude Code 操作手冊 |
| [.env.example](./.env.example) | 完整環境變數設定範本（不含任何機密） |

## 開發與測試指令

```bash
npm run dev        # 開發熱重載
npm run typecheck  # TypeScript 嚴格檢查（含 src / scripts / test）
npm run build      # 編譯至 dist/
npm test           # 執行 node:test 單元與整合測試
```
