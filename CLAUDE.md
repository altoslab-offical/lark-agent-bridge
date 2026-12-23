# CLAUDE.md — 給接手設定這台 Mac mini 的 Claude Code 操作手冊

> **你的任務**：協助使用者在這台本機 **Mac mini** 上把 `lark-agent-bridge` 接上 **Lark（國際版）**、**飛書（Feishu 國內版）** 與/或 **釘釘（DingTalk）**，透過 **API Key** 驅動 **Claude Agent SDK** 與/或 **OpenAI Codex SDK**，並設定成開機自動執行的常駐服務。
>
> 如需完整的三平台從零建 Bot 圖文步驟、移機停舊機清單、驗收測試矩陣與故障排除，請同步參考 [**HANDOVER.md**](./HANDOVER.md)。  
> 如需讓老闆或主管全自動部署現有多 Bot 團隊，請讀 [**ANTI_ONBOARDING.md**](./ANTI_ONBOARDING.md)；如需**新建、培訓、接線與驗收任意新 AI 員工職位**（HR / 採購 / 銷售 / 投研 / 客服 / PR 等），請讀 [**ROLE_FACTORY.md**](./ROLE_FACTORY.md) 並使用 `npm run role:new` / `npm run role:check`。

---

## 0. 架構速覽（先掌握全貌再動手）

- **不需要公網 IP / ngrok / 網域**：Lark 與飛書使用官方 **WebSocket 長連線 (`WSClient`)**，釘釘使用官方 **Stream 長連線 (`dingtalk-stream`)**，全部都是本機主動連出。
- **支援兩種 Bot 部署模式**（可混用）：
  - **雙獨立 Bot 模式（推薦）**：每個平台各建 2 隻 Bot — `Claude Bot` 與 `Codex Bot`，使用 `*_CLAUDE_*` 與 `*_CODEX_*` 變數（`pinnedAgent` 固定對應引擎、各自獨立 session 與佇列）。
  - **單一 Bot 模式**：每個平台 1 隻 Bot，對話內用 `/claude`、`/codex` 切換，或 `/dual` 雙引擎協作。
- **純 API 驅動 + 環境隔離**：子行程經 `buildSanitizedAgentEnv()` 隔離，**不會**將平台 Secret 或另一家 API Key 洩漏進 Agent 的 `Bash` 工具；`ClaudeRunner` 設 `settingSources: []`，不會讀本機個人 `~/.claude/CLAUDE.md`；系統小助手人設統一在 `src/agents/assistant-persona.ts`。
- **串流卡片與權限確認**：飛書/Lark 優先 CardKit 2.0（降級 `im.v1.message.patch`）；釘釘有填 `DINGTALK_CARD_TEMPLATE_ID` 走 AI 卡片串流（超過 2.4KB 自動補發完整 Markdown），留空改走 `sessionWebhook` Markdown。`APPROVAL_MODE=card` 下，寫檔/執行指令前會要求確認（按鈕卡片 + 全平台 `/allow` `/deny`）。
- **安全原則**：**絕不要**把任何 `App Secret`、`Client Secret` 或 API Key 原文印在回覆中、寫進 log 或 commit 進 git。`.env` 權限保持 `600`。

---

## 1. 標準上線 SOP（Step 1 → Step 7）

### Step 1：檢查 Mac mini 環境並編譯專案

```bash
node -v && npm -v
npm install
npm run typecheck && npm run build && npm test
```

需要 **Node.js >= 20**（未安裝可用 `brew install node@22`）。

### Step 2：一次向使用者問完 4 題

1. **要接哪些平台？**（Lark 國際版 / 飛書國內版 / 釘釘 / 全部）
2. **要雙獨立 Bot（推薦）還是單一 Bot？**
3. **要啟用哪些 AI 引擎與模型？**（Claude API / OpenAI Codex API / 兩個都要，是否指定 `CLAUDE_MODEL`、`CODEX_MODEL` 或自訂 `BASE_URL`）
4. **允許 Bot 操作本機哪些資料夾與權限模式？**（預設 `~/workspace` + `APPROVAL_MODE=card`）

### Step 3：引導使用者建立平台應用（詳見 `HANDOVER.md` 第 4 節）

#### A. Lark / 飛書（`open.larksuite.com` / `open.feishu.cn`）
- **租戶隔離注意**：Lark 自建應用必須建在**目標企業組織**內（個人測試組織無法加進外部群）。飛書國內版註冊僅支援手機號（`+86` / `+886`）。
- 雙獨立 Bot 請重複建立 2 個應用（`Claude Bot`、`Codex Bot`）。
- 每個應用啟用 **機器人（Bot）** 能力 → **批量導入權限 JSON**（7 個 tenant scopes）：

```json
{
  "scopes": {
    "tenant": [
      "im:message",
      "im:message:send_as_bot",
      "im:message.p2p_msg:readonly",
      "im:message.group_at_msg:readonly",
      "im:message:update",
      "im:resource",
      "cardkit:card:write"
    ],
    "user": []
  }
}
```

- 複製 `App ID` 與 `App Secret`。**先別急著儲存「長連接」**（要在 Step 6 先跑 `npm start` 連上 WS 再儲存）。

#### B. 釘釘 DingTalk（`open-dev.dingtalk.com`）
- 釘釘網頁版聊天已停用，拉群與測試須用**桌面版或手機 App**。
- **應用名稱禁止空格**（用 `ClaudeBot` / `CodexBot`）；**描述禁止括號與句號**。
- 啟用 **機器人** → 消息接收模式選 **`Stream 模式`** → 發布機器人。
- 權限管理開通 **4 個權限**：
  - `qyapi_robot_sendmsg`
  - `Card.Instance.Write`
  - `AICard.Instance.Write`
  - `Card.Streaming.Write`
- AI 卡片模板（`card.dingtalk.com`）可選配；留空 `DINGTALK_CARD_TEMPLATE_ID` 會自動走 `sessionWebhook` Markdown。
- 複製 `Client ID` / `Client Secret`（雙 Bot 分別填入 `DINGTALK_CLAUDE_*` / `DINGTALK_CODEX_*`），創建版本 `1.0.0` 發布上線。

### Step 4：寫入 `.env`

```bash
mkdir -p ~/workspace
cp .env.example .env && chmod 600 .env
```

*(單 Bot 模式也可使用 `npm run setup` 互動式精靈；雙 Bot 模式請直接編輯 `.env` 並維持 `chmod 600 .env`。)*

### Step 5：執行零 Token 體檢（Doctor）

```bash
npm run doctor
# 支援：npm run doctor -- --offline 與 npm run doctor -- --json
```

除尚未填寫的 `ALLOW_OPEN_IDS` 與尚未安裝的 `launchd`（`[WARN]`）外，其他必要項目都要 `[PASS]`。

### Step 6：連線順序與鎖定白名單

1. 前台執行 `npm start`，確認印出各 Bot 的 `WebSocket long connection started.` / `Stream long connection started.`。
2. 回 Lark / 飛書後台 **事件與回調**：
   - 事件配置 → **使用長連接接收事件** → 儲存 → 添加 `im.message.receive_v1`
   - 回調配置 → **使用長連接接收回調** → 儲存 → 添加 `card.action.trigger`
   - **版本管理與發布** → 建立 `1.0.0` → 發布（企業租戶需管理員核准）
3. 在各平台私聊 Bot（或群組 `@Bot`）發 `/whoami` 取得 `open_id / staff_id`，填入 `.env` 的 `ALLOW_OPEN_IDS=...` 並確保 `ALLOW_ALL_USERS=false`。
4. 按 `Ctrl+C` 結束前台測試。

### Step 7：註冊開機常駐（LaunchAgent）與驗收

```bash
./scripts/launchd.sh install
./scripts/launchd.sh status
npm run doctor
```

Mac mini 防休眠建議（視需求執行，需 `sudo`）：

```bash
sudo pmset -a sleep 0 displaysleep 10 autorestart 1
```

依 `HANDOVER.md` 第 9 節完成 6 項驗收測試（含 `/status`、模型回答、審批確認、`/new`、`stderr.log` 檢查）。

---

## 2. `.env` 速查（雙 Bot 變數支援）

完整表格見 [`HANDOVER.md` 第 6 節](./HANDOVER.md#6-env-完整欄位對照表)。核心重點：
- **Lark**：`LARK_CLAUDE_APP_ID` / `LARK_CLAUDE_APP_SECRET`、`LARK_CODEX_APP_ID` / `LARK_CODEX_APP_SECRET`（單 Bot：`LARK_APP_ID` / `LARK_APP_SECRET`）
- **飛書**：`FEISHU_CLAUDE_APP_ID` / `FEISHU_CLAUDE_APP_SECRET`、`FEISHU_CODEX_APP_ID` / `FEISHU_CODEX_APP_SECRET`（單 Bot：`FEISHU_APP_ID` / `FEISHU_APP_SECRET`）
- **釘釘**：`DINGTALK_CLAUDE_CLIENT_ID` / `DINGTALK_CLAUDE_CLIENT_SECRET` / `DINGTALK_CLAUDE_ROBOT_CODE`、`DINGTALK_CODEX_CLIENT_ID` / `DINGTALK_CODEX_CLIENT_SECRET` / `DINGTALK_CODEX_ROBOT_CODE`（單 Bot：`DINGTALK_CLIENT_ID` / `DINGTALK_CLIENT_SECRET` / `DINGTALK_ROBOT_CODE`）
- **AI 引擎**：`ANTHROPIC_API_KEY` / `CLAUDE_MODEL`、`OPENAI_API_KEY` / `CODEX_MODEL`（可選 `*_BASE_URL`、`*_USE_LOCAL_OAUTH`）
- **安全與人設**：`APPROVAL_MODE`、`DEFAULT_WORK_DIR`、`ALLOWED_WORK_DIRS`、`ALLOW_OPEN_IDS`、`ALLOW_ALL_USERS`、`GROUP_REQUIRE_MENTION`、`ASSISTANT_PERSONA`

---

## 3. 聊天指令速查

`/help`・`/status`・`/whoami`・`/claude [model]`・`/codex [model]`・`/dual <任務>`・`/cwd <路徑>`・`/mode <card|auto|readonly>`・`/new`・`/stop`・`/allow`・`/deny`

---

## 4. 常見故障排除重點

- 完整 15 項故障排除請見 [`HANDOVER.md` 第 11 節](./HANDOVER.md#11-實戰踩坑與故障排除表)。
- 最常見 4 雷：
  1. 後台不能存長連接 → 先 `npm start` 再點儲存。
  2. `1000040351` → 飛書/Lark 憑證填反。
  3. 群組 `@` 沒反應 → 必須從 `@` 選單點選真實 Bot，且 Lark/飛書開通 `im:message.group_at_msg:readonly`。
  4. 改 `.env` 或程式碼後沒生效 → `npm run build && ./scripts/launchd.sh restart`（僅改 `.env` 直接 restart）。
