import { cookies } from "next/headers";
import { createTokenVerifier, type VerifiedTokenPayload } from "@nihplod/sso-verify";

const ssoBaseUrl = (process.env.SSO_BASE_URL || "https://nihplod.cn").replace(/\/+$/, "");
const clientId = process.env.SSO_CLIENT_ID || "your-client-id";
const verifier = createTokenVerifier({
  issuer: ssoBaseUrl,
  audience: clientId,
  clientId,
  clientSecret: process.env.SSO_CLIENT_SECRET,
  introspectionEndpoint: `${ssoBaseUrl}/api/oauth/introspect`,
  verificationMode: "introspection",
});

/** 服务端数据访问的鉴权边界；middleware 只负责未登录重定向。 */
export async function getSessionUser(): Promise<VerifiedTokenPayload | null> {
  const cookieStore = await cookies();
  const cookieName = process.env.SSO_ACCESS_TOKEN_COOKIE_NAME || "__Host-nihplod_sso_at";
  const token = cookieStore.get(cookieName)?.value;
  return token ? verifier.verify(token) : null;
}
