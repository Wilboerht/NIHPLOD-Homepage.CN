/**
 * 生产运行时配置核查。
 *
 * 运行：npm run check:production-env
 * 非生产环境默认 SKIP；加 --force 可强制检查。
 *
 * 覆盖会直接影响线上可用性的配置：
 * - TRUST_PROXY / TRUST_PROXY_HOPS：否则 getClientIP 生产抛错，所有限流接口 500
 * - RATE_LIMIT_STORAGE：否则 rateLimit 生产抛错
 * - ALI_OSS_PRIVATE_BUCKET / ALLOW_LOCAL_RESUME_STORAGE：简历 PII 存储策略
 * - ENABLE_LOCAL_CRON / CRON_SECRET：通知 Outbox 等定时任务的调度来源，两者都缺失时入队通知永不发送
 */
import dotenv from "dotenv";

dotenv.config({ path: ".env.production.local" });
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env.production" });
dotenv.config({ path: ".env" });

const force = process.argv.includes("--force");
const isProduction = process.env.NODE_ENV === "production";

interface CheckResult {
  status: "PASS" | "WARN" | "SKIP";
  name: string;
  message: string;
}

const results: CheckResult[] = [];

function pass(name: string, message: string) {
  results.push({ status: "PASS", name, message });
}
function warn(name: string, message: string) {
  results.push({ status: "WARN", name, message });
}
function skip(name: string, message: string) {
  results.push({ status: "SKIP", name, message });
}

if (!isProduction && !force) {
  skip("ALL", "NODE_ENV 不是 production；使用 --force 可强制检查");
} else {
  const siteUrl =
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_BASE_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    "";

  if (
    !siteUrl ||
    !/^https:\/\//i.test(siteUrl) ||
    /(^https?:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?$/i.test(siteUrl)
  ) {
    warn(
      "SITE_URL",
      `当前为 ${siteUrl || "(空)"}：生产环境必须使用 https://nihplod.cn，否则 canonical / sitemap / JSON-LD / llms 会全部错误`
    );
  } else {
    pass("SITE_URL", siteUrl);
  }

  if (process.env.TRUST_PROXY === "true") {
    pass("TRUST_PROXY", "已启用可信代理头");
  } else {
    warn(
      "TRUST_PROXY",
      "未设置 true：生产环境 getClientIP 会抛错，所有限流接口将 500（Nginx/ALB 后必须设为 true）"
    );
  }

  const hops = process.env.TRUST_PROXY_HOPS;
  if (hops && /^\d+$/.test(hops)) {
    if (hops === "0") {
      warn("TRUST_PROXY_HOPS", "当前为 0（取 XFF 最后一段）；请确认与反代层数一致");
    } else {
      pass("TRUST_PROXY_HOPS", `反代层数 ${hops}`);
    }
  } else {
    warn("TRUST_PROXY_HOPS", "未设置或非法；建议按实际反代层数配置（Nginx 一层填 1）");
  }

  const storage = process.env.RATE_LIMIT_STORAGE;
  if (storage === "database") {
    pass("RATE_LIMIT_STORAGE", "database（支持多实例）");
  } else if (storage === "memory") {
    warn("RATE_LIMIT_STORAGE", "memory 仅适用于单实例；多实例部署会被绕过");
  } else {
    warn(
      "RATE_LIMIT_STORAGE",
      "未设置 database|memory：生产环境 rateLimit 会抛错，投递/管理端接口将 500"
    );
  }

  if (process.env.ALI_OSS_PRIVATE_BUCKET) {
    const missing = ["ALI_OSS_REGION", "ALI_OSS_ACCESS_KEY_ID", "ALI_OSS_ACCESS_KEY_SECRET"].filter(
      (name) => !process.env[name]
    );
    if (missing.length > 0) {
      warn(
        "ALI_OSS_PRIVATE_BUCKET",
        `已配置私有 bucket，但缺少 ${missing.join(", ")}：私有 OSS 客户端无法初始化，简历上传会 503`
      );
    } else {
      pass("ALI_OSS_PRIVATE_BUCKET", "已配置私有 OSS bucket 与凭证");
    }
  } else if (process.env.ALLOW_LOCAL_RESUME_STORAGE === "true") {
    pass(
      "ALI_OSS_PRIVATE_BUCKET",
      "未配置私有 OSS；已启用本地 private/resumes（需单实例、持久卷和定期备份）"
    );
  } else {
    warn(
      "ALI_OSS_PRIVATE_BUCKET",
      "未配置私有 OSS 且未启用本地存储：简历上传会 503；PII 不允许写入公开存储。"
    );
  }

  const privateBucketReady = Boolean(
    process.env.ALI_OSS_PRIVATE_BUCKET &&
    process.env.ALI_OSS_REGION &&
    process.env.ALI_OSS_ACCESS_KEY_ID &&
    process.env.ALI_OSS_ACCESS_KEY_SECRET
  );
  if (privateBucketReady || process.env.ALLOW_LOCAL_CHAT_MEDIA_STORAGE === "true") {
    pass(
      "SUPPORT_CHAT_IMAGE_STORAGE",
      privateBucketReady
        ? "客服会话图片使用私有 OSS"
        : "客服会话图片使用本地 private/chat-images（需单实例、持久卷和备份）"
    );
  } else {
    warn(
      "SUPPORT_CHAT_IMAGE_STORAGE",
      "未配置可用的私有 OSS 且未启用 ALLOW_LOCAL_CHAT_MEDIA_STORAGE：客服会话图片上传会 503"
    );
  }

  const smsProvider = process.env.SMS_PROVIDER?.trim();
  if (smsProvider !== "aliyun" && smsProvider !== "tencent") {
    warn(
      "SMS_PROVIDER",
      "生产环境必须设置 SMS_PROVIDER=aliyun|tencent；mock/未设置会导致验证码与安全短信不可用"
    );
  } else {
    const required =
      smsProvider === "aliyun"
        ? ["SMS_ACCESS_KEY_ID", "SMS_ACCESS_KEY_SECRET", "SMS_SIGN_NAME"]
        : [
            "TENCENT_SMS_SECRET_ID",
            "TENCENT_SMS_SECRET_KEY",
            "TENCENT_SMS_APP_ID",
            "TENCENT_SMS_SIGN_NAME",
          ];
    const missing = required.filter((name) => !process.env[name]?.trim());
    if (missing.length > 0) {
      warn("SMS_CREDENTIALS", `${smsProvider} 缺少 ${missing.join("、")}，短信发送将失败`);
    } else {
      pass("SMS_CREDENTIALS", `${smsProvider} 短信服务凭证已配置`);
    }
    const loginTemplate =
      smsProvider === "aliyun" ? "SMS_TEMPLATE_CODE_LOGIN" : "TENCENT_SMS_TEMPLATE_ID_LOGIN";
    if (!process.env[loginTemplate]?.trim()) {
      warn(loginTemplate, "未配置登录验证码模板，注册/登录/重置密码短信不可用");
    } else {
      pass(loginTemplate, "登录验证码模板已配置");
    }
  }

  if (process.env.MP_ADVISOR_TEMPLATE_REPLY?.trim()) {
    if (!process.env.MP_ADVISOR_CHAT_PAGE?.trim()) {
      warn(
        "MP_ADVISOR_TEMPLATE_REPLY",
        "已配置顾问回复订阅消息模板，但未配置 MP_ADVISOR_CHAT_PAGE：点击消息可能无法直达会话"
      );
    } else {
      pass("MP_ADVISOR_TEMPLATE_REPLY", "人工顾问回复将发送小程序订阅消息");
    }
  } else {
    skip(
      "MP_ADVISOR_TEMPLATE_REPLY",
      "未配置小程序顾问回复模板：人工回复只做站内/短信触达（如已启用）"
    );
  }
  if (
    process.env.ADVISOR_REPLY_SMS_ENABLED === "true" &&
    !process.env.SMS_TEMPLATE_CODE_ADVISOR_REPLY?.trim() &&
    !process.env.TENCENT_SMS_TEMPLATE_ID_ADVISOR_REPLY?.trim()
  ) {
    warn("ADVISOR_REPLY_SMS_ENABLED", "已开启短信兜底但未配置顾问回复短信模板：短信渠道会被跳过");
  }

  const internalKeysRaw = process.env.INTERNAL_API_KEYS?.trim();
  if (!internalKeysRaw) {
    warn(
      "INTERNAL_API_KEYS",
      "未配置：主站无法签名调用测肤子站内部接口（顾问 AI / 同意撤回同步 / 注销清理都会失败）"
    );
  } else {
    try {
      const parsed = JSON.parse(internalKeysRaw) as Array<{
        project?: string;
        key?: string;
        secret?: string;
      }>;
      if (!Array.isArray(parsed)) throw new Error("not array");
      const projects = parsed.map((item) => item?.project).filter(Boolean) as string[];
      const duplicates = [...new Set(projects.filter((p, i) => projects.indexOf(p) !== i))];
      const hasAdvisor = parsed.some(
        (item) => item?.project === "advisor" && item?.key && item?.secret
      );
      if (duplicates.length > 0) {
        warn(
          "INTERNAL_API_KEYS",
          `存在重复 project（${duplicates.join("、")}）：重复条目会被拒绝加载，可能导致与子站密钥不一致；轮换请用 previousSecrets`
        );
      } else if (!hasAdvisor) {
        warn("INTERNAL_API_KEYS", "缺少 project=advisor 的密钥：主站无法调用测肤子站内部接口");
      } else {
        pass("INTERNAL_API_KEYS", "已配置 advisor 项目密钥且无重复 project");
      }
    } catch {
      warn("INTERNAL_API_KEYS", "不是合法 JSON 数组：内部接口签名密钥无法加载");
    }
  }

  const addressAllowedClients = (process.env.OAUTH_ADDRESS_ALLOWED_CLIENTS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (addressAllowedClients.includes("wechat-mp-skin")) {
    pass("OAUTH_ADDRESS_ALLOWED_CLIENTS", "包含 wechat-mp-skin");
  } else {
    warn(
      "OAUTH_ADDRESS_ALLOWED_CLIENTS",
      "未包含 wechat-mp-skin：测肤小程序收货地址接口会全部 403（用户中心显示「暂不可用」）"
    );
  }

  for (const [name, label] of [
    ["OAUTH_POINTS_REDEEM_ALLOWED_CLIENTS", "积分兑换/售后"],
    ["OAUTH_MALL_PII_ALLOWED_CLIENTS", "兑换记录/物流 PII"],
    ["OAUTH_SPENT_PII_ALLOWED_CLIENTS", "消费补录 PII/凭证"],
  ] as const) {
    const clients = (process.env[name] || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    if (clients.includes("wechat-mp-skin")) {
      pass(name, `包含 wechat-mp-skin（${label}）`);
    } else {
      warn(name, `未包含 wechat-mp-skin：测肤小程序内嵌${label}接口会返回 403`);
    }
  }

  if (process.env.ADVISOR_OAUTH_CLIENT_ID?.trim()) {
    pass("ADVISOR_OAUTH_CLIENT_ID", "已配置（子站微信登录/绑定 exchange 需要）");
  } else {
    warn("ADVISOR_OAUTH_CLIENT_ID", "未配置：子站 H5 微信登录/绑定携带 oauthClientId 时 exchange 会返回 500");
  }

  const mpClientsRaw = process.env.MINIPROGRAM_CLIENTS?.trim();
  const requiredMpScopes = ["profile:write", "phone:write", "password:write", "account:delete"];
  if (!mpClientsRaw) {
    if (process.env.WECHAT_MINIPROGRAM_APP_ID && process.env.WECHAT_MINIPROGRAM_APP_SECRET) {
      pass(
        "MINIPROGRAM_CLIENTS",
        "未配置多小程序列表，使用旧版单小程序变量（仅支持缺省客户端 wechat-mp-skin，无机密 scope 扩展）"
      );
    } else {
      warn(
        "MINIPROGRAM_CLIENTS",
        "未配置（也无 WECHAT_MINIPROGRAM_APP_ID/SECRET 回退）：测肤小程序登录与订阅消息会失败"
      );
    }
  } else {
    try {
      const parsed = JSON.parse(mpClientsRaw) as Array<Record<string, unknown>>;
      const skin = Array.isArray(parsed)
        ? parsed.find((item) => item?.clientId === "wechat-mp-skin")
        : undefined;
      if (!skin) {
        warn("MINIPROGRAM_CLIENTS", "缺少 clientId=wechat-mp-skin 的条目：测肤小程序无法登录");
      } else {
        const appId = typeof skin.appId === "string" ? skin.appId : "";
        const appSecret = typeof skin.appSecret === "string" ? skin.appSecret : "";
        const scopes = Array.isArray(skin.oauthScopes)
          ? (skin.oauthScopes as unknown[]).filter((s): s is string => typeof s === "string")
          : [];
        const problems: string[] = [];
        if (!/^wx[0-9a-f]{16}$/i.test(appId)) problems.push("appId 格式非法");
        if (appSecret.length < 16 || /example|placeholder|replace|your-|xxxx/i.test(appSecret)) {
          problems.push("appSecret 缺失/过短/为示例值");
        }
        const missingScopes = requiredMpScopes.filter((scope) => !scopes.includes(scope));
        if (missingScopes.length > 0) {
          problems.push(`oauthScopes 缺少 ${missingScopes.join("、")}`);
        }
        if (problems.length > 0) {
          warn("MINIPROGRAM_CLIENTS", `wechat-mp-skin 配置不完整：${problems.join("；")}`);
        } else {
          pass("MINIPROGRAM_CLIENTS", "wechat-mp-skin 凭证与写权限 scope 已配置");
        }
      }
    } catch {
      warn("MINIPROGRAM_CLIENTS", "不是合法 JSON 数组：小程序凭证无法解析");
    }
  }

  for (const [name, label] of [
    ["MP_SKIN_TEMPLATE_REPORT_READY", "报告完成通知"],
    ["MP_SKIN_TEMPLATE_RETEST_REMINDER", "复测提醒"],
  ] as const) {
    if (process.env[name]?.trim()) {
      pass(name, `${label}订阅消息模板已配置`);
    } else {
      warn(name, `未配置${label}模板：测肤小程序用户授权订阅后收不到推送`);
    }
  }

  const statusWebhookUrls = (process.env.SSO_STATUS_CHANGE_WEBHOOK_URLS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (statusWebhookUrls.length === 0) {
    skip("SSO_STATUS_CHANGE_WEBHOOK_URLS", "未配置：封禁/注销状态变更不会主动推送到子站");
  } else if (!process.env.SSO_WEBHOOK_SECRET?.trim()) {
    warn(
      "SSO_WEBHOOK_SECRET",
      "已配置 SSO_STATUS_CHANGE_WEBHOOK_URLS 但缺少 SSO_WEBHOOK_SECRET：生产环境会拒绝发送状态 webhook"
    );
  } else {
    pass("SSO_WEBHOOK_SECRET", `状态变更 webhook 签名密钥已配置（${statusWebhookUrls.length} 个目标）`);
  }

  const emailKey = process.env.EMAIL_CREDENTIALS_ENCRYPTION_KEY?.trim();
  if (emailKey) {
    if (emailKey.length < 16) {
      warn("EMAIL_CREDENTIALS_ENCRYPTION_KEY", "长度不足 16 字符，邮箱凭据加密不可用");
    } else {
      pass("EMAIL_CREDENTIALS_ENCRYPTION_KEY", "已配置邮箱凭据加密密钥");
    }
    if (!process.env.ALI_OSS_PRIVATE_BUCKET && process.env.ALLOW_LOCAL_EMAIL_STORAGE !== "true") {
      warn(
        "EMAIL_ATTACHMENT_STORAGE",
        "未配置私有 OSS 且未开启 ALLOW_LOCAL_EMAIL_STORAGE：邮件附件写入会失败"
      );
    }
  } else {
    skip("EMAIL_CREDENTIALS_ENCRYPTION_KEY", "未启用邮件服务（如需共享邮箱收发请配置）");
  }

  if (process.env.STORAGE_MODE === "local") {
    warn("STORAGE_MODE", "local：其他公开上传也写本地磁盘，请确认持久卷/备份");
  }

  if (process.env.ADMIN_TOTP_ENFORCE === "false") {
    warn("ADMIN_TOTP_ENFORCE", "生产环境禁止设置 false：资金类操作将绕过 TOTP");
  } else {
    pass("ADMIN_TOTP_ENFORCE", "资金类操作 TOTP 强制开启");
  }

  const wecomUrlPattern = /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=\S+$/;
  const placeholderPattern = /your-key|example|placeholder/i;
  const checkWecomUrl = (
    name: string,
    value: string | undefined,
    required: boolean,
    missingMessage?: string
  ) => {
    const trimmed = value?.trim();
    if (!trimmed) {
      if (required) {
        warn(name, "未配置：综合管理群将收不到业务通知；请在部署环境配置群机器人 Webhook");
      } else if (missingMessage) {
        warn(name, missingMessage);
      } else {
        skip(name, "未配置（可选群）");
      }
      return;
    }
    if (placeholderPattern.test(trimmed) || !wecomUrlPattern.test(trimmed)) {
      warn(
        name,
        "不是有效的企业微信群机器人 Webhook（应形如 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...）"
      );
      return;
    }
    pass(name, "已配置企业微信群机器人 Webhook");
  };
  checkWecomUrl("WECOM_BOT_WEBHOOK", process.env.WECOM_BOT_WEBHOOK, true);
  checkWecomUrl(
    "WECOM_OPS_WEBHOOK",
    process.env.WECOM_OPS_WEBHOOK,
    false,
    "未配置：积分/兑换/客服/运营提醒不会发运营群，共享邮箱新邮件只发综合管理群"
  );
  checkWecomUrl(
    "WECOM_JOBS_WEBHOOK",
    process.env.WECOM_JOBS_WEBHOOK,
    false,
    "未配置：求职申请不会发企业微信"
  );
  const mainWebhook = process.env.WECOM_BOT_WEBHOOK?.trim();
  const alertsWebhook = process.env.WECOM_ALERTS_WEBHOOK?.trim();
  if (alertsWebhook && mainWebhook && alertsWebhook === mainWebhook) {
    warn(
      "WECOM_ALERTS_WEBHOOK",
      "与综合管理群 Webhook 相同：系统/审计告警会被视为未配置，不会进入综合管理群"
    );
  } else {
    checkWecomUrl(
      "WECOM_ALERTS_WEBHOOK",
      process.env.WECOM_ALERTS_WEBHOOK,
      false,
      "未配置：系统告警/安全审计仅保留站内告警，不会发企业微信技术告警群"
    );
  }

  if (process.env.WECOM_REDACT_PII === "false") {
    warn("WECOM_REDACT_PII", "已关闭手机号脱敏：请确认企业微信各群成员范围与数据权限");
  } else {
    pass("WECOM_REDACT_PII", "默认脱敏（留言/求职手机号）");
  }

  // 通知 Outbox 依赖每分钟一次的真实调度；两种调度方式都缺失时入队通知永不发送
  if (process.env.ENABLE_LOCAL_CRON === "true") {
    pass("CRON_SCHEDULE", "ENABLE_LOCAL_CRON=true：进程内调度（含通知 Outbox worker）");
  } else if (process.env.CRON_SECRET) {
    pass(
      "CRON_SCHEDULE",
      "已配置 CRON_SECRET：请确认外部调度器每分钟调用 POST /api/cron/run（通知 Outbox 依赖该频率）"
    );
  } else {
    warn(
      "CRON_SCHEDULE",
      "ENABLE_LOCAL_CRON 非 true 且未配置 CRON_SECRET：通知 Outbox 等定时任务不会执行，入队通知永不发送"
    );
  }
}

for (const result of results) {
  const label = result.status.padEnd(4);
  console.log(`[${label}] ${result.name}: ${result.message}`);
}

const hasWarnings = results.some((result) => result.status === "WARN");
if (hasWarnings) {
  console.log("\n存在 WARN 项，请按提示核对生产环境配置。");
}

const hasCritical = results.some(
  (result) =>
    result.status === "WARN" &&
    (result.name === "TRUST_PROXY" ||
      result.name === "RATE_LIMIT_STORAGE" ||
      result.name === "SITE_URL" ||
      result.name === "WECOM_BOT_WEBHOOK" ||
      result.name === "SMS_PROVIDER" ||
      result.name === "ADMIN_TOTP_ENFORCE" ||
      result.name === "INTERNAL_API_KEYS" ||
      result.name === "MINIPROGRAM_CLIENTS" ||
      result.name === "OAUTH_ADDRESS_ALLOWED_CLIENTS" ||
      result.name === "SSO_WEBHOOK_SECRET")
);
if (hasCritical) process.exitCode = 1;
