/**
 * C 端隔离守卫
 *
 * 禁止 C 端（website/account/login/consent/sso 等）直接引用管理端专用依赖与组件：
 * - radix-ui / recharts（新管理端交互与图表依赖）
 * - @/components/admin/*
 * - @/components/ui/Admin*
 *
 * 管理端自身不受限制；C 端共享组件（Button/Input 等）只能通过 CSS 变量提供默认值。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const TARGETS = [
  path.join(SRC, "app", "(website)"),
  path.join(SRC, "app", "account"),
  path.join(SRC, "app", "login"),
  path.join(SRC, "app", "logout"),
  path.join(SRC, "app", "consent"),
  path.join(SRC, "app", "privacy"),
  path.join(SRC, "app", "terms"),
  path.join(SRC, "app", "(sso)"),
  path.join(SRC, "components", "website"),
];
const EXTENSIONS = new Set([".ts", ".tsx"]);
const FORBIDDEN = [
  { pattern: /from\s+["']radix-ui["']/, label: "radix-ui" },
  { pattern: /from\s+["']recharts["']/, label: "recharts" },
  { pattern: /from\s+["']@\/components\/admin(\/|["'])/, label: "@/components/admin/*" },
  { pattern: /from\s+["']@\/components\/ui\/Admin/, label: "@/components/ui/Admin*" },
  { pattern: /from\s+["']@\/components\/ui\/Popover["']/, label: "@/components/ui/Popover" },
  { pattern: /from\s+["']@\/components\/ui\/Dropdown["']/, label: "@/components/ui/Dropdown" },
];

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "__tests__") continue;
    const full = path.join(dir, entry.name);
    // (sso)/admin/* 是管理员 SSO 入口，属于管理端
    if (full.includes(path.join("(sso)", "admin"))) continue;
    if (entry.isDirectory()) files.push(...walk(full));
    else if (EXTENSIONS.has(path.extname(entry.name))) files.push(full);
  }
  return files;
}

const findings: { file: string; line: number; label: string }[] = [];
for (const file of TARGETS.flatMap(walk)) {
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const rule of FORBIDDEN) {
      if (rule.pattern.test(line)) {
        findings.push({
          file: path.relative(ROOT, file),
          line: index + 1,
          label: rule.label,
        });
      }
    }
  });
}

if (findings.length > 0) {
  console.error("[c-end-isolation] C 端引用了管理端专用依赖：");
  for (const finding of findings) {
    console.error(`  ${finding.file}:${finding.line}  ${finding.label}`);
  }
  process.exit(1);
}

console.log("[c-end-isolation] no findings");
