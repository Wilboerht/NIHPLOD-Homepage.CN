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
    warn(
      "ADVISOR_REPLY_SMS_ENABLED",
      "已开启短信兜底但未配置顾问回复短信模板：短信渠道会被跳过"
    );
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
    "未配置：运营提醒、BA 证书不会发运营群，共享邮箱新邮件只发综合管理群"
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
      result.name === "ADMIN_TOTP_ENFORCE")
);
if (hasCritical) process.exitCode = 1;
