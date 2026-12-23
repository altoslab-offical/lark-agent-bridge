import fs from "node:fs";
import path from "node:path";

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const val = argv[i + 1];
    if (val && !val.startsWith("--")) {
      out[key] = val;
      i += 1;
    } else {
      out[key] = "true";
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const roleKey = (args.key ?? "").trim().toLowerCase();
const dept = (args.dept ?? "").trim().toLowerCase();
const displayName = (args.name ?? "").trim();

if (!/^[a-z][a-z0-9-]{2,32}$/.test(roleKey) || !/^[a-z][a-z0-9-]{1,24}$/.test(dept) || !displayName) {
  console.error(
    '用法: npm run role:new -- --key <kebab-case-key> --dept <department> --name "<中文职位名>"',
  );
  console.error(
    '示例: npm run role:new -- --key procurement-specialist --dept procurement --name "采购专员"',
  );
  process.exit(1);
}

const root = process.cwd();
const tplDir = path.join(root, "roles", "_template");
const targetDir = path.join(root, "roles", dept, roleKey);
if (fs.existsSync(targetDir)) {
  console.error(`目标目录已存在：${targetDir}`);
  process.exit(1);
}

fs.mkdirSync(targetDir, { recursive: true });
const playbook = fs
  .readFileSync(path.join(tplDir, "playbook.md"), "utf8")
  .replaceAll("<职位名称>", displayName)
  .replaceAll("<部门>", dept);
const evals = fs.readFileSync(path.join(tplDir, "evals.jsonl"), "utf8");

fs.writeFileSync(path.join(targetDir, "playbook.md"), playbook, "utf8");
fs.writeFileSync(path.join(targetDir, "evals.jsonl"), evals, "utf8");

const envToken = roleKey.toUpperCase().replace(/-/g, "_");
console.log(`✅ 已生成新员工骨架：`);
console.log(`   - roles/${dept}/${roleKey}/playbook.md`);
console.log(`   - roles/${dept}/${roleKey}/evals.jsonl`);
console.log(`\n接下来请按 ROLE_FACTORY.md 完成这 6 步：`);
console.log(`1. 填实 playbook.md 的 12 章（尤其判断框架、缺失规则、红线与正反例）及 evals.jsonl。`);
console.log(`2. 如需精确计算 / 持久追踪 / 去重，先新增确定性 Store/Tool + 单元测试。`);
console.log(`3. 在 src/roles/types.ts 添加 "${roleKey}" 到 RoleKey（及新 ChannelContext，如有）。`);
console.log(`4. 在 src/roles/role-config.ts 添加到 TWITTER_ROLE_KEYS / ENV_KEY_MAP / getTwitterRoleDefinitions() / detectChannelContext()。`);
console.log(`5. 在 src/roles/card-renderer.ts & squad-coordinator.ts 配置颜色、按钮与 approve 文案；若涉及数字/法务请加入 role-runner.ts 洗稿排除清单。`);
console.log(`6. 在 .env 添加 LARK_ROLE_${envToken}_APP_ID / LARK_ROLE_${envToken}_APP_SECRET，然后跑：`);
console.log(`   npm run role:check && npm run typecheck && npm run build && npm test`);
