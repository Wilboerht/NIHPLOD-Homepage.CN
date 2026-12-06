"use client";

import { useEffect, useState } from "react";
import { useRouter, useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { JobForm } from "@/components/admin/JobForm";
import { IconButton } from "@/components/admin/IconButton";
import { PageHeader } from "@/components/admin/PageHeader";
import { RequirePermission } from "@/components/admin/RequirePermission";
import { Spinner } from "@/components/ui/Spinner";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { apiGet, ApiError } from "@/lib/api-client";
import { apiConsole } from "@/lib/logger";
import { ErrorState, PageStack } from "@/components/admin";

interface JobData {
  id: string;
  title: string;
  titleEn: string;
  location: string;
  type: "fulltime" | "parttime" | "intern";
  description: string;
  requirements: string;
  salary: string | null;
  published: boolean;
  order: number;
  longitude: number | null;
  latitude: number | null;
}

function EditJobContent() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const jobId = params.id as string;
  const returnToParam = searchParams.get("returnTo") ?? "";
  const backHref = returnToParam.startsWith("/admin/jobs") ? returnToParam : "/admin/jobs";
  const { error: showError } = useToast();

  const [job, setJob] = useState<JobData | null>(null);
  const [loading, setLoading] = useState(true);

  // 获取职位数据
  useEffect(() => {
    const fetchJob = async () => {
      try {
        const data = await apiGet<JobData>(`/api/admin/jobs/${jobId}`);
        setJob(data);
      } catch (error) {
        apiConsole.error("获取职位数据失败:", error);
        if (error instanceof ApiError && error.status === 404) {
          showError("职位不存在");
        } else {
          showError("获取职位失败");
        }
        router.push("/admin/jobs");
      } finally {
        setLoading(false);
      }
    };

    fetchJob();
  }, [jobId, router, showError]);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Spinner size="lg" label="页面加载中" />
      </div>
    );
  }

  if (!job) {
    return (
      <PageStack>
        <ErrorState
          title="职位未找到"
          description="该职位可能已被删除或不存在。"
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/jobs">返回职位列表</Link>
            </Button>
          }
        />
      </PageStack>
    );
  }

  return (
    <PageStack>
      <div className="flex items-start gap-1 sm:gap-2">
        <IconButton href={backHref} label="返回职位列表" className="-ml-2 -mt-2 shrink-0 sm:-mt-1">
          <ArrowLeft className="h-5 w-5" />
        </IconButton>
        <div className="min-w-0 flex-1">
          <PageHeader title="编辑职位" description={job.title} />
        </div>
      </div>

      {/* 职位表单 */}
      <JobForm
        jobId={jobId}
        initialData={{
          title: job.title,
          titleEn: job.titleEn,
          location: job.location,
          type: job.type,
          description: job.description,
          requirements: job.requirements,
          salary: job.salary || "",
          published: job.published,
          // 必须回填，否则表单默认值会在保存时把排序重置为 0、坐标清空
          order: job.order,
          longitude: job.longitude,
          latitude: job.latitude,
        }}
      />
    </PageStack>
  );
}

export default function EditJobPage() {
  return (
    <RequirePermission permission="jobs:write">
      <RequirePermission permission="jobs:read">
        <EditJobContent />
      </RequirePermission>
    </RequirePermission>
  );
}
