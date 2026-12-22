import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, type DingTalkConfig } from "../src/config.js";

type CheckStatus = "pass" | "warn" | "fail" | "skip";

interface DoctorCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

const args = new Set(process.argv.slice(2));
const offline = args.has("--offline");
const jsonMode = args.has("--json");

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 10_000,
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = { raw: text.slice(0, 200) };
    }
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

async function checkLarkPlatform(
  region: "feishu" | "lark",
  creds?: { appId: string; appSecret: string },
  profileId?: string,
): Promise<DoctorCheck> {
  const baseLabel = region === "feishu" ? "Feishu (飛書國內版)" : "Lark (國際版)";
  const label = profileId && profileId !== region ? `${baseLabel} [${profileId}]` : baseLabel;
  const id = profileId ? `platform_${profileId.replace(/:/g, "_")}` : `platform_${region}`;
  if (!creds) {
    return {
      id,
      label,
      status: "skip",
      detail: "未設定憑證（若不需要此平台可忽略）",
    };
  }
  if (offline) {
    return {
      id,
      label,
      status: "pass",
      detail: `已設定 App ID（${creds.appId.slice(0, 8)}...），offline 模式略過連線驗證`,
    };
  }

  const baseUrl =
    region === "feishu"
      ? "https://open.feishu.cn"
      : "https://open.larksuite.com";
  try {
    const tokenRes = await fetchJsonWithTimeout(
      `${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          app_id: creds.appId,
          app_secret: creds.appSecret,
        }),
      },
    );
    const code = Number(tokenRes.body.code ?? -1);
    const tenantToken =
      typeof tokenRes.body.tenant_access_token === "string"
        ? tokenRes.body.tenant_access_token
        : "";
    if (!tokenRes.ok || code !== 0 || !tenantToken) {
      return {
        id,
        label,
        status: "fail",
        detail: `無法取得 tenant_access_token (HTTP ${tokenRes.status}, code=${code}, msg=${String(tokenRes.body.msg ?? "")})`,
      };
    }

    const botRes = await fetchJsonWithTimeout(
      `${baseUrl}/open-apis/bot/v3/info`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${tenantToken}` },
      },
    );
    const bot = botRes.body.bot as
      | { app_name?: string; open_id?: string; activate_status?: number }
      | undefined;
    if (!botRes.ok || Number(botRes.body.code ?? -1) !== 0 || !bot) {
      return {
        id,
        label,
        status: "warn",
        detail: `憑證有效，但 bot/v3/info 失敗（請確認已在後台開啟「機器人」能力）`,
      };
    }

    return {
      id,
      label,
      status: "pass",
      detail: `連線成功：Bot=${bot.app_name ?? "(unnamed)"}, open_id=${bot.open_id ?? "(unknown)"}`,
    };
  } catch (err) {
    return {
      id,
      label,
      status: "fail",
      detail: `連線失敗：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function checkDingTalkPlatform(
  cfg?: DingTalkConfig,
  profileId?: string,
): Promise<DoctorCheck> {
  const baseLabel = "DingTalk (釘釘 Stream 模式)";
  const label =
    profileId && profileId !== "dingtalk" ? `${baseLabel} [${profileId}]` : baseLabel;
  const id = profileId ? `platform_${profileId.replace(/:/g, "_")}` : "platform_dingtalk";
  if (!cfg) {
    return {
      id,
      label,
      status: "skip",
      detail: "未設定憑證（若不需要此平台可忽略）",
    };
  }
  const modeLabel = cfg.cardTemplateId
    ? `AI 卡片串流（template=${cfg.cardTemplateId.slice(0, 12)}...）`
    : "sessionWebhook Markdown 模式（未設 DINGTALK_CARD_TEMPLATE_ID）";
  if (offline) {
    return {
      id,
      label,
      status: "pass",
      detail: `已設定 Client ID（${cfg.clientId.slice(0, 8)}...），${modeLabel}，offline 模式略過連線驗證`,
    };
  }
  try {
    const res = await fetchJsonWithTimeout(
      "https://api.dingtalk.com/v1.0/oauth2/accessToken",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appKey: cfg.clientId,
          appSecret: cfg.clientSecret,
        }),
      },
    );
    const accessToken =
      typeof res.body.accessToken === "string" ? res.body.accessToken : "";
    if (!res.ok || !accessToken) {
      return {
        id,
        label,
        status: "fail",
        detail: `無法取得 accessToken (HTTP ${res.status}, code=${String(res.body.code ?? "")}, msg=${String(res.body.message ?? "")})`,
      };
    }
    return {
      id,
      label,
      status: "pass",
      detail: `連線成功：OAuth 驗證通過，${modeLabel}`,
    };
  } catch (err) {
    return {
      id,
      label,
      status: "fail",
      detail: `連線失敗：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function checkClaudeEngine(
  cfg: ReturnType<typeof loadConfig>,
): Promise<DoctorCheck> {
  const label = "Claude API / Agent SDK";
  if (!cfg.claude.enabled) {
    return {
      id: "engine_claude",
      label,
      status: "skip",
      detail: "未啟用（未設定 ANTHROPIC_API_KEY 且 CLAUDE_USE_LOCAL_OAUTH!=true）",
    };
  }
  if (!cfg.claude.apiKey && cfg.claude.useLocalOAuth) {
    return {
      id: "engine_claude",
      label,
      status: "pass",
      detail: "已啟用本機 Claude OAuth 模式（不驗證 API Key）",
    };
  }
  if (offline) {
    return {
      id: "engine_claude",
      label,
      status: "pass",
      detail: "已設定 ANTHROPIC_API_KEY，offline 模式略過連線驗證",
    };
  }

  const baseUrl = (cfg.claude.baseUrl ?? "https://api.anthropic.com").replace(
    /\/+$/,
    "",
  );
  try {
    const res = await fetchJsonWithTimeout(`${baseUrl}/v1/models`, {
      method: "GET",
      headers: {
        "x-api-key": cfg.claude.apiKey!,
        "anthropic-version": "2023-06-01",
      },
    });
    if (!res.ok) {
      return {
        id: "engine_claude",
        label,
        status: "fail",
        detail: `API Key 驗證失敗：HTTP ${res.status} (${baseUrl}/v1/models)`,
      };
    }
    const count = Array.isArray(res.body.data) ? res.body.data.length : 0;
    return {
      id: "engine_claude",
      label,
      status: "pass",
      detail: `API Key 有效（回傳 ${count} 個可用模型，baseUrl=${baseUrl}）`,
    };
  } catch (err) {
    return {
      id: "engine_claude",
      label,
      status: "fail",
      detail: `無法連線至 Anthropic API：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function checkCodexEngine(
  cfg: ReturnType<typeof loadConfig>,
): Promise<DoctorCheck> {
  const label = "OpenAI / Codex API";
  if (!cfg.codex.enabled) {
    return {
      id: "engine_codex",
      label,
      status: "skip",
      detail: "未啟用（未設定 OPENAI_API_KEY 且 CODEX_USE_LOCAL_OAUTH!=true）",
    };
  }
  if (!cfg.codex.apiKey && cfg.codex.useLocalOAuth) {
    return {
      id: "engine_codex",
      label,
      status: "pass",
      detail: "已啟用本機 Codex OAuth 模式（不驗證 API Key）",
    };
  }
  if (offline) {
    return {
      id: "engine_codex",
      label,
      status: "pass",
      detail: "已設定 OPENAI_API_KEY，offline 模式略過連線驗證",
    };
  }

  const baseUrl = (cfg.codex.baseUrl ?? "https://api.openai.com/v1")
    .replace(/\/+$/, "")
    .replace(/\/v1$/, "");
  try {
    const res = await fetchJsonWithTimeout(`${baseUrl}/v1/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${cfg.codex.apiKey!}`,
      },
    });
    if (!res.ok) {
      return {
        id: "engine_codex",
        label,
        status: "fail",
        detail: `API Key 驗證失敗：HTTP ${res.status} (${baseUrl}/v1/models)`,
      };
    }
    const count = Array.isArray(res.body.data) ? res.body.data.length : 0;
    return {
      id: "engine_codex",
      label,
      status: "pass",
      detail: `API Key 有效（回傳 ${count} 個可用模型，baseUrl=${baseUrl}）`,
    };
  } catch (err) {
    return {
      id: "engine_codex",
      label,
      status: "fail",
      detail: `無法連線至 OpenAI API：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function checkLaunchd(): DoctorCheck {
  const label = "macOS LaunchAgent (常駐服務)";
  if (process.platform !== "darwin") {
    return {
      id: "launchd",
      label,
      status: "skip",
      detail: `目前系統為 ${process.platform}，略過 launchd 檢查`,
    };
  }
  const plistPath = path.join(
    os.homedir(),
    "Library",
    "LaunchAgents",
    "com.lark-agent-bridge.plist",
  );
  if (!fs.existsSync(plistPath)) {
    return {
      id: "launchd",
      label,
      status: "warn",
      detail: "尚未安裝常駐服務（正式上線請執行 `./scripts/launchd.sh install`）",
    };
  }
  try {
    const out = execFileSync("launchctl", ["list", "com.lark-agent-bridge"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const hasPid = /"PID"\s*=\s*\d+/.test(out);
    return {
      id: "launchd",
      label,
      status: hasPid ? "pass" : "warn",
      detail: hasPid
        ? "已安裝且正在執行中 (com.lark-agent-bridge)"
        : "plist 已安裝但目前未見到 running PID，可跑 `./scripts/launchd.sh status`",
    };
  } catch {
    return {
      id: "launchd",
      label,
      status: "warn",
      detail: "plist 已存在但尚未載入，請跑 `./scripts/launchd.sh start`",
    };
  }
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const checks: DoctorCheck[] = [];

  // 1. Node version
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  checks.push({
    id: "node_version",
    label: "Node.js 版本 (>=20)",
    status: nodeMajor >= 20 ? "pass" : "fail",
    detail: `目前版本：v${process.versions.node}`,
  });

  // 2. .env file & permissions
  if (!cfg.envFileExists) {
    checks.push({
      id: "env_file",
      label: ".env 設定檔",
      status: "fail",
      detail: `找不到 ${cfg.envFilePath}，請先執行 \`npm run setup\` 或複製 \`.env.example\` 為 \`.env\``,
    });
  } else {
    let permNote = "";
    let status: CheckStatus = "pass";
    try {
      const mode = fs.statSync(cfg.envFilePath).mode & 0o777;
      if ((mode & 0o077) !== 0) {
        status = "warn";
        permNote = `（權限 ${mode.toString(8)} 過寬，建議執行 \`chmod 600 ${cfg.envFilePath}\`）`;
      } else {
        permNote = `（權限 ${mode.toString(8)} 安全）`;
      }
    } catch {
      // Ignore stat error
    }
    checks.push({
      id: "env_file",
      label: ".env 設定檔",
      status,
      detail: `已找到 ${cfg.envFilePath}${permNote}`,
    });
  }

  // 3. Build output
  const distEntry = path.resolve(process.cwd(), "dist", "index.js");
  checks.push({
    id: "dist_build",
    label: "編譯產物 dist/index.js",
    status: fs.existsSync(distEntry) ? "pass" : "warn",
    detail: fs.existsSync(distEntry)
      ? "已編譯"
      : "尚未編譯，啟動前請執行 `npm run build`",
  });

  // 4+. Platforms (supports split Claude/Codex bots and legacy single bot)
  const platformPromises: Promise<DoctorCheck>[] = [];
  for (const bot of cfg.larkBots) {
    platformPromises.push(
      checkLarkPlatform(bot.region, { appId: bot.appId, appSecret: bot.appSecret }, bot.id),
    );
  }
  if (!cfg.larkBots.some((b) => b.region === "feishu")) {
    platformPromises.push(checkLarkPlatform("feishu", undefined));
  }
  if (!cfg.larkBots.some((b) => b.region === "lark")) {
    platformPromises.push(checkLarkPlatform("lark", undefined));
  }
  for (const bot of cfg.dingtalkBots) {
    platformPromises.push(checkDingTalkPlatform(bot.config, bot.id));
  }
  if (cfg.dingtalkBots.length === 0) {
    platformPromises.push(checkDingTalkPlatform(undefined));
  }

  const platformChecks = await Promise.all(platformPromises);
  checks.push(...platformChecks);

  const anyPlatformPass = platformChecks.some((c) => c.status === "pass");
  if (!anyPlatformPass) {
    checks.push({
      id: "platform_any",
      label: "至少一個平台就緒",
      status: "fail",
      detail: "Feishu、Lark 與 DingTalk 都尚未通過驗證（至少要設定其中一個）",
    });
  }

  // 6 & 7. AI Engines
  const [claudeCheck, codexCheck] = await Promise.all([
    checkClaudeEngine(cfg),
    checkCodexEngine(cfg),
  ]);
  checks.push(claudeCheck, codexCheck);

  const anyEnginePass =
    claudeCheck.status === "pass" || codexCheck.status === "pass";
  if (!anyEnginePass) {
    checks.push({
      id: "engine_any",
      label: "至少一個 AI 引擎就緒",
      status: "fail",
      detail: "Claude 與 Codex 都尚未通過驗證（至少要設定其中一個）",
    });
  }

  // 8. Work directories
  const missingDirs: string[] = [];
  const unwritableDirs: string[] = [];
  const dirsToCheck = Array.from(
    new Set([cfg.defaultWorkDir, ...cfg.allowedWorkDirs]),
  );
  for (const dir of dirsToCheck) {
    if (!fs.existsSync(dir)) {
      missingDirs.push(dir);
      continue;
    }
    try {
      fs.accessSync(dir, fs.constants.W_OK);
    } catch {
      unwritableDirs.push(dir);
    }
  }
  checks.push({
    id: "work_dirs",
    label: "工作目錄檢查",
    status:
      missingDirs.length > 0 || unwritableDirs.length > 0 ? "fail" : "pass",
    detail:
      missingDirs.length === 0 && unwritableDirs.length === 0
        ? `全部可讀寫：${dirsToCheck.join(", ")}`
        : [
            missingDirs.length ? `不存在：${missingDirs.join(", ")}` : "",
            unwritableDirs.length
              ? `不可寫：${unwritableDirs.join(", ")}`
              : "",
          ]
            .filter(Boolean)
            .join("；"),
  });

  // 9. Allowlist
  checks.push({
    id: "allowlist",
    label: "ALLOW_OPEN_IDS 白名單",
    status: cfg.allowAllUsers
      ? "warn"
      : cfg.allowOpenIds.size > 0
        ? "pass"
        : "warn",
    detail: cfg.allowAllUsers
      ? "目前 ALLOW_ALL_USERS=true（不建議在群組使用）"
      : cfg.allowOpenIds.size > 0
        ? `已設定 ${cfg.allowOpenIds.size} 位授權使用者`
        : "尚未設定（啟動後可先私聊 Bot 發 /whoami 取得 open_id 再填入 .env）",
  });

  // 10. launchd
  checks.push(checkLaunchd());

  const hasFail = checks.some((c) => c.status === "fail");
  const ok = !hasFail && anyPlatformPass && anyEnginePass;

  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          ok,
          offline,
          checks,
        },
        null,
        2,
      ),
    );
  } else {
    const badge: Record<CheckStatus, string> = {
      pass: "[PASS]",
      warn: "[WARN]",
      fail: "[FAIL]",
      skip: "[SKIP]",
    };
    console.log(`lark-agent-bridge doctor (${offline ? "offline" : "online"})`);
    console.log("--------------------------------------------------");
    for (const c of checks) {
      console.log(`${badge[c.status]} ${c.label}: ${c.detail}`);
    }
    console.log("--------------------------------------------------");
    console.log(ok ? "✅ 檢查通過，可以啟動！" : "❌ 尚有項目需要修正。");
  }

  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  if (jsonMode) {
    console.log(
      JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  } else {
    console.error("[doctor error]", err);
  }
  process.exit(1);
});
