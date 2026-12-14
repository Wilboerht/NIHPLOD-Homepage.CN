import { prisma } from "@/lib/prisma";

const DEFAULT_TTL_SECONDS = 10 * 60;
const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 30 * 60;

function parseTtlSeconds(): number {
  const raw = Number(process.env.ADMIN_TOTP_REBIND_TTL_SECONDS);
  if (!Number.isInteger(raw) || raw <= 0) return DEFAULT_TTL_SECONDS;
  return Math.min(MAX_TTL_SECONDS, Math.max(MIN_TTL_SECONDS, raw));
}

export const ADMIN_TOTP_REBIND_TTL_SECONDS = parseTtlSeconds();

export function adminTotpRebindExpiresAt(now = Date.now()): Date {
  return new Date(now + ADMIN_TOTP_REBIND_TTL_SECONDS * 1000);
}

export function isAdminTotpRebindActive(
  pending: { expiresAt: Date } | null | undefined,
  now = Date.now()
): boolean {
  return Boolean(pending && pending.expiresAt.getTime() > now);
}

/** 清理过期 pending；不影响任何生效中的 TOTP 因子。 */
export async function cleanupExpiredAdminTotpRebinds(now = new Date()): Promise<number> {
  const result = await prisma.adminTotpRebind.deleteMany({
    where: { expiresAt: { lte: now } },
  });
  return result.count;
}
