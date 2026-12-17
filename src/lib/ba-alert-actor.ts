import { prisma } from "./prisma";
import { hasAdminPermission, type AdminPermission } from "./admin-permissions";
import type { BaCertificateAdmin } from "./ba-certificates";

/**
 * 解析主站用于调用 BA 内部接口的签名 actor。
 * 优先 BA_CERTIFICATE_ALERT_ACTOR_EMAIL，其次 BA_CERTIFICATE_ALERT_ACTOR_ID，
 * 未配置时回退最早的 ACTIVE owner；必须同时具备 BA 访问权限与所需能力。
 */
export async function loadBaAlertActor(
  requiredPermissions: readonly AdminPermission[]
): Promise<BaCertificateAdmin | null> {
  const configuredEmail = process.env.BA_CERTIFICATE_ALERT_ACTOR_EMAIL?.trim();
  const configuredId = process.env.BA_CERTIFICATE_ALERT_ACTOR_ID?.trim();
  const where = {
    status: "ACTIVE" as const,
    deletedAt: null,
    anonymizedAt: null,
    ...(configuredId
      ? { id: configuredId }
      : configuredEmail
        ? { email: { equals: configuredEmail, mode: "insensitive" as const } }
        : { role: "owner" as const }),
  };

  const admin = await prisma.admin.findFirst({
    where,
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true, name: true, role: true, permissions: true },
  });
  if (!admin) return null;

  const actor: BaCertificateAdmin = {
    id: admin.id,
    email: admin.email,
    name: admin.name,
    role: admin.role,
    permissionOverrides: admin.permissions,
  };
  const canAccessBa =
    hasAdminPermission(actor, "ba:access") || hasAdminPermission(actor, "ba:admin");
  if (!canAccessBa) return null;
  if (!requiredPermissions.every((permission) => hasAdminPermission(actor, permission))) {
    return null;
  }
  return actor;
}
