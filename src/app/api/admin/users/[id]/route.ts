/**
 * 管理端用户详情 API
 * GET /api/admin/users/:id - 聚合返回用户档案：
 *   基础信息（手机号脱敏）+ 积分与兑换 + 收货地址 + 消费补录记录 + 等级成长
 * POST /api/admin/users/:id/reveal-phone - 显示完整手机号（敏感操作，写审计）
 */
import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { sendProfileUpdateWebhook, normalizeGender } from "@/lib/profile-webhook";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { beginAuditLog, createAuditLog, createAuditLogStrict, finishAuditLog } from "@/lib/audit";
import { recordSsoEvent } from "@/lib/sso-audit";
import { getClientIP } from "@/lib/ratelimit";
import { apiConsole } from "@/lib/logger";
import { z } from "zod";
import type { UserStatus } from "@/generated/prisma/client";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { changeUserStatus } from "@/lib/user-status";
import { maskPhone, maskAddress, maskIdentifier } from "@/lib/mask-phone";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { isAdminApprovalEnforced } from "@/lib/admin-approval-guard";
import { parseAdminJsonBody } from "@/lib/request-body";
import { hashIdentifier } from "@/lib/auth-security";
import { executeAccountDeletion, DELETION_STATUS, DELETION_LEASE_MS } from "@/lib/account-deletion";
import { enqueueSecurityActionNotification } from "@/lib/security-notify";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";

type RouteContext = { params: Promise<{ id: string }> };

// 详情聚合各分区的记录上限（完整历史走独立查询，此处只做档案快照展示）
const RECENT_LIMIT = 20;

// 详情查看审计合并窗口：同一管理员查看同一用户 5 分钟内只记一条
const DETAIL_VIEW_AUDIT_WINDOW_MS = 5 * 60 * 1000;

// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "users:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：用户查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "user:read", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const canReadSensitive = hasAdminPermission(admin, "users:sensitive:read");
    const revealSensitiveRequested = new URL(request.url).searchParams.get("reveal") === "1";
    if (revealSensitiveRequested && !canReadSensitive) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：查看敏感信息" } },
        { status: 403 }
      );
    }
    let revealSensitive = false;
    if (revealSensitiveRequested) {
      const stepUpResponse = await requireAdminStepUp(request, admin);
      if (stepUpResponse) return stepUpResponse;
      revealSensitive = true;
    }

    const { id } = await context.params;

    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    // 先查用户本体：不存在直接 404，省去后续 6 个分区查询
    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        phone: true,
        phoneVerified: true,
        nickname: true,
        avatar: true,
        gender: true,
        status: true,
        membershipLevel: true,
        totalSpent: true,
        silverActivatedAt: true,
        goldActivatedAt: true,
        diamondActivatedAt: true,
        wechatOpenId: true,
        wechatUnionId: true,
        birthday: true,
        birthdayLocked: true,
        // 多平台外部身份（聚合框架单一数据源；旧列仅作双写过渡期前端兜底展示）
        externalIdentities: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            provider: true,
            subjectId: true,
            unionId: true,
            metadata: true,
            createdAt: true,
          },
        },
        accountDeletionRequest: {
          select: {
            id: true,
            status: true,
            requestedAt: true,
            scheduledAt: true,
            completedAt: true,
            cancelledAt: true,
            attempts: true,
            lastError: true,
          },
        },
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!user) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "用户不存在" } },
        { status: 404 }
      );
    }

    const [
      balance,
      redemptions,
      redemptionTotal,
      addresses,
      adjustments,
      adjustmentTotal,
      levelChanges,
      loginAttempts,
    ] = await Promise.all([
      prisma.pointBalance.findUnique({
        where: { userId: id },
        select: { available: true, updatedAt: true },
      }),
      prisma.pointRedemption.findMany({
        where: { userId: id },
        orderBy: { createdAt: "desc" },
        take: RECENT_LIMIT,
        select: {
          id: true,
          productName: true,
          priceYuan: true,
          points: true,
          status: true,
          carrier: true,
          waybillNo: true,
          recipient: true,
          phone: true,
          address: true,
          fulfilledAt: true,
          createdAt: true,
        },
      }),
      prisma.pointRedemption.count({ where: { userId: id } }),
      prisma.userAddress.findMany({
        where: { userId: id },
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
        take: RECENT_LIMIT,
        select: {
          id: true,
          recipient: true,
          phone: true,
          region: true,
          detail: true,
          isDefault: true,
          createdAt: true,
        },
      }),
      prisma.spentAdjustmentApplication.findMany({
        where: { userId: id },
        orderBy: { createdAt: "desc" },
        take: RECENT_LIMIT,
        select: {
          id: true,
          channel: true,
          orderNo: true,
          amountClaimed: true,
          status: true,
          source: true,
          reviewAmount: true,
          reviewNote: true,
          createdAt: true,
          createdByAdmin: { select: { name: true } },
        },
      }),
      prisma.spentAdjustmentApplication.count({ where: { userId: id } }),
      prisma.membershipLevelChange.findMany({
        where: { userId: id },
        orderBy: { createdAt: "desc" },
        take: RECENT_LIMIT,
        select: { id: true, fromLevel: true, toLevel: true, note: true, createdAt: true },
      }),
      prisma.loginAttempt.findMany({
        where: { userId: id },
        orderBy: { createdAt: "desc" },
        take: RECENT_LIMIT,
        select: {
          id: true,
          type: true,
          success: true,
          reason: true,
          ipAddress: true,
          userAgent: true,
          clientId: true,
          createdAt: true,
        },
      }),
    ]);

    if (revealSensitive) {
      // 完整 PII 返回前审计必须落库；每次显式揭示都留痕，失败时拒绝返回。
      try {
        await createAuditLogStrict({
          action: "user_detail_sensitive_view",
          targetType: "user",
          targetId: id,
          targetLabel: user.nickname || maskPhone(user.phone) || id,
          detail: {
            phone: maskPhone(user.phone),
            sensitive: true,
            revealedFields: [
              "phone",
              "wechatIdentities",
              "addresses",
              "redemptions",
              "orderNo",
              "reviewNote",
              "loginIp",
            ],
          },
          actorType: "ADMIN",
          actorEmail: admin.email,
          actorName: admin.name,
          actorRole: admin.role,
          authMethod: "step_up",
          sessionJti: admin.jti,
          adminId: admin.id,
          request,
        });
      } catch {
        return NextResponse.json(
          {
            success: false,
            error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝返回敏感信息" },
          },
          { status: 503 }
        );
      }
    } else {
      const recentView = await prisma.auditLog.findFirst({
        where: {
          action: "user_detail_view",
          targetType: "user",
          targetId: id,
          adminId: admin.id,
          createdAt: { gte: new Date(Date.now() - DETAIL_VIEW_AUDIT_WINDOW_MS) },
        },
        select: { id: true },
      });
      if (!recentView) {
        await createAuditLog({
          action: "user_detail_view",
          targetType: "user",
          targetId: id,
          targetLabel: user.nickname || maskPhone(user.phone) || id,
          detail: { phone: maskPhone(user.phone), sensitive: false },
          actorType: "ADMIN",
          actorEmail: admin.email,
          actorName: admin.name,
          actorRole: admin.role,
          authMethod: "session",
          sessionJti: admin.jti,
          adminId: admin.id,
          request,
        });
      }
    }

    // 外部身份来源小程序名称：metadata.mpClientId → OAuthClient.name
    // （存量绑定行无 mpClientId 字段，解析为空，前端仅能显示脱敏 OpenID）
    const mpClientIds = [
      ...new Set(
        user.externalIdentities
          .map((i) => {
            const meta = (i.metadata ?? null) as Record<string, unknown> | null;
            return typeof meta?.mpClientId === "string" ? meta.mpClientId : null;
          })
          .filter((v): v is string => v !== null)
      ),
    ];
    const clientNameMap = new Map<string, string>();
    if (mpClientIds.length > 0) {
      const clients = await prisma.oAuthClient.findMany({
        where: { clientId: { in: mpClientIds } },
        select: { clientId: true, name: true },
      });
      for (const client of clients ?? []) {
        clientNameMap.set(client.clientId, client.name);
      }
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          user: {
            id: user.id,
            phone: revealSensitive ? user.phone : maskPhone(user.phone),
            phoneVerified: user.phoneVerified,
            nickname: user.nickname,
            avatar: user.avatar,
            gender: user.gender,
            status: user.status,
            membershipLevel: user.membershipLevel,
            totalSpent: user.totalSpent,
            silverActivatedAt: user.silverActivatedAt?.toISOString() ?? null,
            goldActivatedAt: user.goldActivatedAt?.toISOString() ?? null,
            diamondActivatedAt: user.diamondActivatedAt?.toISOString() ?? null,
            wechatOpenId: revealSensitive ? user.wechatOpenId : maskIdentifier(user.wechatOpenId),
            wechatUnionId: revealSensitive
              ? user.wechatUnionId
              : maskIdentifier(user.wechatUnionId),
            birthday: user.birthday?.toISOString() ?? null,
            birthdayLocked: user.birthdayLocked,
            externalIdentities: user.externalIdentities.map((i) => {
              const meta = (i.metadata ?? null) as Record<string, unknown> | null;
              const mpClientId = typeof meta?.mpClientId === "string" ? meta.mpClientId : null;
              // metadata 可能包含 openid/昵称/头像等 PII：只返回白名单字段。
              return {
                id: i.id,
                provider: i.provider,
                subjectId: revealSensitive ? i.subjectId : maskIdentifier(i.subjectId),
                unionId: revealSensitive ? i.unionId : maskIdentifier(i.unionId),
                // 来源小程序标识与名称（存量行无 mpClientId，返回 null）
                mpClientId,
                clientName: mpClientId ? (clientNameMap.get(mpClientId) ?? null) : null,
                createdAt: i.createdAt.toISOString(),
              };
            }),
            accountDeletion: user.accountDeletionRequest
              ? {
                  id: user.accountDeletionRequest.id,
                  status: user.accountDeletionRequest.status,
                  requestedAt: user.accountDeletionRequest.requestedAt.toISOString(),
                  scheduledAt: user.accountDeletionRequest.scheduledAt.toISOString(),
                  completedAt: user.accountDeletionRequest.completedAt?.toISOString() ?? null,
                  cancelledAt: user.accountDeletionRequest.cancelledAt?.toISOString() ?? null,
                  attempts: user.accountDeletionRequest.attempts,
                  lastError: user.accountDeletionRequest.lastError,
                }
              : null,
            createdAt: user.createdAt.toISOString(),
            updatedAt: user.updatedAt.toISOString(),
          },
          points: {
            available: balance?.available ?? 0,
            redemptions: redemptions.map((r) => ({
              id: r.id,
              productName: r.productName,
              priceYuan: Number(r.priceYuan),
              points: r.points,
              status: r.status,
              carrier: r.carrier,
              waybillNo: r.waybillNo,
              recipient: revealSensitive ? r.recipient : maskIdentifier(r.recipient),
              phone: revealSensitive ? r.phone : r.phone ? maskPhone(r.phone) : r.phone,
              address: revealSensitive ? r.address : maskAddress(r.address),
              fulfilledAt: r.fulfilledAt?.toISOString() ?? null,
              createdAt: r.createdAt.toISOString(),
            })),
            redemptionTotal,
          },
          addresses: addresses.map((a) => ({
            id: a.id,
            recipient: revealSensitive ? a.recipient : maskIdentifier(a.recipient),
            phone: revealSensitive ? a.phone : maskPhone(a.phone),
            region: a.region,
            detail: revealSensitive ? a.detail : maskAddress(a.detail),
            isDefault: a.isDefault,
            createdAt: a.createdAt.toISOString(),
          })),
          spentAdjustments: {
            items: adjustments.map((a) => ({
              id: a.id,
              channel: a.channel,
              orderNo: revealSensitive ? a.orderNo : maskIdentifier(a.orderNo),
              amountClaimed: a.amountClaimed,
              status: a.status,
              source: a.source,
              createdByAdminName: a.createdByAdmin?.name ?? null,
              reviewAmount: a.reviewAmount,
              reviewNote: revealSensitive ? a.reviewNote : a.reviewNote ? "[已脱敏]" : null,
              createdAt: a.createdAt.toISOString(),
            })),
            total: adjustmentTotal,
          },
          levelChanges: levelChanges.map((c) => ({
            id: c.id,
            fromLevel: c.fromLevel,
            toLevel: c.toLevel,
            note: c.note,
            createdAt: c.createdAt.toISOString(),
          })),
          loginAttempts: loginAttempts.map((a) => ({
            id: a.id,
            type: a.type,
            success: a.success,
            reason: a.reason,
            // IP/UA 属敏感数据，仅显式 step-up 揭示时可见
            ipAddress: revealSensitive ? a.ipAddress : null,
            userAgent: revealSensitive ? a.userAgent : null,
            clientId: a.clientId,
            createdAt: a.createdAt.toISOString(),
          })),
        },
      },
      { headers: { "Cache-Control": "no-store, private", Pragma: "no-cache" } }
    );
  } catch (error) {
    apiConsole.error("[AdminUserDetail] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/users/:id/reveal-phone - 显示完整手机号（敏感操作）
 * 最小权限：默认脱敏，显式触发才明文返回，并写审计日志留痕。
 */
export async function POST(request: NextRequest, context: RouteContext) {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }

    if (
      !hasAdminPermission(admin, "users:read") ||
      !hasAdminPermission(admin, "users:sensitive:read")
    ) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：查看完整手机号" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "user:read", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const { id } = await context.params;
    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const user = await prisma.user.findUnique({
      where: { id },
      select: { phone: true, nickname: true },
    });
    if (!user) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "用户不存在" } },
        { status: 404 }
      );
    }

    try {
      await createAuditLogStrict({
        action: "user_detail_sensitive_view",
        targetType: "user",
        targetId: id,
        targetLabel: user.nickname || maskPhone(user.phone) || id,
        detail: { field: "phone", phone: maskPhone(user.phone), sensitive: true },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "step_up",
        sessionJti: admin.jti,
        adminId: admin.id,
        request,
      });
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝查看完整手机号" },
        },
        { status: 503 }
      );
    }

    return NextResponse.json(
      { success: true, data: { phone: user.phone } },
      { headers: { "Cache-Control": "no-store, private", Pragma: "no-cache" } }
    );
  } catch (error) {
    apiConsole.error("[AdminUserRevealPhone] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}

const updateUserSchema = z
  .object({
    status: z.enum(["ACTIVE", "SUSPENDED", "BANNED"] as const).optional(),
    reason: z.string().trim().max(200).optional(),
    // 生日：YYYY-MM-DD 或 null（清除）；客服代改不受生日锁定限制
    birthday: z
      .union([
        z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "生日格式应为 YYYY-MM-DD")
          .refine((s) => !Number.isNaN(new Date(s).getTime()), "无效的生日日期")
          .refine((s) => new Date(s).getTime() <= Date.now(), "生日不能晚于今天")
          .refine(
            (s) => new Date(s).getFullYear() >= new Date().getFullYear() - 100,
            "生日日期超出合理范围"
          ),
        z.null(),
      ])
      .optional(),
    // 仅解锁生日（保留已设置的生日值，允许用户自助修改）
    unlockBirthday: z.literal(true).optional(),
  })
  .refine(
    (d) => d.status !== undefined || d.birthday !== undefined || d.unlockBirthday !== undefined,
    { message: "未提供可更新的字段" }
  )
  .refine((d) => d.status === undefined || (d.reason?.length ?? 0) >= 2, {
    message: "状态变更需填写原因或工单号",
    path: ["reason"],
  });

// PATCH /api/admin/users/:id - 修改用户状态 / 生日（客服代改）
export async function PATCH(request: NextRequest, context: RouteContext) {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "users:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：用户状态/生日变更" } },
        { status: 403 }
      );
    }
    const canReadSensitive = hasAdminPermission(admin, "users:sensitive:read");

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const { id } = await context.params;
    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const body = bodyResult.data;
    const parsedUpdate = updateUserSchema.safeParse(body);
    if (!parsedUpdate.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "参数错误" } },
        { status: 400 }
      );
    }

    const { status, birthday, unlockBirthday } = parsedUpdate.data;

    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        phone: true,
        status: true,
        birthday: true,
        birthdayLocked: true,
      },
    });

    if (!user) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "用户不存在" } },
        { status: 404 }
      );
    }

    // 已注销用户是终态：禁止任何状态回写/生日修改/恢复
    if (user.status === "DELETED") {
      return NextResponse.json(
        {
          success: false,
          error: { code: "USER_DELETED", message: "该用户已注销，状态不可恢复或修改" },
        },
        { status: 409 }
      );
    }

    if (
      isAdminApprovalEnforced() &&
      admin.role !== "owner" &&
      status !== undefined &&
      status !== user.status
    ) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "APPROVAL_REQUIRED",
            message: "该操作需要 owner 审批，请前往审批中心提交申请",
            details: { policyKey: "user.status" },
          },
        },
        { status: 403 }
      );
    }

    let updatedUser: {
      id: string;
      phone: string;
      status: UserStatus;
      birthday: Date | null;
      birthdayLocked: boolean;
    } = {
      id: user.id,
      phone: user.phone,
      status: user.status,
      birthday: user.birthday,
      birthdayLocked: user.birthdayLocked,
    };

    // 1) 生日变更 / 解锁（客服代改，不受用户端生日锁定限制）
    const birthdayData: { birthday?: Date | null; birthdayLocked?: boolean } = {};
    const birthdayAudit: Record<string, unknown> = {};
    if (birthday !== undefined) {
      const next = birthday === null ? null : new Date(`${birthday}T00:00:00.000Z`);
      if ((user.birthday?.getTime() ?? null) !== (next?.getTime() ?? null)) {
        birthdayData.birthday = next;
        // 管理员设置生日后保持锁定；清除生日则同时解锁
        birthdayData.birthdayLocked = next !== null;
        birthdayAudit.birthdayBefore = user.birthday?.toISOString() ?? null;
        birthdayAudit.birthdayAfter = next?.toISOString() ?? null;
      }
    }
    if (unlockBirthday && user.birthdayLocked) {
      birthdayData.birthdayLocked = false;
      birthdayAudit.unlocked = true;
    }

    if (Object.keys(birthdayData).length > 0) {
      const auditId = await beginAuditLog({
        action: "user_birthday_update",
        targetType: "user",
        targetId: user.id,
        detail: { ...birthdayAudit, phone: maskPhone(user.phone) },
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

      // 条件更新防并发注销：已注销用户（DELETED 终态）不可被重新写入生日等 PII
      const updateResult = await prisma.user
        .updateMany({
          where: { id, status: { not: "DELETED" } },
          data: birthdayData,
        })
        .catch(async (error) => {
          await finishAuditLog(auditId, "FAILURE", birthdayAudit);
          throw error;
        });
      if (updateResult.count === 0) {
        await finishAuditLog(auditId, "FAILURE", { ...birthdayAudit, code: "USER_DELETED" });
        return NextResponse.json(
          {
            success: false,
            error: { code: "USER_DELETED", message: "该用户已注销，状态不可恢复或修改" },
          },
          { status: 409 }
        );
      }
      const saved = await prisma.user.findUnique({
        where: { id },
        select: {
          id: true,
          phone: true,
          status: true,
          birthday: true,
          birthdayLocked: true,
          nickname: true,
          avatar: true,
          gender: true,
        },
      });
      if (!saved) {
        await finishAuditLog(auditId, "FAILURE", { ...birthdayAudit, code: "USER_MISSING" });
        return NextResponse.json(
          { success: false, error: { code: "NOT_FOUND", message: "用户不存在" } },
          { status: 404 }
        );
      }
      updatedUser = saved;
      revalidateTag("user-profile", { expire: 0 });
      void sendProfileUpdateWebhook(saved.id, {
        nickname: saved.nickname,
        avatar: saved.avatar,
        birthday: saved.birthday?.toISOString() ?? null,
        gender: normalizeGender(saved.gender),
      }).catch((error) => apiConsole.warn("[AdminUserBirthday] 资料 webhook 失败:", error));

      await finishAuditLog(auditId, "SUCCESS", {
        ...birthdayAudit,
        phone: maskPhone(user.phone),
      });
    }

    // 2) 状态变更：状态、sessionsInvalidatedAt、refresh token/OAuth session 在同一事务内完成
    if (status !== undefined && status !== user.status) {
      const auditId = await beginAuditLog({
        action: "user_status_change",
        targetType: "user",
        targetId: user.id,
        detail: {
          previousStatus: user.status,
          newStatus: status,
          reason: parsedUpdate.data.reason,
          phone: maskPhone(user.phone),
        },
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

      const result = await changeUserStatus({
        userId: user.id,
        expectedStatus: user.status,
        newStatus: status,
      }).catch(async (error) => {
        await finishAuditLog(auditId, "FAILURE", {
          previousStatus: user.status,
          requestedStatus: status,
        });
        throw error;
      });

      if (!result.changed) {
        await finishAuditLog(auditId, "FAILURE", {
          reason: "STATUS_NOT_CHANGED",
          previousStatus: user.status,
          requestedStatus: status,
        });
        // 并发修改：重新读取最新状态返回，避免把旧快照当成成功结果
        const refreshed = await prisma.user.findUnique({
          where: { id },
          select: { id: true, phone: true, status: true, birthday: true, birthdayLocked: true },
        });
        if (!refreshed) {
          return NextResponse.json(
            { success: false, error: { code: "NOT_FOUND", message: "用户不存在" } },
            { status: 404 }
          );
        }
        return NextResponse.json({ success: true, data: { user: refreshed } });
      }

      const refreshed = await prisma.user.findUnique({
        where: { id },
        select: { id: true, phone: true, status: true, birthday: true, birthdayLocked: true },
      });
      if (!refreshed) {
        return NextResponse.json(
          { success: false, error: { code: "NOT_FOUND", message: "用户不存在" } },
          { status: 404 }
        );
      }
      updatedUser = refreshed;

      await finishAuditLog(auditId, "SUCCESS", {
        previousStatus: user.status,
        newStatus: status,
        phone: maskPhone(user.phone),
      });

      // SSO 审计：用户状态变更（合规敏感，同步等待写入）
      await recordSsoEvent({
        event: "status_change",
        userId: user.id,
        ip: getClientIP(request),
        success: true,
        detail: {
          action:
            status === "ACTIVE"
              ? "user_unbanned"
              : status === "SUSPENDED"
                ? "user_suspended"
                : "user_banned",
          previousStatus: user.status,
          newStatus: status,
          adminId: admin.id,
        },
      });
      await enqueueSecurityActionNotification({
        userId: user.id,
        phone: user.phone,
        action:
          status === "ACTIVE"
            ? "账号已恢复正常"
            : status === "SUSPENDED"
              ? "账号已被冻结"
              : "账号已被封禁",
        reference: `status:${user.id}:${status}:${Date.now()}`,
      }).catch((error) => apiConsole.warn("[AdminUserUpdate] 状态通知入队失败:", error));
    }

    return NextResponse.json({
      success: true,
      data: {
        user: {
          ...updatedUser,
          phone: canReadSensitive ? updatedUser.phone : maskPhone(updatedUser.phone),
        },
      },
    });
  } catch (error) {
    apiConsole.error("[AdminUserUpdate] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}

const deleteUserSchema = z.object({
  reason: z.string().trim().min(2, "请填写删除原因或工单号").max(200),
});

// DELETE /api/admin/users/:id - 删除用户（匿名化注销，GDPR 合规）
// 口径说明：与自助注销共用同一执行器（executeAccountDeletion）——创建到期时间为
// 现在的 AccountDeletionRequest 后同步执行，保证管理端与自助路径的匿名化字段、
// PII 清理、子站 purge、会话撤销口径完全一致；全程只 update 不 delete
// （积分/消费等 6 张财务表为 Restrict 外键，User 行必须保留）。
// 执行失败返回 502，申请保留 FAILED 状态，由管理端「账号注销」人工队列跟进。
export async function DELETE(request: NextRequest, context: RouteContext) {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "users:delete")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：用户删除" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    if (isAdminApprovalEnforced() && admin.role !== "owner") {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "APPROVAL_REQUIRED",
            message: "该操作需要 owner 审批，请前往审批中心提交申请",
            details: { policyKey: "user.delete" },
          },
        },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    // 匿名化删除不可逆，要求 step-up（TOTP/备用码换取短时授权）
    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok && bodyResult.response.status === 413) return bodyResult.response;
    const parsed = deleteUserSchema.safeParse(bodyResult.ok ? bodyResult.data : {});
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "请填写删除原因或工单号" } },
        { status: 400 }
      );
    }

    const user = await prisma.user.findUnique({
      where: { id },
      select: { id: true, phone: true, status: true },
    });

    if (!user) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "用户不存在" } },
        { status: 404 }
      );
    }

    if (user.status === "DELETED") {
      return NextResponse.json(
        { success: false, error: { code: "ALREADY_DELETED", message: "该用户已注销" } },
        { status: 409 }
      );
    }

    // 执行中（RUNNING）的申请禁止重复触发，防与正在进行的匿名化竞态
    const existingRequest = await prisma.accountDeletionRequest.findUnique({
      where: { userId: id },
      select: { status: true, lockedAt: true },
    });
    const now = new Date();
    const freshRunning =
      existingRequest?.status === DELETION_STATUS.RUNNING &&
      (!existingRequest.lockedAt ||
        existingRequest.lockedAt.getTime() > now.getTime() - DELETION_LEASE_MS);
    if (freshRunning) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "DELETION_IN_PROGRESS", message: "该用户注销正在执行中，请稍后查询结果" },
        },
        { status: 409 }
      );
    }

    const auditId = await beginAuditLog({
      action: "user_deleted",
      targetType: "user",
      targetId: user.id,
      detail: { previousStatus: user.status, reason: parsed.data.reason },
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

    // 建立/重置注销申请（到期时间为现在），随后同步执行——
    // 管理员能立即看到成败（与人工重试同口径），无需等待下一轮 cron
    const deletionRequest = await prisma
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "AccountDeletionRequest" WHERE "userId" = ${id} FOR UPDATE`;
        const current = await tx.accountDeletionRequest.findUnique({
          where: { userId: id },
          select: { status: true, lockedAt: true },
        });
        const running =
          current?.status === DELETION_STATUS.RUNNING &&
          (!current.lockedAt || current.lockedAt.getTime() > now.getTime() - DELETION_LEASE_MS);
        if (running) return null;

        return tx.accountDeletionRequest.upsert({
          where: { userId: id },
          create: {
            userId: id,
            reason: parsed.data.reason,
            phoneHash: hashIdentifier(user.phone),
            scheduledAt: now,
          },
          update: {
            status: DELETION_STATUS.PENDING,
            reason: parsed.data.reason,
            phoneHash: hashIdentifier(user.phone),
            requestedAt: now,
            scheduledAt: now,
            cancelledAt: null,
            completedAt: null,
            attempts: 0,
            lastError: null,
            lockedAt: null,
            leaseToken: null,
          },
        });
      })
      .catch(async (error) => {
        await finishAuditLog(auditId, "FAILURE", { error: "REQUEST_CREATE_FAILED" });
        throw error;
      });

    if (!deletionRequest) {
      await finishAuditLog(auditId, "FAILURE", { error: "DELETION_IN_PROGRESS" });
      return NextResponse.json(
        {
          success: false,
          error: { code: "DELETION_IN_PROGRESS", message: "该用户注销正在执行中，请稍后查询结果" },
        },
        { status: 409 }
      );
    }

    let result: Awaited<ReturnType<typeof executeAccountDeletion>>;
    try {
      result = await executeAccountDeletion(deletionRequest.id, {
        notifyUser: false,
        auditActor: admin,
        source: "admin",
      });
    } catch (error) {
      await finishAuditLog(auditId, "FAILURE", {
        requestId: deletionRequest.id,
        error: "EXCEPTION",
      });
      throw error;
    }

    if (result !== "completed") {
      await finishAuditLog(auditId, "FAILURE", {
        requestId: deletionRequest.id,
        result,
      });
      // 执行失败（子站不可达/DB 异常等）：申请已置 FAILED 并记录 lastError，
      // 引导管理员到人工队列跟进，不静默吞错
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "DELETION_EXECUTION_FAILED",
            message:
              "注销执行失败，申请已转入人工处理（管理端 → 账号注销队列可查看失败原因并重试）",
          },
        },
        { status: 502 }
      );
    }

    await finishAuditLog(auditId, "SUCCESS", {
      requestId: deletionRequest.id,
      previousStatus: user.status,
    });
    invalidateAdminStats();

    // SSO 审计：用户删除（合规敏感，同步等待写入）
    await recordSsoEvent({
      event: "status_change",
      userId: user.id,
      ip: getClientIP(request),
      success: true,
      detail: {
        action: "user_deleted",
        previousStatus: user.status,
        newStatus: "DELETED",
        adminId: admin.id,
      },
    });

    return NextResponse.json({ success: true, data: { message: "用户数据已删除" } });
  } catch (error) {
    apiConsole.error("[AdminUserDelete] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
