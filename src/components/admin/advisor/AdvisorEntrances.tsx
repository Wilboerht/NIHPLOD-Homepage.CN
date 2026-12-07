"use client";

import { ExternalLink } from "lucide-react";
import { PanelCard } from "@/components/admin/PanelCard";
import { buildAdvisorAdminLink } from "@/lib/advisor-admin-link";

const ENTRANCE_LINKS = [
  { label: "测肤用户", path: "/admin/users" },
  { label: "推荐规则", path: "/admin/recommendation-rules" },
  { label: "测肤产品", path: "/admin/products" },
  { label: "数据导出", path: "/admin/exports" },
  { label: "安全审计", path: "/admin/audit-logs" },
] as const;

export function AdvisorEntrances({ canOpenAdvisor }: { canOpenAdvisor: boolean }) {
  if (!canOpenAdvisor) return null;

  return (
    <PanelCard
      padding="sm"
      title="子站快捷入口"
      description="在主站内直接打开子站常用页面（新标签页）。"
    >
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {ENTRANCE_LINKS.map((link) => (
          <a
            key={link.path}
            href={buildAdvisorAdminLink(link.path)}
            target="_blank"
            rel="noopener noreferrer"
            className="group flex items-center justify-between gap-2 rounded-control border border-line px-3 py-2 text-sm text-ink-secondary transition-colors hover:border-brand-primary/30 hover:bg-brand-primary/5 hover:text-brand-primary focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
          >
            <span className="truncate">{link.label}</span>
            <ExternalLink
              className="h-3.5 w-3.5 shrink-0 text-ink-faint group-hover:text-brand-primary"
              aria-hidden="true"
            />
          </a>
        ))}
      </div>
    </PanelCard>
  );
}
