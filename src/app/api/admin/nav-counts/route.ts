import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { canReadBaComplaints, hasAdminPermission } from "@/lib/admin-permissions";
import { ADVISOR_CHANNEL, SUPPORT_STATUS } from "@/lib/advisor-support";
import { fetchBaPendingComplaintsCount } from "@/lib/ba-internal";
import { AFTER_SALES_QUEUE_STATUSES } from "@/lib/redemption-meta";
import { applySystemAlertDismissals, buildSystemAlerts } from "@/lib/system-alerts";
import { listSystemAlertDismissals } from "@/lib/system-alert-state";
import { APPROVAL_EXPIRING_SOON_MS } from "@/lib/admin-approval-policy";
import { apiConsole } from "@/lib/logger";
import { getEmailSyncAlertWhere } from "@/lib/email/sync-policy";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/nav-counts
 * 管理端侧边栏待处理数量：只返回当前管理员有权查看的模块。
 */
export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const canReadMessages = hasAdminPermission(admin, "messages:read");
    const canReadSupport = hasAdminPermission(admin, "support:conversations:read");
    const canReadUsers = hasAdminPermission(admin, "users:read");
    const canReadSpent = hasAdminPermission(admin, "spent:read");
    const canReadRedemptions = hasAdminPermission(admin, "redemptions:read");
    const canReadAfterSales = hasAdminPermission(admin, "redemptions:after-sales");
    const canReadApplications = hasAdminPermission(admin, "applications:read");
    const canReviewApprovals = hasAdminPermission(admin, "approvals:review");
    const canRequestApprovals = hasAdminPermission(admin, "approvals:request");
    const canReadComplaints = canReadBaComplaints(admin);
    // 注销失败告警与目标页一致：需要 users:read 才能进入页面，security:write 才能处理。
    const canReadDeletionFailures =
      canReadUsers && hasAdminPermission(admin, "users:security:write");
    const canReadWebhooks = hasAdminPermission(admin, "webhooks:read");
    const canReadCron = hasAdminPermission(admin, "cron:read");
    const canReadEmail = hasAdminPermission(admin, "email:read");
    const canReadNotifications = hasAdminPermission(admin, "notifications:read");
    const emailAccountRoleScope =
      admin.role === "owner" ? {} : { allowedRoles: { has: admin.role } };
    const now = new Date();
    const expiringBefore = new Date(now.getTime() + APPROVAL_EXPIRING_SOON_MS);

    const [
      messages,
      supportHandoffCount,
      supportActiveUnread,
      baComplaints,
      accountDeletions,
      spentAdjustments,
      pointRedemptions,
      redemptionAfterSales,
      applications,
      approvals,
      approvalsExpiringSoon,
      webhookFailures,
      cronFailures,
      emailUnread,
      emailSyncFailures,
      notificationDead,
      notificationStale,
      emailSendFailures,
    ] = await Promise.all([
      canReadMessages ? prisma.contactMessage.count({ where: { read: false } }) : 0,
      canReadSupport
        ? prisma.supportConversation.count({
            where: { channel: ADVISOR_CHANNEL, status: SUPPORT_STATUS.HUMAN_REQUESTED },
          })
        : 0,
      canReadSupport
        ? prisma.supportConversation.count({
            where: {
              channel: ADVISOR_CHANNEL,
              status: SUPPORT_STATUS.HUMAN_ACTIVE,
              adminUnreadCount: { gt: 0 },
            },
          })
        : 0,
      canReadComplaints ? fetchBaPendingComplaintsCount() : 0,
      canReadUsers ? prisma.accountDeletionRequest.count({ where: { status: "FAILED" } }) : 0,
      canReadSpent ? prisma.spentAdjustmentApplication.count({ where: { status: "PENDING" } }) : 0,
      canReadRedemptions ? prisma.pointRedemption.count({ where: { status: "PENDING" } }) : 0,
      canReadAfterSales
        ? prisma.pointRedemption.count({
            where: { status: { in: [...AFTER_SALES_QUEUE_STATUSES] } },
          })
        : 0,
      canReadApplications ? prisma.jobApplication.count({ where: { status: "pending" } }) : 0,
      canReviewApprovals || canRequestApprovals
        ? prisma.adminApprovalRequest.count({
            where: canReviewApprovals
              ? { status: "PENDING", expiresAt: { gt: now } }
              : {
                  requesterId: admin.id,
                  expiresAt: { gt: now },
                  OR: [{ status: "PENDING" }, { status: "APPROVED", executionMode: "REQUESTER" }],
                },
          })
        : 0,
      canReviewApprovals
        ? prisma.adminApprovalRequest.count({
            where: { status: "PENDING", expiresAt: { gt: now, lte: expiringBefore } },
          })
        : 0,
      canReadWebhooks
        ? Promise.all([
            prisma.webhookDeliveryFailure.count(),
            prisma.backchannelLogoutFailure.count(),
          ]).then(([webhook, backchannel]) => webhook + backchannel)
        : 0,
      canReadCron
        ? prisma.cronTaskRun.count({
            where: {
              startedAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
              OR: [{ status: { in: ["FAILED", "TIMEOUT"] } }, { status: null, success: false }],
            },
          })
        : 0,
      canReadEmail
        ? prisma.emailMessage.count({
            where: {
              isRead: false,
              isOutbound: false,
              folder: "INBOX",
              account: { isEnabled: true, ...emailAccountRoleScope },
            },
          })
        : 0,
      canReadEmail
        ? prisma.emailAccount.count({
            where: { AND: [getEmailSyncAlertWhere(now), emailAccountRoleScope] },
          })
        : 0,
      canReadNotifications ? prisma.notificationOutbox.count({ where: { status: "DEAD" } }) : 0,
      canReadNotifications
        ? prisma.notificationOutbox.count({
            where: {
              status: { in: ["PENDING", "SENDING"] },
              createdAt: { lt: new Date(now.getTime() - 30 * 60 * 1000) },
              nextAttemptAt: { lte: now },
            },
          })
        : 0,
      canReadEmail
        ? prisma.emailSendJob.count({
            where: {
              status: { in: ["FAILED", "PARTIAL", "SENT_UNPERSISTED"] },
              account: emailAccountRoleScope,
            },
          })
        : 0,
    ]);

    const systemAlerts = buildSystemAlerts({
      failedAccountDeletions: canReadDeletionFailures ? accountDeletions : undefined,
      notificationFailures: canReadNotifications ? notificationDead + notificationStale : undefined,
      webhookFailures,
      cronFailures24h: cronFailures,
      pendingApprovalsExpiringSoon: approvalsExpiringSoon,
      emailSendFailures,
      emailSyncFailures,
    });
    // 忽略只影响当前管理员自己的提醒；计数继续增长时重新出现。
    const dismissals =
      systemAlerts.length > 0
        ? await listSystemAlertDismissals(
            admin.id,
            systemAlerts.map((alert) => alert.key)
          )
        : [];
    const visibleSystemAlerts = applySystemAlertDismissals(systemAlerts, dismissals);
    const totalDismissed = systemAlerts.length - visibleSystemAlerts.length;
    const dismissedByGlobal =
      systemAlerts.length -
      applySystemAlertDismissals(
        systemAlerts,
        dismissals.filter((item) => item.scope === "global")
      ).length;
    // 个人恢复按钮只统计“仅因本人忽略而隐藏”的数量，避免与全员忽略重复计数。
    const dismissedBySelf = Math.max(0, totalDismissed - dismissedByGlobal);

    return NextResponse.json({
      success: true,
      data: {
        messages,
        supportConversations: supportHandoffCount + supportActiveUnread,
        supportHandoff: supportHandoffCount,
        supportActiveUnread,
        baComplaints,
        accountDeletions,
        spentAdjustments,
        pointRedemptions,
        redemptionAfterSales,
        applications,
        approvals,
        emailUnread,
        systemAlerts: visibleSystemAlerts,
        systemAlertsDismissed: systemAlerts.length - visibleSystemAlerts.length,
        systemAlertsDismissedSelf: dismissedBySelf,
        systemAlertsDismissedGlobal: dismissedByGlobal,
        generatedAt: now.toISOString(),
      },
    });
  } catch (error) {
    apiConsole.error("[AdminNavCounts] 查询失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "查询失败" } },
      { status: 500 }
    );
  }
}
