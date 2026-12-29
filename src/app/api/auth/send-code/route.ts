/**
 * 发送短信验证码 API
 * POST /api/auth/send-code
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendLoginCode, generateVerifyCode, hashVerifyCode } from "@/lib/sms";
import { z } from "zod";
import { rateLimit, getClientIP as getClientIPFromRateLimit } from "@/lib/ratelimit";
import { BODY_LIMITS } from "@/lib/body-limits";
import {
  invalidJsonResponse,
  isBodyTooLargeError,
  isInvalidJsonError,
  payloadTooLargeResponse,
  readJsonBody,
} from "@/lib/request-body";
import { getSubsiteProxiedClientIP } from "@/lib/client-ip";
import { logAuthEvent } from "@/lib/auth-logger";
import { apiConsole } from "@/lib/logger";
import { verifyUserToken, verifyWechatBindToken } from "@/lib/jwt";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { hasBrowserOrigin } from "@/lib/request-origin";
import { verifyCaptchaToken } from "@/lib/captcha";
import { SMS_CODE_REQUEST_ACCEPTED_MESSAGE, WECHAT_BIND_COOKIE_NAME } from "@/types/auth";
import { getSmsFailureDetails, recordSmsCodeAccepted } from "@/lib/sms-delivery";

// 请求参数验证
const sendCodeSchema = z.object({
  phone: z.string().regex(/^1[3-9]\d{9}$/, "请输入正确的手机号"),
  // bind：微信绑定专用发码通道（官网绑定页读 Cookie，小程序等无 Cookie 环境传 bindToken）
  type: z.enum(["login", "register", "reset", "bind"]).default("login"),
  /** 绑定通道凭证（可选）：小程序等无 Cookie 环境通过 body 传递，优先于 Cookie */
  bindToken: z.string().max(4096).optional(),
  /** PoW 人机验证 token：官网浏览器流程必填；小程序/子站代理等豁免通道可不传 */
  captchaToken: z.string().max(64).optional(),
});

// 验证码有效期（分钟）
const CODE_EXPIRE_MINUTES = 5;
// 发送间隔（秒）
const SEND_INTERVAL_SECONDS = 60;
// 每小时最多发送次数
const MAX_SEND_PER_HOUR = 5;

// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  // 子站 BFF 代理（smart.nihplod.cn 等）以服务器到服务器方式转发请求：
  // 仅当 X-Subsite-Proxy-Key 与 SUBSITE_PROXY_KEY 匹配时才信任其透传的 XFF
  // 客户端 IP，否则所有子站用户会共享子站服务器 IP 这一个限流桶，
  // 且 SmsCode.ipAddress 记录错误导致 IP 绑定校验误报
  const subsiteProxiedIP = getSubsiteProxiedClientIP(request);
  const ip = subsiteProxiedIP ?? getClientIPFromRateLimit(request);

  // 1. 全局 IP 频率限制 (防止大规模短信轰炸)
  const ipLimit = await rateLimit(ip, "form"); // 使用 form 级别的限制 (1分钟10次)
  if (!ipLimit.success) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "TOO_MANY_REQUESTS",
          message: "请求过于频繁，请稍后再试",
        },
      },
      { status: 429 }
    );
  }

  try {
    const body = await readJsonBody(request, BODY_LIMITS.authJson);

    // 参数验证
    const result = sendCodeSchema.safeParse(body);

    // CSRF 校验：type=bind（小程序「关联官网账户」发码通道）豁免 —— 小程序无 Cookie，
    // 无法完成双提交校验。豁免前提：请求不得携带浏览器来源头 —— 小程序 wx.request 可能
    // 携带 `https://servicewechat.com/...` Referer（由 hasBrowserOrigin 识别为原生请求）；
    // 浏览器发起的跨站 POST（含 text/plain 简单请求）强制携带 Origin 或非小程序 Referer，
    // 因此携带浏览器来源头的 bind 请求仍走 CSRF 校验，杜绝跨站滥用该豁免发短信/枚举账户。
    // 豁免安全性由短信验证码本身（攻击者无法获取）+ 60 秒发送间隔 /
    // 每小时 5 次 / IP 限流保证，与 /api/auth/wechat/bind 对 bindToken 通道的豁免逻辑同理。
    // 其余 type（浏览器场景）保持强制双提交校验。
    const browserOrigin = hasBrowserOrigin(request);
    // 子站 BFF（Bearer 鉴权）代理发码：跨站请求无法携带自定义 Authorization 头
    //（非简单请求会触发预检并被 CORS 拦截），因此 Bearer 请求天然免疫 CSRF
    //（与 withUserAuth 对 Bearer 免 CSRF 的口径一致）；额外要求手机号与 token 所有者一致、
    // 且账户为 ACTIVE，避免被用于给任意号码发码/枚举账户。
    let bearerOwnedPhone = false;
    const authHeader = request.headers.get("authorization");
    if (!browserOrigin && result.success && authHeader?.startsWith("Bearer ")) {
      const payload = await verifyUserToken(authHeader.slice("Bearer ".length));
      if (payload?.id) {
        const owner = await prisma.user.findUnique({
          where: { id: payload.id },
          select: { phone: true, status: true },
        });
        bearerOwnedPhone = owner?.status === "ACTIVE" && owner?.phone === result.data.phone;
      }
    }
    const csrfExempt =
      (result.success && result.data.type === "bind" && !browserOrigin) || bearerOwnedPhone;
    if (!csrfExempt && !validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "INVALID_PARAMS",
            message: result.error.issues[0]?.message || "参数错误",
          },
        },
        { status: 400 }
      );
    }

    // PoW 人机验证：官网浏览器流程必须携带一次性 token（防脚本批量刷短信）。
    // 豁免口径 = CSRF 豁免（小程序 bind、Bearer 本人发码）+ 子站 BFF 代理
    //（子站登录页未接入 PoW，其滥用由子站自身风控 + 上方 IP/手机号限流兜底）
    const captchaExempt = csrfExempt || subsiteProxiedIP !== null;
    if (!captchaExempt) {
      const captchaResult = await verifyCaptchaToken(result.data.captchaToken);
      if (!captchaResult.ok) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: captchaResult.reason === "missing" ? "CAPTCHA_REQUIRED" : "CAPTCHA_INVALID",
              message: "人机验证失败，请重试",
            },
          },
          { status: 403 }
        );
      }
    }

    const { phone, type } = result.data;

    // 绑定必须验证手机号归属，bind 对已注册/未注册号码都可真实发码；
    // 请求需具备以下凭证之一，缺失或失效时明确提示重新授权：
    //   1) 有效 bindToken（官网绑定页 Cookie / 小程序 body）—— 已完成微信授权
    //   2) Bearer 用户 token 且目标手机号即 token 所有者本人（子站 BFF/小程序代理发码）
    let bindHasAuthContext = false;
    if (type === "bind") {
      const bindToken =
        result.data.bindToken || request.cookies.get(WECHAT_BIND_COOKIE_NAME)?.value;
      if (bindToken) {
        bindHasAuthContext = Boolean(await verifyWechatBindToken(bindToken));
      }
      if (!bindHasAuthContext) bindHasAuthContext = bearerOwnedPhone;
      // 子站 BFF 已通过专用代理密钥认证，可代表子站绑定流程发送真实验证码。
      if (subsiteProxiedIP !== null) bindHasAuthContext = true;
    }

    // 生产环境短信通道必须为真实 provider：SMS_PROVIDER 为 mock/未设置/未知值时短信
    // 实际发不出去，若返回成功会让前端谎称"验证码已发送"，用户永远等不到验证码。
    // 在生成验证码和写入发送记录之前短路返回 503；开发环境 mock 行为不变。
    const smsProvider = process.env.SMS_PROVIDER;
    if (
      process.env.NODE_ENV === "production" &&
      smsProvider !== "aliyun" &&
      smsProvider !== "tencent"
    ) {
      apiConsole.error(
        `[SendCode] 生产环境 SMS_PROVIDER 无效（${smsProvider ?? "未设置"}），短信服务不可用`
      );
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "SMS_UNAVAILABLE",
            message: "短信服务暂不可用",
          },
        },
        { status: 503 }
      );
    }

    // 检查发送频率
    const oneMinuteAgo = new Date(Date.now() - SEND_INTERVAL_SECONDS * 1000);
    const recentCode = await prisma.smsCode.findFirst({
      where: {
        phone,
        type,
        createdAt: { gte: oneMinuteAgo },
      },
      orderBy: { createdAt: "desc" },
    });

    if (recentCode) {
      const waitSeconds = Math.ceil(
        (recentCode.createdAt.getTime() + SEND_INTERVAL_SECONDS * 1000 - Date.now()) / 1000
      );
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "TOO_FREQUENT",
            message: `请${waitSeconds}秒后重试`,
          },
        },
        { status: 429 }
      );
    }

    // 检查每小时发送次数
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const hourlyCount = await prisma.smsCode.count({
      where: {
        phone,
        createdAt: { gte: oneHourAgo },
      },
    });

    if (hourlyCount >= MAX_SEND_PER_HOUR) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "RATE_LIMITED",
            message: "发送次数过多，请稍后再试",
          },
        },
        { status: 429 }
      );
    }

    const userExists = await prisma.user.findUnique({
      where: { phone },
      select: { id: true },
    });

    if (type === "register" && userExists) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "PHONE_EXISTS", message: "该手机号已注册，请直接登录" },
        },
        { status: 409 }
      );
    }

    if ((type === "login" || type === "reset") && !userExists) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "PHONE_NOT_REGISTERED", message: "该手机号未注册，请先完成注册" },
        },
        { status: 404 }
      );
    }

    if (type === "bind" && !bindHasAuthContext) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "BIND_AUTH_REQUIRED",
            message: "绑定授权已失效，请重新完成微信授权或登录本人账号后重试",
          },
        },
        { status: 401 }
      );
    }

    // 只有通过参数、人机验证和业务准入的请求才消耗每日额度
    const ipDailyLimit = await rateLimit(`sms-ip:${ip}`, "sms-daily-ip");
    if (!ipDailyLimit.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "TOO_MANY_REQUESTS", message: "请求过于频繁，请稍后再试" },
        },
        { status: 429 }
      );
    }
    const phoneDailyLimit = await rateLimit(`sms-phone:${phone}`, "sms-daily-phone");
    if (!phoneDailyLimit.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "RATE_LIMITED", message: "发送次数过多，请稍后再试" },
        },
        { status: 429 }
      );
    }

    // 生成验证码
    const code = generateVerifyCode();
    if (process.env.NODE_ENV === "development") {
      apiConsole.debug(`[DEV-SMS] 手机: ${phone} | 类型: ${type} | 验证码: ${code}`);
    }
    const expiresAt = new Date(Date.now() + CODE_EXPIRE_MINUTES * 60 * 1000);
    const codeHash = hashVerifyCode(phone, code, type);

    // 将同 phone+type 的旧未使用验证码标记为已使用（确保 partial unique index 约束）
    await prisma.smsCode.updateMany({
      where: { phone, type, used: false },
      data: { used: true },
    });

    // 先入库再发短信：入库占用 slot，阻止并发请求通过冷却检查
    // 入库失败（唯一约束冲突）说明并发请求已占用，这是正确的竞态防护
    const createdCode = await prisma.smsCode.create({
      data: {
        phone,
        codeHash,
        type,
        expiresAt,
        ipAddress: ip,
      },
    });

    // 发送短信
    const smsResult = await sendLoginCode(phone, code);

    if (!smsResult.success) {
      // 仅删除本次记录，释放冷却和小时配额；并发请求的记录不受影响。
      apiConsole.error("[SendCode] 短信发送失败:", smsResult.error);
      await prisma.smsCode.deleteMany({ where: { id: createdCode.id } });
      const failure = getSmsFailureDetails(smsResult);
      return NextResponse.json(
        { success: false, error: { code: failure.code, message: failure.message } },
        { status: failure.status }
      );
    }

    await recordSmsCodeAccepted(createdCode.id, smsResult);
    logAuthEvent("send_sms_code", {
      identifier: phone,
      success: true,
      type,
      ip,
      provider: smsResult.provider,
      providerMessageId: smsResult.messageId,
    });

    return NextResponse.json({
      success: true,
      data: {
        expiresIn: CODE_EXPIRE_MINUTES * 60, // 秒
        message: SMS_CODE_REQUEST_ACCEPTED_MESSAGE,
      },
    });
  } catch (error) {
    if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
    if (isInvalidJsonError(error)) return invalidJsonResponse();
    // 并发请求导致的唯一约束冲突 → 返回友好提示（并发请求中只有一个能成功）
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code: string }).code === "P2002"
    ) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "TOO_FREQUENT",
            message: "操作过于频繁，请稍后重试",
          },
        },
        { status: 429 }
      );
    }
    apiConsole.error("[SendCode] 异常:", error);
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "服务暂时不可用，请稍后重试",
        },
      },
      { status: 500 }
    );
  }
}
