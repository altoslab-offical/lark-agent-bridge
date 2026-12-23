# ANTI_ONBOARDING.md — 給接手方 Antigravity（`anti`）的全自動部署與建置指令書

> **給接手方 `anti` 的最高指令**：
> - **全新部署 / 搬遷現有 10 隻職位 Bot（9 隻專員＋每群統一總窗口 `群組總理` `group-pm`）** → 照本手冊 Phase 1 → Phase 6 執行。
> - **老闆要「新增任意新職位 AI 員工」（如 HR 招聘、採購、銷售、投研、客服、電商、PR 等）** → 先完整閱讀 [**ROLE_FACTORY.md**](./ROLE_FACTORY.md)，用 `npm run role:new` 建立骨架並按 12 章培訓＋Scorecard（≥90 分）驗收通過後再上線！
>
> 你的任務是在這台新 Mac mini 上**全自動**把整套「**多職位 AI 員工團隊 × 業務與行政群組（+ 飛書 / 釘釘雙 Bot）**」架起來、連通、測試到**老闆可直接驗收的最高品質**。
>
> **鐵律（絕不偷懶推給老闆手動做）**：
> - **只要你自己的瀏覽器工具或終端機能做到的事，一律你自己去拿、自己去填、自己去點、自己去驗證！**
> - 例如：建立 Lark Custom App、開通 **9 個 tenant scopes**、點開 App Secret 顯示眼睛圖示（`VisibleOutlined`）自動抓取憑證寫進 `.env` (`0600`)、綁定 WebSocket 長連接事件與回調、送出版本發布、把 Bot 拉進對應群組、用真實 `@` 選單觸發端對端測試、讀回截圖與 `data/jobs/*.md` 驗證 `slop = 0`——**全部由你自己執行**。
> - **只有在真正無法自動化的關卡才請老闆出手**（例如：掃 QR 碼登入開放平台、企業管理員核准應用上架、提供外部供應商尚未出現在瀏覽器裡的 API Key）。
> - **安全紅線**：抓到的所有 `App Secret`、`Client Secret`、`API Key` 只直接寫進本機 `.env`（`chmod 600 .env`），**絕不**印在對話紀錄、log 或 git commit 中。

---

## 0. 一鍵複製給接手方 `anti` 的啟動指令

老闆或主管只需在專案目錄對自己的 `anti` 貼上這一段，就可以直接全自動跑到驗收：

```text
請先完整閱讀專案根目錄的 ANTI_ONBOARDING.md 與 HANDOVER.md，
依照 ANTI_ONBOARDING.md 的 Phase 1 → Phase 6 在這台 Mac mini 全自動完成部署與測試。

執行原則：
1. 凡是你能透過終端機或瀏覽器子代理自動拿到的資料（App ID、點眼睛圖示讀取 App Secret、開權限、綁長連接事件與回調、提交發布、拉 Bot 入群、跑測試、抓 group chat_id），一律由你自己自動完成，不要叫我手動去複製或點擊。
2. 只有在需要我掃碼登入、管理員點核准、或提供外部 API Key（Anthropic / OpenAI / xAI Grok / BytePlus Seedance）時，才一次列出清單向我要。
3. 絕不可把任何 Secret / API Key 原文印在回覆或 log 中，`.env` 權限必須鎖定 0600。
4. 全部完成後，用 API 與群組現場實測驗證：全部已掛載 Bot（含 `群組總理`）可讀群組名稱與歷史（im:chat:readonly + im:message.group_msg）、Schema 2.0 按鈕卡片正常顯示、去 AI 味分數 slop=0、且零錯誤後再向我回報。
```

---

## 1. 建置邏輯與設計哲學（為什麼這樣設計）

這套系統不是「把 LLM 接進聊天室」，而是以**中國大廠總裁／騰訊副總驗收標準**設計的 **多 Bot 協作 AI 團隊**：

### A. 核心架構（`src/roles/` — 單一 `ROLE_REGISTRY` 驅動）
0. **單一來源註冊表（[`src/roles/registry.ts`](./src/roles/registry.ts)）＋ 全能力自主取證**：
   - 全部職位的模型、`reasoningEffort`、`humanize` 旗標、`autoWebBrowse`（預設 `true`）、`riskLevel`（`R0–R3`）、`allowedHandoffTargets`、卡片顏色、按鈕、`approveReply` 與環境變數名稱都集中在 `ROLE_REGISTRY`，搭配 `npm run role:new` / `npm run role:check` / `npm run role:eval` 擴充任何新職位（詳見 [**ROLE_FACTORY.md**](./ROLE_FACTORY.md)）。
   - **絕不甩活給老闆（API 能做的全部自動做完）**：[`src/roles/tools/web-browse.ts`](./src/roles/tools/web-browse.ts) 提供 SSRF 安全開網頁（含 Jina Reader SPA 回退）＋ `gpt-6.2-sol` 即時聯網查證；[`src/roles/role-runner.ts`](./src/roles/role-runner.ts) 原生支援 **PDF / 圖片 / TXT / CSV 附件直讀**與 **Seedance 2.6 實體 `.mp4` 生成回傳**（`bridge.sendFile()`）；[`anti-ai-lint.ts`](./src/roles/anti-ai-lint.ts) 自動攔截「请老板自己去查 / 我无法打开网页」等推卸話術。
1. **一職位一 Bot（獨立身分、獨立頭像、每群統一總窗口 `群組總理`＋真實互 `@` 分工）**：
   - 7 大業務與行政群組共用 **9 隻專員 Bot ＋ 1 隻跨群統一總理 PM Bot（`group-pm`，`claude-opus-5-6`）**（核心職位跨群複用，不重複亂建 25 隻 Bot 浪費管理員審核）。
   - **統一總窗口編排（[`src/roles/pm-orchestrator.ts`](./src/roles/pm-orchestrator.ts)）**：老闆只需呼叫 `群組總理`，由 `GROUP_ROSTERS` 嚴格白名單控管本群可用專員（`accounting` / `legal` 強制單專員隔離，絕不跨部門洩漏），自動完成「拆單 → 最少足夠專員執行 → 單輪 QA 返工 → 忠實彙總交付」，遇 `blocked`/`revise` 立即攔停並過濾未通過圖片/影片與批准按鈕。
   - **解決 Lark/Feishu 平台封鎖 Bot-to-Bot 事件的坑**：Lark 預設不推播機器人發出的 `im.message.receive_v1`（防死循環）。本專案用 [`src/roles/handoff-bus.ts`](./src/roles/handoff-bus.ts) 雙軌解決：
     - **視覺上**：Bot A 在群組發出真實 `<at user_id="ou_...">` 標籤點名 Bot B。
     - **底層上**：同進程 Handoff Bus 直接把結構化產出、來源 URL、實體圖片路徑交給 Bot B 佇列（內建防死循環 `maxHops=9`、`maxQaRetries=2`）。
2. **「中國大老闆・貼身靠譜小秘書」預設簡體語境**：
   - [`src/roles/card-renderer.ts`](./src/roles/card-renderer.ts) 與全部角色手冊預設輸出**簡體中文**（只有老闆明確寫繁體才切換繁體）。
   - 語氣像跟了老闆很多年的貼身大秘：輕快應聲（`好的老板`/`收到老板`）、替老闆省腦子、絕不頂嘴或肉麻拍馬屁、不亂編未查證數據、避免台灣腔用語。
3. **長期員工記憶（`data/employee-memory.json`）**：
   - [`src/roles/employee-memory.ts`](./src/roles/employee-memory.ts) 在老闆說「记住：…」「以后…」時自動透過 `claude-haiku-5-5` 蒸餾規則、偏好與糾正並持久化。
   - **安全邊界**：預設僅限當前群組 `scope: "chat"`（避免跨群污染/刪除）；過濾密鑰與卡號；損壞 JSON 拒寫保護歷史；老闆可用自然語言「你记住什么了」「忘记+关键词」「清空本群记忆」管理。
4. **確定性結構化會計帳本（`data/ledger.json`）**：
   - [`src/roles/ledger-store.ts`](./src/roles/ledger-store.ts) 以整數分（`amountCents`）分幣種精準記帳，**不依賴 LLM 心算**。
   - 僅在 `accountant` 角色執行時寫入（避免行銷群提到「报销」誤入帳），按 `chatId` 隔離，支援 `(chatId, sourceMessageId, lineIndex)` 冪等去重與重複帳單亮燈攔截（`⚠️` 且自動隱藏盲目「确认已核」按鈕）。
   - 自然語言查詢：「本月账本」「撤销上一笔」（改標記 `reversed` 沖銷，不硬刪）。
5. **Lark / Feishu Interactive Card Schema 2.0 進階視覺＋原地 PATCH**：
   - [`src/roles/card-renderer.ts`](./src/roles/card-renderer.ts) 頂部自動渲染紅/黃/綠/藍裁決色條、細灰頁尾（來源＋「已参考公司 N 条相关规则」）、合規 `element_id: btn_${idx}`（符合官方 `^[a-zA-Z][a-zA-Z0-9_]{0,19}$` 規範）。
   - 長任務先發 1 張進度卡，完成後由**原發送 Bot 身分**透過 `im.v1.message.patch` 原地替換為最終成品卡，零刷屏。
   - 退件/跳過/疑似重複狀態自動隱藏 `定稿`／`确认已核` 按鈕；點「看完整版」優先保留最終交付段落。
6. **硬性去 AI 味（Anti-AI-Slop Skill + 審前洗稿）**：
   - 規範檔：[`roles/shared/anti-ai-voice.md`](./roles/shared/anti-ai-voice.md)（自動注入全部 9 隻 Bot）。
   - 檢測器：[`src/roles/anti-ai-lint.ts`](./src/roles/anti-ai-lint.ts)（硬禁詞命中即觸發 `claude-sonnet-5-6` 洗稿，涵蓋無逗號「不是…而是…」「说白了」「赋能」「笑死我了」等）。
   - 會計、法務、視覺與 QA 終審排除自動改寫，確保已核對數字、法條與 `PASS` 裁決絕不被洗稿篡改。
7. **安全隔離與並發防護**：
   - 未授權發言者在寫入記憶/帳本前即攔截；圖片路徑經 `realpathSync` 限定 `dataDir`（杜絕文字解析任意檔路徑）；`jobId` 改用 `crypto.randomUUID()`；`AbortController` 改為 `jobId` 級隔離。
   - `buildSanitizedAgentEnv()` 隔絕平台 Secret 與跨家 API Key；`ClaudeRunner` 設 `settingSources: []`。
8. **真正讀懂群組上下文 + 時間戳**：
   - 全部 9 隻 Bot 開通 **`im:chat:readonly`** + **`im:message.group_msg`**。
   - `getRecentChatHistory()` 使用遞迴文字抽取器解析 **Lark 巢狀互動卡片 JSON (`{ tag: "text", text }`)**，並附上 **`HH:mm`（Asia/Taipei）時間戳**。
   - 自然語言零 `/` 指令：「**拍**」「**发 A**」「**写信**」「**出图**」「**改短**」「**换简体**」「**明早 9 点提醒我发这篇**」「**有啥排期**」「**取消排期**」「**看完整版**」「**本月账本**」「**撤销上一笔**」「**你记住什么了**」。

---

## 2. 10 隻職位 Bot 與模型最強能力配置表

| # | `.env` 前綴 (`LARK_ROLE_*`) | Bot 名稱 | 描述 | 主力模型與關鍵參數 | 不可取代的強項 |
| :-: | :--- | :--- | :--- | :--- | :--- |
| 1 | `TOPIC_SCOUT` | `熱門話題 選題` | `跨平台 24h 熱點雷達與選題編輯` | **`grok-4.7`** (`x_search` + `from_date`/`to_date` + `max_turns:4`)；備援 `gpt-6.2-sol` (`web_search`) | 原生即時抓取 X 過去 24h 真實爆帖與互動數，免 Cookie |
| 2 | `COPYWRITER` | `文案生成` | `跨平台首席主筆（X / Threads / 小紅書）` | **`claude-opus-5-6`** (Prompt Cache + 自適應思考) | 中文/英文敘事語感與去 AI 味天花板，自動依群組切規則 |
| 3 | `VISUAL_DESIGNER` | `圖生成` | `跨平台視覺設計總監` | 企劃 `gpt-6.2-sol` (`reasoning:medium`) + 生圖 **`gpt-image-2.6-sunburst`** (草稿 `flare`) | 與 `flare` 同價但中英文字形、雜誌感構圖與一致性遠勝；直接上傳實體 PNG |
| 4 | `AUTO_REPLY` | `自動回覆` | `社群互動與公關專員` | **`claude-haiku-5-5`** (`$0.10/$0.50`)；偵測 L3 高風險自動升 **`claude-opus-5-6`** | 極低延遲省 40 倍成本，高風險/VIP 互動自動升級主管把關 |
| 5 | `QA_DIRECTOR` | `品質總監` | `大老闆視角跨模型盲審總編` | **`gpt-6.3-astra`** (`reasoning:medium` + 多模態 `input_image`) | 跨供應商盲審避免護短＋**直接逐像素審查配圖字形與構圖** |
| 6 | `PATROL_HUMOR` | `海巡幽默BOT` | `Threads 在地化機智海巡回文專員` | **`claude-opus-5-6`** (Prompt Cache) | 1 句好笑不尷尬的機智回文，自動避開政治/族群引戰 |
| 7 | `YOUTUBE_SCRIPT` | `YouTube 腳本` | `YouTube 高留存爆款腳本與分鏡編劇` | **`claude-opus-5-6`** + **`dreamina-seedance-2-6-261215`** (`seedance-gen.ts`) | 高留存 60s Shorts 分鏡，回「拍」產出逐鏡 Seedance 2.6 開拍包 |
| 8 | `ACCOUNTANT` | `會計專員` | `薪資計算、公司進帳與公司支出財務秘書` | **`gpt-6.3-astra`** (`reasoning:medium` + 發票圖片 OCR) | 雙幣別不亂加、會讀群組歷史自動抓重複記帳、區分大陸/台灣稅務社保 |
| 9 | `LEGAL_COUNSEL` | `法務專員` | `合約生成與合約檢查法務特助` | **`claude-opus-5-6`** (長文本＋自我檢核) | 紅黃綠燈快篩、抓無限賠償/IP/自動續約陷阱、回「寫信」起草修改函 |
| 10 | `GROUP_PM` | `群組總理` | `每群統一總窗口 PM 與幕僚長` | **`claude-opus-5-6`**（備援 `claude-sonnet-5-6`）＋ `autoWebBrowse: true` | 老闆只叫這一人；理解本群定位與 `GROUP_ROSTERS` 隔離邊界，自動拆單、盯 QA 返工、攔截風險並忠實彙總 |

### 7 大群組掛載矩陣（若已建立 `GROUP_PM` 建議每群加掛 `群組總理` 當統一總窗口）

| 群組名稱 | 場景 Key (`chat-contexts.json`) | 要拉入的 Bot |
| :--- | :--- | :--- |
| `推特 經營` | `twitter` | `群組總理`（總窗口）、`熱門話題 選題`、`文案生成`、`圖生成`、`自動回覆`、`品質總監`（5 專員 + 1 總理） |
| `海外資訊蒐集` | `overseas` | `群組總理`（總窗口）、`熱門話題 選題`、`品質總監`（2 專員 + 1 總理） |
| `thread 經營` | `threads` | `群組總理`（總窗口）、`海巡幽默BOT`、`文案生成`、`圖生成`、`品質總監`（4 專員 + 1 總理） |
| `小紅書經營` | `xhs` | `群組總理`（總窗口）、`熱門話題 選題`、`文案生成`、`圖生成`、`品質總監`（4 專員 + 1 總理） |
| `Youtube 自動經營` | `youtube` | `群組總理`（總窗口）、`熱門話題 選題`、`YouTube 腳本`、`圖生成`、`品質總監`（4 專員 + 1 總理） |
| `會計部門` | `accounting` | `群組總理`（總窗口，**隔離僅可派會計專員**）、`會計專員`（1 專員 + 1 總理） |
| `法務部門` | `legal` | `群組總理`（總窗口，**隔離僅可派法務專員**）、`法務專員`（1 專員 + 1 總理） |

*(另有 `抖音經營` 等群組可掛基礎雙 Bot：`Claude Bot` + `Codex Bot`。)*

---

## 3. 接手方 `anti` 全自動執行 SOP（Phase 1 → Phase 6）

### Phase 1：環境準備與基準驗證（`anti` 自動執行）

```bash
node -v && npm -v   # 需 Node.js >= 20；若無請跑 brew install node@22
npm install
npm run role:check && npm run role:eval
npm run typecheck && npm run build && npm test
mkdir -p ~/workspace data/generated data/jobs
test -f .env || (cp .env.example .env && chmod 600 .env)
```

預期：`role:check` 驗證 **10 roles / 0 errors**、`typecheck` / `build` exit `0`，`npm test` 全部通過（基準 **56/56 pass**）。

### Phase 2：檢查外部 API Key（只問真的缺的）

`anti` 先在終端確認 `.env` 缺少哪些 Key（**絕對不要印出值**）：

```bash
for k in ANTHROPIC_API_KEY OPENAI_API_KEY XAI_API_KEY ARK_API_KEY; do
  if grep -qE "^${k}=.+" .env; then echo "$k=SET"; else echo "$k=MISSING"; fi
done
```

若缺 Key，**一次問完**老闆：
- `ANTHROPIC_API_KEY`（必填：文案 / 海巡 / YouTube 腳本 / 法務 / 自動回覆 / 去 AI 味自動洗稿）
- `OPENAI_API_KEY`（必填：品質總監 / 會計 / 生圖 `gpt-image-2.6-sunburst` / 搜尋備援）
- `XAI_API_KEY`（強烈建議：`grok-4.7` 原生即時 X 搜尋）
- `ARK_API_KEY`（選填，YouTube Seedance 2.6 生片用；**注意區域差異**）：
  - **BytePlus 國際版**：`ARK_BASE_URL=https://ark.ap-southeast.bytepluses.com/api/v3`、`SEEDANCE_MODEL=dreamina-seedance-2-6-261215`
  - **火山方舟中國版**：`ARK_BASE_URL=https://ark.cn-beijing.volces.com/api/v3`、`SEEDANCE_MODEL=doubao-seedance-2-6-261215`

寫入 `.env` 後**務必用這段腳本實測每個 Key 的真實連通性與可用模型（零洩漏）**：

```bash
node -e '
const fs = require("fs");
const env = require("dotenv").parse(fs.readFileSync(".env", "utf8"));
(async () => {
  const checks = [
    ["Anthropic", "https://api.anthropic.com/v1/models?limit=10", { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" }],
    ["OpenAI", "https://api.openai.com/v1/models", { Authorization: `Bearer ${env.OPENAI_API_KEY}` }],
    ["xAI Grok", "https://api.x.ai/v1/models", { Authorization: `Bearer ${env.XAI_API_KEY}` }],
    ["Seedance Ark", `${(env.ARK_BASE_URL || "https://ark.ap-southeast.bytepluses.com/api/v3").replace(/\/+$/,"")}/models`, { Authorization: `Bearer ${env.ARK_API_KEY}` }],
  ];
  for (const [name, url, headers] of checks) {
    if (!Object.values(headers).some(v => v && !String(v).includes("undefined"))) { console.log(name, "SKIPPED"); continue; }
    const r = await fetch(url, { headers });
    console.log(name, "STATUS:", r.status);
  }
})();
'
```

### Phase 3：`anti` 全自動建立 10 隻 Lark App（9 專員＋`群組總理`）並**自行抓取 App ID + App Secret**

> **重要**：這一步由 `anti` **透過自己的瀏覽器代理全自動完成**，不要叫老闆自己開後台複製 Secret。唯一需要老闆配合的是「確認已登入目標企業組織的 `https://open.larksuite.com/app`」（**切勿建在個人測試組織，否則無法拉進企業群**）。

對第 2 節表格中的 **9 隻 Bot** 依序執行：
1. `https://open.larksuite.com/app` → 確認右上角為目標企業組織 → **Create Custom App**，填入對應名稱與描述。
2. 左側 **Add Features（添加應用能力）** → **Bot（機器人）** → **Add**。
3. 左側 **Permissions & Scopes（權限管理）** → **Batch Import/Export Scopes（批量導入）**，貼上這份完整 **9 個 tenant scopes JSON**：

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
      "cardkit:card:write",
      "im:chat:readonly",
      "im:message.group_msg"
    ],
    "user": []
  }
}
```

   *(其中 `im:chat:readonly` 讀群名自動切場景；`im:message.group_msg` 讀群組完整上下文與非 `@` 歷史討論；`im:resource` 下載發票/收據/合約圖片與附件；`cardkit:card:write` 串流卡片。)*

4. 左側 **Credentials & Basic Info（憑證與基礎資訊）**：
   - 讀取 **`App ID`**（`cli_...`）。
   - **自行點擊 `App Secret` 右側顯示眼睛圖示（`VisibleOutlined`）**，讀取明文 Secret（僅在內部寫入 `.env`，**絕不在對話中回顯**）。
   - 寫入 `.env` 對應欄位 `LARK_ROLE_<KEY>_APP_ID` 與 `LARK_ROLE_<KEY>_APP_SECRET`（`chmod 600 .env`）。
5. **先啟動本機橋接器**（必須先連上 WS，Lark 才允許儲存長連接！）：

```bash
npm run build
./scripts/launchd.sh install
sleep 16
grep -E 'lark:role:|Role Squad:' logs/stdout.log | tail -n 15
```

   確認 **9/9** 隻全部印出 `WebSocket long connection started.` 與 `Role Squad:` 列出全部 9 隻。
6. 回到每個 App 的 **Events and Callbacks（事件與回調）**：
   - 事件配置 → **使用長連接接收事件** → **Save** → 加入 **`im.message.receive_v1`**。
   - 回調配置 → **使用長連接接收回調** → **Save** → 加入 **`card.action.trigger`**。
7. 回到每個 App 的 **Version Management & Release（版本管理與發布）**：
   - 建立版本 `1.0.0`，可用範圍選 **`全部成员`**，送出 **`申请线上发布`**。
   - 若顯示 **`审核中`**，一次把 9 隻清單給企業管理員核准；若自動過審則直接變 **`已发布`**。

### Phase 4：`anti` 全自動驗證權限、自動抓取並鎖定全部 7 個群組 `chat_id`

等管理員核准（或自動過審）並將對應 Bot 拉進第 2 節矩陣的 **7 個群組** 後，`anti` 執行這支 **全自動 API 稽核＋自動產生 `data/chat-contexts.json` 腳本**：

```bash
node -e '
const fs = require("fs");
const env = require("dotenv").parse(fs.readFileSync(".env", "utf8"));
const bots = [
  ["topic-scout", "熱門話題 選題", "TOPIC_SCOUT"],
  ["copywriter", "文案生成", "COPYWRITER"],
  ["visual-designer", "圖生成", "VISUAL_DESIGNER"],
  ["auto-reply", "自動回覆", "AUTO_REPLY"],
  ["qa-director", "品質總監", "QA_DIRECTOR"],
  ["patrol-humor", "海巡幽默BOT", "PATROL_HUMOR"],
  ["youtube-script", "YouTube 腳本", "YOUTUBE_SCRIPT"],
  ["accountant", "會計專員", "ACCOUNTANT"],
  ["legal-counsel", "法務專員", "LEGAL_COUNSEL"],
  ["group-pm", "群組總理", "GROUP_PM"],
];
const inferCtx = (name) => {
  const s = (name || "").toLowerCase();
  if (/會計|会计|財務|财务/.test(s)) return "accounting";
  if (/法務|法务/.test(s)) return "legal";
  if (/海外/.test(s)) return "overseas";
  if (/小紅書|小红书|xhs/.test(s)) return "xhs";
  if (/thread/.test(s)) return "threads";
  if (/youtube|yt/.test(s)) return "youtube";
  if (/抖音|douyin/.test(s)) return "douyin";
  return "twitter";
};
(async () => {
  const ctxMap = {};
  const groups = new Map();
  let allOk = true;
  for (const [key, label, tok] of bots) {
    const id = env[`LARK_ROLE_${tok}_APP_ID`];
    const sec = env[`LARK_ROLE_${tok}_APP_SECRET`];
    if (!id || !sec) { console.log(`MISSING ${label}`); allOk = false; continue; }
    const tr = await fetch("https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: id, app_secret: sec })
    });
    const token = (await tr.json()).tenant_access_token;
    if (!token) { console.log(`TOKEN_FAIL ${label}`); allOk = false; continue; }
    const cr = await fetch("https://open.larksuite.com/open-apis/im/v1/chats?page_size=50", {
      headers: { Authorization: `Bearer ${token}` }
    });
    const cj = await cr.json();
    const chats = cj.data?.items || [];
    let msgStatus = "NO_GROUP";
    if (chats.length > 0) {
      const mr = await fetch(`https://open.larksuite.com/open-apis/im/v1/messages?container_id_type=chat&container_id=${chats[0].chat_id}&sort_type=ByCreateTimeDesc&page_size=5`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const mj = await mr.json();
      msgStatus = mj.code === 0 ? `OK(${(mj.data?.items || []).length})` : `ERR(${mj.code})`;
      if (mj.code !== 0) allOk = false;
    }
    for (const c of chats) {
      ctxMap[c.chat_id] = inferCtx(c.name);
      const info = groups.get(c.chat_id) || { name: c.name, bots: [] };
      info.bots.push(label);
      groups.set(c.chat_id, info);
    }
    console.log(`BOT ${label} | chatList=${cj.code === 0 ? "OK" : "ERR(" + cj.code + ")"} | groups=${chats.length} | msgList=${msgStatus}`);
  }
  fs.mkdirSync("data", { recursive: true });
  fs.writeFileSync("data/chat-contexts.json", JSON.stringify(ctxMap, null, 2));
  console.log("\n=== SAVED data/chat-contexts.json ===");
  for (const [cid, g] of groups.entries()) {
    console.log(`GROUP "${g.name}" (${ctxMap[cid]}) -> [${g.bots.join(", ")}]`);
  }
  if (!allOk) process.exit(1);
})();
' && ./scripts/launchd.sh restart
```

*(這支腳本會**自動抓齊所有群組 `chat_id` 寫入 `data/chat-contexts.json`**，完全不需要老闆去群組打 `/whoami` 查 ID。)*

### Phase 5：`anti` 全自動品質驗收（必過門檻）

1. **自動化測試與體檢**：
   ```bash
   npm run doctor
   npm run typecheck && npm run build && npm test
   ```
2. **在 7 個群組用真實 `@` 選單各跑 1 則大陸老闆口吻範例**：
   - `推特 經營`：`@熱門話題 選題 整一套今天 X 上最值得大陆老板发的 AI 热门短评，简体，别太 AI 味。`
   - `海外資訊蒐集`：`@熱門話題 選題 帮我整理今天海外推特最值得关注的 3 条 AI 动态，简短给重点和来源。`
   - `thread 經營`：`@海巡幽默BOT 看到一条贴文说「老板开会说今年降本增效，结果先砍了下午茶，没砍没用的周会」，帮我想个好笑不踩雷的回复。`
   - `小紅書經營`：`@文案生成 帮我搞一篇今天小红书爆款短笔记：公司怎么让 AI 团队接力做内容，简体，带封面建议。`
   - `Youtube 自動經營`：`@YouTube 腳本 帮我规划一条 60 秒 Shorts：老板花钱买了 AI 工具，为什么员工还是不用？`
   - `會計部門`：`@會計專員 本月进账：客户A 对公转账 120000 RMB（已开增值税专票）；支出：Claude API 320 USD、OpenAI API 180 USD、员工工资 45000 RMB。帮我汇总并提醒注意点。`
   - `法務部門`：`@法務專員 帮我起草一份简单的《AI 咨询外包服务合同》核心框架，含付款节点、知识产权归属和赔偿上限，缺的信息标待填。`
3. **跑去 AI 味自動稽核（目標：全數 `slop = 0`）**：

```bash
node --input-type=module -e '
import fs from "node:fs";
import path from "node:path";
import { detectAiSlop } from "./dist/roles/anti-ai-lint.js";
const dir = "data/jobs";
const files = fs.readdirSync(dir).map(f => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.m - a.m).slice(0, 7);
for (const { f } of files) {
  const txt = fs.readFileSync(path.join(dir, f), "utf8");
  const r = detectAiSlop(txt);
  console.log(`${f} | slop=${r.score} | needsRewrite=${r.needsHumanize}`);
  if (r.needsHumanize) process.exitCode = 1;
}
'
```

4. **驗收確認點（已逐項實點驗證標準）**：
   - Schema 2.0 卡片底部全部 **8 種按鈕動作**逐一實點確認（Toast 正常＋非同步回傳新卡片，無逾時錯誤）：
     - `[ 定稿 ]` / `[ 定稿 A ]` → 依職位回覆對應確認語（社群問要不要排期）
     - `[ 確認已核 ]`（會計專員）→ 回覆帳務核對確認語（不出現「提醒發文」）
     - `[ 改短一點 ]` / `[ 改簡短點 ]` → 精簡一半並保留核心結論
     - `[ 出配圖 ]` → 調用 `gpt-image-2.6-sunburst` 生成並上傳實體 PNG
     - `[ 起草修改信 ]`（法務專員）→ 產出可直接複製發給對方的修改溝通函
     - `[ 定稿開拍包 ]`（YouTube 腳本）→ 產出逐鏡 Seedance 2.6 Prompt＋配樂規格＋`.srt` 字幕草稿
     - `[ 看完整版 ]` → 展開 `data/jobs/<jobId>.md` 完整工作紀錄卡片
   - 自然語言排程閉環：`明早9点提醒我发这篇` → `有啥排期` → `取消排期` 全通且不殘留測試排程
   - 卡片內**無** `|` 表格、**無** `###` 裸標記、**無**中間棒長文刷屏
   - `data/generated/*.png` 有產出實體封面圖且已上傳進群
   - `logs/stderr.log` 無連續錯誤或 401/403/99991672

### Phase 6：正式上線鎖定安全與防休眠

1. **自動抓授權成員 `open_id`**（測試完務必鎖回白名單！）：
   - 先從 `im/v1/chats/<chat_id>/members` 或老闆測試訊息取得 `open_id`，填入 `.env`：
     ```env
     ALLOW_OPEN_IDS=ou_boss,ou_admin,ou_ops
     ALLOW_ALL_USERS=false
     ```
   - 重啟：`./scripts/launchd.sh restart`
2. **Mac mini 防休眠（需 `sudo`）**：
   ```bash
   sudo pmset -a sleep 0 displaysleep 10 autorestart 1
   ```

---

## 4. 實戰踩坑速查（已踩過、別再踩）

1. **Bot-to-Bot 事件不觸發**：Lark 預設抑制機器人互發的 `im.message.receive_v1` → 本專案已透過 `HandoffOrchestrator` 內部匯流排＋視覺 `<at>` 標籤解決。
2. **群組歷史卡片格式**：Lark `im.v1.message.list` 回傳的互動卡片內容是巢狀 `{ tag: "text", text }` 陣列（非 `content`）→ 已在 `src/lark/region-bridge.ts` 用 `extractNestedCardText()` 遞迴解析並附 `HH:mm` 時間戳。
3. **Seedance 區域別弄反**：`ark.cn-beijing.volces.com`（中國區 `doubao-seedance-2-6-261215`）與 `ark.ap-southeast.bytepluses.com`（國際區 `dreamina-seedance-2-6-261215`）的 Key 不互通，回 401 就是填反。**回 `404 ModelNotOpen` 代表 Key 有效但尚未在 BytePlus ModelArk 控制台點「Activate/開通」該模型**（開通前系統會誠實降級只出完整分鏡與 Prompt，絕不虛假宣稱已產片）。
4. **群名讀不到 (`99991672`)**：缺少 `im:chat:readonly`；補開後要重發 `v1.0.1` 才生效。
5. **非 `@` 訊息讀不到**：缺少 `im:message.group_msg`；補開並重發版本才生效。
6. **換機器必先停舊機**：`./scripts/launchd.sh uninstall`，否則兩台機器同時掛同組 App ID 會互搶事件。
7. **Lark Schema 2.0 卡片按鈕**：必須有 `"schema": "2.0"`、`body.elements` 與 `behaviors: [{ type: "callback", value: ... }]`，並開通 `card.action.trigger` 長連接回調。
8. **小紅書/抖音不建議非官方自動發文**：易風控封號，目前採 `data/schedules.json` 到點推確認卡片最穩。
9. **按鈕確認文案依部門區分**：`approve` 按鈕不可對 `會計專員`／`法務專員` 回覆「提醒發文」；已於 `src/roles/squad-coordinator.ts` 按 `roleKey` 分流。
10. **交接驗收必實點每一顆 Schema 2.0 按鈕**：別只看按鈕有渲染出來，一定要實際點擊驗證 `card.action.trigger` 在 3 秒內回 Toast 並正確非同步觸發後續動作。
