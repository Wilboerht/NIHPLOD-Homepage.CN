/**
 * 管理员管理 API
 * GET /api/admin/admins - 列表
 * POST /api/admin/admins - 创建
 * PUT /api/admin/admins - 更新
 */
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { withAuth, checkAdminRateLimit } from "@/lib/auth";
import {
  ADMIN_PERMISSIONS,
  ADMIN_ROLES,
  ROLE_TEMPLATES,
  canDelegateRoleAndOverrides,
  hasAdminPermission,
  resolveAdminPermissions,
  sanitizePermissionOverrides,
  type AdminRoleValue,
} from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { hashPassword, passwordSchema } from "@/lib/password";
import { beginAuditLog, finishAuditLog, finishAuditLogTx } from "@/lib/audit";
import { deleteAdminsSafely } from "@/lib/admin-safety";
import { revokeSubsiteAdminSessionsSafe } from "@/lib/subsites-admin-session";
import { adminEmailReuseCutoff, getAdminEmailReuseCooldownDays } from "@/lib/admin-email";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { isAdminApprovalEnforced } from "@/lib/admin-approval-guard";
import { normalizeAdminEmail } from "@/lib/admin-email";
import { clearAdminLoginLockout, getAdminLockoutStatuses } from "@/lib/admin-lockout";
import { cuidSchema } from "@/lib/validation";
import { parseAdminJsonBody } from "@/lib/request-body";
import { z } from "zod";
import { apiConsole } from "@/lib/logger";

const roleSchema = z.enum(ADMIN_ROLES);

/** PUT 事务内的守卫错误（映射为对应 HTTP 状态，而非 500） */
class AdminUpdateError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = "AdminUpdateError";
  }
}

const createSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((value) => normalizeAdminEmail(value)),
  name: z.string().trim().min(1).max(100),
  password: passwordSchema,
  role: roleSchema,
  // 个人权限覆盖（追加授权 / "!权限点" 撤销），服务端会过滤未知权限点
  permissions: z.array(z.string().max(60)).max(100).optional(),
});

const batchSchema = z.object({
  ids: z.array(cuidSchema).min(1).max(100),
  action: z.enum(["delete"]),
  reason: z.string().trim().max(500).optional(),
});

const updateSchema = z.object({
  id: cuidSchema,
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((value) => normalizeAdminEmail(value))
    .optional(),
  name: z.string().trim().min(1).max(100).optional(),
  role: roleSchema.optional(),
  status: z.enum(["ACTIVE", "DISABLED"]).optional(),
  password: passwordSchema.optional(),
  permissions: z.array(z.string().max(60)).max(100).optional(),
});

const querySchema = z.object({
  page: z.preprocess((val) => (val ? Number(val) : 1), z.number().min(1).max(1000)),
  pageSize: z.preprocess((val) => (val ? Number(val) : 20), z.number().min(1).max(100)),
  search: z.string().max(100).nullish(),
  status: z.enum(["ACTIVE", "DISABLED"]).optional(),
  role: roleSchema.optional(),
  totp: z.enum(["enabled", "disabled"]).optional(),
  /** customized=1：非 owner 且存在个人权限覆盖 */
  customized: z.enum(["1"]).optional(),
});

export const dynamic = "force-dynamic";

// GET - 列表
export const GET = withAuth(async (request, admin) => {
  try {
    if (!hasAdminPermission(admin, "admins:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：管理员查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const { searchParams } = new URL(request.url);
    const params = querySchema.parse({
      page: searchParams.get("page"),
      pageSize: searchParams.get("pageSize"),
      search: searchParams.get("search"),
      status: searchParams.get("status") || undefined,
      role: searchParams.get("role") || undefined,
      totp: searchParams.get("totp") || undefined,
      customized: searchParams.get("customized") || undefined,
    });

    const where: Record<string, unknown> = { deletedAt: null };
    if (params.search) {
      where.OR = [
        { email: { contains: params.search, mode: "insensitive" } },
        { name: { contains: params.search, mode: "insensitive" } },
      ];
    }
    if (params.status) where.status = params.status;
    if (params.totp) where.totpEnabled = params.totp === "enabled";

    // 角色与“自定义管理”组合：customized 是权限覆盖筛选，不是角色
    const and: Record<string, unknown>[] = [];
    if (params.role) and.push({ role: params.role });
    if (params.customized === "1") {
      and.push({ role: { not: "owner" } }, { permissions: { isEmpty: false } });
    }
    if (and.length > 0) where.AND = and;

    const [admins, total, activeOwnerCount] = await Promise.all([
      prisma.admin.findMany({
        where,
        skip: (params.page - 1) * params.pageSize,
        take: params.pageSize,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          permissions: true,
          status: true,
          totpEnabled: true,
          totpResetRequired: true,
          lastLoginAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      prisma.admin.count({ where }),
      prisma.admin.count({ where: { role: "owner", status: "ACTIVE", deletedAt: null } }),
    ]);

    const lockoutStatuses = await getAdminLockoutStatuses(admins.map((a) => a.email)).catch(
      (error) => {
        apiConsole.warn("[AdminAdmins] 登录锁定状态加载失败，降级为未锁定:", error);
        return new Map<string, { locked: boolean; remainingMinutes: number }>();
      }
    );

    return NextResponse.json({
      success: true,
      data: {
        admins: admins.map((a) => {
          const lockout = lockoutStatuses.get(normalizeAdminEmail(a.email));
          return {
            ...a,
            lastLoginAt: a.lastLoginAt?.toISOString() ?? null,
            createdAt: a.createdAt.toISOString(),
            updatedAt: a.updatedAt.toISOString(),
            loginLocked: lockout?.locked ?? false,
            loginLockoutRemainingMinutes: lockout?.remainingMinutes ?? 0,
          };
        }),
        // 两名 owner 的组织允许 owner 之间直接恢复凭证/TOTP（操作者仍需 step-up TOTP）；
        // 三名及以上 owner 时维持双人审批/目标 TOTP 保护。
        ownerRecoveryMode: activeOwnerCount < 3 ? "direct" : "approval",
        pagination: {
          page: params.page,
          pageSize: params.pageSize,
          total,
          totalPages: Math.ceil(total / params.pageSize),
        },
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: "参数错误", details: error.issues },
        },
        { status: 400 }
      );
    }
    apiConsole.error("[AdminAdmins] GET 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});

// POST - 创建 / 批量操作
export const POST = withAuth(async (request, admin) => {
  try {
    if (!hasAdminPermission(admin, "admins:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：管理员管理" } },
        { status: 403 }
      );
    }

    if (!validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    // 管理员账号/权限变更属于高风险操作：要求 step-up
    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const bodyResult = await parseAdminJsonBody<Record<string, unknown>>(request);
    if (!bodyResult.ok) return bodyResult.response;
    const body = bodyResult.data;

    // 批量操作
    if (body.ids && body.action) {
      const batch = batchSchema.parse(body);
      if (isAdminApprovalEnforced() && batch.action === "delete" && admin.role !== "owner") {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "APPROVAL_REQUIRED",
              message: "该操作需要 owner 审批，请前往审批中心提交申请",
              details: { policyKey: "admin.delete" },
            },
          },
          { status: 403 }
        );
      }
      if (batch.action === "delete") {
        const auditId = await beginAuditLog({
          action: "delete_admin",
          targetType: "admin",
          detail: { ids: batch.ids, count: batch.ids.length, reason: batch.reason ?? null },
          actorType: "ADMIN",
          actorEmail: admin.email,
          actorName: admin.name,
          actorRole: admin.role,
          authMethod: "session",
          adminId: admin.id,
          request,
        });
        if (!auditId) {
          return NextResponse.json(
            {
              success: false,
              error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝操作" },
            },
            { status: 503 }
          );
        }

        // 委派边界 + owner 保护 + 最后 owner 原子保护统一在 deleteAdminsSafely 内完成。
        // 成功审计在删除事务内完成，避免“已删除但审计仍 PENDING/缺失”。
        let result: Awaited<ReturnType<typeof deleteAdminsSafely>>;
        try {
          result = await deleteAdminsSafely({
            actorId: admin.id,
            actorRole: admin.role,
            actorOverrides: admin.permissionOverrides ?? [],
            targetIds: batch.ids,
            reason: batch.reason,
            onDeleted: async (tx, deleted) => {
              await finishAuditLogTx(
                tx,
                auditId,
                "SUCCESS",
                {
                  ids: deleted.map((t) => t.id),
                  count: deleted.length,
                  selfSkipped: batch.ids.filter((id) => id === admin.id).length,
                  reason: batch.reason ?? null,
                },
                deleted.length === 1 ? deleted[0]?.id : undefined
              );
            },
          });
        } catch (error) {
          await finishAuditLog(auditId, "FAILURE", { error: "EXCEPTION" });
          throw error;
        }
        if (!result.ok) {
          await finishAuditLog(auditId, "FAILURE", { code: result.code });
          return NextResponse.json(
            { success: false, error: { code: result.code, message: result.message } },
            { status: result.status }
          );
        }

        // 删除时 tokenVersion 已在 deleteAdminsSafely 事务内递增，
        // 旧 token 立即失效；不再写用户级黑名单（避免新登录被误拦）。

        const subsiteActor = {
          id: admin.id,
          email: admin.email,
          name: admin.name,
          role: admin.role,
          permissionOverrides: admin.permissionOverrides ?? [],
        };
        const subsiteRevocations = await Promise.all(
          result.deleted.map((deletedAdmin) =>
            revokeSubsiteAdminSessionsSafe(
              {
                id: deletedAdmin.id,
                email: deletedAdmin.email,
                name: deletedAdmin.name,
                role: deletedAdmin.role,
                permissionOverrides: deletedAdmin.permissionOverrides,
              },
              "AdminAdmins:batchDelete",
              { actor: subsiteActor, reason: "admin_delete" }
            )
          )
        );

        // 成功审计已在事务内落库；这里仅补充外部子站撤销结果（失败不影响已成功的审计）
        if (subsiteRevocations.length > 0) {
          await finishAuditLog(auditId, "SUCCESS", { subsiteRevocations });
        }

        return NextResponse.json({
          success: true,
          data: {
            message: `已删除 ${result.deleted.length} 名管理员${
              result.selfSkipped > 0 ? `，${result.selfSkipped} 名跳过（含自身）` : ""
            }`,
          },
        });
      }
    }

    // 创建单个管理员
    const data = createSchema.parse(body);

    const permissionOverrides = sanitizePermissionOverrides(data.permissions);

    // 仅 owner 可创建 owner 账号（防委派管理员提权）
    if (data.role === "owner" && admin.role !== "owner") {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "仅超级管理员可创建 owner 账号" } },
        { status: 403 }
      );
    }

    // 委派边界：不能授予超出自身权限范围的角色或追加授权（防二级提权）
    if (!canDelegateRoleAndOverrides(admin, data.role, permissionOverrides)) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "FORBIDDEN", message: "不能授予超出自身权限范围的角色或权限" },
        },
        { status: 403 }
      );
    }

    const existing = await prisma.admin.findFirst({
      where: { email: { equals: data.email, mode: "insensitive" }, deletedAt: null },
      select: { id: true },
    });
    if (existing) {
      return NextResponse.json(
        { success: false, error: { code: "DUPLICATE_EMAIL", message: "该邮箱已被使用" } },
        { status: 409 }
      );
    }

    // 邮箱复用冷却：离职/改邮箱归档后短期内不允许他人复用，降低误绑与审计混淆
    if (getAdminEmailReuseCooldownDays() > 0) {
      const recentUse = await prisma.adminEmailHistory.findFirst({
        where: {
          email: { equals: data.email, mode: "insensitive" },
          changedAt: { gte: adminEmailReuseCutoff() },
        },
        orderBy: { changedAt: "desc" },
        select: { changedAt: true },
      });
      if (recentUse) {
        const availableAt = new Date(
          recentUse.changedAt.getTime() + getAdminEmailReuseCooldownDays() * 24 * 60 * 60 * 1000
        );
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "EMAIL_REUSE_COOLDOWN",
              message: `该邮箱近期被其他管理员使用，${availableAt.toISOString().slice(0, 10)} 后可复用`,
            },
          },
          { status: 409 }
        );
      }
    }

    const auditId = await beginAuditLog({
      action: "create_admin",
      targetType: "admin",
      detail: {
        email: data.email,
        name: data.name,
        role: data.role,
        permissionOverrides,
      },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      adminId: admin.id,
      request,
    });
    if (!auditId) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝操作" },
        },
        { status: 503 }
      );
    }

    const hashedPassword = await hashPassword(data.password);
    let newAdmin: {
      id: string;
      email: string;
      name: string;
      role: AdminRoleValue;
      permissions: string[];
      createdAt: Date;
    };
    try {
      newAdmin = await prisma.$transaction(async (tx) => {
        const created = await tx.admin.create({
          data: {
            email: data.email,
            name: data.name,
            password: hashedPassword,
            role: data.role,
            permissions: permissionOverrides,
            mustChangePassword: true,
          },
          select: {
            id: true,
            email: true,
            name: true,
            role: true,
            permissions: true,
            createdAt: true,
          },
        });
        await finishAuditLogTx(
          tx,
          auditId,
          "SUCCESS",
          {
            email: created.email,
            name: created.name,
            role: created.role,
            permissionOverrides,
            mustChangePassword: true,
          },
          created.id
        );
        return created;
      });
    } catch (error) {
      await finishAuditLog(auditId, "FAILURE", { error: "CREATE_FAILED" });
      throw error;
    }

    return NextResponse.json({ success: true, data: newAdmin });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: "参数错误", details: error.issues },
        },
        { status: 400 }
      );
    }
    // 并发创建同邮箱：唯一约束冲突映射为 409，而非 500
    if ((error as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { success: false, error: { code: "DUPLICATE_EMAIL", message: "该邮箱已被使用" } },
        { status: 409 }
      );
    }
    apiConsole.error("[AdminAdmins] POST 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});

// PUT - 更新
export const PUT = withAuth(async (request, admin) => {
  try {
    if (!hasAdminPermission(admin, "admins:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：管理员管理" } },
        { status: 403 }
      );
    }

    if (!validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    // 管理员账号/权限变更属于高风险操作：要求 step-up
    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const bodyResult = await parseAdminJsonBody<Record<string, unknown>>(request);
    if (!bodyResult.ok) return bodyResult.response;
    const body = bodyResult.data;
    const data = updateSchema.parse(body);

    // 自锁保护：不允许通过本接口修改自己的角色/密码/权限（防最后 owner 自降级或误删权限导致锁死）
    if (
      data.id === admin.id &&
      (data.role !== undefined ||
        data.status !== undefined ||
        data.password !== undefined ||
        data.permissions !== undefined)
    ) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "SELF_ROLE_PASSWORD_FORBIDDEN",
            message:
              "不能在本页修改自己的角色/权限或密码，请前往「管理员安全中心」的账号密码区域修改密码",
          },
        },
        { status: 400 }
      );
    }

    // 凭证类变更收归 owner：非 owner 不得修改他人密码/邮箱（防委派管理员接管高权限账号）
    if (admin.role !== "owner" && (data.password !== undefined || data.email !== undefined)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "FORBIDDEN",
            message: "仅超级管理员可修改其他管理员的密码或邮箱",
          },
        },
        { status: 403 }
      );
    }

    // 目标管理员必须存在且未删除（避免 update 抛 P2025 变成 500）
    const targetAdmin = await prisma.admin.findUnique({
      where: { id: data.id, deletedAt: null },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        status: true,
        permissions: true,
        totpEnabled: true,
        totpSecret: true,
        totpResetRequired: true,
      },
    });
    if (!targetAdmin) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "管理员不存在" } },
        { status: 404 }
      );
    }

    // owner 账号保护：仅 owner 可修改 owner 账号，或将成员提升为 owner
    if ((targetAdmin.role === "owner" || data.role === "owner") && admin.role !== "owner") {
      return NextResponse.json(
        {
          success: false,
          error: { code: "FORBIDDEN", message: "仅超级管理员可修改 owner 账号或提升为 owner" },
        },
        { status: 403 }
      );
    }

    // owner 可协助其他 owner 重置密码/邮箱（用于忘记密码恢复），但目标必须具备 TOTP 保护：
    // 已启用可用 TOTP，或已进入“待重新绑定 TOTP”状态（该状态登录必须持有恢复码）。
    // 禁止修改既无 TOTP 也未进入恢复流程的 owner 凭证，防止直接接管无 2FA 账号。
    const changesOtherOwnerCredential =
      targetAdmin.role === "owner" &&
      targetAdmin.id !== admin.id &&
      (data.password !== undefined ||
        (data.email !== undefined && data.email !== normalizeAdminEmail(targetAdmin.email)));
    let ownerCredentialRecoveryMode: "target_totp" | "two_owner_direct" | undefined;
    if (changesOtherOwnerCredential) {
      // 目标已启用 TOTP（含密钥异常待恢复）或处于 TOTP 待重置状态时，登录仍需第二因子/恢复码；
      // 未启用 TOTP 的目标仅在不足 3 名在职 owner 时允许另一名 owner 直接重置凭证。
      const targetHasTotpProtection =
        targetAdmin.totpEnabled === true || targetAdmin.totpResetRequired === true;
      if (targetHasTotpProtection) {
        ownerCredentialRecoveryMode = "target_totp";
      } else {
        const activeOwnerCount = await prisma.admin.count({
          where: { role: "owner", status: "ACTIVE", deletedAt: null },
        });
        if (activeOwnerCount >= 3) {
          return NextResponse.json(
            {
              success: false,
              error: {
                code: "TARGET_TOTP_REQUIRED",
                message:
                  "目标主管理员未启用 TOTP 或待重新绑定 TOTP，不能由其他 owner 修改密码或邮箱；请先完成 TOTP 绑定/恢复流程",
              },
            },
            { status: 409 }
          );
        }
        ownerCredentialRecoveryMode = "two_owner_direct";
      }
    }

    // 非 owner 的启用/禁用必须走审批中心（禁用会立即吊销目标全部会话）
    if (
      isAdminApprovalEnforced() &&
      admin.role !== "owner" &&
      data.status !== undefined &&
      data.status !== targetAdmin.status
    ) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "APPROVAL_REQUIRED",
            message: "修改管理员状态需要 owner 审批，请前往审批中心提交申请",
            details: { policyKey: "admin.status" },
          },
        },
        { status: 403 }
      );
    }

    // 委派边界：非 owner 不能修改任何权限高于自己的管理员（包括仅改姓名/审批状态），
    // 防止通过改名冒充高权限账号或借状态审批绕过权限边界。
    if (admin.role !== "owner") {
      const actorScope = new Set<string>(
        resolveAdminPermissions(admin.role, admin.permissionOverrides)
      );
      const targetScope = resolveAdminPermissions(targetAdmin.role, targetAdmin.permissions);
      if (targetScope.some((permission) => !actorScope.has(permission))) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "FORBIDDEN", message: "不能操作超出自身权限范围的管理员账号" },
          },
          { status: 403 }
        );
      }
    }

    // owner 账号保护：降级/禁用 ACTIVE owner 前要求至少 2 名在职 owner，
    // 操作后至少保留 1 名在职 owner；已禁用 owner 的普通整理不受此限制。
    if (
      targetAdmin.role === "owner" &&
      targetAdmin.status !== "DISABLED" &&
      ((data.role !== undefined && data.role !== "owner") || data.status === "DISABLED")
    ) {
      const ownerCount = await prisma.admin.count({
        where: { role: "owner", status: "ACTIVE", deletedAt: null },
      });
      if (ownerCount < 2) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "LAST_OWNER",
              message: "修改在职 owner 账号至少需要 2 名在职 owner，且操作后至少保留 1 名",
            },
          },
          { status: 409 }
        );
      }
    }

    const permissionOverrides =
      data.permissions !== undefined ? sanitizePermissionOverrides(data.permissions) : undefined;

    // 委派边界（精确）：
    // 1) 角色变更：目标角色模板必须不超过操作者有效权限；
    // 2) 权限变更：按「有效权限变化」判定——凡是授权状态发生变化的权限点都必须
    //    在操作者有效权限内。移除 `!撤销` 条目等价于授予模板权限，撤销他人权限
    //    属于削权，两者都必须拦截（此前只扫新增正向条目，可被"移除撤销"绕过）。
    //    既有且未变化的超范围授权（可能由 owner 授予）允许保留，避免改名被误拦。
    // 3) 状态变更：停用高权限账号同样是权限操作，必须满足目标权限 ⊆ 操作者权限。
    const requestsStatusChange = data.status !== undefined && data.status !== targetAdmin.status;
    if (
      admin.role !== "owner" &&
      (data.role !== undefined || permissionOverrides !== undefined || requestsStatusChange)
    ) {
      const actorPerms = new Set<string>(
        resolveAdminPermissions(admin.role, admin.permissionOverrides)
      );
      if (requestsStatusChange) {
        const targetPerms = resolveAdminPermissions(targetAdmin.role, targetAdmin.permissions);
        if (!targetPerms.every((permission) => actorPerms.has(permission))) {
          return NextResponse.json(
            {
              success: false,
              error: { code: "FORBIDDEN", message: "不能操作超出自身权限范围的管理员账号" },
            },
            { status: 403 }
          );
        }
      }
      if (data.role !== undefined && data.role !== targetAdmin.role) {
        const template =
          data.role === "owner"
            ? ADMIN_PERMISSIONS
            : (ROLE_TEMPLATES[data.role as Exclude<AdminRoleValue, "owner">] ?? []);
        if (![...template].every((p) => actorPerms.has(p))) {
          return NextResponse.json(
            {
              success: false,
              error: { code: "FORBIDDEN", message: "不能授予超出自身权限范围的角色" },
            },
            { status: 403 }
          );
        }
      }

      const nextRole = data.role ?? targetAdmin.role;
      const beforePerms = new Set<string>(
        resolveAdminPermissions(targetAdmin.role, targetAdmin.permissions)
      );
      const afterPerms = new Set<string>(
        resolveAdminPermissions(nextRole, permissionOverrides ?? targetAdmin.permissions)
      );
      const hasOutOfScopeChange = [...new Set([...beforePerms, ...afterPerms])].some(
        (permission) =>
          beforePerms.has(permission) !== afterPerms.has(permission) && !actorPerms.has(permission)
      );
      if (hasOutOfScopeChange) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "FORBIDDEN", message: "不能授予或撤销超出自身权限范围的权限" },
          },
          { status: 403 }
        );
      }
    }

    // 检查邮箱唯一性（排除自身和已删除）
    if (data.email) {
      const existing = await prisma.admin.findFirst({
        where: {
          email: { equals: data.email, mode: "insensitive" },
          id: { not: data.id },
          deletedAt: null,
        },
        select: { id: true },
      });
      if (existing) {
        return NextResponse.json(
          { success: false, error: { code: "DUPLICATE_EMAIL", message: "该邮箱已被使用" } },
          { status: 409 }
        );
      }
      if (
        data.email !== normalizeAdminEmail(targetAdmin.email) &&
        getAdminEmailReuseCooldownDays() > 0
      ) {
        const recentUse = await prisma.adminEmailHistory.findFirst({
          where: {
            email: { equals: data.email, mode: "insensitive" },
            adminId: { not: data.id },
            changedAt: { gte: adminEmailReuseCutoff() },
          },
          orderBy: { changedAt: "desc" },
          select: { changedAt: true },
        });
        if (recentUse) {
          const availableAt = new Date(
            recentUse.changedAt.getTime() + getAdminEmailReuseCooldownDays() * 24 * 60 * 60 * 1000
          );
          return NextResponse.json(
            {
              success: false,
              error: {
                code: "EMAIL_REUSE_COOLDOWN",
                message: `该邮箱近期被其他管理员使用，${availableAt.toISOString().slice(0, 10)} 后可复用`,
              },
            },
            { status: 409 }
          );
        }
      }
    }

    const updateData: Record<string, unknown> = {};
    const emailChanged =
      data.email !== undefined && data.email !== normalizeAdminEmail(targetAdmin.email);
    const nameChanged = data.name !== undefined && data.name !== targetAdmin.name;
    const roleChanged = data.role !== undefined && data.role !== targetAdmin.role;
    const passwordChanged = Boolean(data.password);
    const statusChanged = data.status !== undefined && data.status !== targetAdmin.status;
    const samePermissions = (a: string[], b: string[] | null | undefined) => {
      const right = [...(b ?? [])].sort();
      if (a.length !== right.length) return false;
      const left = [...a].sort();
      return left.every((value, index) => value === right[index]);
    };
    const permissionsChanged =
      permissionOverrides !== undefined &&
      !samePermissions(permissionOverrides, targetAdmin.permissions);

    // 角色/权限变更收归 owner：审批流不覆盖这类高权限治理操作，
    // 避免委派管理员在自身权限范围内相互提权/削权而不留二次审批。
    if (admin.role !== "owner" && (roleChanged || permissionsChanged)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "FORBIDDEN",
            message: "仅超级管理员可修改管理员的角色或权限",
          },
        },
        { status: 403 }
      );
    }

    if (emailChanged) updateData.email = data.email;
    if (nameChanged) updateData.name = data.name;
    if (roleChanged) updateData.role = data.role;
    if (passwordChanged) {
      updateData.password = await hashPassword(data.password!);
      updateData.mustChangePassword = true;
    }
    if (permissionsChanged) updateData.permissions = permissionOverrides;
    if (statusChanged) updateData.status = data.status;

    // 只有真实变化才递增 tokenVersion：页面会原样提交 email/permissions，
    // 仅改姓名不应把目标（或 owner 自己）踢下线。
    const invalidatesSessions =
      roleChanged || passwordChanged || emailChanged || permissionsChanged || statusChanged;
    if (invalidatesSessions) {
      updateData.tokenVersion = { increment: 1 };
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json(
        { success: false, error: { code: "NO_CHANGES", message: "没有需要更新的字段" } },
        { status: 400 }
      );
    }

    const auditId = await beginAuditLog({
      action: "update_admin",
      targetType: "admin",
      targetId: data.id,
      detail: {
        updatedFields: Object.keys(updateData).filter((k) => k !== "password"),
        roleBefore: targetAdmin.role,
        roleAfter: data.role ?? targetAdmin.role,
        statusBefore: targetAdmin.status,
        statusAfter: data.status ?? targetAdmin.status,
        permissionsChanged,
        permissionOverrides: permissionOverrides ?? null,
        passwordChanged: Boolean(data.password),
        tokensRevoked: invalidatesSessions,
        ...(ownerCredentialRecoveryMode ? { ownerCredentialRecoveryMode } : {}),
      },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      adminId: admin.id,
      request,
    });
    if (!auditId) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝操作" },
        },
        { status: 503 }
      );
    }

    // owner 角色/状态变更在事务内加 advisory lock 二次校验，避免并发修改导致
    // 降为 0 名在职 owner（与 admin-safety.ts 的删除路径使用同一锁名）。
    // 业务更新、密码重置后的锁定清理与成功审计在同一事务内完成。
    const touchesOwnerGuard = data.role !== undefined || data.status !== undefined;
    let clearedLoginAttempts = 0;
    const updatedAdmin = await prisma
      .$transaction(async (tx) => {
        if (emailChanged) {
          // 归档旧邮箱：改邮箱后原地址可能被新管理员复用，历史查询依赖此表
          await tx.adminEmailHistory.create({
            data: {
              adminId: data.id,
              email: targetAdmin.email,
              changedBy: admin.id,
              reason: "email_changed",
            },
          });
        }
        if (touchesOwnerGuard) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nihplod_admin_owner_guard'))`;
          const current = await tx.admin.findUnique({
            where: { id: data.id, deletedAt: null },
            select: { role: true, status: true },
          });
          if (!current) {
            throw new AdminUpdateError("NOT_FOUND", "管理员不存在", 404);
          }
          const removesActiveOwner =
            current.role === "owner" &&
            current.status !== "DISABLED" &&
            ((data.role !== undefined && data.role !== "owner") || data.status === "DISABLED");
          if (removesActiveOwner) {
            const ownerCount = await tx.admin.count({
              where: { role: "owner", status: "ACTIVE", deletedAt: null },
            });
            if (ownerCount < 2) {
              throw new AdminUpdateError(
                "LAST_OWNER",
                "修改在职 owner 账号至少需要 2 名在职 owner，且操作后至少保留 1 名",
                409
              );
            }
          }
        }
        // 重置密码或重新启用账号后清空失败记录，避免新凭据/新状态仍被旧锁定拦截
        if (passwordChanged || (statusChanged && data.status === "ACTIVE")) {
          clearedLoginAttempts = await clearAdminLoginLockout(targetAdmin.email, tx);
        }
        const updated = await tx.admin.update({
          where: { id: data.id, deletedAt: null },
          data: updateData,
          select: {
            id: true,
            email: true,
            name: true,
            role: true,
            status: true,
            permissions: true,
            createdAt: true,
            updatedAt: true,
          },
        });
        await finishAuditLogTx(
          tx,
          auditId,
          "SUCCESS",
          {
            updatedFields: Object.keys(updateData).filter((k) => k !== "password"),
            roleBefore: targetAdmin.role,
            roleAfter: updated.role,
            permissionsChanged,
            permissionOverrides: permissionOverrides ?? null,
            passwordChanged: Boolean(data.password),
            mustChangePassword: Boolean(data.password),
            clearedLoginAttempts,
            tokensRevoked: invalidatesSessions,
            ...(ownerCredentialRecoveryMode ? { ownerCredentialRecoveryMode } : {}),
          },
          updated.id
        );
        return updated;
      })
      .catch(async (error) => {
        await finishAuditLog(auditId, "FAILURE", { error: "UPDATE_FAILED" });
        throw error;
      });

    // 角色/密码/邮箱/权限变化已在事务内递增 tokenVersion，旧会话立即失效。
    // 不再写用户级黑名单，避免目标管理员 24h 内无法重新登录。

    const subsiteRevocations = invalidatesSessions
      ? await revokeSubsiteAdminSessionsSafe(
          {
            id: updatedAdmin.id,
            email: updatedAdmin.email,
            name: updatedAdmin.name,
            role: updatedAdmin.role,
            permissionOverrides: updatedAdmin.permissions,
          },
          "AdminAdmins:update",
          {
            actor: {
              id: admin.id,
              email: admin.email,
              name: admin.name,
              role: admin.role,
              permissionOverrides: admin.permissionOverrides ?? [],
            },
            reason: "admin_update",
          }
        )
      : [];

    if (subsiteRevocations.length > 0) {
      await finishAuditLog(auditId, "SUCCESS", { subsiteRevocations });
    }

    return NextResponse.json({ success: true, data: updatedAdmin });
  } catch (error) {
    if (error instanceof AdminUpdateError) {
      return NextResponse.json(
        { success: false, error: { code: error.code, message: error.message } },
        { status: error.status }
      );
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: "参数错误", details: error.issues },
        },
        { status: 400 }
      );
    }
    if ((error as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { success: false, error: { code: "DUPLICATE_EMAIL", message: "该邮箱已被使用" } },
        { status: 409 }
      );
    }
    if ((error as { code?: string }).code === "P2025") {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "管理员不存在" } },
        { status: 404 }
      );
    }
    apiConsole.error("[AdminAdmins] PUT 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});
