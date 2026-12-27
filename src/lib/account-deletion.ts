/**
 * 账号注销执行任务（设计稿 docs/account-deletion-plan.md 第 7 节）
 *
 * 由 cron 任务「Execute Account Deletions」驱动（管理端删除/人工重试亦同步调用本执行器，
 * 两条路径共享同一匿名化口径），单条申请执行流程：
 *   1. 抢占：条件更新 PENDING/RUNNING/可重试 FAILED → RUNNING（并发只有一个抢到）
 *   2. 撤销全部会话：复用 cascadeUserStatusChange（refresh token 全撤 + access token
 *      黑名单 + OAuthSession 全撤 + backchannel logout + 状态 webhook 推送 "deleted"）
 *   3. 子站数据删除：遍历 SUBSITE_PURGE_TARGETS 逐站 purge（HMAC 签名，强制绑定 query）；
 *      未配置密钥的目标 warn 级跳过；已配置目标失败则置 FAILED 终止，主站匿名化事务
 *      未执行，等下次 cron 重试
 *   4. 当前及已登记头像对象清理（fail-soft：失败对象进入删除队列并记入审计详情）
 *   5. 事务：删 ExternalIdentity + 清微信旧列 + 匿名化 User（不物理删除——
 *      6 张财务表已改 Restrict，User 行必须保留）+ 清理 PII 衍生数据
 *      （含 UserConsent 撤销、sessionsInvalidatedAt 即时失效本地校验的 JWT、
 *      兑换单快照脱敏、SpentImportRow 行内手机号匿名化）
 *   6. 收尾：申请置 COMPLETED、回执短信（fail-soft，可经 options.notifyUser 关闭）、审计
 *      （不落明文手机号）
 *
 * 失败处理：任何步骤异常 → FAILED + lastError（attempts 在抢占时已递增）；
 * 达到 MAX_DELETION_ATTEMPTS 仍失败则 error 级告警转人工，不再自动重试。
 */
import { randomUUID } from "crypto";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { purgeUserFromSubsites } from "@/lib/advisor-internal";
import { quiesceUserSessions } from "@/lib/user-status";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { enqueueNotification, purgeNotificationOutboxForUser } from "@/lib/notification-outbox";
import { hashIdentifier } from "@/lib/auth-security";
import { consentRetentionUntil } from "@/lib/privacy-consent";
import { purgeAvatarAssets } from "@/lib/avatar-assets";
import { deleteSpentProofFile } from "@/lib/spent-adjustment-files";
import { enqueueSupportChatAttachmentsForUser } from "@/lib/support-chat-cleanup";
import { apiConsole } from "@/lib/logger";
import { DELETION_STATUS } from "@/lib/account-deletion-requests";
import { lockPointBalance, voidPointsForDeletedUser } from "@/lib/points-ledger";
import { notifyAccountDeletionFailure } from "@/lib/admin-alert";
import { runAfterResponse } from "@/lib/alert-notify";
import {
  dispatchStatusChangeWebhook,
  getStatusChangeWebhookTargets,
  toWebhookStatus,
} from "@/lib/webhook";

// 注销申请状态机常量与申请核心共用（src/lib/account-deletion-requests.ts），
// 此处 re-export 保持既有引用（管理端路由/测试）不变
export { DELETION_STATUS };

/** 自动重试上限：达到后保留 FAILED 转人工介入 */
export const MAX_DELETION_ATTEMPTS = 5;

/** 单次 cron 扫描的处理上限（防积压时单次运行过长） */
const DELETION_BATCH_SIZE = 50;

/** 执行租约：超过该时长仍为 RUNNING 视为 worker 崩溃，可被重新抢占 */
export const DELETION_LEASE_MS = 10 * 60 * 1000;

/**
 * 匿名化后的占位手机号：deleted_<HMAC(phone:userId) 前 16 位>（共 24 字符，
 * 在 phone 列长度内；不可逆，登录/发码侧按格式自然拒绝）。
 * 哈希输入拼接 userId：手机号可被回收复用，新用户再次注销时若仅按手机号哈希，
 * 占位值会与历史已注销用户冲突（phone 唯一约束 → P2002 → 永久 FAILED）。
 */
function anonymizedPhone(originalPhone: string, userId: string): string {
  return `deleted_${hashIdentifier(`${originalPhone}:${userId}`).slice(0, 16)}`;
}

export type DeletionExecuteResult = "completed" | "skipped" | "failed";

export interface ExecuteAccountDeletionOptions {
  /**
   * 注销完成后是否向原手机号发送回执短信（默认 true）。
   * 管理端删除路径传 false：由管理员在场/另行告知，不再触达原号码。
   */
  notifyUser?: boolean;
  /** 注销来源；用于子站状态 webhook，默认 self_service。 */
  source?: "self_service" | "admin" | "approval";
  /** 管理端/审批执行时传入当前管理员，cron 不传则记为 SYSTEM。 */
  auditActor?: {
    id: string;
    email?: string | null;
    name?: string | null;
    role: string;
  };
}

/**
 * 执行单条注销申请
 * @returns completed=已执行；skipped=未抢到（已撤回/已完成/被并发抢走）；failed=执行失败待重试/人工
 */
export async function executeAccountDeletion(
  requestId: string,
  options: ExecuteAccountDeletionOptions = {}
): Promise<DeletionExecuteResult> {
  const now = new Date();

  // 1. 抢占：PENDING 到期 / RUNNING 崩溃残留 / FAILED 未达重试上限 → RUNNING
  // updateMany 原子条件更新，并发执行只有一个能抢到；attempts 在抢占时递增（含重试次数语义）
  const leaseToken = randomUUID();
  const staleBefore = new Date(now.getTime() - DELETION_LEASE_MS);

  const claimed = await prisma.accountDeletionRequest.updateMany({
    where: {
      id: requestId,
      scheduledAt: { lte: now },
      OR: [
        { status: DELETION_STATUS.PENDING },
        { status: DELETION_STATUS.FAILED, attempts: { lt: MAX_DELETION_ATTEMPTS } },
        // 只回收过期的 RUNNING；新鲜租约说明另一个 worker 正在执行
        { status: DELETION_STATUS.RUNNING, lockedAt: { lt: staleBefore } },
        { status: DELETION_STATUS.RUNNING, lockedAt: null },
      ],
    },
    data: {
      status: DELETION_STATUS.RUNNING,
      attempts: { increment: 1 },
      lastError: null,
      lockedAt: now,
      leaseToken,
    },
  });
  if (claimed.count === 0) {
    return "skipped";
  }

  let auditId: string | null = null;

  try {
    const request = await prisma.accountDeletionRequest.findUnique({
      where: { id: requestId },
      select: { userId: true, phoneHash: true, subsitesPurgedAt: true },
    });
    if (!request) {
      throw new Error("request_not_found");
    }
    const userId = request.userId;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, phone: true, avatar: true, status: true },
    });

    // 用户物理不存在：无可执行对象，直接收尾（幂等重入安全）。
    // 已是 DELETED 但 subsitesPurgedAt 为空时不能直接完成：说明上次执行已
    // tombstone 用户，但主站匿名化/子站清理未完成，需要继续重试。
    if (!user || (user.status === "DELETED" && request.subsitesPurgedAt)) {
      const finalized = await prisma.accountDeletionRequest.updateMany({
        where: { id: requestId, status: DELETION_STATUS.RUNNING, leaseToken },
        data: {
          status: DELETION_STATUS.COMPLETED,
          completedAt: new Date(),
          lockedAt: null,
          leaseToken: null,
        },
      });
      if (finalized.count === 0) return "skipped";
      apiConsole.warn("[AccountDeletion] 用户不存在或已完成子站清理，申请直接置完成", {
        requestId,
        userId,
      });
      return "completed";
    }

    const alreadyTombstoned = user.status === "DELETED";
    const originalPhone = user.phone;
    // 已 tombstone 的重试仍按原状态发送 deleted webhook 会得到 deleted→deleted；
    // 这里对外统一为 active→deleted（真正状态以本次删除申请为准）。
    const originalStatus = alreadyTombstoned ? "ACTIVE" : user.status;
    // 判断手机号是否仍为真实手机号：首次失败重试时 status 已 DELETED 但最终匿名化事务尚未执行，
    // phone 仍是真实号。若此时沿用占位逻辑会把真实手机号写回 User/SpentImportRow 并跳过子站历史账号清理。
    const hasRealPhone = /^1[3-9]\d{9}$/.test(originalPhone);
    const alreadyAnonymized = originalPhone.startsWith("deleted_");
    // 匿名化与“是否可向子站传真实手机号”解耦：占位号/历史非大陆号在最终事务中也必须替换为
    // deleted_<hash>，否则 wx_... 等原值会残留在 User/SpentImportRow。
    const placeholderPhone = alreadyAnonymized
      ? originalPhone
      : anonymizedPhone(originalPhone, userId);

    const actor = options.auditActor;
    auditId = await beginAuditLog({
      action: "account_deletion_execute",
      targetType: "user",
      targetId: userId,
      userId,
      detail: { requestId, status: "RUNNING" },
      actorType: actor ? "ADMIN" : "SYSTEM",
      actorEmail: actor?.email ?? undefined,
      actorName: actor?.name ?? undefined,
      actorRole: actor?.role,
      authMethod: actor ? "session" : "system",
      adminId: actor?.id,
    });
    if (!auditId) {
      throw new Error("account_deletion_audit_unavailable");
    }

    // 2. 先撤销会话并 tombstone 主站账号，再清子站。
    //    这样即使后续子站 purge / 匿名化事务失败，用户也不会在主站仍可登录、
    //    而测肤数据已被删除；重试时仍可按原手机号定位历史账号。
    if (!alreadyTombstoned) {
      await quiesceUserSessions(userId);
      await prisma.user.update({
        where: { id: userId },
        data: {
          status: "DELETED",
          sessionsInvalidatedAt: new Date(),
        },
      });
    }

    // 3. 子站数据删除：失败则终止，主站保持 DELETED tombstone，等下次 cron 重试。
    // 失败详情含目标名（subsite_purge_failed:<target>:<code>），供人工队列定位故障子站。
    // 手机号可能已回收给新用户：只有未被占用时才把手机号用于历史账号映射，
    // 避免误删新主人的 Skin 数据。
    const phoneReusedBeforePurge = await prisma.user.findFirst({
      where: {
        phone: originalPhone,
        id: { not: userId },
        status: { not: "DELETED" },
      },
      select: { id: true },
    });
    const purge = await purgeUserFromSubsites(userId, {
      phone: !hasRealPhone || phoneReusedBeforePurge ? undefined : originalPhone,
    });
    if (!purge.ok) {
      throw new Error(`subsite_purge_failed:${purge.target}:${purge.code}:${purge.message}`);
    }

    // 4. 当前头像 + 所有已登记头像及派生对象清理；失败对象进入删除队列继续重试
    const avatarPurge = await purgeAvatarAssets(userId);
    const avatarPurgeFailed = avatarPurge.failed > 0;

    const [proofApplications, proofRedemptions] = await Promise.all([
      prisma.spentAdjustmentApplication.findMany({
        where: { userId, images: { isEmpty: false } },
        select: { images: true },
      }),
      prisma.pointRedemption.findMany({
        where: { userId, afterSalesImages: { isEmpty: false } },
        select: { afterSalesImages: true },
      }),
    ]);
    const proofImages = [
      ...new Set([
        ...proofApplications.flatMap((item) => item.images),
        ...proofRedemptions.flatMap((item) => item.afterSalesImages),
      ]),
    ];
    let proofPurgeFailed = false;
    for (const image of proofImages) {
      try {
        const deleted = await deleteSpentProofFile(image, userId);
        if (!deleted) {
          apiConsole.warn("[AccountDeletion] 凭证文件未删除（可能已不存在或需迁移）:", image);
        }
      } catch (error) {
        // 单个凭证删除失败不阻断注销；账户匿名化与 DB 引用清理继续执行
        proofPurgeFailed = true;
        apiConsole.warn("[AccountDeletion] 凭证文件删除失败（不阻断注销）:", error);
      }
    }

    // 5. 事务：解绑第三方身份 + 匿名化 User + 清理 PII 衍生数据
    // 注意：User 行只 update 不 delete（财务表 Restrict 外键 + 法定留存）
    let closedPendingSpentAdjustments = 0;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      // 统一锁顺序：User -> PointBalance -> PointRedemption。
      // 后续取消兑换单/关闭售后会改 PointRedemption，提前锁余额可避免与
      // 履约/取消/账户合并形成反向锁序死锁。
      await lockPointBalance(tx, userId);
      // 第三方身份全量解绑（防止注销后被第三方回调重新定位/激活）
      await tx.externalIdentity.deleteMany({ where: { userId } });
      // PII 衍生数据：密码历史、短信验证码、登录尝试（userId 维度）、收货地址簿、
      // 资料变更 webhook 失败队列（payload 含 PII 快照）、会话设备记录（IP/UA）
      await tx.passwordHistory.deleteMany({ where: { userId } });
      // 注：SmsCode.phone 为明文列，申请时旧号码的明文行无法通过哈希匹配删除，
      // 覆盖不到的场景依赖既有 7 天过期清理（cleanupExpiredSmsCodes）兜底
      await tx.loginAttempt.deleteMany({ where: { userId } });
      // 兼容历史无 userId 的记录 + 冷静期内换绑场景：
      // 按申请时号码哈希（phoneHash，可能为空：存量申请）与执行时当前号码哈希各清一轮
      const phoneHashes = [
        ...new Set(
          [request.phoneHash, hashIdentifier(originalPhone)].filter(
            (h): h is string => typeof h === "string" && h.length > 0
          )
        ),
      ];
      // 旧手机号可能已被回收给新用户：仅当该号码当前不归属其他有效用户时才删除历史记录
      const phoneReused = await tx.user.findFirst({
        where: { phone: originalPhone, id: { not: userId } },
        select: { id: true },
      });
      if (!phoneReused) {
        await tx.loginAttempt.deleteMany({ where: { identifier: { in: phoneHashes } } });
        // 号码未被新用户占用时才清理明文验证码，避免误删号码新主人的验证码。
        await tx.smsCode.deleteMany({ where: { phone: originalPhone } });
      }
      await tx.userAddress.deleteMany({ where: { userId } });
      await tx.webhookDeliveryFailure.deleteMany({ where: { userId } });
      await tx.refreshToken.deleteMany({ where: { userId } });
      await tx.spentAdjustmentApplication.updateMany({
        where: { userId },
        data: { images: [], note: null, dealerName: null },
      });
      // 待审核补录申请自动关闭：用户已注销，无法再审核入账，
      // 避免申请永久占用审核队列（已通过记录保留用于财务审计）。
      const closedPending = await tx.spentAdjustmentApplication.updateMany({
        where: { userId, status: "PENDING" },
        data: {
          status: "REJECTED",
          reviewNote: "用户账号已注销，申请自动关闭",
          reviewedAt: new Date(),
        },
      });
      closedPendingSpentAdjustments = closedPending.count;
      // 当前及历史审核/撤销自由文本均可能含 PII，注销后统一清空。
      await tx.spentAdjustmentApplication.updateMany({
        where: { userId },
        data: { reviewNote: null, lastReviewNote: null, undoReason: null },
      });
      // SSO 授权同意全量撤销（与管理端删除路径同口径）
      await tx.userConsent.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      // 同意事件台账不删：注销后保留最小化证据，到期由清理任务删除
      await tx.consentEvent.updateMany({
        where: { userId },
        data: {
          retentionUntil: consentRetentionUntil(now),
          userId: null,
          userAgent: null,
        },
      });
      // 当前状态表随账号注销删除；历史证据已转入 ConsentEvent
      await tx.userConsentState.deleteMany({ where: { userId } });
      await tx.privacyConsent.deleteMany({ where: { userId } });
      // 顾问会话图片：在最终事务内删 DB 行并生成 media deletion task，文件异步删除。
      await enqueueSupportChatAttachmentsForUser(tx, userId);
      // 顾问会话（SupportMessage 级联）与画像属于用户个人数据，注销时物理删除
      await tx.supportConversation.deleteMany({ where: { userId } });
      await tx.advisorProfile.deleteMany({ where: { userId } });
      await tx.advisorAiConsent.deleteMany({ where: { userId } });

      // 积分兑换单：待履约的一律取消（用户已注销，不再寄送）。
      // 逐行 CAS 抢占后再归还库存：避免与管理员取消并发时 updateMany 命中 0 行、
      // 但循环仍按旧快照归还库存，造成同一单库存归还两次。
      const pendingRedemptions = await tx.pointRedemption.findMany({
        where: { userId, status: "PENDING" },
        select: { id: true, productId: true, stockDeducted: true },
      });
      for (const redemption of pendingRedemptions) {
        const claimed = await tx.pointRedemption.updateMany({
          where: { id: redemption.id, userId, status: "PENDING" },
          data: {
            status: "CANCELLED",
            cancelledAt: new Date(),
            cancelNote: "账号注销，兑换权益作废",
          },
        });
        if (claimed.count === 0) continue;
        if (!redemption.productId || !redemption.stockDeducted) continue;
        await tx.product.updateMany({
          where: { id: redemption.productId, redeemStock: { not: null } },
          data: { redeemStock: { increment: 1 } },
        });
      }
      // 已注销用户不再继续售后流程；保留状态供审计对账
      const openAfterSales = await tx.pointRedemption.findMany({
        where: {
          userId,
          status: {
            in: ["AFTER_SALES_REQUESTED", "AFTER_SALES_APPROVED", "RETURNING", "RETURNED"],
          },
        },
        select: {
          id: true,
          productId: true,
          stockDeducted: true,
          restockApproved: true,
          stockRestored: true,
        },
      });
      for (const afterSale of openAfterSales) {
        const claimed = await tx.pointRedemption.updateMany({
          where: {
            id: afterSale.id,
            userId,
            status: {
              in: ["AFTER_SALES_REQUESTED", "AFTER_SALES_APPROVED", "RETURNING", "RETURNED"],
            },
          },
          data: {
            status: "AFTER_SALES_CLOSED",
            afterSalesClosedAt: new Date(),
            afterSalesReviewNote: "账号注销，售后流程关闭",
          },
        });
        if (claimed.count === 0) continue;
        // 退货已签收且管理员确认可二次销售时，注销也不能漏回补库存
        if (
          afterSale.restockApproved &&
          afterSale.stockDeducted &&
          !afterSale.stockRestored &&
          afterSale.productId
        ) {
          const marked = await tx.pointRedemption.updateMany({
            where: { id: afterSale.id, stockRestored: false },
            data: { stockRestored: true, stockRestoredAt: new Date() },
          });
          if (marked.count > 0) {
            await tx.product.updateMany({
              where: { id: afterSale.productId, redeemStock: { not: null } },
              data: { redeemStock: { increment: 1 } },
            });
          }
        }
      }
      // 全部兑换单清空收货人/手机号/地址/售后原因与退货信息 PII
      await tx.pointRedemption.updateMany({
        where: { userId },
        data: {
          recipient: null,
          phone: null,
          address: null,
          carrier: null,
          waybillNo: null,
          cancelNote: null,
          afterSalesReason: null,
          afterSalesImages: [],
          afterSalesReviewedById: null,
          afterSalesReviewNote: null,
          inspectionNote: null,
          returnWaybillNo: null,
          returnCarrier: null,
        },
      });

      // 售后时间线同样可能包含原因、备注、图片 URL 和退回运单
      const redemptionIds = await tx.pointRedemption.findMany({
        where: { userId },
        select: { id: true },
      });
      if (redemptionIds.length > 0) {
        await tx.pointRedemptionEvent.updateMany({
          where: { redemptionId: { in: redemptionIds.map((item) => item.id) } },
          data: { reasonText: null, metadata: Prisma.DbNull },
        });
      }

      await voidPointsForDeletedUser(tx, userId, `account-deletion:${requestId}`);
      await purgeNotificationOutboxForUser(tx, userId);

      // 消费导入行内手机号匿名化：替换为与 User.phone 相同的占位值——
      // 该列语义是"行内手机号回溯"，占位值保持同用户可关联、对他人不可逆，
      // 且不破坏整批撤销等业务逻辑（撤销按 reference/amount，不依赖 phone）
      await tx.spentImportRow.updateMany({
        where: { userId },
        data: { phone: placeholderPhone, note: null },
      });
      // 仅当原手机号尚未被新用户占用时才按原手机号匿名化无主历史行；
      // 否则可能误改新主人仍在使用、尚未绑定 userId 的消费导入行。
      if (!alreadyAnonymized && !phoneReusedBeforePurge) {
        await tx.spentImportRow.updateMany({
          where: { userId: null, phone: originalPhone },
          data: { phone: placeholderPhone, note: null },
        });
      }
      await tx.backchannelLogoutFailure.deleteMany({ where: { userId } });
      // 清理主站→子站法律同意同步失败队列（SharedCacheEntry，含 userId）
      try {
        const sharedCache = (tx as unknown as {
          sharedCacheEntry?: { deleteMany?: (args: unknown) => Promise<unknown> };
        }).sharedCacheEntry;
        if (sharedCache?.deleteMany) {
          await sharedCache.deleteMany({
            where: { key: `subsite_consent_sync_pending:${userId}` },
          });
        }
      } catch {
        // 清理失败不阻断注销事务
      }
      await tx.membershipLevelChange.updateMany({
        where: { userId },
        data: { note: null },
      });
      await tx.spentSyncRecord.updateMany({
        where: { userId },
        data: { note: null },
      });
      await tx.pointLedger.updateMany({
        where: { userId },
        data: { note: null },
      });
      // 注：JobApplication.phone / ContactMessage.phone 无用户关联，
      // 属独立提交的表单数据（简历投递/留言），不在账号注销清理范围内，不做处理

      await tx.user.update({
        where: { id: userId },
        data: {
          phone: placeholderPhone,
          phoneVerified: false,
          password: null,
          nickname: null,
          avatar: null,
          birthday: null,
          gender: null,
          wechatOpenId: null,
          wechatUnionId: null,
          passwordChangedAt: null,
          passwordExpiresAt: null,
          passwordChangeRequired: false,
          // 本地校验的 JWT（access token iat 早于此时间一律拒绝）即时失效；
          // 残余限制：第三方仅凭 JWKS 验签的 sid-less OIDC token 仍存活至自然过期
          sessionsInvalidatedAt: new Date(),
          status: "DELETED",
        },
      });
    });

    // 6. 收尾：条件置 COMPLETED（lease 已丢失则不覆盖他人结果）+ 回执短信 + 审计
    const finalized = await prisma.accountDeletionRequest.updateMany({
      where: { id: requestId, status: DELETION_STATUS.RUNNING, leaseToken },
      data: {
        status: DELETION_STATUS.COMPLETED,
        completedAt: new Date(),
        subsitesPurgedAt: new Date(),
        reason: null,
        lockedAt: null,
        leaseToken: null,
      },
    });
    if (finalized.count === 0) {
      apiConsole.warn("[AccountDeletion] 完成状态写入失败：租约已丢失", { requestId, userId });
      await finishAuditLog(auditId, "PARTIAL", {
        requestId,
        result: "lease_lost_after_commit",
      });
      return "skipped";
    }

    runAfterResponse(
      () =>
        dispatchStatusChangeWebhook(
          {
            userId,
            oldStatus: toWebhookStatus(originalStatus),
            newStatus: "deleted",
            source: options.source ?? "self_service",
            eventId: requestId,
          },
          getStatusChangeWebhookTargets()
        ),
      "AccountDeletion"
    );

    if (options.notifyUser !== false && !alreadyTombstoned) {
      try {
        await enqueueNotification({
          idempotencyKey: `account-deleted:${requestId}:sms`,
          channel: "SMS",
          eventType: "account_deleted",
          templateKey: "account_deleted",
          userId,
          recipient: { phone: originalPhone },
          payload: { deletedAt: new Date().toISOString() },
          aggregateType: "account_deletion",
          aggregateId: requestId,
        });
      } catch (queueError) {
        // 入队失败不阻断（注销已完成），由日志/监控兜底
        apiConsole.warn("[AccountDeletion] 回执短信入队失败:", queueError);
      }
    }

    await finishAuditLog(auditId, "SUCCESS", {
      requestId,
      result: "completed",
      // OSS 清理失败需人工补删，纳入审计留痕（不含明文手机号/URL 之外的 PII）
      ...(avatarPurgeFailed ? { avatarPurgeFailed: true } : {}),
      ...(proofPurgeFailed ? { proofPurgeFailed: true } : {}),
      // 注销时自动关闭的待审核补录申请数（逐条 reviewNote 保留在申请记录中）
      pendingSpentAdjustmentsClosed: closedPendingSpentAdjustments,
    });

    apiConsole.info("[AccountDeletion] 注销执行完成", { requestId, userId });
    return "completed";
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);

    if (auditId) {
      await finishAuditLog(auditId, "FAILURE", { requestId, error: message });
    }

    // 只允许持有当前 lease 的 worker 标记失败：
    // 若另一个 worker 已成功完成（lease 已清空），慢失败不得覆盖 COMPLETED。
    const failed = await prisma.accountDeletionRequest
      .updateMany({
        where: { id: requestId, status: DELETION_STATUS.RUNNING, leaseToken },
        data: {
          status: DELETION_STATUS.FAILED,
          lastError: message,
          lockedAt: null,
          leaseToken: null,
        },
      })
      .catch((updateError) => {
        apiConsole.error("[AccountDeletion] 失败状态回写异常:", updateError);
        return null;
      });

    if (!failed || failed.count === 0) {
      apiConsole.warn("[AccountDeletion] 失败状态未写入：租约已丢失或已被其他 worker 完成", {
        requestId,
      });
      return "skipped";
    }

    const updated = await prisma.accountDeletionRequest.findUnique({
      where: { id: requestId },
      select: { attempts: true, userId: true },
    });

    if (updated && updated.attempts >= MAX_DELETION_ATTEMPTS) {
      apiConsole.error(
        `[AccountDeletion] 申请 ${requestId} 连续失败 ${updated.attempts} 次，转人工处理: ${message}`
      );
      notifyAccountDeletionFailure({
        requestId,
        userId: updated.userId,
        attempts: updated.attempts,
        error: message,
      });
    } else {
      apiConsole.warn(`[AccountDeletion] 申请 ${requestId} 执行失败，待下次重试: ${message}`);
    }
    return "failed";
  }
}

/** 到期前 24 小时提醒窗口（小时级 cron 下每条约命中一次，天然去重） */
const REMINDER_WINDOW_START_MS = 24 * 60 * 60 * 1000;
const REMINDER_WINDOW_END_MS = 25 * 60 * 60 * 1000;

/**
 * cron 入口：扫描到期申请逐个执行 + 到期前 24 小时短信提醒
 * 单条失败不影响其他申请；整体结果由调用方落 CronTaskRun
 */
export async function executeDueAccountDeletions(): Promise<{
  due: number;
  completed: number;
  failed: number;
  skipped: number;
  reminded: number;
}> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - DELETION_LEASE_MS);

  const dueRequests = await prisma.accountDeletionRequest.findMany({
    where: {
      scheduledAt: { lte: now },
      OR: [
        { status: DELETION_STATUS.PENDING },
        // 只回收崩溃/超时的 RUNNING；新鲜租约由执行器继续完成
        {
          status: DELETION_STATUS.RUNNING,
          OR: [{ lockedAt: null }, { lockedAt: { lt: staleBefore } }],
        },
        { status: DELETION_STATUS.FAILED, attempts: { lt: MAX_DELETION_ATTEMPTS } },
      ],
    },
    select: { id: true },
    orderBy: { scheduledAt: "asc" },
    take: DELETION_BATCH_SIZE,
  });

  let completed = 0;
  let failed = 0;
  let skipped = 0;
  for (const r of dueRequests) {
    const result = await executeAccountDeletion(r.id);
    if (result === "completed") completed += 1;
    else if (result === "failed") failed += 1;
    else skipped += 1;
  }

  // 到期前 24 小时提醒（fail-soft）：窗口 [now+24h, now+25h)，小时级 cron 每条约命中一次
  let reminded = 0;
  const upcoming = await prisma.accountDeletionRequest.findMany({
    where: {
      status: DELETION_STATUS.PENDING,
      scheduledAt: {
        gte: new Date(now.getTime() + REMINDER_WINDOW_START_MS),
        lt: new Date(now.getTime() + REMINDER_WINDOW_END_MS),
      },
    },
    select: { id: true, userId: true, scheduledAt: true },
  });
  for (const r of upcoming) {
    try {
      const owner = await prisma.user.findUnique({
        where: { id: r.userId },
        select: { phone: true },
      });
      // 跳过占位手机号（wx_）与已匿名（deleted_）账号
      if (!owner?.phone || !/^1[3-9]\d{9}$/.test(owner.phone)) continue;
      await enqueueNotification({
        idempotencyKey: `account-deletion-reminder:${r.id}:${r.scheduledAt.getTime()}:sms`,
        channel: "SMS",
        eventType: "account_deletion_reminder",
        templateKey: "account_deletion_reminder",
        userId: r.userId,
        recipient: { phone: owner.phone },
        payload: { scheduledAt: r.scheduledAt.toISOString() },
        aggregateType: "account_deletion",
        aggregateId: r.id,
      });
      reminded += 1;
    } catch (error) {
      apiConsole.warn("[AccountDeletion] 到期提醒短信入队失败:", error);
    }
  }

  return { due: dueRequests.length, completed, failed, skipped, reminded };
}
