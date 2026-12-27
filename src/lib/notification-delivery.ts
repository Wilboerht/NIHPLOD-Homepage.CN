import { Prisma } from "@/generated/prisma/client";
import type { NotificationChannel, NotificationStatus } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";

type Tx = Prisma.TransactionClient;
type Client = Tx | typeof prisma;

interface DeliveryProjectionInput {
  idempotencyKey: string;
  groupKey: string;
  channel: NotificationChannel;
  eventType: string;
}

function projectionUnavailable(client: Client): boolean {
  if (client.notificationDeliveryProjection) return false;
  if (process.env.NODE_ENV === "test") return true;
  apiConsole.error(
    "[NotificationDelivery] 通知投递投影表不可用；已保留 Outbox 主记录，后续状态更新将尝试补写投影"
  );
  return true;
}

/**
 * 入队时初始化投递投影。
 * 仅应在事务外调用：投影只是查询加速副本，任何失败都不能中止业务事务。
 */
export async function initializeNotificationDelivery(
  input: DeliveryProjectionInput,
  tx?: Tx | typeof prisma
): Promise<void> {
  const client = tx ?? prisma;
  if (projectionUnavailable(client)) return;
  try {
    await client.notificationDeliveryProjection.upsert({
      where: { idempotencyKey: input.idempotencyKey },
      update: {},
      create: { ...input, status: "PENDING" },
    });
  } catch (error) {
    apiConsole.error("[NotificationDelivery] 投递状态投影初始化失败:", error);
  }
}

export type DeliveryClaimResult =
  "claimed" | "already_sent" | "already_queued" | "in_progress" | "already_terminal";

const DELIVERY_CLAIM_STALE_MS = 2 * 60 * 1000;

/**
 * 即时投递前的幂等 claim：通过投影表唯一键原子占位。
 * - 无投影表/异常时 fail-open 返回 claimed，保持可发送；
 * - SENT -> already_sent；PENDING -> already_queued；
 * - SENDING 且未过期 -> in_progress；过期 > 2 分钟可抢占；
 * - DEAD/SKIPPED -> already_terminal（不自动重发）。
 */
export async function claimNotificationDelivery(
  input: DeliveryProjectionInput
): Promise<DeliveryClaimResult> {
  if (projectionUnavailable(prisma)) return "claimed";
  const model = prisma.notificationDeliveryProjection;
  if (typeof model.createMany !== "function" || typeof model.findUnique !== "function") {
    return "claimed";
  }
  try {
    const created = await model.createMany({
      data: [{ ...input, status: "SENDING" }],
      skipDuplicates: true,
    });
    if (created.count > 0) return "claimed";
    const existing = await model.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      select: { status: true, updatedAt: true },
    });
    if (!existing) return "claimed";
    if (existing.status === "SENT") return "already_sent";
    if (existing.status === "PENDING") return "already_queued";
    if (existing.status === "DEAD" || existing.status === "SKIPPED") {
      return "already_terminal";
    }
    if (existing.status !== "SENDING") return "already_queued";
    const staleBefore = new Date(Date.now() - DELIVERY_CLAIM_STALE_MS);
    if (
      existing.updatedAt instanceof Date &&
      existing.updatedAt.getTime() > staleBefore.getTime()
    ) {
      return "in_progress";
    }
    if (typeof model.updateMany !== "function") return "in_progress";
    const stolen = await model.updateMany({
      where: {
        idempotencyKey: input.idempotencyKey,
        status: "SENDING",
        updatedAt: existing.updatedAt ?? { lt: staleBefore },
      },
      data: { status: "SENDING", updatedAt: new Date() },
    });
    return stolen.count > 0 ? "claimed" : "in_progress";
  } catch (error) {
    apiConsole.error("[NotificationDelivery] 投递幂等占位异常，按可发送处理:", error);
    return "claimed";
  }
}

export async function updateNotificationDelivery(
  input: DeliveryProjectionInput & { status: NotificationStatus; lastError?: string | null },
  tx?: Tx | typeof prisma
): Promise<void> {
  const client = tx ?? prisma;
  if (projectionUnavailable(client)) return;
  try {
    await client.notificationDeliveryProjection.upsert({
      where: { idempotencyKey: input.idempotencyKey },
      update: { status: input.status, lastError: input.lastError ?? null },
      create: {
        idempotencyKey: input.idempotencyKey,
        groupKey: input.groupKey,
        channel: input.channel,
        eventType: input.eventType,
        status: input.status,
        lastError: input.lastError ?? null,
      },
    });
  } catch (error) {
    apiConsole.error("[NotificationDelivery] 投递状态投影更新失败:", error);
  }
}
