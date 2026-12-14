"use client";

import { ExternalLink } from "lucide-react";
import { buildAdvisorAdminLink } from "@/lib/advisor-admin-link";

const ENTRANCE_LINKS = [
  { label: "测肤用户", path: "/admin/users" },
  { label: "推荐规则", path: "/admin/recommendation-rules" },
  { label: "测肤产品", path: "/admin/products" },
  { label: "质量分析", path: "/admin/report-quality" },
  { label: "数据导出", path: "/admin/exports" },
  { label: "安全审计", path: "/admin/audit-logs" },
] as const;

export function AdvisorEntrances({ canOpenAdvisor }: { canOpenAdvisor: boolean }) {
  if (!canOpenAdvisor) return null;

  return (
    <nav
      aria-label="子站快捷入口"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-1 pt-3 text-xs"
    >
      <span className="font-medium text-ink-muted">快捷入口</span>
      {ENTRANCE_LINKS.map((link) => (
        <a
          key={link.path}
          href={buildAdvisorAdminLink(link.path)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-ink-muted transition-colors hover:text-brand-primary focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40"
        >
          {link.label}
          <ExternalLink className="h-3 w-3 opacity-60" aria-hidden="true" />
        </a>
      ))}
    </nav>
  );
}
