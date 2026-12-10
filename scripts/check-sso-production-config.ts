/**
 * SSO 生产配置核查脚本
 *
 * 逐项核对 docs/sso-deployment.md 第 2 节的强制环境变量，输出 PASS / FAIL / SKIP 清单，
 * 任一项 FAIL 时以退出码 1 结束（可用于 CI / 发布前检查）。
 *
 * 运行方式：npm run check:sso-config
 * 加载 .env / .env.local / .env.production / .env.production.local（覆盖服务器只使用 .env 的部署方式）；
 * 生产环境也可直接以系统环境变量运行（dotenv 不覆盖已设置的变量，先加载的优先生效）。
 */
import dotenv from "dotenv";
import { createPrivateKey, createPublicKey } from "crypto";
import { parseMiniprogramClientsEnv } from "@/lib/miniprogram-clients";

// 加载环境变量：dotenv 不覆盖已设置的变量，先加载的优先；
// 按 Next.js 优先级从高到低依次加载（.env.production.local → .env.local → .env.production → .env），
// 使最终生效值与 Next.js 运行时一致
dotenv.config({ path: ".env.production.local" });
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env.production" });
dotenv.config({ path: ".env" });

// 与 src/lib/jwt.ts 的 MIN_SECRET_LENGTH 保持一致
const MIN_SECRET_LENGTH = 32;

interface CheckResult {
  status: "PASS" | "FAIL" | "SKIP";
  /** 检查项名称 */
  name: string;
  /** 检查结论说明 */
  message: string;
  /** FAIL 时的修复建议 */
  fix?: string;
}

const results: CheckResult[] = [];

function check(result: CheckResult): void {
  results.push(result);
}

// ============================================
// 1. 7 个 JWT Secret：必须存在且不少于 32 字符
//    （清单以 src/lib/jwt.ts 启动时校验为准，缺失时应用无法启动）
// ============================================

const JWT_SECRETS = [
  "JWT_ADMIN_SECRET",
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
  "JWT_WECHAT_BIND_SECRET",
  "JWT_WECHAT_EXCHANGE_SECRET",
  "JWT_ID_TOKEN_SECRET",
  "JWT_LOGOUT_SECRET",
] as const;

for (const name of JWT_SECRETS) {
  const value = process.env[name];
  if (!value) {
    check({
      status: "FAIL",
      name,
      message: "未配置，应用启动时会直接报错",
      fix: "生成强随机密钥：openssl rand -hex 32，写入环境变量后重启",
    });
  } else if (value.length < MIN_SECRET_LENGTH) {
    check({
      status: "FAIL",
      name,
      message: `长度不足（当前 ${value.length} 字符，要求 ≥ ${MIN_SECRET_LENGTH}）`,
      fix: "替换为不少于 32 字符的强随机串：openssl rand -hex 32",
    });
  } else {
    check({ status: "PASS", name, message: "已配置且长度达标" });
  }
}

// ============================================
// 2. RS256 密钥对：生产环境必须配置私钥（SDK 拒绝 HS256 token）
//    对应的 *_PREV_PUBLIC_KEY 轮换变量为可选，不配置不算 FAIL（标 SKIP）
// ============================================

const RS256_PRIVATE_KEYS = [
  { name: "JWT_ACCESS_PRIVATE_KEY", usage: "OAuth access_token RS256 签名" },
  { name: "JWT_ID_TOKEN_PRIVATE_KEY", usage: "OIDC id_token RS256 签名" },
  { name: "JWT_LOGOUT_TOKEN_PRIVATE_KEY", usage: "Backchannel logout token RS256 签名" },
] as const;

for (const { name, usage } of RS256_PRIVATE_KEYS) {
  if (process.env[name]) {
    check({ status: "PASS", name, message: `已配置（${usage}）` });
  } else {
    check({
      status: "FAIL",
      name,
      message: `未配置（${usage}）`,
      fix: "生成密钥对：npm run generate:oauth-rs256-keys，将输出的单行 .env 值写入环境变量",
    });
  }
}

const RS256_PREV_PUBLIC_KEYS = [
  "JWT_OAUTH_ACCESS_PREV_PUBLIC_KEY",
  "JWT_OAUTH_ID_TOKEN_PREV_PUBLIC_KEY",
  "JWT_LOGOUT_TOKEN_PREV_PUBLIC_KEY",
] as const;

for (const name of RS256_PREV_PUBLIC_KEYS) {
  if (process.env[name]) {
    check({ status: "PASS", name, message: "已配置（密钥轮换过渡期上一代公钥）" });
  } else {
    check({
      status: "SKIP",
      name,
      message: "未配置（可选项，仅在密钥轮换过渡期需要）",
    });
  }
}

// ============================================
// 3. ALLOW_HS256_FALLBACK：生产环境禁止为 true
//    （长期开启会让 HS256 secret 泄露即可伪造 access/id/logout token）
// ============================================

const hs256Fallback = process.env.ALLOW_HS256_FALLBACK;
if (hs256Fallback === "true") {
  check({
    status: "FAIL",
    name: "ALLOW_HS256_FALLBACK",
    message: "当前为 true，RS256 验证失败会回退 HS256，仅限密钥迁移过渡期临时启用",
    fix: "过渡期结束后改为 false（或删除该变量），并确认上方三套 RS256 私钥均已配置",
  });
} else {
  check({
    status: "PASS",
    name: "ALLOW_HS256_FALLBACK",
    message: "未启用 HS256 回退（未设置或非 true）",
  });
}

// ============================================
// 4. TOKEN_BLACKLIST_STORAGE：多实例部署必须为 database
// ============================================

const blacklistStorage = process.env.TOKEN_BLACKLIST_STORAGE;
if (blacklistStorage === "database") {
  check({
    status: "PASS",
    name: "TOKEN_BLACKLIST_STORAGE",
    message: "已为 database，多实例共享撤销状态",
  });
} else {
  check({
    status: "FAIL",
    name: "TOKEN_BLACKLIST_STORAGE",
    message: `当前为 ${blacklistStorage ?? "未设置（默认 memory）"}，多实例时各实例黑名单不互通，撤销无法即时生效`,
    fix: "设置为 TOKEN_BLACKLIST_STORAGE=database",
  });
}

// ============================================
// 5. RATE_LIMIT_STORAGE：必须显式配置（防止限流被多实例绕过）
// ============================================

const rateLimitStorage = process.env.RATE_LIMIT_STORAGE;
const appReplicas = Number(process.env.APP_REPLICAS ?? "1");
const validRateLimitStorage =
  rateLimitStorage === "database" ||
  (rateLimitStorage === "memory" && Number.isInteger(appReplicas) && appReplicas <= 1);
if (validRateLimitStorage) {
  check({
    status: "PASS",
    name: "RATE_LIMIT_STORAGE",
    message: `已配置为 ${rateLimitStorage}（APP_REPLICAS=${appReplicas}）`,
  });
} else {
  check({
    status: "FAIL",
    name: "RATE_LIMIT_STORAGE",
    message: `无效或不适合当前实例数：${rateLimitStorage ?? "未设置"}（APP_REPLICAS=${process.env.APP_REPLICAS ?? "1"}）`,
    fix: "多实例设置 RATE_LIMIT_STORAGE=database；仅单实例可显式使用 memory",
  });
}

// ============================================
// 6. LOGIN_ATTEMPT_HMAC_KEY：登录尝试标识符 HMAC 密钥
//    （无盐 SHA-256 可被彩虹表还原手机号，见 src/lib/auth-security.ts）
// ============================================

const loginAttemptKey = process.env.LOGIN_ATTEMPT_HMAC_KEY;
if (!loginAttemptKey) {
  check({
    status: "FAIL",
    name: "LOGIN_ATTEMPT_HMAC_KEY",
    message: "未配置，应用启动时会直接报错",
    fix: "生成强随机密钥：openssl rand -hex 32，写入环境变量后重启",
  });
} else if (loginAttemptKey.length < MIN_SECRET_LENGTH) {
  check({
    status: "FAIL",
    name: "LOGIN_ATTEMPT_HMAC_KEY",
    message: `长度不足（当前 ${loginAttemptKey.length} 字符，要求 ≥ ${MIN_SECRET_LENGTH}）`,
    fix: "替换为不少于 32 字符的强随机串：openssl rand -hex 32",
  });
} else {
  check({
    status: "PASS",
    name: "LOGIN_ATTEMPT_HMAC_KEY",
    message: "已配置且长度达标",
  });
}

// ============================================
// 7. 其他启动/运行必需项
// ============================================

// NEXT_PUBLIC_APP_URL：ISSuer / OIDC Discovery 依赖的公网地址（src/lib/jwt.ts 启动校验）
const appUrl = process.env.NEXT_PUBLIC_APP_URL;
if (!appUrl) {
  check({
    status: "FAIL",
    name: "NEXT_PUBLIC_APP_URL",
    message: "未配置，应用启动时会直接报错，且 OIDC Discovery/issuer 失效",
    fix: "设置为公网地址，如 https://nihplod.cn",
  });
} else {
  try {
    const parsed = new URL(appUrl);
    if (parsed.protocol !== "https:") {
      check({
        status: "FAIL",
        name: "NEXT_PUBLIC_APP_URL",
        message: `必须为 https 公网地址（当前 ${parsed.protocol}//${parsed.host}）`,
        fix: "改为 https:// 开头的公网地址，如 https://nihplod.cn",
      });
    } else if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
      check({
        status: "FAIL",
        name: "NEXT_PUBLIC_APP_URL",
        message: "不能为 localhost（子项目 Discovery 会拿到不可达地址）",
        fix: "改为公网域名，如 https://nihplod.cn",
      });
    } else if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
      check({
        status: "FAIL",
        name: "NEXT_PUBLIC_APP_URL",
        message: "必须是纯 origin，不能带路径/查询/fragment（否则 issuer 与所有端点 URL 会拼错）",
        fix: "改为 https://nihplod.cn（不要附加 /api 或路径）",
      });
    } else {
      check({ status: "PASS", name: "NEXT_PUBLIC_APP_URL", message: `已配置：${parsed.origin}` });
    }
  } catch {
    check({
      status: "FAIL",
      name: "NEXT_PUBLIC_APP_URL",
      message: "不是合法 URL",
      fix: "改为 https:// 开头的公网地址，如 https://nihplod.cn",
    });
  }
}

// SMS_CODE_HMAC_KEY：src/lib/server-init.ts 启动强校验
const smsCodeKey = process.env.SMS_CODE_HMAC_KEY;
if (!smsCodeKey) {
  check({
    status: "FAIL",
    name: "SMS_CODE_HMAC_KEY",
    message: "未配置，应用启动时会直接报错（验证码 HMAC 密钥）",
    fix: "生成强随机密钥：openssl rand -hex 32",
  });
} else if (smsCodeKey.length < MIN_SECRET_LENGTH) {
  check({
    status: "FAIL",
    name: "SMS_CODE_HMAC_KEY",
    message: `长度不足（当前 ${smsCodeKey.length} 字符，要求 ≥ ${MIN_SECRET_LENGTH}）`,
    fix: "替换为不少于 32 字符的强随机串：openssl rand -hex 32",
  });
} else {
  check({ status: "PASS", name: "SMS_CODE_HMAC_KEY", message: "已配置且长度达标" });
}

// TRUST_PROXY：生产环境缺失时 src/lib/client-ip.ts 会在请求时抛错（限流全部失效）
const trustProxy = process.env.TRUST_PROXY;
if (trustProxy === "true") {
  const hops = process.env.TRUST_PROXY_HOPS;
  const hopsRaw = hops === undefined || hops === "" ? 0 : Number(hops);
  // hops 必须为非负整数：非法值会让 client-ip 在 XFF 条目不足时 fail-closed
  // 返回 unknown（全局限流桶），且历史实现会把越界 hops 钳制到可伪造的最左条目
  if (!Number.isInteger(hopsRaw) || hopsRaw < 0) {
    check({
      status: "FAIL",
      name: "TRUST_PROXY_HOPS",
      message: `非法值：${hops ?? "(未设置)"}，必须为非负整数`,
      fix: "按实际反向代理层数设置 TRUST_PROXY_HOPS（例如单层 Nginx 为 1；仅本机直连为 0）",
    });
  } else {
    check({
      status: "PASS",
      name: "TRUST_PROXY",
      message:
        `已启用（TRUST_PROXY_HOPS=${hops ?? "0"}：取 XFF 从右往左第 ${hopsRaw > 0 ? hopsRaw : "1（最近端）"} 个条目）` +
        "。请按实际反向代理层数核对；XFF 条目少于配置层数时取 IP 将 fail-closed 为 unknown（全局限流桶）。",
    });
  }
} else {
  check({
    status: "FAIL",
    name: "TRUST_PROXY",
    message: "未设置或非 true，生产环境请求时会抛错，IP 限流不可用",
    fix: "设置为 TRUST_PROXY=true，并按实际反向代理层数配置 TRUST_PROXY_HOPS",
  });
}

// ============================================
// 8. 其余启动/运行强依赖项
// ============================================

// RS256 公钥：jwt.ts / server-init.ts 生产强校验（只配私钥会启动失败）
for (const name of ["JWT_ACCESS_PUBLIC_KEY", "JWT_ID_TOKEN_PUBLIC_KEY"] as const) {
  if (process.env[name]) {
    check({ status: "PASS", name, message: "已配置（RS256 验签公钥）" });
  } else {
    check({
      status: "FAIL",
      name,
      message: "未配置，生产启动会直接报错（RS256 密钥对必须同时配置私钥与公钥）",
      fix: "运行 npm run generate:oauth-rs256-keys 生成完整密钥对",
    });
  }
}

// RSA 密钥不能只做存在性检查：PEM 损坏、公私钥不匹配或 kid 冲突会让线上验签失败。
const rsaPairs = [
  { name: "ACCESS", privateKey: "JWT_ACCESS_PRIVATE_KEY", publicKey: "JWT_ACCESS_PUBLIC_KEY" },
  {
    name: "ID_TOKEN",
    privateKey: "JWT_ID_TOKEN_PRIVATE_KEY",
    publicKey: "JWT_ID_TOKEN_PUBLIC_KEY",
  },
  {
    name: "LOGOUT_TOKEN",
    privateKey: "JWT_LOGOUT_TOKEN_PRIVATE_KEY",
    publicKey: "JWT_LOGOUT_TOKEN_PUBLIC_KEY",
  },
  {
    name: "ADVISOR_ADMIN_SSO",
    privateKey: "ADVISOR_ADMIN_SSO_PRIVATE_KEY",
    publicKey: "ADVISOR_ADMIN_SSO_PUBLIC_KEY",
  },
] as const;
for (const pair of rsaPairs) {
  const privateRaw = process.env[pair.privateKey];
  const publicRaw = process.env[pair.publicKey];
  if (!privateRaw || !publicRaw) continue;
  try {
    const privateKey = createPrivateKey(privateRaw.replace(/\\n/g, "\n"));
    const derived = createPublicKey(privateKey).export({ format: "der", type: "spki" });
    const configured = createPublicKey(publicRaw.replace(/\\n/g, "\n")).export({
      format: "der",
      type: "spki",
    });
    if (!derived.equals(configured)) throw new Error("PUBLIC_KEY_MISMATCH");
    check({
      status: "PASS",
      name: `${pair.name}_RSA_KEY_PAIR`,
      message: "PEM 可解析，公私钥匹配",
    });
  } catch {
    check({
      status: "FAIL",
      name: `${pair.name}_RSA_KEY_PAIR`,
      message: "PEM 无法解析或公私钥不匹配",
      fix: "重新生成完整密钥对并同步配置私钥与公钥；不要在日志中输出密钥内容",
    });
  }
}

const kidEntries = [
  {
    current: process.env.JWT_OAUTH_ACCESS_KID || "access-token-rs256-v1",
    previous: process.env.JWT_OAUTH_ACCESS_PREV_KID || "access-token-rs256-v0",
    hasPrevious: !!process.env.JWT_OAUTH_ACCESS_PREV_PUBLIC_KEY,
  },
  {
    current: process.env.JWT_OAUTH_ID_TOKEN_KID || "id-token-rs256-v1",
    previous: process.env.JWT_OAUTH_ID_TOKEN_PREV_KID || "id-token-rs256-v0",
    hasPrevious: !!process.env.JWT_OAUTH_ID_TOKEN_PREV_PUBLIC_KEY,
  },
  {
    current: process.env.JWT_LOGOUT_TOKEN_KID || "logout-token-rs256-v1",
    previous: process.env.JWT_LOGOUT_TOKEN_PREV_KID || "logout-token-rs256-v0",
    hasPrevious: !!process.env.JWT_LOGOUT_TOKEN_PREV_PUBLIC_KEY,
  },
  {
    current: process.env.ADVISOR_ADMIN_SSO_KID || "advisor-admin-rs256-v1",
    previous: process.env.ADVISOR_ADMIN_SSO_PREV_KID || "advisor-admin-rs256-v0",
    hasPrevious: !!process.env.ADVISOR_ADMIN_SSO_PREV_PUBLIC_KEY,
  },
];
const kids = kidEntries.flatMap((entry) =>
  entry.hasPrevious ? [entry.current, entry.previous] : [entry.current]
);
const duplicateKids = [...new Set(kids.filter((kid, index) => kids.indexOf(kid) !== index))];
check({
  status: duplicateKids.length > 0 ? "FAIL" : "PASS",
  name: "JWKS_KID_UNIQUENESS",
  message:
    duplicateKids.length > 0
      ? `存在重复 kid：${duplicateKids.join(", ")}，验证方可能选错公钥`
      : "当前及上一代 JWKS kid 均唯一",
  ...(duplicateKids.length > 0 ? { fix: "为每把当前/历史公钥配置互不相同的 kid 后重启" } : {}),
});

// TOTP_ENCRYPTION_KEY：admin TOTP setup/verify/资金操作运行期强依赖
if (!process.env.TOTP_ENCRYPTION_KEY) {
  check({
    status: "FAIL",
    name: "TOTP_ENCRYPTION_KEY",
    message: "未配置，TOTP 二次验证与资金类操作会运行期抛错",
    fix: "生成强随机密钥：openssl rand -hex 32",
  });
} else {
  check({ status: "PASS", name: "TOTP_ENCRYPTION_KEY", message: "已配置" });
}

// DATABASE_SSL_CA：生产直连非本地库时 prisma.ts 启动强校验
const dbUrl = process.env.DATABASE_URL || "";
const dbIsLocal =
  dbUrl.includes("//localhost") ||
  dbUrl.includes("//127.0.0.1") ||
  dbUrl.includes("@localhost") ||
  dbUrl.includes("@127.0.0.1");
if (dbIsLocal) {
  check({ status: "PASS", name: "DATABASE_SSL_CA", message: "本地数据库，无需 CA（跳过）" });
} else if (process.env.DATABASE_SSL_CA) {
  check({ status: "PASS", name: "DATABASE_SSL_CA", message: "已配置 CA 证书路径" });
} else {
  check({
    status: "FAIL",
    name: "DATABASE_SSL_CA",
    message: "生产环境非本地数据库缺少 CA 证书路径，Prisma 启动会直接报错",
    fix: "配置 DATABASE_SSL_CA 指向 CA 证书文件绝对路径",
  });
}

// 补录凭证存储：未配置私有 bucket 时生产上传 fail-closed（凭证含 PII）
const privateBucket = process.env.ALI_OSS_PRIVATE_BUCKET;
const allowPublicProof = process.env.ALLOW_PUBLIC_SPENT_PROOF_STORAGE === "true";
const allowLocalProof = process.env.ALLOW_LOCAL_SPENT_PROOF_STORAGE === "true";
if (privateBucket) {
  check({ status: "PASS", name: "ALI_OSS_PRIVATE_BUCKET", message: "已配置私有凭证 bucket" });
} else if (allowLocalProof) {
  check({
    status: "PASS",
    name: "ALI_OSS_PRIVATE_BUCKET",
    message: "未配置私有 OSS，使用本地 private/spent-adjustments（单实例 + 持久盘 + 已备份）",
  });
} else if (allowPublicProof) {
  check({
    status: "SKIP",
    name: "ALI_OSS_PRIVATE_BUCKET",
    message:
      "已显式开启 ALLOW_PUBLIC_SPENT_PROOF_STORAGE=true：凭证将走公开管线（未配 OSS 时落服务器本地 public/uploads），URL 无鉴权且含个人信息，属已知风险；后续建议迁移私有 bucket 并移除该开关",
  });
} else {
  check({
    status: "FAIL",
    name: "ALI_OSS_PRIVATE_BUCKET",
    message: "未配置：生产环境消费补录凭证上传将返回 503（fail-closed）",
    fix: "配置私有读权限的 OSS bucket，或确认业务不需要凭证上传",
  });
}

// CRON 调度：外部调度模式必须配置 CRON_SECRET
if (process.env.ENABLE_LOCAL_CRON === "true") {
  check({
    status: "PASS",
    name: "CRON_SECRET",
    message: "本机 cron 模式（ENABLE_LOCAL_CRON=true）；多实例部署请改用外部调度并配置 CRON_SECRET",
  });
} else if (process.env.CRON_SECRET && process.env.CRON_SECRET.length >= MIN_SECRET_LENGTH) {
  check({ status: "PASS", name: "CRON_SECRET", message: "已配置（外部调度模式）" });
} else {
  check({
    status: "FAIL",
    name: "CRON_SECRET",
    message: "未启用本机 cron 且未配置 CRON_SECRET：定时清理/重投任务将无法执行",
    fix: "设置 ENABLE_LOCAL_CRON=true（仅单实例）或配置不少于 32 字符的 CRON_SECRET",
  });
}

// 状态变更 webhook 签名密钥：生产未配置时拒绝发送（fail-closed）
if (process.env.SSO_STATUS_CHANGE_WEBHOOK_URLS && !process.env.SSO_WEBHOOK_SECRET) {
  check({
    status: "FAIL",
    name: "SSO_WEBHOOK_SECRET",
    message: "配置了 SSO_STATUS_CHANGE_WEBHOOK_URLS 但缺少签名密钥，生产将拒绝发送 webhook",
    fix: "配置强随机 SSO_WEBHOOK_SECRET（openssl rand -hex 32）",
  });
} else {
  check({ status: "PASS", name: "SSO_WEBHOOK_SECRET", message: "已配置或未启用状态 webhook" });
}

// 微信 exchange token 传输与 TTL
const transport = process.env.WECHAT_EXCHANGE_TOKEN_TRANSPORT;
if (transport && transport !== "query" && transport !== "fragment") {
  check({
    status: "FAIL",
    name: "WECHAT_EXCHANGE_TOKEN_TRANSPORT",
    message: `取值必须为 query 或 fragment（当前 ${transport}）`,
    fix: "改为 query（兼容存量）或 fragment（推荐，需子站改造）",
  });
} else {
  check({
    status: "PASS",
    name: "WECHAT_EXCHANGE_TOKEN_TRANSPORT",
    message: `当前为 ${transport ?? "fragment（默认）"}`,
  });
}

const exchangeTtl = process.env.WECHAT_EXCHANGE_SUCCESS_TTL;
if (exchangeTtl) {
  const match = /^(\d+)(s|m)$/.exec(exchangeTtl.trim());
  const seconds = match ? (match[2] === "m" ? Number(match[1]) * 60 : Number(match[1])) : NaN;
  if (!Number.isFinite(seconds) || seconds < 30 || seconds > 600) {
    check({
      status: "FAIL",
      name: "WECHAT_EXCHANGE_SUCCESS_TTL",
      message: `非法或超范围（${exchangeTtl}），运行时回退 2m；请使用 30s–600s（如 2m/120s）`,
      fix: "改为 30s–600s 范围内的值，或删除该变量使用默认 2m",
    });
  } else {
    check({
      status: "PASS",
      name: "WECHAT_EXCHANGE_SUCCESS_TTL",
      message: `已配置 ${exchangeTtl}`,
    });
  }
} else {
  check({ status: "PASS", name: "WECHAT_EXCHANGE_SUCCESS_TTL", message: "未配置（默认 2m）" });
}

// ============================================
// 9. 其他运行期关键配置（嵌入白名单/2FA/内部 API 密钥/渠道凭证/审计保留期）
// ============================================

// 管理后台登录 CSRF 来源白名单：与 src/app/api/admin/login/route.ts 的 parsed.hostname 比对，
// 含协议/端口/路径的条目永远不会匹配（等于白配置，且暴露配置者意图）
const allowedHosts = (process.env.APP_ALLOWED_HOSTS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
if (allowedHosts.length === 0) {
  check({
    status: "SKIP",
    name: "APP_ALLOWED_HOSTS",
    message: "未配置（仅放行 NEXT_PUBLIC_APP_URL 的 hostname）",
  });
} else {
  const malformed = allowedHosts.filter((h) => /[:/]/.test(h));
  if (malformed.length > 0) {
    check({
      status: "FAIL",
      name: "APP_ALLOWED_HOSTS",
      message: `存在非法条目：${malformed.join(", ")}（只允许裸 hostname，不含协议/端口/路径，永远不会匹配）`,
      fix: "改为逗号分隔的 hostname 列表，如 APP_ALLOWED_HOSTS=admin.nihplod.cn",
    });
  } else {
    check({
      status: "PASS",
      name: "APP_ALLOWED_HOSTS",
      message: `已配置 ${allowedHosts.length} 个额外 hostname：${allowedHosts.join(", ")}`,
    });
  }
}

// 嵌入白名单：middleware CSP（EMBED_ALLOWED_ORIGINS）与 embed 页面 postMessage 校验
// （NEXT_PUBLIC_EMBED_ALLOWED_ORIGINS）必须一致，否则 iframe 嵌入静默失效
const embedServer = (process.env.EMBED_ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .sort();
const embedPublic = (process.env.NEXT_PUBLIC_EMBED_ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .sort();
if (embedServer.length === 0 && embedPublic.length === 0) {
  check({ status: "PASS", name: "EMBED_ALLOWED_ORIGINS", message: "未启用嵌入（两变量均未配置）" });
} else if (JSON.stringify(embedServer) !== JSON.stringify(embedPublic)) {
  check({
    status: "FAIL",
    name: "EMBED_ALLOWED_ORIGINS",
    message:
      "与 NEXT_PUBLIC_EMBED_ALLOWED_ORIGINS 不一致（CSP frame-ancestors 与 postMessage 校验口径不同，嵌入将失败）",
    fix: "两个变量配置完全相同的逗号分隔 origin 列表",
  });
} else {
  check({
    status: "PASS",
    name: "EMBED_ALLOWED_ORIGINS",
    message: `已配置 ${embedServer.length} 个来源且与前端变量一致`,
  });
}

// 资金类操作 2FA：显式 false 会静默关闭全部资金操作二次验证
if (process.env.ADMIN_TOTP_ENFORCE === "false") {
  check({
    status: "FAIL",
    name: "ADMIN_TOTP_ENFORCE",
    message: "生产环境已显式关闭资金类操作 TOTP 二次验证（高风险）",
    fix: "移除该变量或设为 true；仅在灰度/应急时短期关闭",
  });
} else {
  check({
    status: "PASS",
    name: "ADMIN_TOTP_ENFORCE",
    message: `当前为 ${process.env.ADMIN_TOTP_ENFORCE ?? "未配置（默认开启）"}`,
  });
}

// 内部 API 多密钥：与运行时加载规则一致，避免无效配置被误判为 PASS。
const internalKeysRaw = process.env.INTERNAL_API_KEYS;
if (internalKeysRaw) {
  const errors: string[] = [];
  try {
    const parsed = JSON.parse(internalKeysRaw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) {
      errors.push("需为非空 JSON 数组");
    } else {
      const seenKeys = new Set<string>();
      const seenProjects = new Set<string>();
      const exampleKeys = new Set([
        "advisor-example-key",
        "mall-example-key",
        "ba-example-key",
      ]);
      const exampleSecret = "example-secret-replace-with-32-byte-random-value-from-script";
      const validSecret = (value: unknown) =>
        typeof value === "string" && value.length >= 32 && value !== exampleSecret;

      parsed.forEach((item, index) => {
        if (!item || typeof item !== "object") {
          errors.push(`第 ${index + 1} 项不是对象`);
          return;
        }
        const record = item as Record<string, unknown>;
        const { project, key, secret, previousSecrets } = record;
        if (typeof project !== "string" || !project.trim())
          errors.push(`第 ${index + 1} 项 project 无效`);
        if (typeof key !== "string" || !key.trim() || exampleKeys.has(key)) {
          errors.push(`第 ${index + 1} 项 key 无效或为示例值`);
        }
        if (!validSecret(secret)) errors.push(`第 ${index + 1} 项 secret 过短或为示例值`);
        if (typeof key === "string") {
          if (seenKeys.has(key)) errors.push(`key 重复：${key}`);
          seenKeys.add(key);
        }
        if (typeof project === "string") {
          if (seenProjects.has(project)) errors.push(`project 重复：${project}`);
          seenProjects.add(project);
        }
        if (
          previousSecrets !== undefined &&
          (!Array.isArray(previousSecrets) || previousSecrets.some((value) => !validSecret(value)))
        ) {
          errors.push(`第 ${index + 1} 项 previousSecrets 含无效值`);
        }
      });
    }
  } catch {
    errors.push("不是合法 JSON");
  }

  check({
    status: errors.length > 0 ? "FAIL" : "PASS",
    name: "INTERNAL_API_KEYS",
    message: errors.length > 0 ? errors.join("；") : "密钥结构、强度与唯一性检查通过",
    ...(errors.length > 0
      ? { fix: "使用 generate:internal-api-keys 生成强随机密钥，并保证 key/project 唯一" }
      : {}),
  });
} else {
  check({
    status: "PASS",
    name: "INTERNAL_API_KEYS",
    message: "未配置（未启用内部 API）",
  });
}

// 主站→子站内部调用凭据：法律同意跨端撤回、账号注销数据清理等功能依赖它。
// 未配置时撤回会 fail-closed（提示同步失败），因此生产必须可用。
const advisorInternalCredential = (() => {
  const legacySecret = process.env.ADVISOR_INTERNAL_SECRET;
  if (typeof legacySecret === "string" && legacySecret.length >= 32) return "legacy";
  const raw = process.env.INTERNAL_API_KEYS;
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      const hasAdvisor = parsed.some((item) => {
        if (!item || typeof item !== "object") return false;
        const record = item as Record<string, unknown>;
        return (
          record.project === "advisor" &&
          typeof record.secret === "string" &&
          record.secret.length >= 32
        );
      });
      if (hasAdvisor) return "hmac";
    }
  } catch {
    // 结构错误由 INTERNAL_API_KEYS 检查负责
  }
  return "";
})();
check({
  status: advisorInternalCredential ? "PASS" : "FAIL",
  name: "ADVISOR_INTERNAL_API",
  message: advisorInternalCredential
    ? `已配置（${advisorInternalCredential === "hmac" ? "INTERNAL_API_KEYS:advisor" : "ADVISOR_INTERNAL_SECRET"}）`
    : "未配置主站→子站内部凭据：法律同意跨端撤回、账号注销数据清理将失败",
  ...(advisorInternalCredential
    ? {}
    : { fix: "在 INTERNAL_API_KEYS 中配置 advisor 项目（推荐），或配置 ADVISOR_INTERNAL_SECRET" }),
});

// 微信分渠道凭证：配置了 AppID 就必须有对应 Secret（否则该渠道授权失败）；
// 兼容旧版 WECHAT_APP_ID/WECHAT_APP_SECRET 回退（运行时按 分渠道 → 旧版 顺序取值）
for (const [idName, secretName] of [
  ["WECHAT_OPEN_APP_ID", "WECHAT_OPEN_APP_SECRET"],
  ["WECHAT_MP_APP_ID", "WECHAT_MP_APP_SECRET"],
] as const) {
  const hasId = !!process.env[idName] || !!process.env.WECHAT_APP_ID;
  const hasSecret = !!process.env[secretName] || !!process.env.WECHAT_APP_SECRET;
  if (hasId !== hasSecret) {
    check({
      status: "FAIL",
      name: `${idName}/${secretName}`,
      message: "AppID 与 Secret 未成对配置（含旧版回退），该微信渠道授权会失败",
      fix: "补齐两个变量或同时移除",
    });
  } else {
    check({
      status: "PASS",
      name: `${idName}/${secretName}`,
      message: hasId ? "已配置" : "未启用该渠道",
    });
  }
}

// 抖音登录凭证：同样要求成对配置
const douyinKey = process.env.DOUYIN_CLIENT_KEY;
const douyinSecret = process.env.DOUYIN_CLIENT_SECRET;
if (!!douyinKey !== !!douyinSecret) {
  check({
    status: "FAIL",
    name: "DOUYIN_CLIENT_KEY/SECRET",
    message: "抖音 Client Key 与 Secret 未成对配置",
    fix: "补齐两个变量或同时移除",
  });
} else {
  check({
    status: "PASS",
    name: "DOUYIN_CLIENT_KEY/SECRET",
    message: douyinKey ? "已配置" : "未启用抖音登录",
  });
}

// 多小程序凭证（MINIPROGRAM_CLIENTS）：未配置 → SKIP（兼容旧版单小程序部署）；
// 已配置则按 src/lib/miniprogram-clients.ts 同规则校验，非法条目会在运行时被丢弃，
// 导致对应小程序登录返回 400 UNKNOWN_CLIENT / 一键绑手机返回 PHONE_CODE_FAILED
const mpClientsRaw = process.env.MINIPROGRAM_CLIENTS;
if (!mpClientsRaw || mpClientsRaw.trim() === "") {
  check({
    status: "SKIP",
    name: "MINIPROGRAM_CLIENTS",
    message: "未配置（回退旧版单小程序变量，仅支持缺省客户端 wechat-mp-skin）",
  });
} else {
  const { entries, errors } = parseMiniprogramClientsEnv(mpClientsRaw);
  if (errors.length > 0 || entries.length === 0) {
    check({
      status: "FAIL",
      name: "MINIPROGRAM_CLIENTS",
      message:
        errors.length > 0
          ? `存在非法条目（运行时将被丢弃）：${errors.join("；")}`
          : "未解析出任何有效条目",
      fix: "修正为合法 JSON 数组并保证 appId（wx + 16 位十六进制）/appSecret（≥16 字符、非示例值）格式正确（参考 .env.example）",
    });
  } else {
    check({
      status: "PASS",
      name: "MINIPROGRAM_CLIENTS",
      message: `已配置 ${entries.length} 个小程序客户端：${entries.map((e) => e.clientId).join(", ")}`,
    });
  }
}

// OAuth 积分兑礼默认拒绝是合法配置；仅检查显式白名单内容。
const redeemAllowedClients = (process.env.OAUTH_POINTS_REDEEM_ALLOWED_CLIENTS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const duplicateRedeemClients = redeemAllowedClients.filter(
  (clientId, index) => redeemAllowedClients.indexOf(clientId) !== index
);
check({
  status:
    duplicateRedeemClients.length > 0
      ? "FAIL"
      : redeemAllowedClients.length === 0
        ? "SKIP"
        : "PASS",
  name: "OAUTH_POINTS_REDEEM_ALLOWED_CLIENTS",
  message:
    duplicateRedeemClients.length > 0
      ? `存在重复 clientId：${[...new Set(duplicateRedeemClients)].join(", ")}`
      : redeemAllowedClients.length === 0
        ? "未配置：OAuth 兑礼按设计默认拒绝"
        : `已显式允许 ${redeemAllowedClients.length} 个客户端`,
});

// id_token_hint 验签公钥：配置了私钥（§2）但缺公钥时，需要验签的端点会失败
if (process.env.JWT_LOGOUT_TOKEN_PRIVATE_KEY && !process.env.JWT_LOGOUT_TOKEN_PUBLIC_KEY) {
  check({
    status: "FAIL",
    name: "JWT_LOGOUT_TOKEN_PUBLIC_KEY",
    message: "已配置 RS256 私钥但缺少配套公钥，logout token 验签会失败",
    fix: "配置与该私钥配对的公钥（SPKI PEM），或确认相关验签端点未启用",
  });
} else {
  check({
    status: "PASS",
    name: "JWT_LOGOUT_TOKEN_PUBLIC_KEY",
    message: process.env.JWT_LOGOUT_TOKEN_PUBLIC_KEY ? "已配置" : "未配置（跟随私钥是否启用）",
  });
}

// TOTP 加密密钥长度（存在性已在前面检查；此处校验强度）
const totpKey = process.env.TOTP_ENCRYPTION_KEY;
if (totpKey && totpKey.length < MIN_SECRET_LENGTH) {
  check({
    status: "FAIL",
    name: "TOTP_ENCRYPTION_KEY",
    message: `长度不足（当前 ${totpKey.length} 字符，要求 ≥ ${MIN_SECRET_LENGTH}）`,
    fix: "替换为不少于 32 字符的强随机串：openssl rand -hex 32",
  });
} else {
  check({
    status: "PASS",
    name: "TOTP_ENCRYPTION_KEY",
    message: totpKey ? "已配置且长度达标" : "见前列存在性检查",
  });
}

// 状态变更 webhook 地址格式（逗号分隔，必须 https）
const webhookUrlsRaw = process.env.SSO_STATUS_CHANGE_WEBHOOK_URLS;
if (webhookUrlsRaw) {
  const urls = webhookUrlsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const invalid = urls.filter((u) => {
    try {
      return new URL(u).protocol !== "https:";
    } catch {
      return true;
    }
  });
  if (urls.length === 0 || invalid.length > 0) {
    check({
      status: "FAIL",
      name: "SSO_STATUS_CHANGE_WEBHOOK_URLS",
      message: `存在非法或非 https 地址：${invalid.join(", ") || "（空列表）"}`,
      fix: "配置为逗号分隔的 https:// 地址列表",
    });
  } else {
    check({
      status: "PASS",
      name: "SSO_STATUS_CHANGE_WEBHOOK_URLS",
      message: `已配置 ${urls.length} 个 https 地址`,
    });
  }
} else {
  check({ status: "PASS", name: "SSO_STATUS_CHANGE_WEBHOOK_URLS", message: "未启用" });
}

// 审计日志保留期（越界会回退默认 1825 天）
const auditRetention = process.env.AUDIT_LOG_RETENTION_DAYS;
if (auditRetention) {
  const days = Number(auditRetention);
  if (!Number.isFinite(days) || days < 30 || days > 3650) {
    check({
      status: "FAIL",
      name: "AUDIT_LOG_RETENTION_DAYS",
      message: `非法或超范围（${auditRetention}），运行时回退默认 1825 天（允许 30–3650）`,
      fix: "改为 30–3650 范围内的整数，或移除使用默认值",
    });
  } else {
    check({ status: "PASS", name: "AUDIT_LOG_RETENTION_DAYS", message: `已配置 ${days} 天` });
  }
} else {
  check({ status: "PASS", name: "AUDIT_LOG_RETENTION_DAYS", message: "未配置（默认 1825 天）" });
}

// 审计 v2：HMAC 密钥与归档目录
const integrityKey = process.env.AUDIT_INTEGRITY_HMAC_KEY;
if (!integrityKey || integrityKey.length < 32) {
  check({
    status: "FAIL",
    name: "AUDIT_INTEGRITY_HMAC_KEY",
    message: "未配置或长度不足 32 字符；每日锚点/哈希链将无法生成",
    fix: "使用 openssl rand -hex 32 生成，并离线备份",
  });
} else {
  check({ status: "PASS", name: "AUDIT_INTEGRITY_HMAC_KEY", message: "已配置" });
}

const archiveDir = process.env.AUDIT_ARCHIVE_DIR || "var/audit-archive";
if (archiveDir.replace(/\\/g, "/").includes("/public/")) {
  check({
    status: "FAIL",
    name: "AUDIT_ARCHIVE_DIR",
    message: "归档目录不能位于 public/ 下",
    fix: "改为 public 之外的持久目录，如 /var/lib/nihplod/audit-archive",
  });
} else {
  check({ status: "PASS", name: "AUDIT_ARCHIVE_DIR", message: `使用 ${archiveDir}` });
}

if (
  process.env.AUDIT_RETENTION_ENABLED === "true" &&
  process.env.AUDIT_RETENTION_ALLOW_LOCAL_ONLY !== "true"
) {
  check({
    status: "FAIL",
    name: "AUDIT_RETENTION_ALLOW_LOCAL_ONLY",
    message: "审计清理已启用，但未确认本地唯一副本",
    fix: "没有异地备份时不要开启清理；或显式设置 AUDIT_RETENTION_ALLOW_LOCAL_ONLY=true",
  });
}

// ============================================
// 测肤子站管理员 SSO（主站 -> Skin-Advisor）
// ============================================

const advisorSsoVars = [
  "ADVISOR_ADMIN_SSO_CLIENT_ID",
  "ADVISOR_ADMIN_SSO_CLIENT_SECRET",
  "ADVISOR_ADMIN_SSO_REDIRECT_URI",
] as const;

for (const name of advisorSsoVars) {
  const value = process.env[name];
  if (!value) {
    const enabled = process.env.ADVISOR_ADMIN_SSO_ENABLED === "true";
    check({
      status: enabled ? "FAIL" : "SKIP",
      name,
      message: enabled ? "已启用管理员 SSO，但该项未配置" : "未配置（管理员 SSO 未启用，无需配置）",
      ...(enabled ? { fix: "按 docs 配置主站 -> Skin-Advisor 管理员 SSO 变量后重启" } : {}),
    });
  } else if (name === "ADVISOR_ADMIN_SSO_CLIENT_SECRET" && value.length < MIN_SECRET_LENGTH) {
    check({
      status: "FAIL",
      name,
      message: `长度不足（当前 ${value.length} 字符，要求 ≥ ${MIN_SECRET_LENGTH}）`,
      fix: "使用 openssl rand -hex 32 生成不少于 32 字符的随机串",
    });
  } else {
    check({ status: "PASS", name, message: "已配置" });
  }
}

const advisorRedirect = process.env.ADVISOR_ADMIN_SSO_REDIRECT_URI;
if (advisorRedirect) {
  try {
    const parsed = new URL(advisorRedirect);
    if (parsed.protocol !== "https:") {
      check({
        status: "FAIL",
        name: "ADVISOR_ADMIN_SSO_REDIRECT_URI",
        message: "必须是 https 地址",
        fix: "改为 https://smart.nihplod.cn/api/admin/auth/sso/callback",
      });
    }
  } catch {
    check({
      status: "FAIL",
      name: "ADVISOR_ADMIN_SSO_REDIRECT_URI",
      message: "不是合法 URL",
      fix: "改为 https://smart.nihplod.cn/api/admin/auth/sso/callback",
    });
  }
}

const advisorSsoEnabled = process.env.ADVISOR_ADMIN_SSO_ENABLED;
if (advisorSsoEnabled === "true") {
  check({
    status: "PASS",
    name: "ADVISOR_ADMIN_SSO_ENABLED",
    message: "已显式启用子站管理员 SSO",
  });
} else {
  check({
    status: "PASS",
    name: "ADVISOR_ADMIN_SSO_ENABLED",
    message: "未显式启用（默认关闭）",
  });
}

// 管理员 SSO 断言必须使用 RS256；HS256 共享密钥仅用于迁移回退，生产不得长期保留。
const advisorSigningAlgRaw = (process.env.ADVISOR_ADMIN_SSO_SIGNING_ALG || "").trim().toUpperCase();
const advisorHasPrivateKey = !!process.env.ADVISOR_ADMIN_SSO_PRIVATE_KEY;
const advisorHasPublicKey = !!process.env.ADVISOR_ADMIN_SSO_PUBLIC_KEY;
const advisorHasLegacySecret = !!process.env.ADVISOR_ADMIN_SSO_SECRET;
const advisorSigningAlg =
  advisorSigningAlgRaw || (advisorHasPrivateKey ? "RS256" : advisorHasLegacySecret ? "HS256" : "");

if (advisorSsoEnabled === "true") {
  if (advisorSigningAlgRaw && !["RS256", "HS256"].includes(advisorSigningAlgRaw)) {
    check({
      status: "FAIL",
      name: "ADVISOR_ADMIN_SSO_SIGNING_ALG",
      message: `不支持的签名算法：${advisorSigningAlgRaw}（仅支持 RS256）`,
      fix: "删除 ADVISOR_ADMIN_SSO_SIGNING_ALG 或设为 RS256",
    });
  }

  if (advisorSigningAlg === "RS256") {
    check({
      status: advisorHasPrivateKey ? "PASS" : "FAIL",
      name: "ADVISOR_ADMIN_SSO_PRIVATE_KEY",
      message: advisorHasPrivateKey ? "已配置 RS256 私钥" : "未配置，无法签发管理员断言",
      ...(advisorHasPrivateKey
        ? {}
        : { fix: "运行 npm run generate:admin-sso-keys 生成密钥对并配置私钥" }),
    });
    check({
      status: advisorHasPublicKey ? "PASS" : "FAIL",
      name: "ADVISOR_ADMIN_SSO_PUBLIC_KEY",
      message: advisorHasPublicKey
        ? "已配置，JWKS 将发布管理员验签公钥"
        : "未配置，子站无法通过 JWKS 验签",
      ...(advisorHasPublicKey
        ? {}
        : { fix: "配置与私钥配套的 SPKI 公钥，使 /api/oauth/jwks 可发布" }),
    });
    check({
      status: advisorHasLegacySecret ? "FAIL" : "PASS",
      name: "ADVISOR_ADMIN_SSO_SECRET",
      message: advisorHasLegacySecret
        ? "已弃用：RS256 模式不应继续保留共享签名密钥"
        : "未配置（已移除共享签名密钥）",
      ...(advisorHasLegacySecret
        ? { fix: "确认子站已切换 JWKS 验签后删除 ADVISOR_ADMIN_SSO_SECRET" }
        : {}),
    });
  } else if (advisorSigningAlg === "HS256") {
    check({
      status: "FAIL",
      name: "ADVISOR_ADMIN_SSO_SIGNING_ALG",
      message: "HS256 共享密钥模式存在伪造风险，仅限迁移窗口，生产不得启用",
      fix: "配置 ADVISOR_ADMIN_SSO_PRIVATE_KEY / _PUBLIC_KEY，切换为 RS256",
    });
    check({
      status: advisorHasLegacySecret ? "PASS" : "FAIL",
      name: "ADVISOR_ADMIN_SSO_SECRET",
      message: advisorHasLegacySecret ? "已配置（迁移回退模式）" : "未配置，HS256 无法签发",
      ...(advisorHasLegacySecret ? {} : { fix: "临时配置共享密钥，或直接切换 RS256" }),
    });
  } else {
    check({
      status: "FAIL",
      name: "ADVISOR_ADMIN_SSO_SIGNING",
      message: "未配置任何签名密钥，管理员 SSO 无法签发断言",
      fix: "运行 npm run generate:admin-sso-keys 生成 RS256 密钥对",
    });
  }
} else {
  check({
    status: "SKIP",
    name: "ADVISOR_ADMIN_SSO_SIGNING",
    message: "管理员 SSO 未启用，跳过签名密钥检查",
  });
}

// BA 管理员 SSO 客户端（共用同一把管理员断言密钥）
const baSsoEnabled = process.env.BA_ADMIN_SSO_ENABLED === "true";
if (baSsoEnabled) {
  const baVars = [
    "BA_ADMIN_SSO_CLIENT_ID",
    "BA_ADMIN_SSO_CLIENT_SECRET",
    "BA_ADMIN_SSO_REDIRECT_URI",
  ] as const;
  for (const name of baVars) {
    const value = process.env[name];
    if (!value) {
      check({
        status: "FAIL",
        name,
        message: "已启用 BA 管理员 SSO，但该项未配置",
        fix: "按 docs/sso-deployment.md 配置 BA 管理员 SSO 变量后重启",
      });
    } else if (name === "BA_ADMIN_SSO_CLIENT_SECRET" && value.length < MIN_SECRET_LENGTH) {
      check({
        status: "FAIL",
        name,
        message: `长度不足（当前 ${value.length} 字符，要求 ≥ ${MIN_SECRET_LENGTH}）`,
        fix: "使用 openssl rand -hex 32 生成不少于 32 字符的随机串",
      });
    } else {
      check({ status: "PASS", name, message: "已配置" });
    }
  }

  const baClientId = process.env.BA_ADMIN_SSO_CLIENT_ID || "ba-admin";
  const advisorClientId = process.env.ADVISOR_ADMIN_SSO_CLIENT_ID;
  check({
    status:
      process.env.ADVISOR_ADMIN_SSO_ENABLED === "true" && advisorClientId === baClientId
        ? "FAIL"
        : "PASS",
    name: "ADMIN_SSO_CLIENT_ID_UNIQUENESS",
    message:
      process.env.ADVISOR_ADMIN_SSO_ENABLED === "true" && advisorClientId === baClientId
        ? "BA 与测肤子站的 client_id 不能相同"
        : "管理员 SSO 客户端 ID 唯一",
    ...(process.env.ADVISOR_ADMIN_SSO_ENABLED === "true" && advisorClientId === baClientId
      ? { fix: "为 BA 使用独立的 BA_ADMIN_SSO_CLIENT_ID（默认 ba-admin）" }
      : {}),
  });

  const baRedirect = process.env.BA_ADMIN_SSO_REDIRECT_URI;
  if (baRedirect) {
    try {
      const parsed = new URL(baRedirect);
      check({
        status: parsed.protocol === "https:" ? "PASS" : "FAIL",
        name: "BA_ADMIN_SSO_REDIRECT_URI",
        message: parsed.protocol === "https:" ? "HTTPS 回调地址合法" : "必须是 https 地址",
        ...(parsed.protocol === "https:"
          ? {}
          : { fix: "改为 https://ba.nihplod.cn/api/admin/auth/sso/callback" }),
      });
    } catch {
      check({
        status: "FAIL",
        name: "BA_ADMIN_SSO_REDIRECT_URI",
        message: "不是合法 URL",
        fix: "改为 https://ba.nihplod.cn/api/admin/auth/sso/callback",
      });
    }
  }

  check({
    status: advisorSigningAlg === "RS256" ? "PASS" : "FAIL",
    name: "BA_ADMIN_SSO_SIGNING",
    message:
      advisorSigningAlg === "RS256"
        ? "BA 断言使用共用管理员 RS256 密钥"
        : "BA 断言必须使用 RS256；当前管理员 SSO 未启用 RS256",
    ...(advisorSigningAlg === "RS256"
      ? {}
      : { fix: "配置 ADVISOR_ADMIN_SSO_PRIVATE_KEY / _PUBLIC_KEY 并切换 RS256" }),
  });
} else {
  check({
    status: "SKIP",
    name: "BA_ADMIN_SSO_SIGNING",
    message: "BA 管理员 SSO 未启用，跳过检查",
  });
}

if (process.env.ADVISOR_ADMIN_SSO_TOTP_GRACE_UNTIL) {
  check({
    status: "FAIL",
    name: "ADVISOR_ADMIN_SSO_TOTP_GRACE_UNTIL",
    message: "TOTP 宽限期已移除，该变量不再生效",
    fix: "从部署环境中删除 ADVISOR_ADMIN_SSO_TOTP_GRACE_UNTIL；所有子站管理员必须先启用 TOTP",
  });
} else {
  check({
    status: "PASS",
    name: "ADVISOR_ADMIN_SSO_TOTP_GRACE_UNTIL",
    message: "未配置（强制 TOTP，无宽限期）",
  });
}

// ============================================
// 测肤子站 break-glass 应急账号
// ============================================

if (process.env.ADMIN_BREAK_GLASS_ENABLED !== undefined) {
  check({
    status: "FAIL",
    name: "ADMIN_BREAK_GLASS_ENABLED",
    message: "变量名错误且不会生效，代码读取的是 ADVISOR_BREAK_GLASS_ENABLED",
    fix: "删除 ADMIN_BREAK_GLASS_ENABLED，改用 ADVISOR_BREAK_GLASS_ENABLED",
  });
}

const breakGlassEnabled = process.env.ADVISOR_BREAK_GLASS_ENABLED === "true";
const breakGlassUsername = process.env.ADVISOR_BREAK_GLASS_USERNAME;
const breakGlassPassword = process.env.ADVISOR_BREAK_GLASS_PASSWORD;
const breakGlassTotp = process.env.ADVISOR_BREAK_GLASS_TOTP_SECRET;
const breakGlassHasPlaceholder =
  breakGlassPassword === "CHANGE_ME" || breakGlassTotp === "CHANGE_ME";
const breakGlassHasCredentials = Boolean(
  breakGlassUsername && breakGlassPassword && breakGlassTotp
);

if (breakGlassEnabled) {
  if (!breakGlassHasCredentials) {
    check({
      status: "FAIL",
      name: "ADVISOR_BREAK_GLASS_ENABLED",
      message: "已启用应急账号，但用户名/密码/TOTP secret 不完整",
      fix: "补齐 ADVISOR_BREAK_GLASS_USERNAME/PASSWORD/TOTP_SECRET，或关闭该开关",
    });
  } else if (breakGlassHasPlaceholder) {
    check({
      status: "FAIL",
      name: "ADVISOR_BREAK_GLASS_ENABLED",
      message: "已启用应急账号，但凭据仍为示例值 CHANGE_ME",
      fix: "轮换为真实强密码与独立 TOTP secret",
    });
  } else {
    check({
      status: "PASS",
      name: "ADVISOR_BREAK_GLASS_ENABLED",
      message: "已显式启用，凭据已配置（请确认轮换周期与使用审计）",
    });
  }
} else if (breakGlassHasCredentials && !breakGlassHasPlaceholder) {
  check({
    status: "PASS",
    name: "ADVISOR_BREAK_GLASS_ENABLED",
    message: "已配置应急凭据但开关关闭（默认安全状态）",
  });
} else {
  check({
    status: "PASS",
    name: "ADVISOR_BREAK_GLASS_ENABLED",
    message: "未启用（默认安全状态）",
  });
}

// ============================================
// 输出清单与退出码
// ============================================

console.log("==========================================");
console.log(" SSO 生产配置核查");
console.log("==========================================");

const STATUS_ICON: Record<CheckResult["status"], string> = {
  PASS: "✅ PASS",
  FAIL: "❌ FAIL",
  SKIP: "⚠️  SKIP",
};

for (const result of results) {
  console.log(`${STATUS_ICON[result.status]}  ${result.name}`);
  console.log(`         ${result.message}`);
  if (result.status === "FAIL" && result.fix) {
    console.log(`         修复建议：${result.fix}`);
  }
}

const failCount = results.filter((r) => r.status === "FAIL").length;
const skipCount = results.filter((r) => r.status === "SKIP").length;

console.log("------------------------------------------");
console.log(
  `共 ${results.length} 项检查：${results.length - failCount - skipCount} 项 PASS，${failCount} 项 FAIL，${skipCount} 项 SKIP`
);

if (failCount > 0) {
  console.error(`❌ 存在 ${failCount} 项未通过的生产配置检查，请按上方修复建议处理后重试`);
  process.exit(1);
}

console.log("✅ 生产配置核查全部通过");
