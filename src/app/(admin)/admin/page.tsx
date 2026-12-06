import { Suspense } from "react";
import { redirect } from "next/navigation";
import { Shield } from "lucide-react";
import { PageStack } from "@/components/admin";
import {
  DashboardActivitySection,
  DashboardBottomSection,
  DashboardDistributionsSection,
  DashboardGovernanceSection,
  DashboardHeaderSection,
  DashboardOverviewSection,
  DashboardTrendSection,
} from "@/components/admin/dashboard/DashboardSections";
import {
  DashboardActivitySkeleton,
  DashboardCardsSkeleton,
  DashboardDistributionsSkeleton,
  DashboardHeaderSkeleton,
  DashboardOverviewSkeleton,
  DashboardTrendSkeleton,
} from "@/components/admin/dashboard/DashboardSectionSkeletons";
import { parseDashboardView } from "@/components/admin/dashboard/dashboard-views";
import { getCurrentAdmin } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";

export default async function AdminDashboard({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const admin = await getCurrentAdmin();
  if (!admin) {
    redirect("/admin-login?reauth=1");
  }

  if (!hasAdminPermission(admin, "dashboard:read")) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-2">
        <Shield className="h-10 w-10 text-ink-muted" />
        <p className="text-base font-medium text-ink-secondary">无权访问仪表盘</p>
        <p className="text-sm text-ink-muted">请联系超级管理员开通 dashboard:read 权限</p>
      </div>
    );
  }

  const { tab } = await searchParams;
  const view = parseDashboardView(tab);

  return (
    <PageStack className="gap-4">
      <Suspense fallback={<DashboardHeaderSkeleton />}>
        <DashboardHeaderSection admin={admin} view={view} />
      </Suspense>
      {view === "overview" && (
        <>
          <Suspense fallback={<DashboardOverviewSkeleton />}>
            <DashboardOverviewSection admin={admin} />
          </Suspense>
          <Suspense fallback={<DashboardTrendSkeleton />}>
            <DashboardTrendSection admin={admin} />
          </Suspense>
        </>
      )}
      {view === "insights" && (
        <>
          <Suspense fallback={<DashboardDistributionsSkeleton />}>
            <DashboardDistributionsSection admin={admin} />
          </Suspense>
          <Suspense fallback={<DashboardActivitySkeleton />}>
            <DashboardActivitySection admin={admin} />
          </Suspense>
        </>
      )}
      {view === "governance" && (
        <>
          <Suspense fallback={<DashboardCardsSkeleton count={2} />}>
            <DashboardGovernanceSection admin={admin} />
          </Suspense>
          <Suspense fallback={<DashboardCardsSkeleton count={2} />}>
            <DashboardBottomSection admin={admin} />
          </Suspense>
        </>
      )}
    </PageStack>
  );
}
