# lark-agent-bridge 完整交接手冊（公開版・含三平台 Bot 從零創建教學）

> **用途**：將整套「**Lark 國際版 / 飛書國內版 / 釘釘 DingTalk → Claude & Codex**」本地長連線橋接服務，安全、完整、可重現的部署與交接到任何一台 **Mac mini**（或 macOS 電腦）。
>
> **公開倉庫安全聲明**：本文件與倉庫**不包含任何 API Key、App Secret、Client Secret、真實組織 App ID 或帳號密碼**。所有機密請透過密碼管理工具（如 1Password / Bitwarden）另行交付，並於交接完成後**重新輪換（rotate）一組新金鑰**。

---

## 目錄

1. [專案總覽與系統架構](#1-專案總覽與系統架構)
2. [雙獨立 Bot vs 單一 Bot 模式選擇](#2-雙獨立-bot-vs-單一-bot-模式選擇)
3. [移機交接流程與舊機停用清單](#3-移機交接流程與舊機停用清單)
4. [從零創建 Bot 完整教學（三平台細步驟）](#4-從零創建-bot-完整教學三平台細步驟)
   - [A. Lark 國際版](#a-lark-國際版httpsopenlarksuitecom)
   - [B. 飛書國內版](#b-飛書國內版httpsopenfeishucn)
   - [C. 釘釘 DingTalk](#c-釘釘-dingtalkhttpsopen-devdingtalkcom)
5. [新機器（Mac mini）一步步部署 SOP](#5-新機器mac-mini一步步部署-sop)
6. [`.env` 完整欄位對照表](#6-env-完整欄位對照表)
7. [聊天指令速查與權限說明](#7-聊天指令速查與權限說明)
8. [交接部署紀錄表（給接手方自行填寫，勿 commit 到公開庫）](#8-交接部署紀錄表給接手方自行填寫勿-commit-到公開庫)
9. [上線驗收測試矩陣](#9-上線驗收測試矩陣)
10. [正式上線安全檢查清單](#10-正式上線安全檢查清單)
11. [實戰踩坑與故障排除表](#11-實戰踩坑與故障排除表)
12. [日常維運、升級與回滾指令](#12-日常維運升級與回滾指令)
13. [交給接手方 Claude Code 的標準開場白](#13-交給接手方-claude-code-的標準開場白)

---

## 1. 專案總覽與系統架構

```mermaid
flowchart LR
  subgraph IM["IM 平台（免公網 IP・主動連出）"]
    Lark["Lark 國際版<br/>WebSocket 長連線"]
    Feishu["飛書國內版<br/>WebSocket 長連線"]
    Ding["釘釘 DingTalk<br/>Stream 長連線"]
  end

  subgraph Mac["本地 Mac mini（launchd 常駐：com.lark-agent-bridge）"]
    Bridge["lark-agent-bridge<br/>去重 / FIFO 排隊 / 白名單 / 審批"]
    Claude["Claude Agent SDK<br/>(ANTHROPIC_API_KEY)"]
    Codex["OpenAI Codex SDK<br/>(OPENAI_API_KEY)"]
    Store["data/sessions.json<br/>原子持久化"]
  end

  Lark <--> Bridge
  Feishu <--> Bridge
  Ding <--> Bridge
  Bridge --> Claude
  Bridge --> Codex
  Bridge <--> Store
```

### 核心特性
- **三平台隔離並跑**：單一 Node.js 進程可同時掛載 **Lark 國際版**（`open.larksuite.com`）、**飛書國內版**（`open.feishu.cn`）與 **釘釘**（`open-dev.dingtalk.com`），免公網 IP、免 ngrok、免網域。
- **純 API 驅動 + 子行程環境隔離**：
  - 子行程環境經 `buildSanitizedAgentEnv()` 嚴格過濾：**不會**將平台 Secret 或另一家 AI 供應商的 API Key 暴露給 Agent 的 `Bash` 工具。
  - `ClaudeRunner` 預設 `settingSources: []`，**不會**讀取本機個人的 `~/.claude/CLAUDE.md` 或私有知識庫；團隊小助手人設統一由 [`src/agents/assistant-persona.ts`](./src/agents/assistant-persona.ts) 注入。
- **穩定防重推**：WS / Stream Handler 立即回 ACK（不阻塞等待 Agent），內建 `message_id` 去重（依 Bot Profile 隔離）、同對話 FIFO 佇列（`/stop` 可中止）、`sessions.json` 原子寫入。
- **串流回覆與自動降級**：
  - **Lark / 飛書**：優先使用 CardKit 2.0 打字機串流；未開通 `cardkit:card:write` 時自動降級為 `im.v1.message.patch`。
  - **釘釘**：有填 `DINGTALK_CARD_TEMPLATE_ID` 時走 AI 卡片串流（超過 2.4KB 自動補發完整 Markdown）；留空則自動走 `sessionWebhook` Markdown（無截斷、最穩定），若 webhook 過期會自動降級走 OpenAPI（`oToMessages/batchSend` / `groupMessages/send`）。
- **雙軌權限審批**：預設 `APPROVAL_MODE=card`，寫檔或執行指令前要求發起人本人確認：
  - Lark / 飛書：互動卡片按鈕 + 文字 `/allow` `/deny` 備援。
  - 釘釘：文字提示 + `/allow` `/deny`。
- **系統需求**：macOS（建議 Mac mini 常駐）、**Node.js >= 20**（建議 Node 22 LTS）、可正常連線至 `api.anthropic.com` / `api.openai.com` 與目標 IM 平台。

### 專案目錄結構

```text
lark-agent-bridge/
├── src/
│   ├── index.ts                    # 服務入口（啟動所有已設定的平台 Bot）
│   ├── config.ts                   # .env 解析、雙 Bot 映射、環境隔離 buildSanitizedAgentEnv()
│   ├── router.ts                   # 指令路由、佇列、審批、/dual 雙引擎編排
│   ├── commands.ts                 # 聊天訊息與斜線指令解析
│   ├── approvals.ts                # 權限確認管理器（逾時自動拒絕）
│   ├── security.ts                 # 白名單、/cwd realpath 防逃逸、高風險指令攔截
│   ├── session-store.ts            # sessions.json 原子持久化
│   ├── chat-queue.ts               # 同對話 FIFO 佇列與中止控制
│   ├── dedup.ts                    # message_id 去重（依 Bot Profile 隔離）
│   ├── agents/
│   │   ├── assistant-persona.ts    # 工作小助手系統人設（模型、平台、能力、指令說明）
│   │   ├── claude-runner.ts        # Claude Agent SDK 封裝
│   │   └── codex-runner.ts         # OpenAI Codex SDK 封裝
│   ├── lark/
│   │   ├── region-bridge.ts        # Lark / 飛書 WSClient 橋接器
│   │   ├── card-streamer.ts        # CardKit 2.0 串流 + patch 降級
│   │   ├── approval-card.ts        # 審批卡片建置與回調處理
│   │   └── attachments.ts          # 圖片/檔案附件下載（大小上限保護）
│   └── dingtalk/
│       ├── dingtalk-bridge.ts      # DingTalk Stream 橋接器
│       ├── api.ts                  # DingTalk Token / OpenAPI 發送封裝
│       └── card-streamer.ts        # AI 卡片串流 + sessionWebhook Markdown 降級
├── scripts/
│   ├── setup.ts                    # 互動式 .env 設定精靈（單 Bot 快捷，權限自動設 0600）
│   ├── doctor.ts                   # 零 Token 體檢工具（支援 --offline / --json）
│   └── launchd.sh                  # macOS LaunchAgent 常駐管理腳本
├── test/                           # node:test 單元與整合測試（npm test）
├── .env.example                    # 設定範本（無敏感資訊）
├── HANDOVER.md                     # 本完整交接手冊
├── CLAUDE.md                       # 給接手 Claude Code 的精簡操作手冊
├── README.md                       # 專案首頁
└── package.json                    # 相依套件與 npm scripts
```

---

## 2. 雙獨立 Bot vs 單一 Bot 模式選擇

| 比較項目 | 雙獨立 Bot 模式（推薦） | 單一 Bot 模式 |
| :--- | :--- | :--- |
| 每個平台需建應用數 | **2 個**（`Claude Bot` + `Codex Bot`） | **1 個** |
| 使用的 `.env` 變數 | `*_CLAUDE_*` 與 `*_CODEX_*` | `LARK_*` / `FEISHU_*` / `DINGTALK_*` |
| 群組互動體驗 | 明確 `@Claude Bot` 或 `@Codex Bot`，各司其職、互不干擾 | 同一個 Bot，需用 `/claude`、`/codex` 切換引擎 |
| Session 與佇列 | 兩隻 Bot 各自獨立，可同時併發回覆 | 同一對話共用佇列，依序執行 |
| `/dual` 雙引擎協作 | 視需要仍可呼叫（Claude 實作 → Codex 盲審） | 原生支援 |
| 適合場景 | 團隊群組協作、分工清楚 | 個人自用、想少開後台應用 |

> [!TIP]
> 兩個模式可混用（例如：Lark 開雙 Bot、釘釘只開單 Bot），`src/config.ts` 會依實際填寫的環境變數自動掛載。

---

## 3. 移機交接流程與舊機停用清單

### 交接順序（建議照做，避免停機或搶事件）

1. **接手方**先在新 Mac mini 透過 `git clone` 取得本倉庫，完成 `npm install`、`npm run build` 與測試（第 5 節 Step 1）。
2. **決定 Bot 歸屬**：
   - **方案 A（最乾淨，推薦）**：接手方在自己的組織後台重新建立新 App（第 4 節），新舊完全隔離，免擔心舊權限殘留。
   - **方案 B（沿用既有 App）**：由原持有者透過密碼管理器交付 `App ID` / `App Secret` / `Client Secret`，接手方上線前**務必先停掉舊機 `launchd`**，並在穩定後輪換 Secret。
3. **舊機停用（避免雙機互搶同一組 Bot 的長連線事件！）**：
   > [!WARNING]
   > Lark / 飛書 / 釘釘**不可讓兩台機器同時掛載同一組 App ID**，否則訊息會被隨機分流或造成重複/遺漏回覆。
   ```bash
   cd /path/to/old/lark-agent-bridge
   ./scripts/launchd.sh uninstall
   ```
4. **交付/輪換金鑰清單**：
   - Anthropic API Key（<https://console.anthropic.com>）
   - OpenAI API Key（<https://platform.openai.com>）
   - 各平台 `App Secret` / `Client Secret`（若沿用舊 App）
5. **絕對不要透過聊天群或 Git 傳遞**：`.env`、`data/sessions.json`、`logs/*.log`。

---

## 4. 從零創建 Bot 完整教學（三平台細步驟）

> 若採用**雙獨立 Bot 模式**，請在每個平台**重複執行兩次建應用流程**（一隻命名 `Claude Bot`、一隻命名 `Codex Bot`），分別取得兩組憑證填入對應的 `*_CLAUDE_*` 與 `*_CODEX_*` 變數。

---

### A. Lark 國際版（<https://open.larksuite.com>）

> [!IMPORTANT]
> **租戶隔離限制（必看！）**：自建應用（Custom App）**只能加入建立它那個組織的內部群**，個人測試組織通常沒有外部共用開關，無法把 Bot 拉進公司或外部群。**務必先切換到目標企業組織再建應用！**

1. **登入並切換組織**
   - 前往 <https://open.larksuite.com> 登入，右上角確認目前切換在**目標企業組織**。
   - 進入 **Developer Console → Create Custom App**（企業自建應用）。
   - 填寫名稱（例如 `Claude Bot` / `Codex Bot`）、描述、上傳圖示 → **Create**。
2. **啟用機器人能力**
   - 左側選單 → **Add Features（添加應用能力）** → 選擇 **Bot（機器人）** → **Add**。
3. **批次導入權限（Permissions & Scopes）**
   - 左側選單 → **Permissions & Scopes（權限管理）** → 點 **Batch Import/Export Scopes（批量導入/導出權限）**。
   - 貼上以下完整 JSON（共 **7 個** tenant scopes）並確認導入：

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

   | Scope | 用途 |
   | :--- | :--- |
   | `im:message` / `im:message:send_as_bot` | 以機器人身分發送訊息 |
   | `im:message.p2p_msg:readonly` | 接收私聊訊息 |
   | `im:message.group_at_msg:readonly` | 接收群組內 `@Bot` 訊息 |
   | `im:message:update` | 更新既有卡片（CardKit 降級 `patch` 用） |
   | `im:resource` | 下載使用者傳送的圖片/檔案附件 |
   | `cardkit:card:write` | CardKit 2.0 打字機串流卡片 |

   *(選配：若設 `GROUP_REQUIRE_MENTION=false` 想免 `@` 讀所有群訊息，再額外加 `im:message.group_msg`。)*
4. **複製憑證**
   - 左側選單 → **Credentials & Basic Info（憑證與基礎資訊）**。
   - 複製 **App ID**（`cli_...`）與 **App Secret**，填入 `.env`：
     - 雙 Bot 模式：`LARK_CLAUDE_APP_ID` / `LARK_CLAUDE_APP_SECRET`、`LARK_CODEX_APP_ID` / `LARK_CODEX_APP_SECRET`
     - 單 Bot 模式：`LARK_APP_ID` / `LARK_APP_SECRET`
5. **設定事件與回調（必須先啟動本機程式！）**
   - 後台規定本機程式必須**先連上 WebSocket**，才允許儲存長連接。
   - 先在新機執行 `npm start`，確認終端印出 `[lark:claude] WebSocket long connection started.`（或對應 profile）。
   - 回到後台 → **Events and Callbacks（事件與回調）**：
     - **Event configuration（事件配置）** → 訂閱方式選 **Receive events through persistent connection（使用長連接接收事件）** → **Save** → **Add Events** → 加入 **`im.message.receive_v1`**。
     - **Callback configuration（回調配置）** → 訂閱方式同樣選 **使用長連接接收回調** → **Save** → **Add Callbacks** → 加入 **`card.action.trigger`**（卡片審批按鈕必備）。
6. **建立版本並發布**
   - 左側選單 → **Version Management & Release（版本管理與發布）** → **Create a version**（填 `1.0.0`）。
   - 設定可用範圍（Availability：目標成員或全員）→ 送審 / 發布。
   - 正式企業租戶**需由企業管理員在管理後台核准**（狀態變為 `Approved / 已發布` 才搜得到 Bot）。
7. **拉入群組並測試**
   - 在 Lark 打開目標群組 → 右上角 **設定 / 群機器人 → 添加機器人** → 搜尋並加入 `Claude Bot` 與 `Codex Bot`。
   - 群組內用**真正的 `@` 選單點選**機器人送出訊息測試（純手打文字 `@Claude Bot` 不會觸發 mention）。

---

### B. 飛書國內版（<https://open.feishu.cn>）

> [!NOTE]
> **註冊注意事項**：飛書國內版目前註冊**僅支援手機號碼**（支援 `+86` / `+886`），無純 Email 註冊頁籤。請由接手人以手機註冊並建立免費組織後再進入開放平台。

1. 登入 **飛書開放平台**（<https://open.feishu.cn>）→ 右上角確認組織正確 → **開發者後台 → 創建企業自建應用**。
2. 填寫名稱（`Claude Bot` / `Codex Bot`）、描述與圖示。
3. **添加應用能力** → 啟用 **機器人（Bot）**。
4. **權限管理** → **批量導入/導出權限** → 貼上與 Lark 完全相同的 **7 個 tenant scopes JSON**（見 `A.3`）並申請開通。
5. **憑證與基礎資訊** → 複製 **App ID** 與 **App Secret**，填入 `.env`：
   - 雙 Bot 模式：`FEISHU_CLAUDE_APP_ID` / `FEISHU_CLAUDE_APP_SECRET`、`FEISHU_CODEX_APP_ID` / `FEISHU_CODEX_APP_SECRET`
   - 單 Bot 模式：`FEISHU_APP_ID` / `FEISHU_APP_SECRET`
6. **先啟動本機 `npm start`**，確認終端印出 `[feishu:claude] WebSocket long connection started.`（或對應 profile）。
7. 回飛書後台 **事件與回調**：
   - **事件配置** → 訂閱方式選 **「使用長連接接收事件」** → 儲存 → 添加 **`im.message.receive_v1`**。
   - **回調配置** → 訂閱方式選 **「使用長連接接收回調」** → 儲存 → 添加 **`card.action.trigger`**。
8. **版本管理與發布** → 創建版本 `1.0.0` → 可用範圍選 **「所有員工」**（或指定成員）→ 發布。
9. 在 **飛書桌面/手機 App** 打開測試群 → 群設定 → 群機器人 → 添加自建機器人（搜尋 `Claude Bot` / `Codex Bot`）→ `@` 測試。

---

### C. 釘釘 DingTalk（<https://open-dev.dingtalk.com>）

> [!WARNING]
> **釘釘 3 個實戰限制（必看！）**：
> 1. 釘釘網頁版聊天（`im.dingtalk.com`）已停用，拉群與測試**必須使用釘釘桌面版（macOS/Windows）或手機 App**。
> 2. **應用名稱禁止空格**（請用 `ClaudeBot`、`CodexBot`，不要用 `Claude Bot`）。
> 3. **應用描述禁止括號與句號**（例如填 `Anthropic Claude AI Assistant` 或 `OpenAI Codex AI Assistant`）。

1. **建立組織與應用**
   - 若無組織，建議直接用**釘釘桌面或手機 App** 免費建立內部組織（免營業執照）。
   - 登入 **釘釘開放平台**（<https://open-dev.dingtalk.com>）→ 右上角切換至目標組織 → **應用開發 → 企業內部開發 → 釘釘應用 → 創建應用**。
   - 填入名稱（`ClaudeBot` / `CodexBot`，**無空格**）、描述（**無括號與句號**）、上傳圖示。
2. **開啟機器人與 Stream 模式**
   - 左側選單 → **應用能力 → 添加應用能力 → 機器人**。
   - 打開 **機器人配置** 開關，填寫名稱、簡介、圖示。
   - **消息接收模式** 選擇 **`Stream 模式`**。
   - 點 **發布**（發布機器人設定）。
3. **開通 4 個必要權限**
   - 左側選單 → **權限管理** → 搜尋並逐一申請開通：
     - `qyapi_robot_sendmsg`（機器人發送訊息）
     - `Card.Instance.Write`（建立並投放互動卡片）
     - `AICard.Instance.Write`（AI 卡片實例寫入）
     - `Card.Streaming.Write`（AI 卡片流式更新）
4. **（選配）AI 卡片模板**
   - 想要打字機串流卡片動畫：前往 <https://card.dingtalk.com> 建立「消息卡片 → AI 卡片」，綁定 Markdown 欄位（預設名 `markdown`）與 `flowStatus`，發布後將 `cardTemplateId` 填入 `.env` 的 `DINGTALK_CARD_TEMPLATE_ID`。
   - **不建模板也能完全穩定運作**：留空 `DINGTALK_CARD_TEMPLATE_ID` 時，系統自動走 `sessionWebhook` Markdown 回覆（無字數截斷，最穩）。
5. **複製憑證**
   - 左側選單 → **憑證與基礎信息** → 複製 **`Client ID`**（亦作 `Robot Code`）與 **`Client Secret`**（介面遮罩顯示 `****`，點右側複製按鈕取得）。
   - 填入 `.env`：
     - 雙 Bot 模式：`DINGTALK_CLAUDE_CLIENT_ID` / `DINGTALK_CLAUDE_CLIENT_SECRET` / `DINGTALK_CLAUDE_ROBOT_CODE`、`DINGTALK_CODEX_CLIENT_ID` / `DINGTALK_CODEX_CLIENT_SECRET` / `DINGTALK_CODEX_ROBOT_CODE`
     - 單 Bot 模式：`DINGTALK_CLIENT_ID` / `DINGTALK_CLIENT_SECRET` / `DINGTALK_ROBOT_CODE`
6. **版本管理與發布**
   - 左側選單 → **版本管理與發布** → **創建新版本**（`1.0.0`）→ 可見範圍選 **「全部員工」**（或指定成員）→ 發布上線，確認狀態顯示 **`已上线`**。
7. **拉入群組測試（需在桌面/手機 App 操作）**
   - 打開 **釘釘 App** → 切換至對應組織 → 進入目標群組 → 右上角 **群組設定 → 機器人 → 加機械人** → 搜尋 `ClaudeBot` 與 `CodexBot` → 點 **添加 → 完成**。
   - 在群組輸入框點 `@` 圖示從選單選擇真實的 `ClaudeBot` / `CodexBot` 標籤並提問測試。

---

## 5. 新機器（Mac mini）一步步部署 SOP

### Step 1：安裝環境與驗證程式碼

```bash
# 確認 Node.js >= 20（若無請先安裝 Homebrew 與 Node 22）
node -v && npm -v
# brew install node@22

git clone https://github.com/altoslab-offical/lark-agent-bridge.git
cd lark-agent-bridge
npm install
npm run typecheck && npm run build && npm test
```

確認 `typecheck`、`build` exit code `0`，且 `npm test` 全部通過。

### Step 2：建立工作目錄與 `.env`（鎖定 `0600` 權限）

```bash
# 建議建立專用工作目錄，避免讓 Bot 直接存取整個 $HOME
mkdir -p ~/workspace

# 複製範本並鎖定權限
cp .env.example .env && chmod 600 .env
```

依第 6 節編輯 `.env`：
- 填入 `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` 與指定模型（例如 `CLAUDE_MODEL`、`CODEX_MODEL`）。
- 填入對應平台的 Bot 憑證（雙 Bot 模式填 `*_CLAUDE_*` / `*_CODEX_*`，未啟用者留空）。
- 設定 `DEFAULT_WORK_DIR=~/workspace` 與 `ALLOWED_WORK_DIRS=~/workspace`（多目錄用逗號分隔）。
- 第一次啟動可先讓 `ALLOW_OPEN_IDS=` 留空、`ALLOW_ALL_USERS=false`（Bootstrap 模式，只放行 `/whoami`）。

> *補充：`npm run setup` 提供互動式精靈（適合單 Bot 快捷設定）；若採雙 Bot 模式請直接編輯 `.env` 並保持 `chmod 600 .env`。*

### Step 3：執行零 Token 體檢（Doctor）

```bash
npm run doctor                # 完整體檢（不消耗任何 LLM Token）
npm run doctor -- --offline   # 僅離線檢查格式與本機權限
npm run doctor -- --json      # 純 JSON 輸出（適合腳本驗證）
```

檢查內容：Node 版本、`.env` 權限是否 `0600`、各 Bot 的憑證/OAuth 與 Token 連通性、Anthropic/OpenAI `/v1/models`、工作目錄可寫性。除了尚未填的 `ALLOW_OPEN_IDS` 與尚未安裝的 `launchd` 會顯示 `[WARN]` 外，其餘必要項目都應為 `[PASS]`。

### Step 4：前台啟動連線並回後台儲存長連接

```bash
npm start
```

確認終端機印出每個已啟用 Bot 的連線成功訊息：
- `[lark:claude] WebSocket long connection started.` / `[lark:codex] WebSocket long connection started.`
- `[feishu:claude] WebSocket long connection started.` / `[feishu:codex] WebSocket long connection started.`
- `[dingtalk:claude] Stream long connection started.` / `[dingtalk:codex] Stream long connection started.`

保持此終端機開啟，回到 **Lark / 飛書開放平台** 完成事件與回調的「使用長連接接收」儲存與版本發布（第 4 節）。

### Step 5：取得使用者 ID 並鎖定白名單

1. 在每個平台私聊 Bot（或群組 `@Bot`）發送：`/whoami`。
2. 複製回覆中的 `open_id / staff_id`（Lark/飛書為 `ou_...`，釘釘為 `senderStaffId`）。
3. 填入 `.env`（多平台/多人用逗號分隔）：
   ```env
   ALLOW_OPEN_IDS=ou_lark_user1,ou_feishu_user1,dingtalk_staff_id_1
   ALLOW_ALL_USERS=false
   ```
4. 在前台終端機按 `Ctrl+C` 結束測試。

### Step 6：註冊 Mac mini 開機常駐（LaunchAgent）與防休眠

```bash
./scripts/launchd.sh install
./scripts/launchd.sh status
npm run doctor
```

建議關閉 Mac mini 自動休眠（僅關閉螢幕省電，需 `sudo`）：

```bash
sudo pmset -a sleep 0 displaysleep 10 autorestart 1
```

---

## 6. `.env` 完整欄位對照表

| 變數 | 必填 | 說明 |
| :--- | :--- | :--- |
| **Lark 國際版（雙獨立 Bot 推薦）** | | |
| `LARK_CLAUDE_APP_ID` / `LARK_CLAUDE_APP_SECRET` | 選一模式 | `Claude Bot` 憑證（`pinnedAgent=claude`） |
| `LARK_CODEX_APP_ID` / `LARK_CODEX_APP_SECRET` | 選一模式 | `Codex Bot` 憑證（`pinnedAgent=codex`） |
| `LARK_APP_ID` / `LARK_APP_SECRET` | 選一模式 | 單一 Bot 模式（可對話內 `/claude` `/codex` 切換） |
| **飛書國內版（雙獨立 Bot 推薦）** | | |
| `FEISHU_CLAUDE_APP_ID` / `FEISHU_CLAUDE_APP_SECRET` | 選一模式 | `Claude Bot` 憑證 |
| `FEISHU_CODEX_APP_ID` / `FEISHU_CODEX_APP_SECRET` | 選一模式 | `Codex Bot` 憑證 |
| `FEISHU_APP_ID` / `FEISHU_APP_SECRET` | 選一模式 | 單一 Bot 模式 |
| **釘釘 DingTalk（雙獨立 Bot 推薦）** | | |
| `DINGTALK_CLAUDE_CLIENT_ID` / `DINGTALK_CLAUDE_CLIENT_SECRET` | 選一模式 | `ClaudeBot` 憑證（亦相容 `_APP_KEY` / `_APP_SECRET`） |
| `DINGTALK_CLAUDE_ROBOT_CODE` | 否 | 預設等於 `DINGTALK_CLAUDE_CLIENT_ID` |
| `DINGTALK_CODEX_CLIENT_ID` / `DINGTALK_CODEX_CLIENT_SECRET` | 選一模式 | `CodexBot` 憑證 |
| `DINGTALK_CODEX_ROBOT_CODE` | 否 | 預設等於 `DINGTALK_CODEX_CLIENT_ID` |
| `DINGTALK_CLIENT_ID` / `DINGTALK_CLIENT_SECRET` / `DINGTALK_ROBOT_CODE` | 選一模式 | 單一 Bot 模式 |
| `DINGTALK_CARD_TEMPLATE_ID` | 否 | AI 卡片模板 ID；**留空自動走 `sessionWebhook` Markdown** |
| `DINGTALK_CARD_CONTENT_KEY` | 否 | 模板綁定的 Markdown 變數名，預設 `markdown` |
| **AI 引擎** | | |
| `ANTHROPIC_API_KEY` | 引擎二擇一 | Anthropic API Key（Claude Agent SDK） |
| `ANTHROPIC_BASE_URL` | 否 | 企業代理 / 自訂 endpoint |
| `CLAUDE_MODEL` | 否 | 預設模型 ID；留空走 SDK 預設 |
| `CLAUDE_MAX_TURNS` | 否 | 單回合最大工具呼叫回合數 |
| `CLAUDE_USE_LOCAL_OAUTH` | 否 | 預設 `false`；`true` 改用本機 Claude OAuth |
| `OPENAI_API_KEY` | 引擎二擇一 | OpenAI API Key（亦相容 `CODEX_API_KEY`） |
| `OPENAI_BASE_URL` | 否 | 企業代理 / 自訂 endpoint（亦相容 `CODEX_BASE_URL`） |
| `CODEX_MODEL` | 否 | 預設模型 ID；留空走 SDK 預設 |
| `CODEX_SKIP_GIT_REPO_CHECK` | 否 | 預設 `true`，允許在非 git 資料夾使用 Codex |
| `CODEX_USE_LOCAL_OAUTH` | 否 | 預設 `false`；`true` 改用本機 Codex OAuth |
| **行為與安全** | | |
| `DEFAULT_AGENT` | 否 | 單 Bot 模式新對話預設引擎：`claude` 或 `codex` |
| `APPROVAL_MODE` | 否 | `card`（預設，最安全）/ `auto` / `readonly` |
| `APPROVAL_TIMEOUT_MS` | 否 | 審批逾時毫秒數，預設 `300000`（5 分鐘） |
| `DEFAULT_WORK_DIR` | 建議 | 預設工作目錄（支援 `~/`） |
| `ALLOWED_WORK_DIRS` | 建議 | 允許 `/cwd` 切換的根目錄（逗號分隔） |
| `ALLOW_OPEN_IDS` | 強烈建議 | 白名單使用者 `open_id` / `staff_id`（逗號分隔） |
| `ALLOW_ALL_USERS` | 否 | 預設 `false`；**正式環境務必維持 `false`** |
| `GROUP_REQUIRE_MENTION` | 否 | 預設 `true`，群組必須 `@Bot` 才觸發 |
| **儲存、串流與人設** | | |
| `DATA_DIR` | 否 | 預設 `./data`（存 `sessions.json` 與附件） |
| `MAX_ATTACHMENT_BYTES` | 否 | 附件下載上限（bytes），預設 `15728640`（15 MB） |
| `STREAM_FLUSH_MS` | 否 | CardKit 串流更新間隔（ms），預設 `250` |
| `ASSISTANT_PERSONA` | 否 | 選填；補充團隊客製化人設/回覆風格（附加於系統提示詞尾端） |

---

## 7. 聊天指令速查與權限說明

| 指令 | 功能 | 備註 |
| :--- | :--- | :--- |
| `/help` | 顯示完整使用說明 | |
| `/status` | 查看目前引擎、模型、目錄、權限模式、Session ID、排隊狀態 | |
| `/whoami` | 顯示自己的 `open_id / staff_id` 與 `chat_id` | 即使未在白名單也能用 |
| `/claude [model]` | 切換為 Claude 或動態切換模型 | 雙 Bot 模式下，對 `Codex Bot` 下會提示改 `@Claude Bot` |
| `/codex [model]` | 切換為 Codex 或動態切換模型 | 雙 Bot 模式下，對 `Claude Bot` 下會提示改 `@Codex Bot` |
| `/dual <任務>` | Stage 1 Claude 實作 → Stage 2 Codex 唯讀審查 | 需同時啟用兩家 API Key |
| `/cwd <路徑>` | 切換工作目錄 | 受 `ALLOWED_WORK_DIRS` 與 `realpath` 防逃逸限制 |
| `/mode <card\|auto\|readonly>` | 切換當前對話權限模式 | `Codex` 在 `readonly` 下為 read-only sandbox，其餘為 workspace-write |
| `/new` | 重置本對話記憶與 Session | 更換模型後建議執行一次 |
| `/stop` | 中止執行中任務、取消待審批卡片並清空佇列 | |
| `/allow` / `/deny` | 文字回覆允許 / 拒絕待審批工具 | 全平台通用（僅限發起人本人） |

---

## 8. 交接部署紀錄表（給接手方自行填寫，勿 commit 到公開庫）

建議接手方把以下表格複製到**內部私密文件（Notion / 飛書文件 / 1Password 備忘錄）**記錄：

| 平台 / 組織名稱 | Bot 名稱 | `.env` Profile | App ID / Client ID | 測試群組名稱 | 模型 ID | 擁有者 / 管理員 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Lark（`<組織名>`） | `Claude Bot` | `lark:claude` | `cli_...` | `<群組名>` | `<model>` | `<負責人>` |
| Lark（`<組織名>`） | `Codex Bot` | `lark:codex` | `cli_...` | `<群組名>` | `<model>` | `<負責人>` |
| 飛書（`<組織名>`） | `Claude Bot` | `feishu:claude` | `cli_...` | `<群組名>` | `<model>` | `<負責人>` |
| 飛書（`<組織名>`） | `Codex Bot` | `feishu:codex` | `cli_...` | `<群組名>` | `<model>` | `<負責人>` |
| 釘釘（`<組織名>`） | `ClaudeBot` | `dingtalk:claude` | `ding...` | `<群組名>` | `<model>` | `<負責人>` |
| 釘釘（`<組織名>`） | `CodexBot` | `dingtalk:codex` | `ding...` | `<群組名>` | `<model>` | `<負責人>` |

---

## 9. 上線驗收測試矩陣

全部部署完成後，請在**每個已啟用的平台**依序實測以下 6 項：

| # | 測試項目 | 操作方式 | 預期結果 |
| :--- | :--- | :--- | :--- |
| 1 | 連通體檢 | 終端執行 `npm run doctor` | 所有已設定平台與 API Key 皆 `[PASS]` |
| 2 | 白名單攔截 | 用未加入 `ALLOW_OPEN_IDS` 的帳號私聊 | 一般訊息被拒；`/whoami` 可正常回覆 ID |
| 3 | 身分與模型回答 | 群組 `@Claude Bot` / `@Codex Bot` 問「你是誰？用什麼模型？」 | 正確回覆 `.env` 設定的模型代號與小助手能力 |
| 4 | 審批攔截 | 請 Claude Bot 在工作區建立一個測試檔 | 跳出卡片按鈕或 `/allow` `/deny` 確認提示；未允許不會寫檔 |
| 5 | 上下文記憶與重置 | 連續追問兩句，再發 `/new` 後再問 | `/new` 前記得上一句；`/new` 後視為新對話 |
| 6 | 常駐與錯誤日誌 | 執行 `./scripts/launchd.sh status` 與檢視 `logs/stderr.log` | 進程 `running`，無連續重啟或 API/權限錯誤 |

---

## 10. 正式上線安全檢查清單

- [ ] 舊機已執行 `./scripts/launchd.sh uninstall`（無雙機互搶同一組 App ID）
- [ ] 已輪換 Anthropic / OpenAI API Key（與必要時的平台 Secret）
- [ ] `.env` 權限確認為 `-rw-------`（`chmod 600 .env`）
- [ ] `git status` 確認 `.env`、`data/`、`logs/` 未被追蹤
- [ ] `ALLOW_ALL_USERS=false`
- [ ] `ALLOW_OPEN_IDS` 僅含授權成員 ID
- [ ] `ALLOWED_WORK_DIRS` 僅開放必要工作資料夾（切勿設 `/` 或整個 `~`）
- [ ] `APPROVAL_MODE=card`（除非純個人全信任環境）
- [ ] `npm run doctor` 必要項目全部 `[PASS]`
- [ ] 已完成第 9 節全部驗收項目

---

## 11. 實戰踩坑與故障排除表

| 症狀 | 原因與解法 |
| :--- | :--- |
| Lark / 飛書後台無法儲存「使用長連接接收事件」 | 本機程式尚未連上 WS。先執行 `npm start` 看到 `WebSocket long connection started.` 再點儲存。 |
| 錯誤碼 `1000040351`（incorrect domain name） | 飛書憑證誤填到 `LARK_*` 或反之。國內版填 `FEISHU_*`，國際版填 `LARK_*`。 |
| Lark 搜不到或無法把 Bot 拉進外部群 | 自建應用有租戶隔離，個人組織無法進外部群。請直接到**目標企業組織**底下重新建應用並由管理員核准。 |
| 飛書國內版找不到 Email 註冊選項 | 國內版僅支援手機號註冊（`+86` / `+886`），請用手機註冊後再建立組織。 |
| 釘釘網頁版打開顯示維護/跳轉下載 | 釘釘 Web 聊天（`im.dingtalk.com`）已停用，拉機器人與測試必須用**桌面版或手機 App**。 |
| 釘釘建立應用名稱/描述報錯 | 應用名稱**禁止空格**（用 `ClaudeBot` / `CodexBot`）；描述**禁止括號與句號**。 |
| 釘釘回答中的寬表格右側被裁切 | 桌面版窄視窗下寬 Markdown 表格會水平截斷；可點表格右上展開或橫向捲動，或在 `ASSISTANT_PERSONA` 加上「群組回覆優先用條列清單，避免寬表格」。 |
| 卡片無打字機動畫 / log 顯示 CardKit 降級 | 未開通 `cardkit:card:write`，或加完權限忘記重新發布版本。降級模式仍可正常回覆。 |
| 點擊 Lark / 飛書「允許執行」無反應 | 後台「回調配置」未開啟長連接或未添加 `card.action.trigger`（或改完未發布版本）。備援：直接回覆 `/allow` 或 `/deny`。 |
| 群組內說話 Bot 沒反應 | 必須使用**真正的 `@` 選單點選 Bot**（純打字 `@Bot` 不算 mention），且預設 `GROUP_REQUIRE_MENTION=true`；Lark/飛書需開通 `im:message.group_at_msg:readonly`。 |
| 換了模型後 Bot 還是報舊模型名 | 既有對話仍綁定舊 session；在該對話發 `/new`，或執行 `rm -f data/sessions.json && ./scripts/launchd.sh restart`。 |
| `doctor` 顯示 API Key 401 | 檢查 `.env` 是否誤加引號/空白、Key 是否過期，或 `*_BASE_URL` 是否設錯。 |
| 圖片/檔案附件下載失敗 | 確認 Lark/飛書已開通 `im:resource` 並重新發布版本。 |
| `launchd` 狀態異常 / 重複崩潰 | 執行 `./scripts/launchd.sh logs` 查看錯誤；常見為改程式後忘記 `npm run build`、`.env` 遺失或 Node 路徑錯誤。 |
| 修改程式碼或 `.env` 後未生效 | 改程式碼：`npm run build && ./scripts/launchd.sh restart`；僅改 `.env`：`./scripts/launchd.sh restart`。 |

---

## 12. 日常維運、升級與回滾指令

```bash
# 服務管理（macOS LaunchAgent：com.lark-agent-bridge）
./scripts/launchd.sh status       # 查看運行狀態
./scripts/launchd.sh logs         # 即時追蹤 stdout / stderr
./scripts/launchd.sh restart      # 重啟（修改 .env 後執行）
./scripts/launchd.sh stop         # 停止
./scripts/launchd.sh start        # 啟動
./scripts/launchd.sh uninstall    # 移除開機常駐

# 升級程式碼 / 套件後
git pull
npm install
npm run typecheck && npm run build && npm test
./scripts/launchd.sh restart

# 健康檢查
npm run doctor                    # 完整體檢（零 Token 消耗）
npm run doctor -- --offline       # 僅離線檢查
npm run doctor -- --json          # JSON 輸出

# 重置所有對話記憶（例如統一換模型後）
rm -f data/sessions.json && ./scripts/launchd.sh restart

# 若新版本異常，快速回滾到上一個 commit
git log --oneline -n 5
git checkout <PREV_COMMIT_SHA>
npm install && npm run build && ./scripts/launchd.sh restart
```

---

## 13. 交給接手方 Claude Code 的標準開場白

把以下文字直接貼給新 Mac mini 上的 Claude Code 即可：

```text
我剛接手 lark-agent-bridge 專案，請先完整閱讀專案根目錄的 HANDOVER.md 與 CLAUDE.md。
依照 HANDOVER.md 第 5 節幫我在這台 Mac mini 完成：
1. Node 環境檢查、npm install、typecheck / build / test
2. 建立 ~/workspace 與 .env（權限 600）
3. 等我填入 API Key 與各平台 Bot 憑證後，執行 npm run doctor 驗證
4. 啟動 npm start 讓我回後台儲存長連接事件/回調
5. 帶我用 /whoami 鎖定 ALLOW_OPEN_IDS 並確認 ALLOW_ALL_USERS=false
6. 安裝 launchd 開機常駐並完成驗收測試
過程中切勿把任何 API Key 或 Secret 原文印在回覆或 log 中。
```
