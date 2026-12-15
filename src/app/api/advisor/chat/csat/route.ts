import { NextRequest, NextResponse } from "next/server";
import { BODY_LIMITS } from "@/lib/body-limits";
import { readJsonBodyCappedOrNull } from "@/lib/request-body";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import {
  advisorAuthOptions,
  getOrCreateAdvisorConversation,
  hasAdvisorAccess,
  loadAdvisorMember,
  SUPPORT_STATUS,
} from "@/lib/advisor-support";
import { notifyOperationalEvent } from "@/lib/alert-notify";
import { SITE_URL } from "@/lib/site-url";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  rating: z.coerce.number().int().min(1).max(5),
  comment: z.string().trim().max(500).optional(),
});

export const POST = withUserOrOAuthAuth(async (request: NextRequest, payload) => {
  const user = await loadAdvisorMember(payload.id);
  if (!user || user.status !== "ACTIVE") {
    return NextResponse.json(
      {
        success: false,
        error: { code: "ACCOUNT_UNAVAILABLE", message: "当前账号不可用，请联系客服" },
      },
      { status: 403 }
    );
  }
  if (!hasAdvisorAccess(user.membershipLevel)) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "ADVISOR_MEMBERSHIP_REQUIRED", message: "会员等级不足" },
      },
      { status: 403 }
    );
  }
  const limit = await rateLimit(`advisor-csat:${user.id}`, "default", {
    maxRequests: 10,
    windowMs: 60 * 1000,
    storage: "database",
  });
  if (!limit.success) {
    return NextResponse.json(
      { success: false, error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" } },
      { status: 429 }
    );
  }
  const parsed = BodySchema.safeParse(
    await readJsonBodyCappedOrNull(request, BODY_LIMITS.defaultJson)
  );
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "INVALID_PARAMS", message: "请选择 1-5 分评价，备注不超过 500 字" },
      },
      { status: 400 }
    );
  }

  const conversation = await getOrCreateAdvisorConversation(user.id);
  const cycleKey = conversation.lastClosedAt?.toISOString() ?? null;
  if (conversation.status !== SUPPORT_STATUS.CLOSED || !cycleKey) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "CSAT_NOT_AVAILABLE", message: "当前会话暂不可评价" },
      },
      { status: 409 }
    );
  }

  try {
    const csat = await prisma.supportCsat.create({
      data: {
        conversationId: conversation.id,
        userId: user.id,
        supportAdminId: conversation.lastClosedByAdminId ?? null,
        cycleKey,
        rating: parsed.data.rating,
        comment: parsed.data.comment?.trim() || null,
      },
      select: { id: true, rating: true, comment: true, createdAt: true },
    });

    if (parsed.data.rating <= 2) {
      notifyOperationalEvent({
        eventKey: "support.csat",
        idempotencyKey: `support-csat-low:${csat.id}`,
        type: "ops",
        title: "客服低分评价",
        lines: [
          `- 评分：${parsed.data.rating}/5`,
          `- 会话：${conversation.id}`,
          `- 评价内容请到工作台查看（避免在群内传播用户隐私）`,
          `- 工作台：${SITE_URL}/admin/customer-service`,
        ],
      });
    }

    return NextResponse.json({
      success: true,
      data: {
        rating: csat.rating,
        comment: csat.comment,
        createdAt: csat.createdAt.toISOString(),
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json(
        { success: false, error: { code: "CSAT_ALREADY_RATED", message: "本次会话已评价" } },
        { status: 409 }
      );
    }
    apiConsole.error("[AdvisorCsat] submit failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "评价提交失败，请重试" } },
      { status: 500 }
    );
  }
}, advisorAuthOptions());
