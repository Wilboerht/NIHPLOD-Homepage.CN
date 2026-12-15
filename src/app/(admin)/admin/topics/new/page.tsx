"use client";

import { ArrowLeft } from "lucide-react";
import { TopicForm } from "@/components/admin/TopicForm";
import { IconButton } from "@/components/admin/IconButton";
import { PageHeader } from "@/components/admin/PageHeader";
import { RequirePermission } from "@/components/admin/RequirePermission";
import { PageStack } from "@/components/admin";

function NewTopicContent() {
  return (
    <PageStack>
      <div className="flex items-start gap-1 sm:gap-2">
        <IconButton
          href="/admin/topics"
          label="返回专题列表"
          className="-ml-2 -mt-2 shrink-0 sm:-mt-1"
        >
          <ArrowLeft className="h-5 w-5" />
        </IconButton>
        <div className="min-w-0 flex-1">
          <PageHeader title="新增专题" description="创建专题；保存后可继续添加文章与调整展示" />
        </div>
      </div>
      <TopicForm />
    </PageStack>
  );
}

export default function NewTopicPage() {
  return (
    <RequirePermission allOfPermissions={["articles:read", "articles:write"]}>
      <NewTopicContent />
    </RequirePermission>
  );
}
