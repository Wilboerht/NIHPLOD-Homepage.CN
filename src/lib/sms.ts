/**
 * 短信服务
 *
 * 支持多个服务商，通过环境变量配置：
 * - SMS_PROVIDER: aliyun | tencent | mock
 * - SMS_ACCESS_KEY_ID: 阿里云 AccessKeyId
 * - SMS_ACCESS_KEY_SECRET: 阿里云 AccessKeySecret
 * - SMS_SIGN_NAME: 短信签名
 * - SMS_TEMPLATE_CODE_VERIFY: 验证码模板ID
 * - SMS_TEMPLATE_CODE_LOGIN: 登录验证码模板ID
 */

import crypto from "crypto";
import { randomInt } from "./random";
import { prisma } from "./prisma";
import { maskPhone } from "./mask-phone";

/**
 * 单条验证码最大校验失败次数。
 * 达到上限后该验证码即作废（used=true），需重新发送，
 * 防止攻击者对同一验证码无限次爆破（6 位码空间仅 10^6）。
 */
export const SMS_CODE_MAX_ATTEMPTS = 5;

/**
 * 记录一次验证码校验失败：原子递增 attempts，达到上限后作废该验证码。
 *
 * 并发安全说明：
 * - 第一步 updateMany 用 Prisma 原子 increment，并发失败不会丢失计数；
 * - 第二步把已达上限的码标记 used（同样是幂等原子操作）。
 * 两步之间存在极短窗口，极端并发下可能多放行 1~2 次尝试，可接受——
 * 爆破成本仅从 5 次变为约 5+并发数次，相对 10^6 码空间无实际影响。
 * 消费端在核销前的查询均带 attempts < SMS_CODE_MAX_ATTEMPTS 条件兜底。
 *
 * 注意：register / 微信绑定等消费路径刻意不做手机号级锁定（避免零门槛锁号 DoS），
 * 单码作废机制是这些路径唯一的验证码防爆破防线。
 */
export async function recordSmsCodeFailure(smsCodeId: string): Promise<void> {
  await prisma.smsCode.updateMany({
    where: { id: smsCodeId, used: false },
    data: { attempts: { increment: 1 } },
  });
  await prisma.smsCode.updateMany({
    where: { id: smsCodeId, used: false, attempts: { gte: SMS_CODE_MAX_ATTEMPTS } },
    data: { used: true },
  });
}

/**
 * 计算验证码哈希
 * 使用 phone + code + type 组合，增加彩虹表攻击难度
 */
export function hashVerifyCode(phone: string, code: string, type: string): string {
  // 使用独立的 SMS_CODE_HMAC_KEY，不与其他密钥复用。
  // 生产环境必须设置此环境变量，否则服务将无法启动。
  const hmacSecret = process.env.SMS_CODE_HMAC_KEY;
  if (!hmacSecret) {
    throw new Error(
      "[SMS] SMS_CODE_HMAC_KEY 环境变量未设置，无法进行验证码哈希。请联系管理员配置。"
    );
  }
  return crypto.createHmac("sha256", hmacSecret).update(`${phone}:${code}:${type}`).digest("hex");
}

/**
 * 安全地比较验证码
 * 使用 timingSafeEqual 防止时序攻击。
 * 存储的 codeHash 为 HMAC-SHA256(phone:code:type)，不与明文 code 直接比对。
 */
export function verifyCode(
  phone: string,
  code: string,
  type: string,
  storedCodeHash: string
): boolean {
  if (!storedCodeHash) {
    return false;
  }
  const expectedHash = hashVerifyCode(phone, code, type);
  try {
    const a = Buffer.from(storedCodeHash);
    const b = Buffer.from(expectedHash);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function verifySmsCodeWithLimit(
  phone: string,
  code: string,
  type: string,
  smsCodeId: string
): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ codeHash: string }[]>`
    UPDATE "SmsCode"
    SET "attempts" = "attempts" + 1
    WHERE "id" = ${smsCodeId}
      AND "used" = false
      AND "attempts" < ${SMS_CODE_MAX_ATTEMPTS}
      AND "expiresAt" > ${new Date()}
    RETURNING "codeHash"
  `;
  const storedCodeHash = rows[0]?.codeHash;
  if (!storedCodeHash) return false;
  if (!verifyCode(phone, code, type, storedCodeHash)) {
    await prisma.smsCode.updateMany({
      where: { id: smsCodeId, used: false, attempts: { gte: SMS_CODE_MAX_ATTEMPTS } },
      data: { used: true },
    });
    return false;
  }
  return true;
}

import { fetchWithTimeout } from "./fetch-utils";
import * as tencentcloud from "tencentcloud-sdk-nodejs/tencentcloud/services/sms/v20210111/index.js";
import { apiConsole } from "@/lib/logger";

export type SMSTemplate =
  | "LOGIN_CODE"
  | "PASSWORD_RESET"
  | "SPENT_REVIEW"
  | "SPENT_SUBMITTED"
  | "ADMIN_PASSWORD_RESET"
  | "PHONE_CHANGED"
  | "ACCOUNT_DELETED"
  | "ACCOUNT_DELETION_REMINDER"
  | "REDEMPTION_STATUS"
  | "SECURITY_ACTION"
  | "ADVISOR_REPLY";

export interface SMSParams {
  phone: string;
  template: SMSTemplate;
  params: Record<string, string>;
}

export type SMSProvider = "aliyun" | "tencent" | "mock";

export interface SMSResult {
  success: boolean;
  provider?: SMSProvider;
  messageId?: string;
  error?: string;
  errorCode?: string;
  retryable?: boolean;
}

function isPermanentProviderError(errorCode: string): boolean {
  return /BLACK|MOBILE_NUMBER_ILLEGAL|MOBILE_NOT_ON_SERVICE|INVALID_NUMBER|IncorrectPhoneNumber|SIGN|TEMPLATE|SdkAppId|RAM_PERMISSION|OUT_OF_SERVICE|UNSUBSCRIBE|UN_SUBSCRIPT|AMOUNT_NOT_ENOUGH|InsufficientBalance|ServiceSuspend|ACCOUNT_NOT_EXISTS|InvalidTimeStamp|SignatureDoesNotMatch|CONFIG|PROVIDER_INVALID|UnauthorizedOperation/i.test(
    errorCode
  );
}

/**
 * 发送短信
 */
export async function sendSMS(options: SMSParams): Promise<SMSResult> {
  const provider = process.env.SMS_PROVIDER;

  if (!provider || provider === "mock") {
    if (process.env.NODE_ENV === "production") {
      apiConsole.error("[SMS] 生产环境 SMS_PROVIDER 未设置或为 mock，短信功能不可用");
      // 生产环境不能把未发送的消息标记为成功。
      return {
        success: false,
        error: "SMS_PROVIDER_NOT_CONFIGURED",
        errorCode: "SMS_PROVIDER_NOT_CONFIGURED",
        retryable: false,
      };
    }
    return { ...(await sendMockSMS(options)), provider: "mock" };
  }

  switch (provider) {
    case "aliyun":
      return { ...(await sendAliyunSMS(options)), provider: "aliyun" };
    case "tencent":
      return { ...(await sendTencentSMS(options)), provider: "tencent" };
    default:
      apiConsole.error(`[SMS] 未知的 SMS_PROVIDER: ${provider}，拒绝发送`);
      return {
        success: false,
        error: "SMS_PROVIDER_INVALID",
        errorCode: "SMS_PROVIDER_INVALID",
        retryable: false,
      };
  }
}

/**
 * Mock 短信（开发测试用）
 *
 * 安全约定：默认不记录 params（含明文验证码）。
 * 仅在显式设置 SMS_DEBUG_LOG_CODE=true 时打印明文验证码，
 * 用于未接入真实短信服务商期间的联调测试；正式启用短信服务前必须移除该变量。
 */
async function sendMockSMS(options: SMSParams): Promise<SMSResult> {
  // 生产环境守卫：SMS_DEBUG_LOG_CODE 在生产环境一律忽略（不抛错，避免阻断业务），
  // 仅打 warning 提醒移除该变量——明文验证码绝不能出现在生产日志中。
  const debugLogCode =
    process.env.SMS_DEBUG_LOG_CODE === "true" && process.env.NODE_ENV !== "production";
  if (process.env.SMS_DEBUG_LOG_CODE === "true" && process.env.NODE_ENV === "production") {
    apiConsole.warn(
      "[Mock SMS] 生产环境下 SMS_DEBUG_LOG_CODE 已忽略（明文验证码不会打印），请从环境变量中移除"
    );
  }
  if (debugLogCode) {
    // 注意：apiConsole.warn 会把对象 String() 化成 [object Object]，必须拼成字符串
    apiConsole.warn(
      `[Mock SMS] SMS_DEBUG_LOG_CODE 已开启，明文打印验证码（仅限联调，上线前必须关闭）: phone=${options.phone} template=${options.template} params=${JSON.stringify(options.params)}`
    );
  } else {
    apiConsole.info("[Mock SMS] 发送短信:", {
      phone: options.phone,
      template: options.template,
      // 不记录 params（含明文验证码）
    });
  }

  // 模拟延迟
  await new Promise((resolve) => setTimeout(resolve, 100));

  return {
    success: true,
    messageId: `mock_${Date.now()}`,
  };
}

/**
 * 阿里云短信
 * 文档: https://help.aliyun.com/document_detail/101414.html
 */
async function sendAliyunSMS(options: SMSParams): Promise<SMSResult> {
  const accessKeyId = process.env.SMS_ACCESS_KEY_ID;
  const accessKeySecret = process.env.SMS_ACCESS_KEY_SECRET;
  const signName = process.env.SMS_SIGN_NAME;

  if (!accessKeyId || !accessKeySecret || !signName) {
    apiConsole.error("[Aliyun SMS] 缺少配置");
    return {
      success: false,
      error: "短信服务未配置",
      errorCode: "SMS_CONFIG_MISSING",
      retryable: false,
    };
  }

  // 获取模板ID
  const templateCode = getAliyunTemplateCode(options.template);
  if (!templateCode) {
    return {
      success: false,
      error: "短信模板未配置",
      errorCode: "SMS_TEMPLATE_MISSING",
      retryable: false,
    };
  }

  try {
    const result = await callAliyunSmsApi("SendSms", {
      PhoneNumbers: options.phone,
      SignName: signName,
      TemplateCode: templateCode,
      TemplateParam: JSON.stringify(options.params),
    });
    const errorCode = typeof result.Code === "string" ? result.Code : "UNKNOWN";

    if (errorCode === "OK") {
      apiConsole.info("[Aliyun SMS] 发送成功:", result.BizId);
      return {
        success: true,
        messageId: typeof result.BizId === "string" ? result.BizId : undefined,
      };
    }

    apiConsole.error("[Aliyun SMS] 发送失败:", result);
    return {
      success: false,
      error: `短信发送失败 (${errorCode})`,
      errorCode,
      retryable: !isPermanentProviderError(errorCode),
    };
  } catch (error) {
    apiConsole.error("[Aliyun SMS] 发送异常:", error);
    return {
      success: false,
      error: "短信发送失败",
      errorCode: "SMS_NETWORK_ERROR",
      retryable: true,
    };
  }
}

export async function callAliyunSmsApi(
  action: "SendSms" | "QuerySendDetails",
  requestParams: Record<string, string>
): Promise<Record<string, unknown>> {
  const accessKeyId = process.env.SMS_ACCESS_KEY_ID;
  const accessKeySecret = process.env.SMS_ACCESS_KEY_SECRET;
  if (!accessKeyId || !accessKeySecret) throw new Error("SMS_CONFIG_MISSING");

  const params: Record<string, string> = {
    ...requestParams,
    Action: action,
    Version: "2017-05-25",
    RegionId: "cn-hangzhou",
    AccessKeyId: accessKeyId,
    Format: "JSON",
    SignatureMethod: "HMAC-SHA1",
    SignatureVersion: "1.0",
    SignatureNonce: crypto.randomUUID(),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
  params.Signature = generateAliyunSignature(params, accessKeySecret);

  const body = Object.entries(params)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
  const response = await fetchWithTimeout("https://dysmsapi.aliyuncs.com", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const result: unknown = await response.json();
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error("SMS_INVALID_PROVIDER_RESPONSE");
  }
  return result as Record<string, unknown>;
}

/**
 * 生成阿里云 API 签名
 */
function generateAliyunSignature(params: Record<string, string>, secret: string): string {
  // 1. 按参数名排序
  const sortedKeys = Object.keys(params).sort();

  // 2. 构建规范化查询字符串
  const canonicalizedQueryString = sortedKeys
    .map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`)
    .join("&");

  // 3. 构建待签名字符串（HTTP 方法固定为 POST，与 sendAliyunSMS 的请求方式一致）
  const stringToSign = `POST&${percentEncode("/")}&${percentEncode(canonicalizedQueryString)}`;

  // 4. 计算签名
  const hmac = crypto.createHmac("sha1", secret + "&");
  hmac.update(stringToSign);
  return hmac.digest("base64");
}

/**
 * 特殊 URL 编码（阿里云要求）
 */
function percentEncode(str: string): string {
  return encodeURIComponent(str).replace(/\+/g, "%20").replace(/\*/g, "%2A").replace(/%7E/g, "~");
}

/**
 * 获取阿里云模板ID
 */
function getAliyunTemplateCode(template: SMSTemplate): string | null {
  const templates: Record<SMSTemplate, string | undefined> = {
    LOGIN_CODE: process.env.SMS_TEMPLATE_CODE_LOGIN,
    PASSWORD_RESET: process.env.SMS_TEMPLATE_CODE_PASSWORD_RESET,
    SPENT_REVIEW: process.env.SMS_TEMPLATE_CODE_SPENT_REVIEW,
    SPENT_SUBMITTED: process.env.SMS_TEMPLATE_CODE_SPENT_SUBMITTED,
    ADMIN_PASSWORD_RESET: process.env.SMS_TEMPLATE_CODE_ADMIN_PASSWORD_RESET,
    PHONE_CHANGED: process.env.SMS_TEMPLATE_CODE_PHONE_CHANGED,
    ACCOUNT_DELETED: process.env.SMS_TEMPLATE_CODE_ACCOUNT_DELETED,
    ACCOUNT_DELETION_REMINDER: process.env.SMS_TEMPLATE_CODE_ACCOUNT_DELETION_REMINDER,
    REDEMPTION_STATUS: process.env.SMS_TEMPLATE_CODE_REDEMPTION_STATUS,
    SECURITY_ACTION: process.env.SMS_TEMPLATE_CODE_SECURITY_ACTION,
    ADVISOR_REPLY: process.env.SMS_TEMPLATE_CODE_ADVISOR_REPLY,
  };
  return templates[template] || null;
}

/**
 * 腾讯云模板参数顺序定义。
 * TemplateParamSet 是位置数组，顺序必须与控制台模板中的变量顺序严格一致，
 * 不能依赖 Object.values 的键序（依赖对象键的插入顺序，属于隐式契约）。
 * 当前模板均为单参数：
 * - LOGIN_CODE：{1} 为验证码
 * - PASSWORD_RESET：{1} 为密码变更时间（安全通知文案）
 * - ADMIN_PASSWORD_RESET：{1} 为密码被管理员重置的时间（安全通知文案）
 * - PHONE_CHANGED：{1} 为手机号变更时间（安全通知文案，发往旧手机号）
 * - ACCOUNT_DELETED：{1} 为注销完成时间（注销回执，发往注销前留存号码）
 * - ACCOUNT_DELETION_REMINDER：{1} 为注销生效时间（到期前 24 小时提醒）
 * 若未来模板改为多参数，在此按模板变量顺序追加键名即可。
 */
const TENCENT_TEMPLATE_PARAM_KEYS: Record<SMSTemplate, string[]> = {
  LOGIN_CODE: ["code"],
  PASSWORD_RESET: ["time"],
  SPENT_REVIEW: ["result"],
  SPENT_SUBMITTED: ["orderNo"],
  ADMIN_PASSWORD_RESET: ["time"],
  PHONE_CHANGED: ["time"],
  ACCOUNT_DELETED: ["time"],
  ACCOUNT_DELETION_REMINDER: ["time"],
  REDEMPTION_STATUS: ["product", "status"],
  SECURITY_ACTION: ["action", "time"],
  ADVISOR_REPLY: ["time"],
};

/**
 * 腾讯云短信
 * 使用 SDK
 */
async function sendTencentSMS(options: SMSParams): Promise<SMSResult> {
  const secretId = process.env.TENCENT_SMS_SECRET_ID;
  const secretKey = process.env.TENCENT_SMS_SECRET_KEY;
  const appId = process.env.TENCENT_SMS_APP_ID;
  const signName = process.env.TENCENT_SMS_SIGN_NAME;

  if (!secretId || !secretKey || !appId || !signName) {
    apiConsole.error("[Tencent SMS] 缺少配置");
    return {
      success: false,
      error: "腾讯云短信服务未配置",
      errorCode: "SMS_CONFIG_MISSING",
      retryable: false,
    };
  }

  const templateId = getTencentTemplateId(options.template);
  if (!templateId) {
    return {
      success: false,
      error: "短信模板未配置",
      errorCode: "SMS_TEMPLATE_MISSING",
      retryable: false,
    };
  }

  try {
    const SmsClient = tencentcloud.v20210111.Client;
    const client = new SmsClient({
      credential: { secretId, secretKey },
      region: "ap-guangzhou",
      profile: {
        signMethod: "HmacSHA256",
        httpProfile: {
          reqMethod: "POST",
          reqTimeout: 30,
          endpoint: "sms.tencentcloudapi.com",
        },
      },
    });

    // 按模板参数顺序显式映射为位置数组，不依赖 Object.values 的键序。
    // 缺失的参数键给空串占位并告警（防御性处理，避免参数错位发送到用户手机）。
    const paramKeys = TENCENT_TEMPLATE_PARAM_KEYS[options.template];
    const templateParams = paramKeys.map((key) => {
      const value = options.params[key];
      if (value === undefined) {
        apiConsole.warn(
          `[Tencent SMS] 模板 ${options.template} 缺少参数键 ${key}，以空串占位，请检查模板变量配置`
        );
        return "";
      }
      return value;
    });

    const countryCode = process.env.SMS_COUNTRY_CODE || "+86";
    const res = await client.SendSms({
      SmsSdkAppId: appId,
      SignName: signName,
      TemplateId: templateId,
      TemplateParamSet: templateParams,
      PhoneNumberSet: [`${countryCode}${options.phone}`],
    });

    if (res.SendStatusSet && res.SendStatusSet[0].Code === "Ok") {
      apiConsole.info("[Tencent SMS] 发送成功:", res.SendStatusSet[0].SerialNo);
      return { success: true, messageId: res.SendStatusSet[0].SerialNo };
    } else {
      // 脱敏后再落日志：SendStatusSet 携带完整手机号（+86 前缀），与全站掩码口径一致
      const failed = res.SendStatusSet?.[0];
      apiConsole.error(
        "[Tencent SMS] 发送失败:",
        failed ? { ...failed, PhoneNumber: maskPhone(failed.PhoneNumber ?? "") } : res
      );
      const errorCode = failed?.Code ?? "UNKNOWN";
      return {
        success: false,
        error: `短信发送失败 (${errorCode})`,
        errorCode,
        retryable: !isPermanentProviderError(errorCode),
      };
    }
  } catch (error: unknown) {
    apiConsole.error("[Tencent SMS] 发送异常:", error);
    return {
      success: false,
      error: "短信发送异常",
      errorCode: "SMS_NETWORK_ERROR",
      retryable: true,
    };
  }
}

/**
 * 获取腾讯云模板ID
 */
function getTencentTemplateId(template: SMSTemplate): string | null {
  const templates: Record<SMSTemplate, string | undefined> = {
    LOGIN_CODE: process.env.TENCENT_SMS_TEMPLATE_ID_LOGIN,
    PASSWORD_RESET: process.env.TENCENT_SMS_TEMPLATE_ID_PASSWORD_RESET,
    SPENT_REVIEW: process.env.TENCENT_SMS_TEMPLATE_ID_SPENT_REVIEW,
    SPENT_SUBMITTED: process.env.TENCENT_SMS_TEMPLATE_ID_SPENT_SUBMITTED,
    ADMIN_PASSWORD_RESET: process.env.TENCENT_SMS_TEMPLATE_ID_ADMIN_PASSWORD_RESET,
    PHONE_CHANGED: process.env.TENCENT_SMS_TEMPLATE_ID_PHONE_CHANGED,
    ACCOUNT_DELETED: process.env.TENCENT_SMS_TEMPLATE_ID_ACCOUNT_DELETED,
    ACCOUNT_DELETION_REMINDER: process.env.TENCENT_SMS_TEMPLATE_ID_ACCOUNT_DELETION_REMINDER,
    REDEMPTION_STATUS: process.env.TENCENT_SMS_TEMPLATE_ID_REDEMPTION_STATUS,
    SECURITY_ACTION: process.env.TENCENT_SMS_TEMPLATE_ID_SECURITY_ACTION,
    ADVISOR_REPLY: process.env.TENCENT_SMS_TEMPLATE_ID_ADVISOR_REPLY,
  };
  return templates[template] || null;
}

/**
 * 发送登录验证码
 */
export async function sendLoginCode(phone: string, code: string): Promise<SMSResult> {
  return sendSMS({
    phone,
    template: "LOGIN_CODE",
    params: { code },
  });
}

/**
 * 生成6位数字验证码
 */
export function generateVerifyCode(): string {
  return randomInt(100000, 1000000).toString();
}
