/**
 * 管理端设计 token 守卫
 *
 * 扫描 src/app/(admin)、src/components/admin、src/components/ui 中的常见视觉漂移：
 * - 原生 Tailwind 色板（red/amber/emerald/sky/gray...）
 * - text-[10px]/text-[11px] 等任意字号
 * - text-brand-charcoal 低于 /65 的正文颜色
 * - bg-brand-charcoal/[0.0x] 等任意透明度表面
 * - 手写搜索框（应使用 AdminSearchInput）
 * - 手写分段控件（应使用 SegmentedControl）
 * - 手写 border spinner（应使用 Spinner）
 * - 对带固定 alpha 的 token 使用透明度修饰符（如 border-line/70）
 *
 * 默认只报告；`--strict` 时存在违规即以非 0 退出，可用于 CI 防回归。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const TARGETS = [
  path.join(ROOT, "src", "app", "(admin)"),
  path.join(ROOT, "src", "components", "admin"),
  path.join(ROOT, "src", "components", "ui"),
];

const EXTENSIONS = new Set([".ts", ".tsx"]);
const strict = process.argv.includes("--strict");
const SKIP_FILES = new Set([
  "DrawerPageContainer.tsx",
  "LogoutConfirmDialog.tsx",
  "PolicyContentRenderer.tsx",
  "PolicyDocument.tsx",
  "PolicyDocumentHeader.tsx",
  "PrivacyArticle.tsx",
  "StandaloneNav.tsx",
  "TermsArticle.tsx",
]);
/** 一次性密钥/终端代码块使用深色底，是有意保留的例外 */
const IGNORED_MATCHES = new Set(["bg-gray-900", "text-green-400", "text-gray-100"]);

interface Finding {
  file: string;
  line: number;
  match: string;
  rule: string;
}

interface Rule {
  name: string;
  pattern: RegExp;
  /** admin = 只检查管理端页面/组件，不检查共享 C 端 UI */
  scope?: "admin";
  /** pageOnly = 只检查 page.tsx 页面级文件 */
  pageOnly?: boolean;
}

const RULES: Rule[] = [
  {
    name: "raw-palette",
    pattern:
      /\b(?:bg|text|border|ring|divide|fill|stroke)-(?:red|amber|emerald|sky|green|blue|indigo|purple|gray|slate|zinc|neutral|stone)-\d{2,3}\b/g,
  },
  {
    name: "arbitrary-font-size",
    pattern: /\btext-\[\d+px\]/g,
  },
  {
    name: "custom-font-size-token",
    pattern: /\btext-2xs\b/g,
  },
  {
    name: "admin-font-override",
    pattern: /\b(?:font-num|font-sans|font-serif)\b/g,
  },
  {
    name: "decorative-tracking",
    pattern: /\b(?:tracking-widest|tracking-wide)\b/g,
  },
  {
    name: "uppercase-label",
    pattern: /\buppercase\b/g,
  },
  {
    name: "low-contrast-text",
    pattern: /\btext-brand-charcoal\/(\d+)\b/g,
  },
  {
    name: "arbitrary-alpha-surface",
    pattern: /\bbg-brand-(?:charcoal|primary)\/\[0\.\d+\]/g,
  },
  {
    name: "hand-rolled-search",
    pattern: /aria-label="清除搜索"/g,
  },
  {
    name: "hand-rolled-segmented",
    pattern: /\baria-pressed\b/g,
  },
  {
    name: "hand-rolled-spinner",
    pattern: /animate-spin rounded-full border/g,
  },
  {
    name: "fixed-alpha-token-opacity",
    pattern:
      /\b(?:border|bg|ring|divide|outline)-(?:line(?:-subtle|-strong)?|surface-(?:subtle|muted|hover|active))\/\d+\b|\btext-ink-(?:muted|faint)\/\d+\b/g,
  },
  {
    name: "raw-card",
    scope: "admin",
    pageOnly: true,
    pattern: /\brounded-card\b.*\bborder\b.*\bbg-surface(?:-subtle)?\b/g,
  },
  {
    name: "hand-rolled-status-banner",
    scope: "admin",
    pattern:
      /\bborder-status-[a-z]+-line\b.*\bbg-status-[a-z]+-soft\b|\bbg-status-[a-z]+-soft\b.*\bborder-status-[a-z]+-line\b/g,
  },
  {
    name: "focus-ring-1",
    scope: "admin",
    pattern: /\bfocus(?:-within)?:ring-1\b/g,
  },
  {
    name: "raw-shadow",
    scope: "admin",
    pattern: /\bshadow-(?:sm|lg|2xl)\b/g,
  },
  {
    name: "raw-z-index",
    scope: "admin",
    pattern: /\bz-(?:50|\[\d+\])\b/g,
  },
  {
    name: "raw-table",
    scope: "admin",
    pattern: /<table\b/g,
  },
  {
    name: "raw-checkbox",
    scope: "admin",
    pattern: /type="checkbox"/g,
  },
  {
    name: "manual-icon-spacing",
    scope: "admin",
    pattern: /<[A-Z][A-Za-z0-9]* className="mr-[^"]*[hH]-[34][^"]*"/g,
  },
  {
    name: "heading-xs",
    scope: "admin",
    pattern: /<h[1-6][^>]*className="[^"]*text-xs/g,
  },
  {
    name: "hand-rolled-status-pill",
    scope: "admin",
    pattern: /\brounded-full (?:px-2\.5|px-2|px-1\.5) py-0\.5 text-xs\b/g,
  },
  {
    name: "legacy-text-token",
    scope: "admin",
    pattern: /\btext-brand-charcoal\b/g,
  },
  {
    name: "legacy-brand-surface",
    scope: "admin",
    pattern: /\bbg-brand-(?:cream|beige)\b/g,
  },
  {
    name: "legacy-brand-divider",
    scope: "admin",
    pattern: /\bdivide-brand-charcoal\b/g,
  },
  {
    name: "arbitrary-brand-border",
    scope: "admin",
    pattern: /\bborder-brand-charcoal\/\[/g,
  },
  {
    name: "legacy-radius",
    scope: "admin",
    pattern: /\brounded-(?:lg|xl)\b/g,
  },
  {
    name: "arbitrary-pulse",
    scope: "admin",
    pattern: /\banimate-pulse\b/g,
  },
  {
    name: "arbitrary-white-alpha",
    scope: "admin",
    pattern: /\bbg-white\/\d+\b/g,
  },
  {
    name: "status-token-alpha",
    scope: "admin",
    pattern: /\bbg-status-[a-z]+-(?:soft|strong)\/\d+\b/g,
  },
];

/** 组件自身的实现或有意保留的语义化开关/决策按钮 */
const RULE_FILE_ALLOWLIST: Record<string, string[]> = {
  "hand-rolled-search": ["AdminSearchInput.tsx"],
  "hand-rolled-segmented": [
    "SegmentedControl.tsx",
    // 富文本工具栏的格式开关按钮使用 aria-pressed 表达按下态，不属于分段筛选
    "RichTextEditor.tsx",
    "spent-adjustments/page.tsx",
    "spent-adjustments/SpentOnBehalf.tsx",
    "legal/LegalVersionDiff.tsx",
    // 简历详情抽屉的状态/分类是即时动作按钮组（点选即提交），不是列表筛选项
    "admin/applications/page.tsx",
    // 日历指标切换是图表内部控件，与通用列表筛选语义不同
    "admin/charts/ActivityCalendar.tsx",
    // 通知路由的统计卡同时展示计数与说明，使用 aria-pressed 表达当前筛选，不是胶囊分段组
    "admin/notification-routing/page.tsx",
  ],
  "hand-rolled-spinner": [],
  // 密码/TOTP 掩码使用等宽间距是功能性表达
  "decorative-tracking": ["BreakGlassButton.tsx"],
  // 文档允许的页面级自定义卡片：审批可点击卡片、法务内容卡、向导步骤卡、登录页
  "raw-card": [
    "approvals/page.tsx",
    "legal/page.tsx",
    "oauth-clients/wizard/page.tsx",
    "admin-login/page.tsx",
    "admin-login/totp-recovery/page.tsx",
  ],
  // 带复选框的高风险确认卡（label 包裹）是表单决策卡，不是提示条
  "hand-rolled-status-banner": [
    "account-deletions/page.tsx",
    "users/page.tsx",
    // 组件内部 tone 映射 / 上传区错误态
    "Alert.tsx",
    "PanelCard.tsx",
    "ImageUploader.tsx",
  ],
  // 只读表格实现本身；图表/日历附带 sr-only 数据表用于读屏
  "raw-table": [
    "DataTable.tsx",
    "StaticTable.tsx",
    "admin/charts/HorizontalBarChart.tsx",
    "admin/charts/EventTrendChart.tsx",
    "admin/charts/ActivityCalendar.tsx",
    "admin/TrendPanel.tsx",
    "admin/advisor/AdvisorSubsiteCharts.tsx",
  ],
  // 表单决策卡/权限勾选沿用原生 input，批量选择已统一 TableCheckbox
  "raw-checkbox": [
    "TableCheckbox.tsx",
    "account-deletions/page.tsx",
    "admins/page.tsx",
    "approvals/page.tsx",
    "oauth-clients/wizard/page.tsx",
    "users/page.tsx",
  ],
  // 文件夹筛选 chip 的计数胶囊
  "hand-rolled-status-pill": ["applications/page.tsx"],
  // 共享组件内部的卡片/浮层实现
  "raw-shadow": ["Modal.tsx"],
  "raw-z-index": ["Modal.tsx"],
};

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === "__tests__" || entry.name === "node_modules") continue;
    if (SKIP_FILES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (EXTENSIONS.has(path.extname(entry.name))) files.push(full);
  }
  return files;
}

const files = TARGETS.flatMap(walk);
const findings: Finding[] = [];

for (const file of files) {
  const content = fs.readFileSync(file, "utf8");
  const lines = content.split(/\r?\n/);
  const relativeFile = path.relative(ROOT, file).replace(/\\/g, "/");
  lines.forEach((line, index) => {
    for (const rule of RULES) {
      if (rule.scope === "admin" && relativeFile.includes("/components/ui/")) continue;
      if (rule.pageOnly && !relativeFile.endsWith("/page.tsx")) continue;
      const allowlist = RULE_FILE_ALLOWLIST[rule.name] ?? [];
      if (allowlist.some((suffix) => relativeFile.endsWith(suffix))) continue;
      rule.pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = rule.pattern.exec(line)) !== null) {
        if (IGNORED_MATCHES.has(match[0])) continue;
        if (rule.name === "low-contrast-text") {
          const opacity = Number(match[1]);
          if (!Number.isFinite(opacity) || opacity >= 65) continue;
        }
        findings.push({
          file: path.relative(ROOT, file),
          line: index + 1,
          match: match[0],
          rule: rule.name,
        });
      }
    }
  });
}

const byRule = new Map<string, number>();
for (const finding of findings) {
  byRule.set(finding.rule, (byRule.get(finding.rule) ?? 0) + 1);
}

console.log(`[admin-tokens] scanned ${files.length} files`);
for (const [rule, count] of [...byRule.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${rule}: ${count}`);
}

if (findings.length === 0) {
  console.log("[admin-tokens] no findings");
  process.exit(0);
}

const preview = findings.slice(0, 40);
for (const finding of preview) {
  console.log(`  ${finding.file}:${finding.line}  ${finding.match}  (${finding.rule})`);
}
if (findings.length > preview.length) {
  console.log(`  ... and ${findings.length - preview.length} more`);
}

if (strict) {
  console.error("[admin-tokens] strict mode: findings must be fixed");
  process.exit(1);
}
