// @vitest-environment jsdom

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ClipboardCheck, MessageSquare } from "lucide-react";
import { CollapsiblePanel } from "@/components/admin/CollapsiblePanel";
import { DashboardModalCard } from "@/components/admin/DashboardModalCard";
import { OwnerGovernanceCard } from "@/components/admin/OwnerGovernanceCard";
import { PendingQueue, type PendingQueueItem } from "@/components/admin/PendingQueue";
import { SecurityMonitor } from "@/components/admin/SecurityMonitor";
import { StatStrip } from "@/components/admin/StatStrip";
import { StatsCard } from "@/components/admin/StatsCard";
import { SystemAlertIndicator } from "@/components/admin/SystemAlertIndicator";
import { SystemAlertsPanel } from "@/components/admin/SystemAlertsPanel";
import { TrendPanel } from "@/components/admin/TrendPanel";
import type { OwnerGovernanceData, SecurityMonitorData } from "@/lib/admin-dashboard-governance";
import type { SystemAlert } from "@/lib/system-alerts";

const pathnameState = vi.hoisted(() => ({ current: "/admin" }));

vi.mock("next/navigation", () => ({
  usePathname: () => pathnameState.current,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

const EMPTY_OWNER_DATA: OwnerGovernanceData = {
  approvals: { pending: 0, approvedAwaiting: 0, activeOwners: 0, recent: [], latestPending: [] },
  holders: [],
  ownerOnly: { total: 0, nonOwner: 0, events: [] },
  protectionRules: [],
  unenforcedActions: [],
};

const EMPTY_MONITOR_DATA: SecurityMonitorData = {
  windowHours: 24,
  sensitive: {
    total: 0,
    highRisk: 0,
    authFailures: 0,
    actors: 0,
    manual: 0,
    system: 0,
    failures: 0,
    events: [],
  },
  funds: {
    total: 0,
    highRisk: 0,
    authFailures: 0,
    actors: 0,
    manual: 0,
    system: 0,
    failures: 0,
    events: [],
  },
};

describe("管理端仪表盘组件", () => {
  it("CollapsiblePanel 默认收起，并提供一行摘要", () => {
    render(
      <CollapsiblePanel title="SSO 概览" summary="3 个 Client">
        <p>展开内容</p>
      </CollapsiblePanel>
    );

    const details = screen.getByText("SSO 概览").closest("details");
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute("open");
    expect(screen.getByText("3 个 Client")).toBeInTheDocument();
  });

  it("CollapsiblePanel 支持 defaultOpen", () => {
    render(
      <CollapsiblePanel title="SSO 概览" defaultOpen>
        <p>展开内容</p>
      </CollapsiblePanel>
    );

    expect(screen.getByText("SSO 概览").closest("details")).toHaveAttribute("open");
  });

  it("StatStrip 渲染标签、数值与说明", () => {
    render(
      <StatStrip items={[{ label: "用户总数", value: "1,234", description: "含已注销账号" }]} />
    );

    expect(screen.getByText("用户总数")).toBeInTheDocument();
    expect(screen.getByText("1,234")).toBeInTheDocument();
    expect(screen.getByText("含已注销账号")).toBeInTheDocument();
  });

  it("StatStrip 支持风险色调", () => {
    render(<StatStrip items={[{ label: "高危/严重", value: "2", tone: "danger" }]} />);

    expect(screen.getByText("2")).toHaveClass("text-status-danger-fg");
  });

  it("StatsCard 支持整卡链接下钻", () => {
    render(
      <StatsCard
        title="用户总数"
        value="1,234"
        description="今日 +3"
        icon={<MessageSquare />}
        href="/admin/users"
      />
    );

    const link = screen.getByRole("link", { name: /用户总数/ });
    expect(link).toHaveAttribute("href", "/admin/users");
    expect(within(link).getByText("1,234")).toBeInTheDocument();
  });

  it("DashboardModalCard 首屏展示预览，点击查看详情后打开完整内容", () => {
    render(
      <DashboardModalCard title="最近留言" summary="未读 2 · 最近 3 条" preview={<p>预览内容</p>}>
        <p>弹窗内容</p>
      </DashboardModalCard>
    );

    expect(screen.getByText("预览内容")).toBeInTheDocument();
    expect(screen.queryByText("弹窗内容")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "查看 最近留言 详情" }));

    expect(screen.getByRole("dialog", { name: "最近留言" })).toBeInTheDocument();
    expect(screen.getByText("弹窗内容")).toBeInTheDocument();
  });

  it("TrendPanel 展示今日与 7 日汇总", () => {
    render(
      <TrendPanel
        days={["2026-11-29", "2026-11-30", "2026-12-01"]}
        series={[{ key: "users", label: "新增用户", values: [1, 2, 3] }]}
      />
    );

    const trendSection = screen.getByRole("heading", { name: "新增用户" }).closest("section");
    expect(trendSection).toHaveTextContent("今日 3 · 7 日 6");
    expect(trendSection?.parentElement).toHaveClass("grid-cols-1");
  });

  it("TrendPanel 无数据时使用紧凑空态", () => {
    render(
      <TrendPanel
        days={["2026-11-29", "2026-11-30"]}
        series={[{ key: "users", label: "新增用户", values: [0, 0] }]}
      />
    );

    expect(screen.getByText("暂无新增")).toBeInTheDocument();
    expect(screen.getByText(/近 7 日新增用户走势/)).toBeInTheDocument();
  });

  it("SystemAlertsPanel 单条告警保持整行宽度，不产生空白网格", () => {
    const { container } = render(
      <SystemAlertsPanel
        alerts={[{ key: "cron", label: "定时任务失败", count: 2, href: "/admin/cron-tasks" }]}
      />
    );

    expect(container.querySelector(".grid")).toHaveClass("grid-cols-1");
    expect(container.querySelectorAll("a")).toHaveLength(1);
  });

  it("SystemAlertsPanel 在首屏展示告警入口", () => {
    render(
      <SystemAlertsPanel
        alerts={[
          { key: "cron", label: "定时任务失败", count: 2, href: "/admin/cron-tasks" },
          { key: "webhooks", label: "通知投递失败", count: 1, href: "/admin/webhook-failures" },
        ]}
      />
    );

    const link = screen.getByRole("link", { name: /定时任务失败/ });
    expect(link).toHaveAttribute("href", "/admin/cron-tasks");
    expect(within(link).getByText("2")).toBeInTheDocument();
    expect(screen.getByText("共 3 项")).toBeInTheDocument();
  });

  it("SystemAlertIndicator 无告警时不渲染", () => {
    const { container } = render(<SystemAlertIndicator alerts={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("SystemAlertIndicator 在标题旁展示感叹号，展开后显示告警入口", () => {
    render(
      <SystemAlertIndicator
        alerts={[
          {
            key: "account-deletions",
            label: "注销执行失败",
            count: 1,
            href: "/admin/account-deletions",
          },
          { key: "webhooks", label: "Webhook 投递失败", count: 3, href: "/admin/webhook-failures" },
        ]}
      />
    );

    const trigger = screen.getByLabelText("系统告警，共 4 项");
    expect(trigger).toBeInTheDocument();
    fireEvent.click(trigger);

    const deletionLink = screen.getByRole("link", { name: /注销执行失败/ });
    expect(deletionLink).toHaveAttribute("href", "/admin/account-deletions");
    expect(within(deletionLink).getByText("1")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Webhook 投递失败/ })).toHaveAttribute(
      "href",
      "/admin/webhook-failures"
    );
  });

  it("SystemAlertIndicator 仅图标模式不撑满整行，带标签模式才撑满", () => {
    const alerts: SystemAlert[] = [
      { key: "cron", label: "定时任务失败", count: 2, href: "/admin/cron-tasks" },
    ];
    const { rerender } = render(<SystemAlertIndicator alerts={alerts} />);

    const details = screen.getByLabelText("系统告警，共 2 项").closest("details");
    expect(details).not.toHaveClass("w-full");

    rerender(<SystemAlertIndicator alerts={alerts} showLabel />);
    expect(screen.getByLabelText("系统告警，共 2 项").closest("details")).toHaveClass("w-full");
  });

  it("SystemAlertIndicator 路由切换后自动收起弹层", () => {
    pathnameState.current = "/admin";
    const { rerender } = render(
      <SystemAlertIndicator
        alerts={[{ key: "cron", label: "定时任务失败", count: 2, href: "/admin/cron-tasks" }]}
      />
    );

    const trigger = screen.getByLabelText("系统告警，共 2 项");
    const details = trigger.closest("details") as HTMLDetailsElement;
    fireEvent.click(trigger);
    expect(details.open).toBe(true);

    pathnameState.current = "/admin/cron-tasks";
    rerender(
      <SystemAlertIndicator
        alerts={[{ key: "cron", label: "定时任务失败", count: 2, href: "/admin/cron-tasks" }]}
      />
    );
    expect(details.open).toBe(false);
  });

  it("PendingQueue 全部为零时不渲染，避免与完成态卡片重复", () => {
    const items: PendingQueueItem[] = [
      {
        key: "messages",
        label: "未读留言",
        count: 0,
        href: "/admin/messages?status=unread",
        icon: MessageSquare,
      },
    ];

    const { container } = render(<PendingQueue items={items} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("PendingQueue 使用平铺网格，移动端保持单列", () => {
    const items: PendingQueueItem[] = Array.from({ length: 5 }, (_, index) => ({
      key: `queue-${index}`,
      label: `队列 ${index + 1}`,
      count: index + 1,
      href: `/admin/queue-${index}`,
      icon: MessageSquare,
    }));

    const { container } = render(<PendingQueue items={items} />);

    const grid = container.querySelector(".grid");
    expect(grid).toHaveClass("grid-cols-1", "xl:grid-cols-5");
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(5);
    expect(links[4]).toHaveClass("sm:col-span-2", "xl:col-span-1");
  });

  it("PendingQueue 超过 5 个队列时保持四列网格", () => {
    const items: PendingQueueItem[] = Array.from({ length: 6 }, (_, index) => ({
      key: `queue-${index}`,
      label: `队列 ${index + 1}`,
      count: index + 1,
      href: `/admin/queue-${index}`,
      icon: MessageSquare,
    }));

    const { container } = render(<PendingQueue items={items} />);

    expect(container.querySelector(".grid")).toHaveClass("xl:grid-cols-4");
  });

  it("PendingQueue 只渲染有积压的队列，并展示金额与时效", () => {
    const items: PendingQueueItem[] = [
      {
        key: "messages",
        label: "未读留言",
        count: 3,
        href: "/admin/messages?status=unread",
        icon: MessageSquare,
        oldestAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
      },
      {
        key: "spent",
        label: "消费补录待审",
        count: 2,
        href: "/admin/spent-adjustments?status=PENDING",
        icon: ClipboardCheck,
        amountYuan: 1200,
      },
      {
        key: "applications",
        label: "简历待处理",
        count: 0,
        href: "/admin/applications?status=pending",
        icon: MessageSquare,
      },
    ];

    render(<PendingQueue items={items} />);

    expect(screen.getByRole("link", { name: "未读留言 3 项" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "消费补录待审 2 项" })).toBeInTheDocument();
    expect(screen.queryByText("简历待处理")).toBeNull();
    expect(screen.getByText(/最老 \d+ 天/)).toBeInTheDocument();
    expect(screen.getByText("申报 ¥1,200")).toBeInTheDocument();
    expect(screen.getByText("共 5 项")).toBeInTheDocument();
  });
});

describe("治理与监控卡片弹窗", () => {
  it("默认展示摘要与预览，点击后打开弹窗", () => {
    render(<OwnerGovernanceCard data={EMPTY_OWNER_DATA} />);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("审批、owner 级权限与高风险操作概览")).toBeInTheDocument();
    expect(screen.getByText("待我审批").closest("div")).toHaveTextContent("0");

    fireEvent.click(screen.getByRole("button", { name: /Owner 治理/ }));

    const dialog = screen.getByRole("dialog", { name: "Owner 治理" });
    expect(within(dialog).getByText("Owner 专属操作（近 24 小时）")).toBeInTheDocument();
  });

  it("有待审批或高风险时在预览中提示，不自动打开弹窗", () => {
    const owner = render(
      <OwnerGovernanceCard
        data={{
          ...EMPTY_OWNER_DATA,
          approvals: { ...EMPTY_OWNER_DATA.approvals, pending: 1 },
        }}
      />
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("待我审批").closest("div")).toHaveTextContent("1");
    owner.unmount();

    render(
      <SecurityMonitor
        data={{
          ...EMPTY_MONITOR_DATA,
          sensitive: { ...EMPTY_MONITOR_DATA.sensitive, highRisk: 1 },
        }}
      />
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("高危/严重").closest("div")).toHaveTextContent("1");
  });

  it("安全与资金监控点击后打开弹窗", () => {
    render(<SecurityMonitor data={EMPTY_MONITOR_DATA} />);

    fireEvent.click(screen.getByRole("button", { name: /安全与资金监控/ }));

    const dialog = screen.getByRole("dialog", { name: "安全与资金监控" });
    expect(within(dialog).getByText("敏感操作")).toBeInTheDocument();
    expect(within(dialog).getByText("资金操作")).toBeInTheDocument();
  });

  it("监控加载失败时点击弹窗展示错误说明", () => {
    render(<SecurityMonitor data={null} error />);

    fireEvent.click(screen.getByRole("button", { name: /安全与资金监控/ }));

    const dialog = screen.getByRole("dialog", { name: "安全与资金监控" });
    expect(within(dialog).getByText("监控数据加载失败")).toBeInTheDocument();
  });
});
