import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "../../lib/session";

export default async function DashboardPage() {
  const session = await getSessionUser();
  if (!session) redirect("/");

  return (
    <div
      style={{
        display: "flex",
        minHeight: "100vh",
        alignItems: "center",
        justifyContent: "center",
        background: "#f9fafb",
        fontFamily: "system-ui, sans-serif",
        gap: "1rem",
      }}
    >
      <div
        style={{
          background: "#f0fdf4",
          border: "1px solid #86efac",
          borderRadius: "12px",
          padding: "2rem",
          textAlign: "center",
          maxWidth: 400,
        }}
      >
        <h1>控制台</h1>
        <p style={{ color: "#166534", marginBottom: "0.5rem" }}>
          服务端已验证 SSO 会话：{session.sub}
        </p>
        <p style={{ color: "#166534", fontSize: "14px" }}>
          middleware 负责重定向，页面数据由 @nihplod/sso-verify 再次鉴权。
        </p>
        <Link href="/" style={{ color: "#2563eb", textDecoration: "underline" }}>
          返回首页
        </Link>
      </div>
    </div>
  );
}
