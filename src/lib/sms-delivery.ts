import { prisma } from "./prisma";
import { apiConsole } from "./logger";
import { maskPhone } from "./mask-phone";
import { callAliyunSmsApi, type SMSResult } from "./sms";
import * as tencentcloud from "tencentcloud-sdk-nodejs/tencentcloud/services/sms/v20210111/index.js";

export interface SmsFailureDetails {
  status: number;
  code: string;
  message: string;
}

export function getSmsFailureDetails(
  result: Pick<SMSResult, "error" | "errorCode" | "retryable">
): SmsFailureDetails {
  const errorCode = result.errorCode ?? result.error ?? "";

  if (/LimitExceeded|BUSINESS_LIMIT_CONTROL|DAY_LIMIT_CONTROL|MOBILE_SEND_LIMIT/i.test(errorCode)) {
    return {
      status: 429,
      code: "SMS_PROVIDER_RATE_LIMITED",
      message: "该手机号或短信服务当前发送次数受限，请稍后再试",
    };
  }
  if (/BLACK|CUSTOMER_REFUSED|USER_REJECT/i.test(errorCode)) {
    return {
      status: 403,
      code: "SMS_PHONE_BLOCKED",
      message: "该手机号被短信服务商限制接收，请联系客服处理",
    };
  }
  if (
    /MOBILE_NUMBER_ILLEGAL|IncorrectPhoneNumber|MOBILE_NOT_ON_SERVICE|INVALID_NUMBER/i.test(
      errorCode
    )
  ) {
    return {
      status: 400,
      code: "SMS_PHONE_UNAVAILABLE",
      message: "该手机号当前无法接收短信，请检查号码状态或联系客服",
    };
  }
  if (
    /NOT_CONFIGURED|CONFIG_MISSING|TEMPLATE|SIGN|SdkAppId|RAM_PERMISSION|OUT_OF_SERVICE|UNSUBSCRIBE|UN_SUBSCRIPT|AMOUNT_NOT_ENOUGH|InsufficientBalance|ServiceSuspend|ACCOUNT_NOT_EXISTS|PROVIDER_INVALID|UnauthorizedOperation/i.test(
      errorCode
    )
  ) {
    return { status: 503, code: "SMS_UNAVAILABLE", message: "短信服务暂不可用，请稍后再试" };
  }
  if (result.retryable === false) {
    return {
      status: 400,
      code: "SMS_REJECTED",
      message: "验证码发送失败，请检查手机号或联系客服处理",
    };
  }
  return { status: 503, code: "SMS_FAILED", message: "验证码发送失败，请稍后重试" };
}

export async function recordSmsCodeAccepted(smsCodeId: string, result: SMSResult): Promise<void> {
  const configuredProvider = process.env.SMS_PROVIDER;
  const provider =
    result.provider ??
    (configuredProvider === "aliyun" || configuredProvider === "tencent"
      ? configuredProvider
      : "mock");
  const deliveryStatus =
    provider === "mock" ? "DELIVERED" : result.messageId ? "SUBMITTED" : "UNKNOWN";

  try {
    await prisma.smsCode.updateMany({
      where: { id: smsCodeId },
      data: {
        provider,
        providerMessageId: result.messageId ?? null,
        sentAt: new Date(),
        deliveryStatus,
        deliveryError:
          deliveryStatus === "UNKNOWN" ? "服务商未返回流水号，无法自动查询投递回执" : null,
        statusCheckedAt: null,
      },
    });
  } catch (error) {
    apiConsole.error(`[SMS Delivery] 保存服务商流水号失败 smsCodeId=${smsCodeId}:`, error);
  }
}

interface DeliveryCandidate {
  id: string;
  phone: string;
  provider: string | null;
  providerMessageId: string | null;
  sentAt: Date | null;
}

interface DeliveryReport {
  status: "PENDING" | "DELIVERED" | "FAILED";
  deliveredAt?: Date;
  error?: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function aliyunSendDate(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}${get("month")}${get("day")}`;
}

function parseAliyunReceiveDate(value: unknown): Date | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parsed = new Date(`${value.trim().replace(" ", "T")}+08:00`);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

async function queryAliyunDelivery(candidate: DeliveryCandidate): Promise<DeliveryReport> {
  const result = await callAliyunSmsApi("QuerySendDetails", {
    PhoneNumber: candidate.phone,
    BizId: candidate.providerMessageId!,
    SendDate: aliyunSendDate(candidate.sentAt!),
    CurrentPage: "1",
    PageSize: "10",
  });
  if (result.Code !== "OK") {
    throw new Error(`阿里云回执查询失败 (${String(result.Code ?? "UNKNOWN")})`);
  }

  const details = asRecord(result.SmsSendDetailDTOs).SmsSendDetailDTO;
  const rows = Array.isArray(details) ? details : [];
  const detail = asRecord(rows[0]);
  const sendStatus = Number(detail.SendStatus ?? 1);
  if (sendStatus === 3) {
    return { status: "DELIVERED", deliveredAt: parseAliyunReceiveDate(detail.ReceiveDate) };
  }
  if (sendStatus === 2) {
    return { status: "FAILED", error: String(detail.ErrCode ?? "运营商投递失败") };
  }
  return { status: "PENDING" };
}

function tencentPhoneNumber(phone: string): string {
  if (phone.startsWith("+")) return phone;
  const configured = (process.env.SMS_COUNTRY_CODE || "+86").trim();
  const countryCode = configured.startsWith("+") ? configured : `+${configured}`;
  return `${countryCode}${phone}`;
}

async function queryTencentDelivery(candidate: DeliveryCandidate): Promise<DeliveryReport> {
  const secretId = process.env.TENCENT_SMS_SECRET_ID;
  const secretKey = process.env.TENCENT_SMS_SECRET_KEY;
  const appId = process.env.TENCENT_SMS_APP_ID;
  if (!secretId || !secretKey || !appId) throw new Error("SMS_CONFIG_MISSING");

  const SmsClient = tencentcloud.v20210111.Client;
  const client = new SmsClient({
    credential: { secretId, secretKey },
    region: "ap-guangzhou",
    profile: {
      signMethod: "HmacSHA256",
      httpProfile: { reqMethod: "POST", reqTimeout: 30, endpoint: "sms.tencentcloudapi.com" },
    },
  });
  const beginTime = Math.floor(candidate.sentAt!.getTime() / 1000) - 300;
  const response = await client.PullSmsSendStatusByPhoneNumber({
    SmsSdkAppId: appId,
    PhoneNumber: tencentPhoneNumber(candidate.phone),
    BeginTime: beginTime,
    EndTime: Math.floor(Date.now() / 1000) + 60,
    Offset: 0,
    Limit: 100,
  });
  const report = response.PullSmsSendStatusSet?.find(
    (item) => item.SerialNo === candidate.providerMessageId
  );
  if (!report || !report.ReportStatus) return { status: "PENDING" };
  if (report.ReportStatus === "SUCCESS") {
    return {
      status: "DELIVERED",
      deliveredAt: report.UserReceiveTime ? new Date(report.UserReceiveTime * 1000) : undefined,
    };
  }
  return { status: "FAILED", error: report.Description || `回执状态 ${report.ReportStatus}` };
}

export interface SmsDeliveryReconcileResult {
  checked: number;
  delivered: number;
  failed: number;
  pending: number;
  unknown: number;
  errors: number;
}

export async function reconcileSmsDeliveryStatus(
  options: { limit?: number } = {}
): Promise<SmsDeliveryReconcileResult> {
  const stats: SmsDeliveryReconcileResult = {
    checked: 0,
    delivered: 0,
    failed: 0,
    pending: 0,
    unknown: 0,
    errors: 0,
  };
  const now = new Date();
  const minSentAt = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const oldestPendingSentAt = new Date(now.getTime() - 30 * 1000);
  const nextCheckBefore = new Date(now.getTime() - 60 * 1000);
  const candidates = await prisma.smsCode.findMany({
    where: {
      deliveryStatus: "SUBMITTED",
      provider: { in: ["aliyun", "tencent"] },
      providerMessageId: { not: null },
      sentAt: { not: null, lte: oldestPendingSentAt },
      OR: [{ statusCheckedAt: null }, { statusCheckedAt: { lte: nextCheckBefore } }],
    },
    orderBy: { sentAt: "asc" },
    take: Math.min(50, Math.max(1, Math.floor(options.limit ?? 20))),
    select: { id: true, phone: true, provider: true, providerMessageId: true, sentAt: true },
  });

  for (const candidate of candidates) {
    stats.checked += 1;
    if (!candidate.sentAt || !candidate.providerMessageId) continue;
    if (candidate.sentAt < minSentAt) {
      await prisma.smsCode.updateMany({
        where: { id: candidate.id, deliveryStatus: "SUBMITTED" },
        data: {
          deliveryStatus: "UNKNOWN",
          deliveryError: "超过 24 小时未获取到运营商投递回执",
          statusCheckedAt: now,
        },
      });
      stats.unknown += 1;
      continue;
    }

    try {
      const report =
        candidate.provider === "aliyun"
          ? await queryAliyunDelivery(candidate)
          : await queryTencentDelivery(candidate);
      if (report.status === "PENDING") {
        await prisma.smsCode.updateMany({
          where: { id: candidate.id, deliveryStatus: "SUBMITTED" },
          data: { statusCheckedAt: now },
        });
        stats.pending += 1;
        continue;
      }

      const delivered = report.status === "DELIVERED";
      await prisma.smsCode.updateMany({
        where: { id: candidate.id, deliveryStatus: "SUBMITTED" },
        data: {
          deliveryStatus: report.status,
          deliveryError: report.error?.slice(0, 500) ?? null,
          deliveredAt: report.deliveredAt ?? (delivered ? now : null),
          statusCheckedAt: now,
        },
      });
      if (delivered) {
        stats.delivered += 1;
      } else {
        stats.failed += 1;
        apiConsole.warn(
          `[SMS Delivery] 投递失败 phone=${maskPhone(candidate.phone)} provider=${candidate.provider} messageId=${candidate.providerMessageId} error=${report.error ?? "UNKNOWN"}`
        );
      }
    } catch (error) {
      stats.errors += 1;
      await prisma.smsCode.updateMany({
        where: { id: candidate.id, deliveryStatus: "SUBMITTED" },
        data: { statusCheckedAt: now },
      });
      apiConsole.error(
        `[SMS Delivery] 回执查询失败 phone=${maskPhone(candidate.phone)} provider=${candidate.provider} messageId=${candidate.providerMessageId}:`,
        error
      );
    }
  }

  return stats;
}
