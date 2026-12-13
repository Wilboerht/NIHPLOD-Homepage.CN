/**
 * 管理端页面/接口鉴权守卫
 *
 * 目的：防止新增管理端页面或 API 时遗漏鉴权（含只依赖 layout 的误用）。
 *
 * 规则：
 * 1. 所有服务端管理页面（无 "use client"）若直接访问数据库，必须在服务端
 *    自行校验会话并 fail-closed（redirect）。Next.js 官方明确 layout 在客户端
 *    跳转时不会重新执行，且不能阻止子段出现在 RSC Payload 中。
 * 2. 所有管理页面路径必须在 ADMIN_PAGE_RULES 中显式注册（未知路径 fail-closed）。
 * 3. 所有 /api/admin/** 路由必须使用路由级鉴权包装；公开端点需显式列入白名单。
 *
 * 运行：npm run check:admin-page-auth
 */
import fs from "node:fs";
import path from "node:path";
import { getAdminPageRule } from "../src/lib/admin-page-permissions";

const ROOT = process.cwd();
const ADMIN_PAGES_DIR = path.join(ROOT, "src", "app", "(admin)", "admin");
const ADMIN_SSO_PAGE = path.join(
  ROOT,
  "src",
  "app",
  "(sso)",
  "admin",
  "sso",
  "step-up",
  "page.tsx"
);
const ADMIN_API_DIR = path.join(ROOT, "src", "app", "api", "admin");

const AUTH_MARKERS = [
  /withAuth\s*[<(]/,
  /withRole\s*[<(]/,
  /verifyAuth\(/,
  /requireAdminSupportAccess\(/,
  /handleBaCertificateAction\(/,
];

/** 显式公开的管理端 API（必须自行鉴权或本身就是登录/登出入口） */
const PUBLIC_ADMIN_API_ROUTES = new Set([
  "login/route.ts",
  "logout/route.ts",
  "sso/status/route.ts",
  "sso/token/route.ts",
  "totp/recovery/setup/start/route.ts",
  "totp/recovery/setup/verify/route.ts",
]);

interface Finding {
  file: string;
  message: string;
}

function walk(dir: string, filename: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walk(full, filename));
    else if (entry.name === filename) results.push(full);
  }
  return results;
}

function toPosix(relativePath: string): string {
  return relativePath.split(path.sep).join("/");
}

function toRoutePath(pageDir: string): string {
  const relative = toPosix(path.relative(ADMIN_PAGES_DIR, pageDir));
  const routeSegments = relative ? relative.split("/") : [];
  const route = routeSegments
    .map((segment) => {
      const dynamic = segment.match(/^\[([^\]]+)\]$/);
      if (!dynamic) return segment;
      // legal 页面只允许 terms / privacy；其余动态段用安全样例值验证规则存在性
      return dynamic[1] === "slug" ? "terms" : dynamic[1];
    })
    .join("/");
  return route ? `/admin/${route}` : "/admin";
}

const findings: Finding[] = [];

function checkServerPageGate(file: string): void {
  const content = fs.readFileSync(file, "utf8");
  const isClientPage = /^\s*["']use client["']/m.test(content);
  if (isClientPage) return;

  const usesAuth = /getCurrentAdmin(Session)?\b/.test(content);
  const redirects = /\bredirect\(/.test(content) || /\bpermanentRedirect\(/.test(content);
  const touchesDatabase =
    /from\s+["']@\/lib\/prisma["']/.test(content) || /\bprisma\./.test(content);

  if (touchesDatabase && !(usesAuth && redirects)) {
    findings.push({
      file: path.relative(ROOT, file),
      message: "服务端页面直接查询数据库，但未在页面内校验会话并 redirect（不能只依赖 layout）",
    });
  } else if (usesAuth && !redirects) {
    findings.push({
      file: path.relative(ROOT, file),
      message: "服务端页面调用了管理员会话校验但缺少 fail-closed redirect",
    });
  }
}

function checkPageRule(file: string): void {
  const route = toRoutePath(path.dirname(file));
  if (!getAdminPageRule(route)) {
    findings.push({
      file: path.relative(ROOT, file),
      message: `页面路径 ${route} 未在 ADMIN_PAGE_RULES 注册（未知路径会被 layout 拒绝）`,
    });
  }
}

function checkApiRoute(file: string): void {
  const relative = toPosix(path.relative(ADMIN_API_DIR, file));
  if (PUBLIC_ADMIN_API_ROUTES.has(relative)) return;

  const content = fs.readFileSync(file, "utf8");
  if (!AUTH_MARKERS.some((pattern) => pattern.test(content))) {
    findings.push({
      file: path.relative(ROOT, file),
      message:
        "管理端 API 路由缺少路由级鉴权包装（withAuth/verifyAuth/requireAdminSupportAccess 等）",
    });
  }
}

for (const file of walk(ADMIN_PAGES_DIR, "page.tsx")) {
  checkServerPageGate(file);
  checkPageRule(file);
}

for (const file of walk(ADMIN_API_DIR, "route.ts")) {
  checkApiRoute(file);
}

// 管理员 SSO step-up 页在 (sso) 组、不经过 admin layout，必须自行校验会话
if (fs.existsSync(ADMIN_SSO_PAGE)) {
  const content = fs.readFileSync(ADMIN_SSO_PAGE, "utf8");
  if (!/getCurrentAdminSession\b/.test(content) || !/\bredirect\(/.test(content)) {
    findings.push({
      file: path.relative(ROOT, ADMIN_SSO_PAGE),
      message: "管理员 SSO step-up 页面必须自行校验会话并 redirect（不经过 admin layout）",
    });
  }
} else {
  findings.push({ file: path.relative(ROOT, ADMIN_SSO_PAGE), message: "文件不存在" });
}

if (findings.length > 0) {
  console.error("[admin-page-auth] 发现管理端鉴权缺口：");
  for (const finding of findings) {
    console.error(`  ${finding.file}: ${finding.message}`);
  }
  process.exit(1);
}

console.log("[admin-page-auth] no findings");
