import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatGroupRosterForPrompt,
  getEffectiveRosterMembers,
  GROUP_ROSTERS,
  GroupPmOrchestrator,
  parsePmPlan,
} from "../src/roles/pm-orchestrator.js";
import { ROLE_REGISTRY } from "../src/roles/registry.js";
import { getTwitterRoleDefinitions } from "../src/roles/role-config.js";
import type { RoleExecutionResult } from "../src/roles/types.js";

function fakeResult(
  roleKey: RoleExecutionResult["roleKey"],
  cleanText: string,
  extra?: Partial<RoleExecutionResult>,
): RoleExecutionResult {
  return {
    roleKey,
    modelUsed: ROLE_REGISTRY[roleKey].model,
    text: cleanText,
    cleanText,
    sources: [],
    durationMs: 10,
    directive: { kind: "pass" },
    ...extra,
  };
}

describe("Group PM (群组总理)", () => {
  it("uses claude-opus-5-6 brain, disables humanize, and isolates accounting/legal rosters", () => {
    assert.equal(ROLE_REGISTRY["group-pm"].provider, "anthropic");
    assert.equal(ROLE_REGISTRY["group-pm"].model, "claude-opus-5-6");
    assert.equal(ROLE_REGISTRY["group-pm"].humanize, false);
    assert.deepEqual(GROUP_ROSTERS.accounting.members, ["accountant"]);
    assert.deepEqual(GROUP_ROSTERS.legal.members, ["legal-counsel"]);
    assert.equal(GROUP_ROSTERS.accounting.sensitiveIsolation, true);
    assert.equal(GROUP_ROSTERS.legal.sensitiveIsolation, true);

    const prompt = formatGroupRosterForPrompt("accounting", ["accountant"]);
    assert.match(prompt, /accountant/);
    assert.doesNotMatch(prompt, /copywriter/);
  });

  it("enforces strict roster allowlist, auto-appends QA for multi-step creative tasks, and fails closed", () => {
    // Attempt cross-department leak in accounting group -> must block!
    const leak = parsePmPlan(
      '```json\n{"mode":"delegate","reasoning":"leak","steps":[{"role":"copywriter","task":"发声明"}]}\n```',
      ["accountant"],
      { qaRequired: false },
    );
    assert.equal(leak.mode, "blocked");
    assert.deepEqual(leak.rejectedRoles, ["copywriter"]);

    // Creative twitter plan without QA -> auto-appends qa-director!
    const tw = parsePmPlan(
      '```json\n{"mode":"delegate","reasoning":"full","steps":[{"role":"topic-scout","task":"找选题"},{"role":"copywriter","task":"写文案"}]}\n```',
      GROUP_ROSTERS.twitter.members,
      { qaRequired: true },
    );
    assert.equal(tw.mode, "delegate");
    assert.deepEqual(
      tw.steps.map((s) => s.role),
      ["topic-scout", "copywriter", "qa-director"],
    );

    // Malformed JSON -> fail-closed blocked
    assert.equal(
      parsePmPlan("随便聊聊，没有计划", GROUP_ROSTERS.twitter.members).mode,
      "blocked",
    );
  });

  it("runs multi-step delegation, QA rework, and stops fail-closed on blocked verdict", async () => {
    const roles = getTwitterRoleDefinitions();
    const calls: string[] = [];
    let qaCalls = 0;

    const pm = new GroupPmOrchestrator();
    const res = await pm.run({
      bossBrief: "整一套今天发推特的内容",
      channelContext: "twitter",
      allowedMembers: GROUP_ROSTERS.twitter.members,
      roles,
      executeRole: async ({ role, prompt }) => {
        calls.push(role.key);
        if (role.key === "group-pm" && prompt.includes("拆解与派单")) {
          return fakeResult(
            "group-pm",
            '```json\n{"mode":"delegate","reasoning":"一条龙","steps":[{"role":"copywriter","task":"写短推"},{"role":"qa-director","task":"审查"}]}\n```',
          );
        }
        if (role.key === "copywriter") {
          return fakeResult("copywriter", "新版无AI味短推", {
            sources: ["https://example.com/fact"],
          });
        }
        if (role.key === "qa-director") {
          qaCalls += 1;
          if (qaCalls === 1) {
            return fakeResult("qa-director", "需删除套话", {
              directive: { kind: "revise", targetRole: "copywriter", instruction: "去套话" },
            });
          }
          return fakeResult("qa-director", "审查通过，可发", {
            directive: { kind: "pass" },
          });
        }
        return fakeResult("group-pm", "✅ 已审核通过，可直接发：\n新版无AI味短推");
      },
    });

    assert.deepEqual(calls, ["group-pm", "copywriter", "qa-director", "copywriter", "qa-director", "group-pm"]);
    assert.equal(res.finalStatus, "pass");
    assert.ok(res.sources.includes("https://example.com/fact"));

    // Verify blocked specialist stops immediately without faking pass!
    const blockedRes = await pm.run({
      bossBrief: "付款",
      channelContext: "accounting",
      allowedMembers: ["accountant"],
      roles,
      executeRole: async ({ role, prompt }) => {
        if (role.key === "group-pm" && prompt.includes("拆解与派单")) {
          return fakeResult(
            "group-pm",
            '```json\n{"mode":"delegate","reasoning":"核账","steps":[{"role":"accountant","task":"核对"}]}\n```',
          );
        }
        return fakeResult("accountant", "🔴 疑似诈骗，先别打款", {
          directive: { kind: "blocked", instruction: "换个人卡收款" },
        });
      },
    });
    assert.equal(blockedRes.finalStatus, "blocked");
    assert.match(blockedRes.finalText, /先别打款/);
  });

  it("fails closed on empty mounted list, reserves QA slot at maxSteps, forces specialist on sensitive direct, and hides rejected media", async () => {
    // 1. Empty mounted list must fail closed
    assert.deepEqual(getEffectiveRosterMembers("accounting", []), []);

    // 2. QA unavailable when required for creative task -> blocked
    assert.equal(
      parsePmPlan(
        '```json\n{"mode":"delegate","reasoning":"noqa","steps":[{"role":"copywriter","task":"写文案"}]}\n```',
        ["copywriter"],
        { qaRequired: true },
      ).mode,
      "blocked",
    );

    // 3. 5 steps full without QA -> reserves final slot for QA
    const capped = parsePmPlan(
      '```json\n{"mode":"delegate","reasoning":"5steps","steps":[{"role":"topic-scout","task":"1"},{"role":"copywriter","task":"2"},{"role":"visual-designer","task":"3"},{"role":"auto-reply","task":"4"},{"role":"copywriter","task":"5"}]}\n```',
      GROUP_ROSTERS.twitter.members,
      { qaRequired: true, maxSteps: 5 },
    );
    assert.equal(capped.steps.length, 5);
    assert.equal(capped.steps[4].role, "qa-director");

    // 4. Sensitive accounting direct bypass forced to accountant + rejected PNG suppressed on blocked
    const roles = getTwitterRoleDefinitions();
    const pm = new GroupPmOrchestrator();
    const called: string[] = [];
    const forced = await pm.run({
      bossBrief: "先打8万",
      channelContext: "accounting",
      allowedMembers: ["accountant"],
      roles,
      executeRole: async ({ role, prompt }) => {
        called.push(role.key);
        if (role.key === "group-pm" && prompt.includes("拆解与派单")) {
          return fakeResult(
            "group-pm",
            '```json\n{"mode":"direct","reasoning":"skip","directReply":"可以付"}\n```',
          );
        }
        return fakeResult("accountant", "🔴 个人卡先别付");
      },
    });
    assert.deepEqual(called, ["group-pm", "accountant"]);
    assert.match(forced.finalText, /先别付/);

    const blockedMedia = await pm.run({
      bossBrief: "出图发推",
      channelContext: "twitter",
      allowedMembers: GROUP_ROSTERS.twitter.members,
      roles,
      executeRole: async ({ role, prompt }) => {
        if (role.key === "group-pm" && prompt.includes("拆解与派单")) {
          return fakeResult(
            "group-pm",
            '```json\n{"mode":"delegate","reasoning":"img","steps":[{"role":"visual-designer","task":"画图"},{"role":"qa-director","task":"审图"}]}\n```',
          );
        }
        if (role.key === "visual-designer") {
          return fakeResult("visual-designer", "初稿图", { generatedImagePath: "/tmp/bad.png" });
        }
        return fakeResult("qa-director", "乱码图拦停", {
          directive: { kind: "blocked", instruction: "图片乱码" },
        });
      },
    });
    assert.equal(blockedMedia.finalStatus, "blocked");
    assert.deepEqual(blockedMedia.generatedImagePaths, []);
  });
});
