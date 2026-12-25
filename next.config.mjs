/** @type {import('next').NextConfig} */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pkg = require("./package.json");

const aliOssPublicDomain = process.env.ALI_OSS_PUBLIC_DOMAIN?.trim();
const aliOssBucket = process.env.ALI_OSS_BUCKET?.trim();
const aliOssRegion = process.env.ALI_OSS_REGION?.trim() || "oss-cn-hangzhou";
const aliOssPublicHost = (() => {
  if (!aliOssPublicDomain) return "";
  try {
    return new URL(aliOssPublicDomain).host;
  } catch {
    return "";
  }
})();
const avatarOssHost =
  aliOssPublicHost || (aliOssBucket ? `${aliOssBucket}.${aliOssRegion}.aliyuncs.com` : "");
const allowedRemoteImageHosts = [
  "nihplod.cn",
  "www.nihplod.cn",
  "smart.nihplod.cn",
  ...(avatarOssHost ? [new URL(`https://${avatarOssHost}`).hostname] : []),
  ...(process.env.NEXT_PUBLIC_APP_URL
    ? [
        (() => {
          try {
            return new URL(process.env.NEXT_PUBLIC_APP_URL).hostname;
          } catch {
            return "";
          }
        })(),
      ]
    : []),
  ...[process.env.NEXT_PUBLIC_BASE_URL, process.env.NEXT_PUBLIC_WWW_URL].flatMap((raw) => {
    if (!raw) return [];
    try {
      return [new URL(raw).hostname];
    } catch {
      return [];
    }
  }),
].filter((host, index, all) => Boolean(host) && all.indexOf(host) === index);

// 安全头配置
const securityHeaders = [
  {
    key: "X-DNS-Prefetch-Control",
    value: "on",
  },
  {
    key: "X-Frame-Options",
    value: "SAMEORIGIN",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "origin-when-cross-origin",
  },
  // Content-Security-Policy 已迁移到 src/proxy.ts，使用 per-request nonce
  // 为内联脚本（Google Analytics / 百度统计 / JSON-LD）放行，同时移除 script-src 'unsafe-inline'。
  // style-src 'unsafe-inline' 仍作为已知债务保留。
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "Cross-Origin-Opener-Policy",
    value: "same-origin-allow-popups",
  },
  {
    key: "Permissions-Policy",
    value:
      "camera=(), microphone=(), geolocation=(self), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()",
  },
];

const nextConfig = {
  poweredByHeader: false,

  env: {
    NEXT_PUBLIC_APP_VERSION: pkg.version,
    NEXT_PUBLIC_AVATAR_OSS_HOST: avatarOssHost,
  },

  typescript: {
    ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1",
  },

  ...(process.env.REDIS_URL
    ? {
        cacheHandler: require.resolve("./src/lib/next-cache-handler.ts"),
        cacheMaxMemorySize: 0,
      }
    : {}),

  webpack: (config) => {
    config.ignoreWarnings = [...(config.ignoreWarnings || []), { module: /file-type/ }];
    return config;
  },

  // Next.js 16 默认使用 Turbopack，但由于 Tailwind 3.x 生成的 CSS 在
  // Turbopack CSS 解析器下会产生 ::after::before 无效选择器，暂时回退到 webpack。
  // build 脚本已默认传递 --webpack 标志（见 package.json）。
  // 追踪：待 Tailwind 升级到 v4 后可移除 webpack 配置并改用 Turbopack。

  // 将大型服务端依赖外部化，避免打包进每个路由 bundle。
  // pdfjs-dist / xlsx / ali-oss / archiver / isomorphic-dompurify 体积大且仅服务端使用，
  // 打进 webpack server bundle 会显著拖慢构建并放大 .next/cache。
  serverExternalPackages: [
    "sharp",
    "@prisma/client",
    "prisma",
    "tencentcloud-sdk-nodejs",
    "pdfjs-dist",
    "xlsx",
    "ali-oss",
    "archiver",
    "isomorphic-dompurify",
    "imapflow",
    "mailparser",
    "nodemailer",
  ],

  // 优化: 减小包体积
  experimental: {
    agentUpgrade: "security",
    webpackBuildWorker: true,
    webpackMemoryOptimizations: true,
    optimizePackageImports: [
      "lucide-react",
      "framer-motion",
      "radix-ui",
      "recharts",
      "@tiptap/react",
      "@tiptap/starter-kit",
      "@tiptap/pm",
    ],
  },

  // 图片优化配置
  images: {
    // 允许本地图片使用 query string （版本化缓存破坏）
    localPatterns: [
      {
        pathname: "/images/**",
      },
      { pathname: "/favicon.png" },
      { pathname: "/uploads/products/**" },
      { pathname: "/uploads/articles/**" },
      { pathname: "/uploads/images/**" },
      { pathname: "/uploads/avatars/**" },
      { pathname: "/uploads/files/**" },
    ],
    // 允许的图片域名
    remotePatterns: [
      ...allowedRemoteImageHosts.map((hostname) => ({
        protocol: "https",
        hostname,
      })),
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      {
        protocol: "https",
        hostname: "wp-cdn.4ce.cn",
      },
    ],
    // 允许的图片质量（Next 16 默认仅 [75]；商品主图使用 90）
    qualities: [75, 90],
    // 启用的图片格式 (自托管服务器不使用 AVIF，避免实时编码开销)
    formats: ["image/webp"],
    // 响应式图片断点
    deviceSizes: [375, 390, 414, 640, 750, 828, 1080, 1200, 1440, 1920, 2048],
    // 固定尺寸图片断点
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    // 最小化缓存时间 (秒)
    minimumCacheTTL: 60 * 60 * 24, // 1 天
    // 禁用静态导入 (使用动态导入优化)
    disableStaticImages: false,
  },

  async headers() {
    const isDev = process.env.NODE_ENV === "development";

    // 开发环境跳过安全头，避免 CSP 拦截 webpack HMR / eval
    const productionHeaders = isDev
      ? []
      : [
          {
            source: "/(.*)",
            headers: securityHeaders,
          },
        ];

    return [
      ...productionHeaders,
      // 管理端 API 可能包含 PII、会话内容或健康信息，统一禁止浏览器与中间缓存存储。
      {
        source: "/api/admin/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, private, no-transform" },
          { key: "Pragma", value: "no-cache" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
      // Agent 发现：主页通过 Link 响应头（RFC 8288）声明机器可读资源，
      // 其中 api-catalog 指向 RFC 9727 定义的 API 目录。
      // Next.js 对同名响应头会覆盖，因此用单个 Link 头 + 逗号分隔多个链接。
      {
        source: "/",
        headers: [
          {
            key: "Link",
            value: [
              '</.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"',
              '</api/oauth/docs>; rel="service-desc"; type="application/json"',
              '</llms.txt>; rel="service-doc"; type="text/plain"',
              '</sitemap.xml>; rel="describedby"; type="application/xml"',
            ].join(", "),
          },
        ],
      },
      // 嵌入白名单页面：第三方嵌入由 middleware 的 CSP frame-ancestors 白名单控制。
      // 置空 X-Frame-Options，避免不支持 frame-ancestors 的旧 UA 被全局
      // X-Frame-Options: SAMEORIGIN 拦截（现代浏览器以 CSP 为准）。
      {
        source: "/account/embed/:path*",
        headers: [{ key: "X-Frame-Options", value: "" }],
      },
      {
        source: "/privacy/embed/:path*",
        headers: [{ key: "X-Frame-Options", value: "" }],
      },
      {
        source: "/terms/embed/:path*",
        headers: [{ key: "X-Frame-Options", value: "" }],
      },
      {
        source: "/account/embed",
        headers: [{ key: "X-Frame-Options", value: "" }],
      },
      {
        source: "/privacy/embed",
        headers: [{ key: "X-Frame-Options", value: "" }],
      },
      {
        source: "/terms/embed",
        headers: [{ key: "X-Frame-Options", value: "" }],
      },
      // 静态资源缓存
      {
        source: "/uploads/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/images/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/fonts/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/favicon.ico",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=604800, stale-while-revalidate=86400",
          },
        ],
      },
      {
        source: "/manifest.json",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=604800, stale-while-revalidate=86400",
          },
        ],
      },
      // AI/GEO 文档：低频变化，允许 CDN 与爬虫缓存，避免每次回源
      {
        source: "/llms.txt",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, s-maxage=60, stale-while-revalidate=300",
          },
        ],
      },
      {
        source: "/llms-full.txt",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, s-maxage=60, stale-while-revalidate=300",
          },
        ],
      },
    ];
  },
  async redirects() {
    return [
      // 品牌名常见拼写错误重定向（帮助搜索引擎和用户找到正确页面）
      {
        source: "/niphlod",
        destination: "/",
        permanent: true,
      },
      {
        source: "/niphold",
        destination: "/",
        permanent: true,
      },
      {
        source: "/nihplad",
        destination: "/",
        permanent: true,
      },
      {
        source: "/nihplood",
        destination: "/",
        permanent: true,
      },
      {
        source: "/nibai",
        destination: "/",
        permanent: true,
      },
      {
        source: "/nibo",
        destination: "/",
        permanent: true,
      },
      // 产品昵称重定向已迁移到 src/proxy.ts（非 ASCII 路径在 next.config 中匹配不可靠）
    ];
  },
};

export default nextConfig;
