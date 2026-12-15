/**
 * CI：检查所有非 GET 管理端 API 是否接入了审计写入。
 *
 * 用法：npm run check:audit-coverage
 * 例外：在 ALLOWLIST 中写明原因。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(process.cwd(), "src", "app", "api", "admin");
const AUDIT_CALL = /createAuditLog|beginAuditLog|createAuditLogStrict|createAuditLogTx/;
const MUTATING_EXPORT = /export\s+(?:async\s+function|const)\s+(POST|PUT|PATCH|DELETE)\b/;

/** 明确不需要写审计的端点（必须写原因） */
const ALLOWLIST = new Map<string, string>([
  [
    "src/app/api/admin/subsites/ba/certificates/[id]/issue/route.ts",
    "audit is written in ba-certificate-action-route.ts",
  ],
  [
    "src/app/api/admin/subsites/ba/certificates/[id]/reject/route.ts",
    "audit is written in ba-certificate-action-route.ts",
  ],
  [
    "src/app/api/admin/subsites/ba/certificates/[id]/revoke/route.ts",
    "audit is written in ba-certificate-action-route.ts",
  ],
  [
    "src/app/api/admin/subsites/ba/certificates/[id]/delete/route.ts",
    "audit is written in ba-certificate-action-route.ts",
  ],
  [
    "src/app/api/admin/subsites/ba/certificates/preview/route.ts",
    "preview is read-only and does not mutate certificate state",
  ],
  // 审批路由的审计在 src/lib/admin-approval.ts 内统一写入，静态扫描看不到
  ["src/app/api/admin/approvals/route.ts", "审计在 src/lib/admin-approval.ts 内完成"],
  ["src/app/api/admin/approvals/[id]/approve/route.ts", "审计在 src/lib/admin-approval.ts 内完成"],
  ["src/app/api/admin/approvals/[id]/cancel/route.ts", "审计在 src/lib/admin-approval.ts 内完成"],
  ["src/app/api/admin/approvals/[id]/execute/route.ts", "审计在 src/lib/admin-approval.ts 内完成"],
  ["src/app/api/admin/approvals/[id]/reject/route.ts", "审计在 src/lib/admin-approval.ts 内完成"],
  ["src/app/api/admin/approvals/[id]/retry/route.ts", "审计在 src/lib/admin-approval.ts 内完成"],
  [
    "src/app/api/admin/spent-adjustments/upload/route.ts",
    "凭证上传仅暂存文件，最终提交由 POST /api/admin/spent-adjustments 写入严格审计",
  ],
  [
    "src/app/api/admin/applications/[id]/link/route.ts",
    "审计在 record-account-links.ts 的关联事务内写入",
  ],
  [
    "src/app/api/admin/messages/[id]/link/route.ts",
    "审计在 record-account-links.ts 的关联事务内写入",
  ],
  [
    "src/app/api/admin/point-redemptions/[id]/recipient/route.ts",
    "审计在 admin-user-corrections.ts 的兑换纠错事务内写入",
  ],
  [
    "src/app/api/admin/users/[id]/addresses/route.ts",
    "审计在 admin-user-corrections.ts 的地址事务内写入",
  ],
  [
    "src/app/api/admin/users/[id]/addresses/[addressId]/route.ts",
    "审计在 admin-user-corrections.ts 的地址事务内写入",
  ],
  ["src/app/api/admin/users/[id]/merge/route.ts", "审计在 admin-account-merge.ts 的合并事务内写入"],
  [
    "src/app/api/admin/users/[id]/phone/route.ts",
    "审计在 admin-account-security.ts 的换绑事务内写入",
  ],
  [
    "src/app/api/admin/users/[id]/profile/route.ts",
    "审计在 admin-user-corrections.ts 的资料事务内写入",
  ],
  [
    "src/app/api/admin/legal/[slug]/draft/route.ts",
    "草稿保存不写审计（仅记录 draftUpdatedBy）；丢弃草稿的审计在 legal-document-service.ts 事务内完成",
  ],
  [
    "src/app/api/admin/legal/[slug]/publish/route.ts",
    "发布审计在 legal-document-service.ts 的发布事务内完成",
  ],
  [
    "src/app/api/admin/legal/[slug]/restore/route.ts",
    "恢复草稿审计在 legal-document-service.ts 的事务内完成",
  ],
  [
    "src/app/api/admin/email/messages/[id]/route.ts",
    "仅更新本地已读/星标状态并尽力回写 IMAP，不涉及敏感数据变更",
  ],
  ["src/app/api/admin/email/drafts/route.ts", "草稿为管理员个人未发送内容，不写审计以避免记录正文"],
  [
    "src/app/api/admin/email/drafts/[id]/route.ts",
    "草稿为管理员个人未发送内容，不写审计以避免记录正文",
  ],
  [
    "src/app/api/admin/email/drafts/[id]/attachments/route.ts",
    "草稿附件为未发送内容，不写审计以避免记录附件元数据",
  ],
  [
    "src/app/api/admin/customer-service/attachments/[attachmentId]/route.ts",
    "丢弃未发送的 PENDING 临时图片属附件清理，不涉及业务数据变更",
  ],
  [
    "src/app/api/admin/customer-service/conversations/[id]/read/route.ts",
    "仅更新当前管理员会话已读游标，不涉及业务数据变更",
  ],
  [
    "src/app/api/admin/customer-service/upload/route.ts",
    "上传未发送的临时附件；发送消息时由消息路由写入严格审计",
  ],
  [
    "src/app/api/admin/totp/rebind/cancel/route.ts",
    "管理员自助取消自己未完成的 TOTP 更换流程，无业务数据变更",
  ],
  [
    "src/app/api/admin/client-errors/route.ts",
    "管理端客户端异常上报仅写入应用日志用于排查，不是业务数据变更；失败时也不能递归写审计",
  ],
]);

function walk(dir: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) result.push(...walk(path));
    else if (entry === "route.ts") result.push(path);
  }
  return result;
}

const failures: string[] = [];
for (const file of walk(ROOT)) {
  const rel = relative(process.cwd(), file).replace(/\\/g, "/");
  const source = readFileSync(file, "utf8");
  if (!MUTATING_EXPORT.test(source)) continue;
  if (AUDIT_CALL.test(source)) {
    if (/createAuditLog\([\s\S]{0,600}?\.catch\(\(\)\s*=>\s*\{\s*\}\)/.test(source)) {
      failures.push(`${rel}: createAuditLog(...).catch(() => {}) 会静默丢失审计`);
    }
    continue;
  }
  if (ALLOWLIST.has(rel)) continue;
  failures.push(`${rel}: 非 GET 端点未发现审计写入，且不在 allowlist`);
}

if (failures.length > 0) {
  console.error("审计覆盖率检查失败：");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log("审计覆盖率检查通过");
