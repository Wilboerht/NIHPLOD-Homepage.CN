"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { TopicForm, type TopicFormInitialData } from "@/components/admin/TopicForm";
import { IconButton } from "@/components/admin/IconButton";
import { PageHeader } from "@/components/admin/PageHeader";
import { RequirePermission } from "@/components/admin/RequirePermission";
import { ErrorState, PageStack } from "@/components/admin";
import { Spinner } from "@/components/ui/Spinner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { apiGet, ApiError } from "@/lib/api-client";
import { apiConsole } from "@/lib/logger";

interface TopicData extends TopicFormInitialData {
  id: string;
  canIndex: boolean;
}

function EditTopicContent() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const topicId = params.id as string;
  const returnToParam = searchParams.get("returnTo") ?? "";
  const backHref = returnToParam.startsWith("/admin/topics") ? returnToParam : "/admin/topics";
  const { error: showError } = useToast();

  const [topic, setTopic] = useState<TopicData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchTopic = async () => {
      try {
        const data = await apiGet<TopicData>(`/api/admin/topics/${topicId}`);
        setTopic(data);
      } catch (error) {
        apiConsole.error("获取专题数据失败:", error);
        if (error instanceof ApiError && error.status === 404) {
          showError("专题不存在");
        } else {
          showError("获取专题失败");
        }
        router.push(backHref);
      } finally {
        setLoading(false);
      }
    };
    void fetchTopic();
  }, [backHref, router, showError, topicId]);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Spinner size="lg" label="页面加载中" />
      </div>
    );
  }

  if (!topic) {
    return (
      <PageStack>
        <ErrorState
          title="专题未找到"
          description="该专题可能已被删除或不存在。"
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/topics">返回专题列表</Link>
            </Button>
          }
        />
      </PageStack>
    );
  }

  return (
    <PageStack>
      <div className="flex items-start gap-1 sm:gap-2">
        <IconButton href={backHref} label="返回专题列表" className="-ml-2 -mt-2 shrink-0 sm:-mt-1">
          <ArrowLeft className="h-5 w-5" />
        </IconButton>
        <div className="min-w-0 flex-1">
          <PageHeader
            title="编辑专题"
            description={`${topic.title} · ${topic.publishedCount ?? 0} 篇已发布`}
            accessory={
              <Badge variant={topic.canIndex ? "success" : topic.indexable ? "warning" : "default"}>
                {topic.canIndex ? "可索引" : topic.indexable ? "索引待达标" : "未开启索引"}
              </Badge>
            }
          />
        </div>
      </div>
      <TopicForm
        topicId={topicId}
        initialData={{
          title: topic.title,
          slug: topic.slug,
          subtitle: topic.subtitle,
          description: topic.description,
          coverImage: topic.coverImage,
          coverImageAlt: topic.coverImageAlt,
          featured: topic.featured,
          indexable: topic.indexable,
          order: topic.order,
          articleIds: topic.articleIds,
          publishedCount: topic.publishedCount,
          updatedAt: topic.updatedAt,
        }}
      />
    </PageStack>
  );
}

export default function EditTopicPage() {
  return (
    <RequirePermission permission="articles:read">
      <RequirePermission permission="articles:write">
        <EditTopicContent />
      </RequirePermission>
    </RequirePermission>
  );
}
