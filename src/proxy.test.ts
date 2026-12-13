/**
 * Next.js proxy 测试
 *
 * 覆盖：
 * - 未登录访问 /admin/** 必须保留 307 重定向（此前 applyCspNonce 会丢弃 redirect）
 * - 普通页面注入 CSP nonce
 * - 专用密钥端点 /api/cron、/api/baidu 直通（由路由校验 CRON_SECRET）
 * - 未知写 API 未登录 → 401；/api/admin/** → 401
 */
import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";
import { getIssuer } from "@/lib/oauth-constants";
import { ADMIN_PAGE_PATH_HEADER } from "@/lib/admin-page-path";
import { proxy } from "./proxy";

async function createAdminToken(role = "hr") {
  const secret = new TextEncoder().encode(process.env.JWT_ADMIN_SECRET!);
  return new SignJWT({
    id: "admin-1",
    email: "admin@test.com",
    name: "Admin",
    role,
    type: "admin",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(getIssuer())
    .setAudience("admin")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(secret);
}

describe("proxy", () => {
  it("http 访问主域时 301 到 https 并保留路径与 query", async () => {
    const res = await proxy(new NextRequest("http://nihplod.cn/technology?utm_source=x"));

    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("https://nihplod.cn/technology?utm_source=x");
    expect(res.headers.get("cache-control")).toContain("max-age=86400");
  });

  it("www 访问时 301 到非 www", async () => {
    const res = await proxy(new NextRequest("https://www.nihplod.cn/technology?utm_source=x"));

    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("https://nihplod.cn/technology?utm_source=x");
  });

  it("http + www 一次跳转到 https 非 www", async () => {
    const res = await proxy(new NextRequest("http://www.nihplod.cn/technology"));

    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("https://nihplod.cn/technology");
  });

  it("非生产域名（localhost）不做域名跳转", async () => {
    const res = await proxy(new NextRequest("http://localhost:3000/technology"));

    expect(res.status).not.toBe(301);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("Cloudflare HTTPS 访客即使 x-forwarded-proto 为 http 也不跳转", async () => {
    const res = await proxy(
      new NextRequest("https://nihplod.cn/technology", {
        headers: {
          "x-forwarded-proto": "http",
          "cf-visitor": '{"scheme":"https"}',
        },
      })
    );

    expect(res.status).not.toBe(301);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("Cloudflare HTTP 访客即使 x-forwarded-proto 为 https 也 301 到 https", async () => {
    const res = await proxy(
      new NextRequest("http://nihplod.cn/technology", {
        headers: {
          "x-forwarded-proto": "https",
          "cf-visitor": '{"scheme":"http"}',
        },
      })
    );

    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("https://nihplod.cn/technology");
  });

  it("未登录 GET /admin/** 保留 307 重定向到 /admin-login，并附加 CSP", async () => {
    const res = await proxy(new NextRequest("https://nihplod.cn/admin/users"));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/admin-login");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(res.headers.get("x-nonce")).toBeTruthy();
  });

  it("未登录访问带 query 的 /admin/** 时保留 query（管理员 SSO authorize 依赖）", async () => {
    const res = await proxy(
      new NextRequest(
        "https://nihplod.cn/admin/sso/authorize?client_id=skin-advisor-admin&state=abc&code_challenge=xyz"
      )
    );

    expect(res.status).toBe(307);
    const location = res.headers.get("location");
    expect(location).toBeTruthy();
    const redirect = new URL(location!).searchParams.get("redirect");
    expect(redirect).toBe(
      "/admin/sso/authorize?client_id=skin-advisor-admin&state=abc&code_challenge=xyz"
    );
  });

  it("普通页面 GET 返回 next 响应并注入 CSP nonce", async () => {
    const res = await proxy(new NextRequest("https://nihplod.cn/"));

    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("content-security-policy")).toContain("script-src");
    expect(res.headers.get("x-nonce")).toBeTruthy();
  });

  it("产品昵称（中文原文）返回 308 到具体产品页", async () => {
    const res = await proxy(new NextRequest("https://nihplod.cn/童颜精华"));

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://nihplod.cn/products/serum");
    expect(res.headers.get("cache-control")).toContain("max-age=86400");
  });

  it("产品昵称（percent-encoded）返回 308 并保留 query", async () => {
    const res = await proxy(
      new NextRequest("https://nihplod.cn/%E7%AB%A5%E9%A2%9C%E7%B2%BE%E5%8D%8E?utm_source=x")
    );

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://nihplod.cn/products/serum?utm_source=x");
  });

  it("产品昵称尾斜杠同样返回 308", async () => {
    const res = await proxy(new NextRequest("https://nihplod.cn/白魔法面霜/"));

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://nihplod.cn/products/face-cream");
  });

  it("POST /api/cron/run 直通（由路由校验 CRON_SECRET）", async () => {
    const res = await proxy(new NextRequest("https://nihplod.cn/api/cron/run", { method: "POST" }));

    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.status).not.toBe(401);
  });

  it("POST /api/baidu/push 直通", async () => {
    const res = await proxy(
      new NextRequest("https://nihplod.cn/api/baidu/push", { method: "POST" })
    );

    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.status).not.toBe(401);
  });

  it("POST /api/advisor/** 直通（由路由 withUserOrOAuthAuth 鉴权）", async () => {
    const res = await proxy(
      new NextRequest("https://nihplod.cn/api/advisor/chat/messages", { method: "POST" })
    );

    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.status).not.toBe(401);
  });

  it("未登录 POST 未知 API 返回 401（Secure by Default）", async () => {
    const res = await proxy(
      new NextRequest("https://nihplod.cn/api/unknown-write", { method: "POST" })
    );

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("未登录访问 /api/admin/** 返回 401", async () => {
    const res = await proxy(
      new NextRequest("https://nihplod.cn/api/admin/users", { method: "GET" })
    );

    expect(res.status).toBe(401);
  });

  it("历史公开简历目录返回 410 且不缓存", async () => {
    const res = await proxy(new NextRequest("https://nihplod.cn/uploads/resumes/legacy.pdf"));

    expect(res.status).toBe(410);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("已登录管理员请求 /admin/** 时注入真实路径头，并覆盖客户端伪造值", async () => {
    const token = await createAdminToken();
    const req = new NextRequest("https://nihplod.cn/admin/users", {
      headers: { [ADMIN_PAGE_PATH_HEADER]: "/admin/settings/totp" },
    });
    req.cookies.set("__Host-admin_token", token);

    const res = await proxy(req);

    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get(`x-middleware-request-${ADMIN_PAGE_PATH_HEADER}`)).toBe("/admin/users");
  });

  it("未登录请求 /admin/** 不注入页面路径头（直接重定向登录页）", async () => {
    const res = await proxy(new NextRequest("https://nihplod.cn/admin/users"));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/admin-login");
    expect(res.headers.get(`x-middleware-request-${ADMIN_PAGE_PATH_HEADER}`)).toBeNull();
  });

  it("百分号编码的 /admin 路径未登录仍重定向登录页（防止 %61 绕过）", async () => {
    const res = await proxy(new NextRequest("https://nihplod.cn/%61dmin/users"));

    expect(res.status).toBe(307);
    const location = res.headers.get("location");
    expect(location).toContain("/admin-login");
    expect(new URL(location!).searchParams.get("redirect")).toBe("/admin/users");
  });

  it("编码斜杠 /admin%2Fusers 未登录同样重定向登录页", async () => {
    const res = await proxy(new NextRequest("https://nihplod.cn/admin%2Fusers"));

    expect(res.status).toBe(307);
    const location = res.headers.get("location");
    expect(location).toContain("/admin-login");
    expect(new URL(location!).searchParams.get("redirect")).toBe("/admin/users");
  });

  it("未登录 GET 编码的 /api/admin 路径返回 401（解码后命中敏感 API）", async () => {
    const res = await proxy(new NextRequest("https://nihplod.cn/api/%61dmin/users"));

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("编码管理员写接口未携带 CSRF 时返回 403", async () => {
    const res = await proxy(
      new NextRequest("https://nihplod.cn/api/%61dmin/users", { method: "POST" })
    );

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("CSRF_INVALID");
  });

  it("已登录管理员请求编码 /admin 路径时写入解码后的真实路径头，覆盖伪造值", async () => {
    const token = await createAdminToken();
    const req = new NextRequest("https://nihplod.cn/%61dmin/users", {
      headers: { [ADMIN_PAGE_PATH_HEADER]: "/admin/settings/totp" },
    });
    req.cookies.set("__Host-admin_token", token);

    const res = await proxy(req);

    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get(`x-middleware-request-${ADMIN_PAGE_PATH_HEADER}`)).toBe("/admin/users");
  });

  it("非管理端页面会移除客户端伪造的管理页面路径头", async () => {
    const req = new NextRequest("https://nihplod.cn/journal", {
      headers: { [ADMIN_PAGE_PATH_HEADER]: "/admin/settings/totp" },
    });

    const res = await proxy(req);

    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get(`x-middleware-request-${ADMIN_PAGE_PATH_HEADER}`)).toBeNull();
  });

  it("登出端点即使没有有效 token 也放行到 route，由 route 清理 Cookie", async () => {
    const csrf = "a".repeat(64);
    const req = new NextRequest("https://nihplod.cn/api/admin/logout", {
      method: "POST",
      headers: {
        cookie: `__Host-csrf_token=${csrf}`,
        "x-csrf-token": csrf,
      },
    });

    const res = await proxy(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("登出端点仍保留 CSRF 前置校验", async () => {
    const res = await proxy(
      new NextRequest("https://nihplod.cn/api/admin/logout", { method: "POST" })
    );

    expect(res.status).toBe(403);
    expect(res.headers.get("x-middleware-next")).toBeNull();
  });
});
