"use client";

import { PageHeader } from "@/components/admin/PageHeader";
import { PageStack, SegmentedControl } from "@/components/admin";
import { useListQuery } from "@/hooks/useListQuery";
import { AlertEventsView } from "./AlertEventsView";
import { NotificationHistoryView } from "./NotificationHistoryView";

const VIEW_OPTIONS = [
  { value: "events", label: "告警事件" },
  { value: "notifications", label: "通知流水" },
] as const;

type AlertsView = (typeof VIEW_OPTIONS)[number]["value"];

export default function AdminAlertsPage() {
  const { get, update } = useListQuery();
  const view: AlertsView = get("view") === "notifications" ? "notifications" : "events";
  const isEvents = view === "events";

  return (
    <PageStack className="gap-4">
      <PageHeader
        title="告警历史"
        description={
          isEvents
            ? "系统告警的触发与恢复时间线；当前活跃告警实时展示，明细见「通知流水」。"
            : "企业微信通知发送流水（含投递结果）；敏感明细仅对具备审计敏感权限的管理员可见。"
        }
        actions={
          <SegmentedControl
            ariaLabel="切换告警历史视图"
            value={view}
            options={VIEW_OPTIONS}
            onChange={(next) => update({ view: next === "events" ? null : next, page: null })}
          />
        }
      />
      {isEvents ? <AlertEventsView /> : <NotificationHistoryView />}
    </PageStack>
  );
}
