import { ClaudeRunner } from "./agents/claude-runner.js";
import { CodexRunner } from "./agents/codex-runner.js";
import { ApprovalManager } from "./approvals.js";
import { ChatQueue } from "./chat-queue.js";
import { loadConfig, validateConfig } from "./config.js";
import { MessageDeduplicator } from "./dedup.js";
import { DingTalkBridge } from "./dingtalk/dingtalk-bridge.js";
import { RegionBridge } from "./lark/region-bridge.js";
import { TwitterSquadCoordinator } from "./roles/squad-coordinator.js";
import { MessageRouter } from "./router.js";
import { SessionStore } from "./session-store.js";
import type { RegionBridgeLike } from "./types.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const validation = validateConfig(config);

  for (const warn of validation.warnings) {
    console.warn(`[WARN] ${warn}`);
  }
  if (validation.errors.length > 0) {
    console.error("[ERROR] 設定檢查未通過，無法啟動：");
    for (const err of validation.errors) {
      console.error(`  - ${err}`);
    }
    console.error("請先執行 `npm run setup` 或參考 `CLAUDE.md` 完成 `.env` 設定後再試。");
    process.exit(1);
  }

  const sessionStore = new SessionStore(config.dataDir);
  const dedup = new MessageDeduplicator();
  const queue = new ChatQueue();
  const approvals = new ApprovalManager();
  const claudeRunner = new ClaudeRunner(config);
  const codexRunner = new CodexRunner(config);

  const router = new MessageRouter({
    config,
    sessionStore,
    queue,
    approvals,
    claudeRunner,
    codexRunner,
  });

  const mountedProfiles: string[] = [];
  const bridges: RegionBridgeLike[] = [];

  for (const bot of config.larkBots) {
    mountedProfiles.push(
      bot.pinnedAgent ? `${bot.id}(pinned:${bot.pinnedAgent})` : bot.id,
    );
    bridges.push(
      new RegionBridge({
        region: bot.region,
        botProfileId: bot.id,
        pinnedAgent: bot.pinnedAgent,
        appId: bot.appId,
        appSecret: bot.appSecret,
        dedup,
        approvals,
        streamFlushMs: config.streamFlushMs,
        onMessage: (msg, bridge) => router.handleIncoming(msg, bridge),
      }),
    );
  }

  for (const bot of config.dingtalkBots) {
    mountedProfiles.push(
      bot.pinnedAgent ? `${bot.id}(pinned:${bot.pinnedAgent})` : bot.id,
    );
    bridges.push(
      new DingTalkBridge({
        config: bot.config,
        botProfileId: bot.id,
        pinnedAgent: bot.pinnedAgent,
        dedup,
        approvals,
        streamFlushMs: config.streamFlushMs,
        onMessage: (msg, bridge) => router.handleIncoming(msg, bridge),
      }),
    );
  }

  const engines = [
    config.claude.enabled
      ? `claude(${config.claude.apiKey ? "API" : "OAuth"})`
      : null,
    config.codex.enabled
      ? `codex(${config.codex.apiKey ? "API" : "OAuth"})`
      : null,
  ].filter(Boolean);

  console.log("========================================");
  console.log(" lark-agent-bridge starting");
  console.log(` Bots:           ${mountedProfiles.join(", ")}`);
  console.log(` Engines:        ${engines.join(", ")} (default: ${config.defaultAgent})`);
  console.log(` Approval Mode:  ${config.approvalMode}`);
  console.log(` Default CWD:    ${config.defaultWorkDir}`);
  console.log(` Allowed Roots:  ${config.allowedWorkDirs.join(", ")}`);
  console.log(
    ` Allowlist:      ${
      config.allowAllUsers
        ? "ALL USERS (insecure)"
        : config.allowOpenIds.size > 0
          ? `${config.allowOpenIds.size} open_id(s)`
          : "EMPTY (bootstrap /whoami only)"
    }`,
  );
  console.log("========================================");

  const squadCoordinator = new TwitterSquadCoordinator({
    config,
    dedup,
    approvals,
  });

  for (const bridge of bridges) {
    await bridge.start?.();
  }
  await squadCoordinator.start();
  const mountedRoles = squadCoordinator.getMountedRoleNames();
  if (mountedRoles.length > 0) {
    console.log(` Role Squad:     ${mountedRoles.join(", ")}`);
  }

  const shutdown = (signalName: string) => {
    console.log(`\nReceived ${signalName}, aborting active tasks and shutting down...`);
    queue.abortAll();
    squadCoordinator.stop();
    for (const bridge of bridges) {
      try {
        void bridge.stop?.();
      } catch {
        // Ignore bridge disconnect errors during shutdown.
      }
    }
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[FATAL]", err);
  process.exit(1);
});
