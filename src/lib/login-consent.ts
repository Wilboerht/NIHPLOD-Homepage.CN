import type { NextRequest } from "next/server";
import { recordConsent } from "@/lib/privacy-consent";
import { grantSubsiteConsent } from "@/lib/subsite-consent";
import { apiConsole } from "@/lib/logger";

interface RecordLoginConsentInput {
  userId: string;
  request: NextRequest;
  ip: string | null;
  privacyConsent?: boolean;
  termsConsent?: boolean;
  marketingConsent?: boolean;
  channel?: string;
}

/**
 * 登录页的“同意隐私政策/服务条款”勾选必须落库。
 * 只有两项都勾选才写入；营销保持可选，不在登录时主动撤回历史选择。
 */
export async function recordLoginConsent(input: RecordLoginConsentInput): Promise<void> {
  if (input.privacyConsent !== true || input.termsConsent !== true) return;

  const evidence = {
    source: "login_api",
    at: new Date().toISOString(),
  };
  const userAgent = input.request.headers.get("user-agent");
  const channel = input.channel?.trim() || "web";

  await recordConsent({
    userId: input.userId,
    document: "PRIVACY",
    channel,
    ip: input.ip,
    userAgent,
    evidence,
  });
  await recordConsent({
    userId: input.userId,
    document: "TERMS",
    channel,
    ip: input.ip,
    userAgent,
    evidence,
  });

  if (input.marketingConsent === true) {
    await recordConsent({
      userId: input.userId,
      document: "MARKETING",
      channel,
      ip: input.ip,
      userAgent,
      evidence,
    });
  }

  // 登录/绑定页重新同意 PRIVACY/TERMS 同样同步子站授予，避免用户在主站已重新同意、
  // 子站仍停留在撤回状态。同步失败不阻断已完成的登录（后续可经同意页重试）。
  try {
    const synced = await grantSubsiteConsent(input.userId, ["PRIVACY", "TERMS"]);
    if (!synced) {
      apiConsole.warn("[LoginConsent] 子站同意授予同步失败", { userId: input.userId });
    }
  } catch (error) {
    apiConsole.warn("[LoginConsent] 子站同意授予同步异常", error);
  }
}
