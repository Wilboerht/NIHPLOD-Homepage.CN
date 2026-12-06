"use client";

import { useRouter } from "next/navigation";
import { SegmentedControl } from "@/components/admin";
import { DASHBOARD_VIEW_LABELS, DASHBOARD_VIEWS, type DashboardView } from "./dashboard-views";

export function DashboardViewTabs({ value }: { value: DashboardView }) {
  const router = useRouter();
  return (
    <SegmentedControl
      ariaLabel="仪表盘视图"
      value={value}
      size="sm"
      className="shrink-0"
      onChange={(next) => {
        router.push(next === "overview" ? "/admin" : `/admin?tab=${next}`, { scroll: false });
      }}
      options={DASHBOARD_VIEWS.map((view) => ({
        value: view,
        label: DASHBOARD_VIEW_LABELS[view],
      }))}
    />
  );
}
