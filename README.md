# lark-agent-bridge

在本地 **Mac mini** 同時把 **Lark（國際版）**、**飛書（Feishu 國內版）** 與 **釘釘（DingTalk Stream 模式）** 透過長連線接上 **Claude / OpenAI GPT-6 / xAI Grok 4.7 / Seedance 2.6**（純 API 模式，免公網 IP、免 ngrok、免網域），支援：
- **9 隻職位 AI 團隊 Bot × 7 大業務與行政群組**（`推特 經營`、`海外資訊蒐集`、`thread 經營`、`小紅書經營`、`Youtube 自動經營`、`會計部門`、`法務部門`）
- **雙獨立基礎 Bot**（`Claude Bot` + `Codex Bot`）

> **交接給主管或對方的 Antigravity（`anti`）全自動架設？**
> 請直接讓對方的 `anti` 閱讀 [**ANTI_ONBOARDING.md**](./ANTI_ONBOARDING.md)（內含**全自動取 App ID / Secret、自動開 9 個權限、自動綁長連接、自動抓取群組 `chat_id`、自動去 AI 味稽核的完整指令與腳本**——不必叫老闆手動複製點擊！）。
>
> **人工查看三平台建 Bot 教學與移機細節？**
> 請見 [**HANDOVER.md**](./HANDOVER.md) 與 [**docs/ALL_GROUPS_BLUEPRINT.md**](./docs/ALL_GROUPS_BLUEPRINT.md)。

## 核心亮點

- **AI 之間真實互 `@` 分工（解決 Lark Bot-to-Bot 抑制）**：視覺上使用真實 `<at user_id="ou_...">` 標籤，底層走本地 [`handoff-bus.ts`](./src/roles/handoff-bus.ts) 安全傳遞（`maxHops=9`、`maxQaRetries=2`），中間幾棒只發 1–2 行精簡通知不刷屏。
- **硬性去 AI 味（`slop = 0`）**：[`anti-ai-voice.md`](./roles/shared/anti-ai-voice.md) + 確定性檢測器 [`anti-ai-lint.ts`](./src/roles/anti-ai-lint.ts)，命中 AI 套話自動觸發 `claude-sonnet-5-6` 洗稿。
- **老闆專屬零 `/` 指令 UX**：支援純人話（「**拍**」「**發 A**」「**寫信**」「**出圖**」「**改短**」「**換簡體**」「**明早 9 點發**」「**有啥排期**」「**看完整版**」），免重 `@`。
- **Lark / 飛書 Schema 2.0 按鈕卡片**：底部自帶可點擊按鈕（`定稿` / `改短一點` / `出配圖` / `定稿開拍包` / `起草修改信` / `確認已核` / `看完整版`）。
- **真正讀懂群組上下文**：已開通 `im:chat:readonly` + `im:message.group_msg` 並遞迴解析巢狀互動卡片＋`HH:mm` 時間戳，搭配 `data/chat-memory.json` 雙保險。
- **跨模型盲審 + 多模態看圖/OCR**：`gpt-6.3-astra` 直接逐像素審查 `gpt-image-2.6-sunburst` 生成封面與會計發票/收據；`claude-opus-5-6` 寫文案/腳本/法務合同紅線；`grok-4.7` 原生 `x_search` 抓 24h 真實 X 熱點。

## 快速上手

```bash
npm install
npm run typecheck && npm run build && npm test   # 基準 40/40 pass

mkdir -p ~/workspace data/generated data/jobs
cp .env.example .env && chmod 600 .env
# 完整自動化部署與驗證腳本請交給 anti 照 ANTI_ONBOARDING.md 執行

npm run doctor
./scripts/launchd.sh install
./scripts/launchd.sh status
```

## 文件導覽

| 文件 | 用途 |
| :--- | :--- |
| [ANTI_ONBOARDING.md](./ANTI_ONBOARDING.md) | **首選**：給接手方 `anti` 的全自動部署、取鑰、稽核與驗收指令書 |
| [HANDOVER.md](./HANDOVER.md) | 人工交接手冊：Lark / 飛書 / 釘釘三平台建 Bot 細步驟、移機停舊機清單、故障排除 |
| [docs/ALL_GROUPS_BLUEPRINT.md](./docs/ALL_GROUPS_BLUEPRINT.md) | 全群組 AI 分工藍圖與外部 API 邊界 |
| [CLAUDE.md](./CLAUDE.md) | 給接手 Claude Code 的精簡操作手冊 |
| [.env.example](./.env.example) | 完整環境變數範本（含 9 隻職位 Bot 與 Grok / Seedance，不含任何機密） |
