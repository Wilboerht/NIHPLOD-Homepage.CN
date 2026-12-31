import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { hashIdentifier } from "@/lib/auth-security";

export const ADVISOR_AI_CONSENT_VERSION = "2026-12-11";

export const ADVISOR_AI_CONSENT_NOTICE = [
  "为提供专属护肤顾问服务，我们需要处理您主动发送的咨询文字与图片、护肤档案和测肤报告摘要。",
  "其中可能包含过敏史、孕期/备孕/哺乳状态、医美经历、生理周期等敏感个人信息。",
  "您主动发送的图片会发送给第三方 AI 服务（DeepSeek、通义千问）用于图片识别与生成护肤建议；当日 AI 看图额度用尽后，仅钻石卡会员可转由人工专属护肤顾问查看。",
  "AI 建议不构成医疗诊断，如有严重皮肤问题请及时就医。",
  "顾问会话与图片默认保留 90 天；顾问画像自最近一次更新起默认保留 365 天；AI 处理同意记录最长保留 365 天，到期后需重新确认；账号注销时立即删除。您可以随时停止使用顾问服务。",
].join("\n");

/** 说明文本内容指纹：客户端同意时必须回传其实际阅读过的内容版本 */
export const ADVISOR_AI_CONSENT_NOTICE_HASH = createHash("sha256")
  .update(ADVISOR_AI_CONSENT_NOTICE)
  .digest("hex");

export async function getAdvisorAiConsent(userId: string) {
  return prisma.advisorAiConsent.findUnique({ where: { userId } });
}

export async function hasAdvisorAiConsent(userId: string): Promise<boolean> {
  const consent = await getAdvisorAiConsent(userId);
  return consent?.version === ADVISOR_AI_CONSENT_VERSION;
}

export async function recordAdvisorAiConsent(input: {
  userId: string;
  ip?: string | null;
  userAgent?: string | null;
}) {
  const ipHash = input.ip ? hashIdentifier(input.ip) : null;
  const userAgent = input.userAgent?.replace(/[<>]/g, "").slice(0, 500) || null;
  return prisma.advisorAiConsent.upsert({
    where: { userId: input.userId },
    create: {
      userId: input.userId,
      version: ADVISOR_AI_CONSENT_VERSION,
      ipHash,
      userAgent,
    },
    update: {
      version: ADVISOR_AI_CONSENT_VERSION,
      grantedAt: new Date(),
      ipHash,
      userAgent,
    },
  });
}

/** 撤回 AI 处理同意：删除同意记录，之后 AI 回复被阻断（钻石卡人工专属顾问不受影响）。 */
export async function revokeAdvisorAiConsent(userId: string): Promise<void> {
  await prisma.advisorAiConsent.deleteMany({ where: { userId } });
}
