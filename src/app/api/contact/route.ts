import { NextRequest, NextResponse, after } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { formatContactToWecom } from "@/lib/wecom";
import { sendWecomWithOutboxFallback } from "@/lib/wecom-notify";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import { BODY_LIMITS } from "@/lib/body-limits";
import { isBodyTooLargeError, payloadTooLargeResponse, readJsonBody } from "@/lib/request-body";
import { apiConsole } from "@/lib/logger";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { resolveAuthenticatedUserIdForPhone } from "@/lib/record-account-links";
import { hashIdentifier } from "@/lib/auth-security";
import { getDocumentVersion } from "@/lib/consent-constants";
import { getConsentPolicyForDocument, getConsentPolicySnapshotFresh } from "@/lib/consent-policy";
import type { Prisma } from "@/generated/prisma/client";

// 表单验证 schema（type 与前端保持一致：必选）
const ContactFormSchema = z.object({
  name: z.string().trim().min(2, "姓名至少2个字符").max(50, "姓名最多50个字符"),
  phone: z.string().regex(/^1[3456789]\d{9}$/, "请输入有效的手机号"),
  content: z.string().trim().min(10, "留言内容至少10个字符").max(2000, "留言内容最多2000个字符"),
  type: z.enum(["consultation", "cooperation", "feedback", "complaint", "application", "other"], {
    message: "请选择留言类型",
  }),
  location: z.string().trim().max(100, "所在地最多100个字符").optional(),
  // 隐私政策同意
  consent: z.literal(true, { message: "请阅读并同意隐私政策" }),
  // 蜜罐字段 - 如果有值说明是机器人
  website: z.string().max(200).optional(),
});

const SUCCESS_MESSAGE = "感谢您的留言，我们会尽快回复！";

/** 同手机号 + 同内容在该窗口内视为重复提交（网络重试/双击），直接返回成功但不重复入库 */
const DUPLICATE_WINDOW_MS = 5 * 60 * 1000;

// POST /api/contact - 提交联系表单
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    // 速率限制检查
    const ip = getClientIP(request);
    const limitResult = await rateLimit(ip, "form");
    if (!limitResult.success) {
      return NextResponse.json(
        { success: false, error: { code: "RATE_LIMITED", message: "请求过于频繁，请稍后再试" } },
        { status: 429 }
      );
    }
    const body = await readJsonBody(request, BODY_LIMITS.authJson);

    // 验证表单数据
    const result = ContactFormSchema.safeParse(body);
    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "INVALID_PARAMS",
            message: "表单验证失败",
            details: result.error.flatten().fieldErrors,
          },
        },
        { status: 400 }
      );
    }

    const { name, phone, content, website, type, location } = result.data;

    // 蜜罐检测
    if (website) {
      return NextResponse.json({ success: true, data: { message: "留言已提交" } });
    }

    // 重复提交去重：直接返回成功，避免重复入库与重复通知
    const duplicate = await prisma.contactMessage.findFirst({
      where: {
        phone,
        content,
        createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
      },
      select: { id: true },
    });
    if (duplicate) {
      return NextResponse.json({ success: true, data: { message: SUCCESS_MESSAGE } });
    }

    // 映射咨询类型为中文
    const typeMap: Record<string, string> = {
      consultation: "产品咨询",
      cooperation: "商务合作",
      feedback: "使用反馈",
      complaint: "投诉建议",
      application: "入驻申请",
      other: "其他问题",
    };
    const readableType = typeMap[type] || type;

    const userId = await resolveAuthenticatedUserIdForPhone(request, phone);
    const consentOccurredAt = new Date();
    const policyVersion = getDocumentVersion("PRIVACY") ?? "unknown";
    const writeContactWithConsent = async (db: typeof prisma | Prisma.TransactionClient) => {
      const created = await db.contactMessage.create({
        data: {
          name,
          phone,
          userId,
          type, // 保存原始英文枚举值到 DB
          content,
          location: location || null, // trim 后的空白字符串视为未填写
        },
      });
      // 记录隐私政策同意证据（独立留言表单无账号时也保留最小化证据，供合规审计）
      if (typeof db.consentEvent?.create === "function") {
        let documentVersion: number | null = null;
        let legalDocumentVersionId: string | null = null;
        let contentHash: string | null = null;
        if (
          typeof db.legalDocument?.findMany === "function" &&
          typeof db.legalDocumentVersion?.findMany === "function"
        ) {
          const policy = await getConsentPolicySnapshotFresh(
            db as Pick<typeof prisma, "legalDocument" | "legalDocumentVersion">
          );
          const documentPolicy = getConsentPolicyForDocument(policy, "PRIVACY");
          documentVersion = documentPolicy.publishedVersion;
          legalDocumentVersionId = documentPolicy.publishedVersionId;
          contentHash = documentPolicy.publishedContentHash;
        }
        await db.consentEvent.create({
          data: {
            userId: userId ?? null,
            subjectType: userId ? "USER" : "CONTACT",
            subjectHash: hashIdentifier(userId ?? phone),
            project: "MAIN",
            document: "PRIVACY",
            version: policyVersion,
            documentVersion,
            legalDocumentVersionId,
            contentHash,
            action: "GRANTED",
            channel: "contact",
            idempotencyKey: `contact:${created.id}`,
            occurredAt: consentOccurredAt,
            ipHash: hashIdentifier(ip),
            userAgent: request.headers.get("user-agent")?.slice(0, 500) ?? null,
            evidence: {
              source: "contact_form",
              formType: type,
              consent: true,
              location: location || null,
            },
          },
        });
      }
      return created;
    };
    // 留言与同意证据同事务写入：证据失败不能返回成功却无合规记录
    const record =
      typeof prisma.$transaction === "function"
        ? await prisma.$transaction((tx) => writeContactWithConsent(tx))
        : await writeContactWithConsent(prisma);
    if (process.env.NODE_ENV === "development")
      apiConsole.debug("✅ [Contact API] DB record created");

    // 通知不阻塞用户响应：响应发出后由 after 执行；失败转入 Outbox 由 worker 重试
    const wecomContent = formatContactToWecom({
      name,
      phone,
      content,
      type: readableType,
      location,
    });
    after(async () => {
      await sendWecomWithOutboxFallback({
        content: wecomContent,
        type: "contact",
        eventKey: "contact.message",
        idempotencyKey: `contact:${record.id}`,
        eventType: "contact_message",
        aggregateType: "message",
        aggregateId: record.id,
      });
    });

    return NextResponse.json({
      success: true,
      data: { message: SUCCESS_MESSAGE },
    });
  } catch (error) {
    if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
    // 客户端发送了非法 JSON：属于 400 而非服务端故障
    if (error instanceof SyntaxError) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_JSON", message: "请求体不是合法的 JSON" } },
        { status: 400 }
      );
    }
    apiConsole.error("Contact form error:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "提交失败，请稍后重试" } },
      { status: 500 }
    );
  }
}
