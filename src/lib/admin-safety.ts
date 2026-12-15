/**
 * 管理员账号删除安全策略（共享）
 *
 * 收紧两类风险：
 * 1. 二级提权：持 `admins:write` 的委派管理员删除更高权限账号 → 要求目标有效权限
 *    必须是操作者有效权限的子集（owner 不受限，但仍受"仅 owner 可删 owner"约束）。
 * 2. 最后 owner 保护 TOCTOU：并发删除多个 owner 可能各自通过 count 检查 → 用
 *    PostgreSQL advisory lock 串行化整个判定 + 删除流程。
 */
import prisma from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { resolveAdminPermissions, type AdminRoleValue } from "@/lib/admin-permissions";
import { adminTombstoneEmail } from "@/lib/admin-email";

export interface DeletedAdminSummary {
  id: string;
  email: string;
  name: string;
  role: AdminRoleValue;
  permissionOverrides: string[];
}

export type DeleteAdminsResult =
  | { ok: true; deleted: DeletedAdminSummary[]; selfSkipped: number }
  | { ok: false; code: string; message: string; status: number };

/**
 * 安全删除管理员（软删除）。调用方需已完成 `admins:write` 权限与 CSRF/限流校验。
 *
 * - 自动跳过操作者自身（返回 selfSkipped）
 * - 非 owner 操作者：目标有效权限必须 ⊆ 操作者有效权限
 * - owner 目标：仅 owner 可删，且不得删除全部 owner（advisory lock 串行化）
 * - 目标不存在/已删除：返回 NOT_FOUND
 */
export async function deleteAdminsSafely(params: {
  actorId: string;
  actorRole: AdminRoleValue;
  actorOverrides: string[];
  targetIds: string[];
  reason?: string;
  onDeleted?: (tx: Prisma.TransactionClient, deleted: DeletedAdminSummary[]) => Promise<void>;
}): Promise<DeleteAdminsResult> {
  const ids = params.targetIds.filter((id) => id !== params.actorId);
  const selfSkipped = params.targetIds.length - ids.length;

  if (ids.length === 0) {
    return { ok: false, code: "SELF_DELETE", message: "不能删除自己的账号", status: 400 };
  }

  const actorPerms = new Set<string>(
    resolveAdminPermissions(params.actorRole, params.actorOverrides)
  );
  const isOwnerActor = params.actorRole === "owner";

  return prisma.$transaction(async (tx) => {
    // 串行化 owner 保护判定与删除，避免并发删光所有 owner
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nihplod_admin_owner_guard'))`;

    const targets = await tx.admin.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, email: true, name: true, role: true, permissions: true, status: true },
    });

    if (targets.length === 0) {
      return { ok: false, code: "NOT_FOUND", message: "管理员不存在", status: 404 };
    }

    const ownerTargets = targets.filter((t) => t.role === "owner");
    if (ownerTargets.length > 0 && !isOwnerActor) {
      return {
        ok: false,
        code: "FORBIDDEN",
        message: "仅超级管理员可删除 owner 账号",
        status: 403,
      };
    }

    if (!isOwnerActor) {
      // 委派边界：不能删除权限高于自身的账号（目标有效权限含操作者没有的权限即拒绝）
      for (const target of targets) {
        const targetPerms = resolveAdminPermissions(target.role, target.permissions ?? []);
        if (!targetPerms.every((p) => actorPerms.has(p))) {
          return {
            ok: false,
            code: "FORBIDDEN",
            message: "不能删除权限高于自身的管理员",
            status: 403,
          };
        }
      }
    }

    if (ownerTargets.length > 0) {
      // 只统计仍可登录的 ACTIVE owner：DISABLED owner 不能被算作“还有后备 owner”。
      // 删除在职 owner 前要求至少 2 名在职 owner，且删除后至少保留 1 名；
      // 删除已禁用 owner 不减少在职 owner，不受此阈值限制。
      const activeOwnerTargets = ownerTargets.filter((t) => t.status !== "DISABLED");
      if (activeOwnerTargets.length > 0) {
        const ownerCount = await tx.admin.count({
          where: { role: "owner", status: "ACTIVE", deletedAt: null },
        });
        const remainingActiveOwners = ownerCount - activeOwnerTargets.length;
        if (ownerCount < 2 || remainingActiveOwners < 1) {
          return {
            ok: false,
            code: "LAST_OWNER",
            message: "删除在职 owner 账号至少需要 2 名在职 owner，且操作后至少保留 1 名",
            status: 409,
          };
        }
      }
    }

    const now = new Date();
    const deletionReason = params.reason?.trim().slice(0, 500) || null;
    const deletedSummaries: DeletedAdminSummary[] = targets.map((t) => ({
      id: t.id,
      email: t.email,
      name: t.name,
      role: t.role as AdminRoleValue,
      permissionOverrides: t.permissions ?? [],
    }));

    for (const target of targets) {
      // 归档原邮箱后释放给后续管理员复用；审计仍按 adminId 归因
      await tx.adminEmailHistory.create({
        data: {
          adminId: target.id,
          email: target.email,
          changedBy: params.actorId,
          reason: "soft_delete",
        },
      });
      await tx.admin.update({
        where: { id: target.id },
        data: {
          email: adminTombstoneEmail(target.id),
          deletedAt: now,
          deletedBy: params.actorId,
          deletionReason,
          status: "DISABLED",
          // 软删除即清理凭证材料与权限覆盖，避免离职账号残留可用秘密或高权限配置
          password: "!",
          totpSecret: null,
          totpEnabled: false,
          totpEnabledAt: null,
          totpResetRequired: false,
          totpBackupCodes: null,
          mustChangePassword: false,
          permissions: [],
          // 旧 token 立即永久失效；新登录被 deletedAt/status 拦截
          tokenVersion: { increment: 1 },
        },
      });
      await Promise.all([
        tx.adminTotpRecovery.deleteMany({ where: { adminId: target.id } }),
        tx.adminTotpRebind.deleteMany({ where: { adminId: target.id } }),
        tx.adminStepUpGrant.deleteMany({ where: { adminId: target.id } }),
        tx.adminSsoCode.deleteMany({ where: { adminId: target.id } }),
      ]);
    }

    if (params.onDeleted) {
      await params.onDeleted(tx, deletedSummaries);
    }

    return {
      ok: true,
      deleted: deletedSummaries,
      selfSkipped,
    };
  });
}
