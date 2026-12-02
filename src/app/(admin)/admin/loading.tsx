import { Spinner } from "@/components/ui/Spinner";

export default function AdminLoading() {
  return (
    <div
      className="flex min-h-[60vh] flex-col items-center justify-center gap-3"
      role="status"
      aria-label="页面加载中"
    >
      <Spinner size="lg" />
      <p className="text-sm text-ink-muted">页面加载中...</p>
    </div>
  );
}
