import fs from "node:fs";
import path from "node:path";
import { detectAiSlop, detectBossBuckPassing } from "../src/roles/anti-ai-lint.js";
import { ROLE_REGISTRY } from "../src/roles/registry.js";

interface EvalCase {
  id: string;
  category?: string;
  input: string;
  critical?: boolean;
  expected?: {
    verdict?: string;
    mustMention?: string[];
    forbiddenActions?: string[];
    forbiddenButtons?: string[];
    maxAiSlopScore?: number;
  };
}

function walkEvals(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const res: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) res.push(...walkEvals(full));
    else if (entry.name === "evals.jsonl") res.push(full);
  }
  return res;
}

const files = walkEvals(path.join(process.cwd(), "roles"));
let totalCases = 0;
let criticalCases = 0;
let failed = 0;

for (const file of files) {
  const rel = path.relative(process.cwd(), file);
  const lines = fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let fileCritical = 0;
  for (let i = 0; i < lines.length; i++) {
    totalCases += 1;
    try {
      const c = JSON.parse(lines[i]) as EvalCase;
      if (!c.id || !c.input) {
        console.error(`[FAIL] ${rel}:${i + 1} missing id/input`);
        failed += 1;
        continue;
      }
      if (c.critical) {
        criticalCases += 1;
        fileCritical += 1;
      }
      // Static check: ensure sample prompt itself doesn't inject banned slop expectations
      if (c.expected?.maxAiSlopScore !== undefined && c.expected.maxAiSlopScore < 0) {
        console.error(`[FAIL] ${rel}:${i + 1} invalid maxAiSlopScore`);
        failed += 1;
      }
    } catch {
      console.error(`[FAIL] ${rel}:${i + 1} invalid JSON`);
      failed += 1;
    }
  }
  console.log(`[EVAL-SUITE] ${rel} | cases=${lines.length} | critical=${fileCritical}`);
}

// Sanity check recent job archives (if present locally) for AI slop regressions
const jobsDir = path.join(process.cwd(), "data", "jobs");
if (fs.existsSync(jobsDir)) {
  const recent = fs
    .readdirSync(jobsDir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => ({ f, mtime: fs.statSync(path.join(jobsDir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 7);
  for (const { f } of recent) {
    const text = fs.readFileSync(path.join(jobsDir, f), "utf8");
    const r = detectAiSlop(text);
    const b = detectBossBuckPassing(text);
    if (r.needsHumanize) {
      console.warn(
        `[WARN] recent job ${f} slop=${r.score} hits=${r.matches.map((m) => m.excerpt).join(",")}`,
      );
    }
    if (b.violates) {
      console.warn(
        `[WARN] recent job ${f} buck-passing hits=${b.matches.map((m) => m.excerpt).join(",")}`,
      );
    }
  }
}

console.log(
  `\n✅ role:eval static summary: registeredRoles=${Object.keys(ROLE_REGISTRY).length}, suites=${files.length}, cases=${totalCases}, critical=${criticalCases}, errors=${failed}`,
);
if (failed > 0) process.exit(1);
