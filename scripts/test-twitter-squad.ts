import { loadConfig } from "../src/config.js";
import {
  buildPipelineContextSummary,
  HandoffOrchestrator,
} from "../src/roles/handoff-bus.js";
import { getTwitterRoleDefinitions } from "../src/roles/role-config.js";
import { RoleRunner } from "../src/roles/role-runner.js";
import type { HandoffJobContext } from "../src/roles/types.js";

/**
 * End-to-end smoke test of the entire 5-role Twitter Operations pipeline:
 * 熱門話題 選題 (gpt-6.2-sol + web_search)
 *   -> 文案生成 (claude-opus-5-6)
 *   -> 圖生成 (gpt-6.2-sol + gpt-image-2.6-sunburst PNG)
 *   -> 品質總監 (gpt-6.3-astra blind cross-model QA, with auto-revise loop)
 */
async function main() {
  const config = loadConfig();
  const roles = getTwitterRoleDefinitions();
  const runner = new RoleRunner(config);

  const brief =
    process.argv.slice(2).join(" ").trim() ||
    "請做一套完整一條龍產出：抓過去 24 小時 X/Twitter 上最值得公司大老闆轉發評論的 AI 熱門話題，選 Top 1 寫成繁中單篇＋Thread＋英文版，搭配高質感配圖，最後交由品質總監把關。";

  const job: HandoffJobContext = {
    jobId: `smoke-${Date.now().toString(36)}`,
    region: "lark",
    chatId: "dry-run",
    originSenderOpenId: "ou_boss_preview",
    bossBrief: brief,
    hopsUsed: 0,
    maxHops: 6,
    qaRetriesUsed: 0,
    maxQaRetries: 2,
    history: [],
    lastArtifactText: "",
  };

  const orchestrator = new HandoffOrchestrator({
    roles,
    getOpenId: () => undefined,
    executeRole: async (role, prompt, currentJob, isFinalQaRound) => {
      console.log(`\n>>> [START] ${role.displayName} (${role.model})`);
      const res = await runner.execute({
        role,
        prompt,
        bossBrief: currentJob.bossBrief,
        transcriptContext: buildPipelineContextSummary(currentJob),
        isFinalQaRound,
      });
      console.log(
        `<<< [DONE] ${role.displayName} | model=${res.modelUsed} | ${(res.durationMs / 1000).toFixed(1)}s | directive=${res.directive.kind}${
          res.directive.targetRole ? `->${res.directive.targetRole}` : ""
        }${res.generatedImagePath ? ` | img=${res.generatedImagePath}` : ""}`,
      );
      return res;
    },
    publishRoleMessage: async (role, result, visibleText) => {
      console.log(`\n================ ${role.displayName} ================`);
      if (result.dataSourceLabel) {
        console.log(`[資料來源] ${result.dataSourceLabel}`);
      }
      console.log(visibleText);
      if (result.generatedImagePath) {
        console.log(`[已產出實體圖片] ${result.generatedImagePath}`);
      }
    },
    notifySystem: async (text) => {
      console.log(`\n[SYSTEM] ${text}`);
    },
  });

  await orchestrator.runChain({
    job,
    startRole: "topic-scout",
    initialPrompt: brief,
    autoPipeline: true,
  });

  console.log(`\n=== SUMMARY ===`);
  console.log(`Hops used: ${job.hopsUsed} | QA retries: ${job.qaRetriesUsed}`);
  console.log(
    `Steps: ${job.history.map((h) => `${h.displayName}(${h.modelUsed})`).join(" -> ")}`,
  );
}

main().catch((err) => {
  console.error("[ERROR]", err);
  process.exit(1);
});
