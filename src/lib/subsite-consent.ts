import { advisorRequest } from "@/lib/advisor-internal";
import { apiConsole } from "@/lib/logger";

/** 主站法律文档 → 测肤子站 consent scope 映射（子站无 marketing scope） */
const DOCUMENT_TO_SUBSITE_SCOPE: Record<string, string> = {
  PRIVACY: "privacy",
  TERMS: "terms",
};

/**
 * 主站撤回法律同意后，跨端同步撤销测肤子站（smart.nihplod.cn）的隐私/条款授权。
 *
 * 返回 true 表示已同步（或无需同步的文档）；false 表示同步失败，
 * 调用方应返回可重试错误（主站撤回本身已幂等，重试安全）。
 */
export async function revokeSubsiteConsent(
  userId: string,
  documents: readonly string[]
): Promise<boolean> {
  const scopes = [
    ...new Set(documents.map((document) => DOCUMENT_TO_SUBSITE_SCOPE[document]).filter(Boolean)),
  ];
  if (scopes.length === 0) return true;

  const result = await advisorRequest("/api/internal/user-data/consent", {
    method: "POST",
    query: { userId },
    body: { scopes },
    timeoutMs: 5000,
    signQuery: true,
  });
  if (!result.ok) {
    apiConsole.error("[SubsiteConsent] 撤回同步失败", {
      userId,
      scopes,
      status: result.status,
      code: result.code,
    });
    return false;
  }
  return true;
}
