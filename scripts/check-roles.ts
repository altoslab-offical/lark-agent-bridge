import fs from "node:fs";
import path from "node:path";
import {
  buildLarkSchema2Card,
  type CardVerdictStatus,
  getDefaultRoleButtons,
} from "../src/roles/card-renderer.js";
import { ROLE_KEYS, ROLE_REGISTRY } from "../src/roles/registry.js";
import {
  getTwitterRoleDefinitions,
  TWITTER_ROLE_KEYS,
} from "../src/roles/role-config.js";

const ELEMENT_ID_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,19}$/;
const errors: string[] = [];
const warnings: string[] = [];

const roles = getTwitterRoleDefinitions();

for (const roleKey of TWITTER_ROLE_KEYS) {
  const def = roles[roleKey];
  const reg = ROLE_REGISTRY[roleKey];
  if (!def || !reg) {
    errors.push(`ROLE MISSING: ${roleKey} 在 TWITTER_ROLE_KEYS 中但未在 ROLE_REGISTRY 定义`);
    continue;
  }

  // 0. Registry metadata integrity
  if (!reg.approveReply.zhCn || !reg.approveToast.zhCn) {
    errors.push(`MISSING APPROVE COPY: ${roleKey}`);
  }
  for (const target of reg.allowedHandoffTargets ?? []) {
    if (!ROLE_KEYS.includes(target)) {
      errors.push(`INVALID HANDOFF TARGET: ${roleKey} -> ${target}`);
    }
  }
  if ((reg.isQa || reg.riskLevel === "R2" || reg.riskLevel === "R3") && reg.humanize) {
    errors.push(`UNSAFE HUMANIZE FLAG: ${roleKey} (${reg.riskLevel}) must set humanize: false`);
  }

  // 1. Playbook existence, minimum substance, and card-safe Markdown check
  if (!fs.existsSync(def.playbookPath)) {
    errors.push(`PLAYBOOK MISSING: ${roleKey} -> ${def.playbookPath}`);
  } else {
    const content = fs.readFileSync(def.playbookPath, "utf8").trim();
    if (content.length < 200) {
      errors.push(`PLAYBOOK TOO SHORT (<200 chars): ${roleKey} (${content.length} chars)`);
    }
    // Check Markdown headings inside output examples or body won't force ### or pipe tables
    if (/^\|.+\|.+\|$/m.test(content)) {
      warnings.push(`PLAYBOOK CONTAINS PIPE TABLE: ${roleKey} -> ${path.relative(process.cwd(), def.playbookPath)}`);
    }
    if (/^###\s+/m.test(content)) {
      warnings.push(`PLAYBOOK CONTAINS ### HEADING: ${roleKey} -> ${path.relative(process.cwd(), def.playbookPath)}`);
    }
  }

  // 2. Schema 2.0 button & element_id compliance across verdict states
  const verdicts: CardVerdictStatus[] = ["normal", "pass", "revise", "blocked", "skip", "duplicate"];
  for (const verdictStatus of verdicts) {
    const buttons = getDefaultRoleButtons(roleKey, true, true, verdictStatus);
    if (buttons.length > 4) {
      errors.push(`BUTTON LIMIT (>4): ${roleKey} (${verdictStatus})`);
    }
    if (
      ["blocked", "revise", "skip", "duplicate"].includes(verdictStatus) &&
      buttons.some((b) => b.action === "approve")
    ) {
      errors.push(`UNSAFE APPROVE BUTTON: ${roleKey} allows approve during verdict=${verdictStatus}`);
    }
    const card = buildLarkSchema2Card({
      title: def.displayName,
      markdown: "🟢 测试结论\n- 明细",
      roleKey,
      jobId: "check-job",
      buttons,
      verdictStatus,
    }) as {
      body: { elements: Array<{ columns?: Array<{ elements: Array<{ element_id?: string }> }> }> };
    };
    for (const el of card.body.elements) {
      for (const col of el.columns ?? []) {
        for (const item of col.elements) {
          if (item.element_id && !ELEMENT_ID_RE.test(item.element_id)) {
            errors.push(`INVALID ELEMENT_ID: ${roleKey} -> ${item.element_id}`);
          }
        }
      }
    }
  }
}

// 3. Validate JSONL syntax in any evals.jsonl under roles/
function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const res: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) res.push(...walk(full));
    else if (entry.name === "evals.jsonl") res.push(full);
  }
  return res;
}

for (const evalFile of walk(path.join(process.cwd(), "roles"))) {
  const lines = fs
    .readFileSync(evalFile, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  lines.forEach((line, idx) => {
    try {
      const obj = JSON.parse(line) as { id?: string; input?: string };
      if (!obj.id || !obj.input) {
        errors.push(`EVAL SCHEMA: ${path.relative(process.cwd(), evalFile)}:${idx + 1} 缺少 id 或 input`);
      }
    } catch {
      errors.push(`EVAL INVALID JSON: ${path.relative(process.cwd(), evalFile)}:${idx + 1}`);
    }
  });
}

for (const w of warnings) console.warn(`[WARN] ${w}`);
if (errors.length > 0) {
  for (const e of errors) console.error(`[FAIL] ${e}`);
  process.exit(1);
}
console.log(
  `✅ role:check passed: ${TWITTER_ROLE_KEYS.length} roles verified, ${warnings.length} warnings, 0 errors.`,
);
