# lark-agent-bridge

在本地 **Mac mini** 同時把 **Lark（國際版）**、**飛書（Feishu 國內版）** 與 **釘釘（DingTalk Stream 模式）** 透過長連線接上 **Claude / OpenAI GPT-6 / xAI Grok 4.7 / Seedance 2.6**（純 API 模式，免公網 IP、免 ngrok、免網域），支援：
- **10 隻職位 AI 團隊 Bot × 7 大業務與行政群組**（**每群可掛統一總窗口 `群組總理` `group-pm`（`claude-opus-5-6`）**＋ 9 隻專員，覆蓋 `推特 經營`、`海外資訊蒐集`、`thread 經營`、`小紅書經營`、`Youtube 自動經營`、`會計部門`、`法務部門`）
- **雙獨立基礎 Bot**（`Claude Bot` + `Codex Bot`）

> **交接給主管或對方的 Antigravity（`anti`）全自動架設？**
> 請直接讓對方的 `anti` 閱讀 [**ANTI_ONBOARDING.md**](./ANTI_ONBOARDING.md)（內含**全自動取 App ID / Secret、自動開 9 個權限、自動綁長連接、自動抓取群組 `chat_id`、自動去 AI 味稽核的完整指令與腳本**——不必叫老闆手動複製點擊！）。
>
> **老闆以後想新增任意新 AI 員工（HR 招聘 / 採購 / 銷售 / 投研 / 客服 / PR 等）？**
> 請直接讓接手 AI 閱讀 [**ROLE_FACTORY.md**](./ROLE_FACTORY.md)，跑 `npm run role:new` 建立骨架、註冊進單一 [`src/roles/registry.ts`](./src/roles/registry.ts)，並依 Scorecard（≥90 分＋8 項一票否決）完成培訓與驗收！
>
> **人工查看三平台建 Bot 教學與移機細節？**
> 請見 [**HANDOVER.md**](./HANDOVER.md) 與 [**docs/ALL_GROUPS_BLUEPRINT.md**](./docs/ALL_GROUPS_BLUEPRINT.md)。

## 核心亮點

- **每群統一總窗口 PM（`群組總理` `group-pm`，`claude-opus-5-6`）**：老闆在群裡只需叫他一人，[`pm-orchestrator.ts`](./src/roles/pm-orchestrator.ts) 依 `GROUP_ROSTERS` 嚴格白名單（`accounting`/`legal` 單專員絕對隔離）自動拆單 → 執行最少足夠專員 → 單輪 QA 返工 → 忠實彙總交付；阻斷態自動攔停並隱藏未通過配圖與批准按鈕。
- **單一 `ROLE_REGISTRY` ＋ AI 員工工廠**：全部 10 隻職位的模型、`reasoningEffort`、`humanize` 旗標、`autoWebBrowse`、`riskLevel`（`R0–R3`）、`allowedHandoffTargets`、卡片顏色／按鈕／確認語集中在 [`registry.ts`](./src/roles/registry.ts)，搭配 `npm run role:new` / `npm run role:check` / `npm run role:eval`。
- **中國大老闆貼身小秘書（預設簡體）＋ 長期記憶**：預設輸出地道簡體中文，語氣俐落懂事但不盲從錯誤前提；支援 `data/employee-memory.json` 跨輪記住公司規矩與老闆偏好（`记住：…` / `你记住什么了` / `忘记+关键词`）。
- **確定性結構化會計帳本（`data/ledger.json`）**：整數分分幣種精準記帳，冪等去重＋重複報銷亮燈攔截（`⚠️ 先别重复打款` 並自動隱藏批准按鈕），不靠 LLM 心算。
- **AI 之間真實互 `@` 分工（fail-closed 安全攔停）**：視覺上使用真實 `<at user_id="ou_...">` 標籤，底層走本地 [`handoff-bus.ts`](./src/roles/handoff-bus.ts)（`allowedHandoffTargets` 白名單、`BLOCKED` / 缺 QA 裁決一律安全攔停、禁止非 QA 發返工）。
- **硬性去 AI 味（`slop = 0`）**：[`anti-ai-voice.md`](./roles/shared/anti-ai-voice.md) + 確定性檢測器 [`anti-ai-lint.ts`](./src/roles/anti-ai-lint.ts)，命中 AI 套話自動觸發 `claude-sonnet-5-6` 審前洗稿（會計／法務／QA／視覺預設不洗稿，避免篡改數字或條款）。
- **老闆專屬零 `/` 指令 UX**：支援純人話（「**拍**」「**发 A**」「**写信**」「**出图**」「**改短**」「**明早 9 点提醒我发**」「**本月账本**」「**撤销上一笔**」「**看完整版**」），免重 `@`。
- **Lark / 飛書 Schema 2.0 進階視覺＋原地 PATCH**：頂部紅黃綠藍裁決色條、細灰頁尾、合規按鈕（`element_id: btn_${idx}`），長任務原地 `message.patch` 零刷屏，阻斷／重複／跳過態自動隱藏批准按鈕。

## 快速上手

```bash
npm install
npm run role:check && npm run role:eval
npm run typecheck && npm run build && npm test   # 基準 56/56 pass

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
| [ROLE_FACTORY.md](./ROLE_FACTORY.md) | **AI 員工工廠**：新增、培訓、接線、評測任意新職位的全攻略（搭配 `npm run role:new`） |
| [ANTI_ONBOARDING.md](./ANTI_ONBOARDING.md) | **首選**：給接手方 `anti` 的全自動部署、取鑰、稽核與驗收指令書 |
| [HANDOVER.md](./HANDOVER.md) | 人工交接手冊：Lark / 飛書 / 釘釘三平台建 Bot 細步驟、移機停舊機清單、故障排除 |
| [docs/ALL_GROUPS_BLUEPRINT.md](./docs/ALL_GROUPS_BLUEPRINT.md) | 全群組 AI 分工藍圖與外部 API 邊界 |
| [CLAUDE.md](./CLAUDE.md) | 給接手 Claude Code 的精簡操作手冊 |
| [.env.example](./.env.example) | 完整環境變數範本（含 10 隻職位 Bot 與 Grok / Seedance，不含任何機密） |
