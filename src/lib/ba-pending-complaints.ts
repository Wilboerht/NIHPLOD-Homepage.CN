/**
 * 仪表盘 BA 举报待处理计数
 *
 * 权限门禁与侧边栏红点一致；计数短缓存，避免仪表盘每次渲染都阻塞在 BA 调用上。
 */
import { unstable_cache } from "next/cache";
import { canReadBaComplaints } from "./admin-permissions";
import { fetchBaPendingComplaintsCount } from "./ba-internal";

const CACHE_TTL_SECONDS = 30;

const getCachedBaPendingComplaintsCount = unstable_cache(
  () => fetchBaPendingComplaintsCount(),
  ["admin-ba-pending-complaints-v1"],
  { revalidate: CACHE_TTL_SECONDS, tags: ["admin-stats"] }
);

/** 无 BA 举报权限返回 undefined（不渲染队列）；BA 服务异常按 0 处理。 */
export async function getAdminBaPendingComplaints(admin: {
  role: string;
  permissions?: string[] | null;
  permissionOverrides?: string[] | null;
}): Promise<number | undefined> {
  if (!canReadBaComplaints(admin)) return undefined;
  return getCachedBaPendingComplaintsCount();
}
