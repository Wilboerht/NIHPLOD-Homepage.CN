/**
 * 管理员登录账户级防爆破锁定检查
 * （从 /api/admin/login 路由提取：Next.js route 文件不允许导出非 HTTP 方法的符号）
 */
import prisma from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { hashIdentifier } from "@/lib/auth-security";
import { normalizeAdminEmail } from "@/lib/admin-email";

// 管理员账户级防爆破配置
const ADMIN_MAX_ATTEMPTS = 5;
const ADMIN_WINDOW_MS = 15 * 60 * 1000; // 15 分钟
const ADMIN_LOCKOUT_MS = 30 * 60 * 1000; // 30 分钟
const EFFECTIVE_WINDOW_MS = Math.max(ADMIN_WINDOW_MS, ADMIN_LOCKOUT_MS);
const MAX_EVALUATION_WINDOW_MS = ADMIN_LOCKOUT_MS + EFFECTIVE_WINDOW_MS;

export interface AdminLockoutStatus {
  locked: boolean;
  remainingMinutes: number;
}

function evaluateAdminLockout(failures: Date[], now = Date.now()): AdminLockoutStatus {
  if (failures.length < ADMIN_MAX_ATTEMPTS) {
    return { locked: false, remainingMinutes: 0 };
  }
  const latest = failures[0].getTime();
  const thresholdFailure = failures[ADMIN_MAX_ATTEMPTS - 1].getTime();
  // 达到阈值的这一批失败必须发生在有效计数窗口内（相对触发时刻），
  // 之后按最近一次失败计算锁定期限，且不再受旧失败滑出窗口影响。
  if (latest - thresholdFailure > EFFECTIVE_WINDOW_MS) {
    return { locked: false, remainingMinutes: 0 };
  }
  const remainingMs = latest + ADMIN_LOCKOUT_MS - now;
  if (remainingMs > 0) {
    return { locked: true, remainingMinutes: Math.ceil(remainingMs / 60 / 1000) };
  }
  return { locked: false, remainingMinutes: 0 };
}

type AdminLockoutReader = Pick<Prisma.TransactionClient, "loginAttempt">;

export async function checkAdminLockout(
  email: string,
  db: AdminLockoutReader = prisma
): Promise<AdminLockoutStatus> {
  const identifier = hashIdentifier(normalizeAdminEmail(email));
  const recentFailures = await db.loginAttempt.findMany({
    where: { identifier, type: "admin", success: false },
    orderBy: { createdAt: "desc" },
    take: ADMIN_MAX_ATTEMPTS,
    select: { createdAt: true },
  });
  return evaluateAdminLockout(recentFailures.map((failure) => failure.createdAt));
}

export async function getAdminLockoutStatuses(
  emails: string[]
): Promise<Map<string, AdminLockoutStatus>> {
  const normalizedEmails = Array.from(
    new Set(emails.map((email) => normalizeAdminEmail(email)).filter(Boolean))
  );
  const statuses = new Map<string, AdminLockoutStatus>();
  if (normalizedEmails.length === 0) return statuses;

  const hashToEmail = new Map(
    normalizedEmails.map((email) => [hashIdentifier(email), email] as const)
  );
  const now = Date.now();
  const failures = await prisma.loginAttempt.findMany({
    where: {
      identifier: { in: Array.from(hashToEmail.keys()) },
      type: "admin",
      success: false,
      createdAt: { gte: new Date(now - MAX_EVALUATION_WINDOW_MS) },
    },
    orderBy: { createdAt: "desc" },
    select: { identifier: true, createdAt: true },
  });

  const failuresByHash = new Map<string, Date[]>();
  for (const failure of failures) {
    if (!hashToEmail.has(failure.identifier)) continue;
    const list = failuresByHash.get(failure.identifier) ?? [];
    if (list.length >= ADMIN_MAX_ATTEMPTS) continue;
    list.push(failure.createdAt);
    failuresByHash.set(failure.identifier, list);
  }

  for (const [hash, email] of hashToEmail) {
    statuses.set(email, evaluateAdminLockout(failuresByHash.get(hash) ?? [], now));
  }
  return statuses;
}

export async function getRecentAdminFailedIps(email: string): Promise<string[]> {
  const rows = await prisma.loginAttempt.findMany({
    where: {
      identifier: hashIdentifier(normalizeAdminEmail(email)),
      type: "admin",
      success: false,
      createdAt: { gte: new Date(Date.now() - ADMIN_LOCKOUT_MS) },
      ipAddress: { not: null },
    },
    select: { ipAddress: true },
  });
  return Array.from(
    new Set(
      rows
        .map((row) => row.ipAddress)
        .filter((ip): ip is string => typeof ip === "string" && ip.length > 0)
    )
  );
}

export async function clearAdminLoginLockout(
  email: string,
  tx?: Prisma.TransactionClient
): Promise<number> {
  const db = tx ?? prisma;
  const result = await db.loginAttempt.deleteMany({
    where: {
      identifier: hashIdentifier(normalizeAdminEmail(email)),
      type: "admin",
      success: false,
    },
  });
  return result.count;
}
