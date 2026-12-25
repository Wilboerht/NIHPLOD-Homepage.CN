import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "管理员 SSO 登录",
  robots: { index: false, follow: false },
};

export default function AdminLoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
