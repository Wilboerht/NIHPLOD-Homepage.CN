import { baActorRequest } from "@/lib/ba-certificate-proxy";
import { advisorRequest } from "@/lib/advisor-internal";
import { apiConsole } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export interface SubsiteAdminIdentity {
  id: string;
  email: string;
  name: string;
  role: string;
  permissionOverrides?: string[] | null;
}

export interface SubsiteRevokeResult {
  target: "ba" | "advisor";
  ok: boolean;
  code?: string;
  message?: string;
}

export interface SubsiteRevokeOptions {
  actor?: SubsiteAdminIdentity;
  reason?: string;
  targets?: Array<SubsiteRevokeResult["target"]>;
}

const BA_REVOKE_PATH = "/api/internal/admin/session/revoke";
const ADVISOR_REVOKE_PATH = "/api/internal/admin/session/revoke";
const ADMIN_SUBSITE_REVOKE_EVENT = "admin_subsite_session_revoke";
const MAX_RETRY_ATTEMPTS = 8;

async function requestSubsiteRevocation(
  admin: SubsiteAdminIdentity,
  target: SubsiteRevokeResult["target"],
  options: SubsiteRevokeOptions = {}
): Promise<SubsiteRevokeResult> {
  const actor = options.actor ?? admin;
  try {
    if (target === "ba") {
      const result = await baActorRequest<{ revoked: boolean }>(actor, BA_REVOKE_PATH, {
        method: "POST",
        query: { externalAdminId: admin.id },
        body: { reason: options.reason ?? null },
        timeoutMs: 3000,
      });
      return result.ok
        ? { target, ok: true }
        : { target, ok: false, code: result.code, message: result.message };
    }

    const result = await advisorRequest(ADVISOR_REVOKE_PATH, {
      method: "POST",
      query: { externalAdminId: admin.id },
      body: {
        reason: options.reason ?? null,
        operatorExternalAdminId: options.actor?.id ?? null,
      },
      signQuery: true,
      timeoutMs: 3000,
    });
    return result.ok
      ? { target, ok: true }
      : { target, ok: false, code: result.code, message: result.message };
  } catch (error) {
    return {
      target,
      ok: false,
      code: "REVOCATION_REQUEST_FAILED",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

async function enqueueFailedRevocation(
  admin: SubsiteAdminIdentity,
  result: SubsiteRevokeResult,
  options: SubsiteRevokeOptions = {}
): Promise<void> {
  const actor = options.actor ?? admin;
  const clientId = `admin-subsite:${result.target}`;
  const payload = {
    event: ADMIN_SUBSITE_REVOKE_EVENT,
    target: result.target,
    admin: {
      id: admin.id,
      email: admin.email,
      name: admin.name,
      role: admin.role,
      permissionOverrides: admin.permissionOverrides ?? [],
    },
    actor: {
      id: actor.id,
      email: actor.email,
      name: actor.name,
      role: actor.role,
      permissionOverrides: actor.permissionOverrides ?? [],
    },
    reason: options.reason ?? null,
    lastError: result.message ?? result.code ?? "revocation_failed",
  };
  const existing = await prisma.webhookDeliveryFailure.findFirst({
    where: { userId: admin.id, clientId },
    select: { id: true },
  });
  if (existing) {
    await prisma.webhookDeliveryFailure.update({
      where: { id: existing.id },
      data: { payload, nextRetryAt: new Date(Date.now() + 60_000) },
    });
    return;
  }
  await prisma.webhookDeliveryFailure.create({
    data: {
      userId: admin.id,
      clientId,
      targetUrl: null,
      payload,
      nextRetryAt: new Date(Date.now() + 60_000),
    },
  });
}

/** 撤销所有已启用子站的管理员会话；失败会进入数据库补偿队列。 */
export async function revokeSubsiteAdminSessions(
  admin: SubsiteAdminIdentity,
  options: SubsiteRevokeOptions = {}
): Promise<SubsiteRevokeResult[]> {
  const targets: SubsiteRevokeResult["target"][] = [];
  const allowedTargets = options.targets;
  if (
    (!allowedTargets || allowedTargets.includes("ba")) &&
    process.env.BA_ADMIN_SSO_ENABLED === "true"
  ) {
    targets.push("ba");
  }
  if (
    (!allowedTargets || allowedTargets.includes("advisor")) &&
    process.env.ADVISOR_ADMIN_SSO_ENABLED === "true"
  ) {
    targets.push("advisor");
  }

  const results = await Promise.all(
    targets.map((target) => requestSubsiteRevocation(admin, target, options))
  );
  await Promise.all(
    results
      .filter((result) => !result.ok)
      .map(async (result) => {
        try {
          await enqueueFailedRevocation(admin, result, options);
        } catch (error) {
          apiConsole.warn("[SubsiteAdminSession] 撤销失败记录入队失败", {
            target: result.target,
            error: String(error),
          });
        }
      })
  );
  return results;
}

export async function revokeSubsiteAdminSessionsSafe(
  admin: SubsiteAdminIdentity,
  context: string,
  options: SubsiteRevokeOptions = {}
): Promise<SubsiteRevokeResult[]> {
  try {
    return await revokeSubsiteAdminSessions(admin, options);
  } catch (error) {
    apiConsole.warn(`[${context}] 子站管理员会话撤销异常`, {
      adminId: admin.id,
      error: String(error),
    });
    return [];
  }
}

/** 重投主站登出时未能送达子站的管理员会话撤销请求。 */
export async function retryFailedSubsiteAdminSessionRevocations(limit = 50): Promise<{
  delivered: number;
  failed: number;
  dropped: number;
}> {
  const failures = await prisma.webhookDeliveryFailure.findMany({
    where: {
      nextRetryAt: { lte: new Date() },
      attempts: { lt: MAX_RETRY_ATTEMPTS },
      payload: { path: ["event"], equals: ADMIN_SUBSITE_REVOKE_EVENT },
    },
    orderBy: { nextRetryAt: "asc" },
    take: limit,
  });
  let delivered = 0;
  let failed = 0;
  let dropped = 0;

  for (const failure of failures) {
    const claimed = await prisma.webhookDeliveryFailure.updateMany({
      where: { id: failure.id, nextRetryAt: failure.nextRetryAt },
      data: { nextRetryAt: new Date(Date.now() + 60_000) },
    });
    if (claimed.count === 0) continue;

    const payload = failure.payload as {
      target?: SubsiteRevokeResult["target"];
      admin?: SubsiteAdminIdentity;
      actor?: SubsiteAdminIdentity;
      reason?: string | null;
    };
    if (
      (payload.target !== "ba" && payload.target !== "advisor") ||
      !payload.admin?.id ||
      !payload.admin.email ||
      !payload.admin.name ||
      !payload.admin.role
    ) {
      await prisma.webhookDeliveryFailure.delete({ where: { id: failure.id } });
      dropped++;
      continue;
    }

    const result = await requestSubsiteRevocation(payload.admin, payload.target, {
      actor: payload.actor?.id ? payload.actor : undefined,
      reason: payload.reason ?? undefined,
    });
    if (result.ok) {
      await prisma.webhookDeliveryFailure.delete({ where: { id: failure.id } });
      delivered++;
      continue;
    }

    const attempts = failure.attempts + 1;
    if (attempts >= MAX_RETRY_ATTEMPTS) {
      await prisma.webhookDeliveryFailure.delete({ where: { id: failure.id } });
      dropped++;
      apiConsole.error("[SubsiteAdminSession] 子站管理员会话撤销达到重试上限", {
        target: payload.target,
        adminId: payload.admin.id,
        attempts,
      });
      continue;
    }
    await prisma.webhookDeliveryFailure.update({
      where: { id: failure.id },
      data: {
        attempts,
        nextRetryAt: new Date(Date.now() + Math.min(60_000 * 2 ** attempts, 60 * 60 * 1000)),
        payload: {
          ...((failure.payload ?? {}) as Record<string, unknown>),
          lastError: result.message ?? result.code ?? "revocation_failed",
        },
      },
    });
    failed++;
  }

  return { delivered, failed, dropped };
}
