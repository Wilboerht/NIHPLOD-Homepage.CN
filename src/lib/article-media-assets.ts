import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { collectArticleContentImageUrls, isManagedArticleImageUrl } from "@/lib/article-media";
import { enqueueMediaDeletions } from "@/lib/media-deletion";

export interface ArticleImageRef {
  url: string;
  kind: "cover" | "content";
}

const ORPHAN_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

function filenameFromUrl(url: string): string | null {
  try {
    const pathname = url.startsWith("http") ? new URL(url).pathname : url;
    const name = pathname.split("/").filter(Boolean).pop();
    return name ? decodeURIComponent(name) : null;
  } catch {
    return null;
  }
}

/** 只有上传到品牌动态目录的图片才纳入资产生命周期；静态图/其他目录仅做引用统计。 */
function isArticleUploadUrl(url: string): boolean {
  if (!isManagedArticleImageUrl(url)) return false;
  if (url.startsWith("/uploads/articles/")) return true;
  try {
    return new URL(url).pathname.startsWith("/articles/");
  } catch {
    return false;
  }
}

export function collectArticleImageRefs(
  coverImage: string | null | undefined,
  content: string | null | undefined
): ArticleImageRef[] {
  const refs: ArticleImageRef[] = [];
  const cover = coverImage?.trim();
  if (cover && isManagedArticleImageUrl(cover)) {
    refs.push({ url: cover, kind: "cover" });
  }
  for (const url of collectArticleContentImageUrls(content)) {
    refs.push({ url, kind: "content" });
  }
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = `${ref.kind}|${ref.url}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 同步文章对媒体资产的引用。必须在文章保存事务内调用。
 * 历史图片（未经过上传接口）会在首次引用时补建资产记录，纳入媒体库。
 */
export async function syncArticleMediaUsage(
  tx: Prisma.TransactionClient,
  articleId: string,
  refs: ArticleImageRef[]
): Promise<void> {
  await tx.articleMediaUsage.deleteMany({ where: { articleId } });
  if (refs.length === 0) return;

  const urls = Array.from(new Set(refs.map((ref) => ref.url)));
  const existing = await tx.articleMediaAsset.findMany({
    where: { url: { in: urls } },
    select: { id: true, url: true },
  });
  const assetByUrl = new Map(existing.map((asset) => [asset.url, asset]));

  for (const url of urls) {
    if (assetByUrl.has(url) || !isArticleUploadUrl(url)) continue;
    const asset = await tx.articleMediaAsset.upsert({
      where: { url },
      create: {
        url,
        objectKey: url,
        filename: filenameFromUrl(url),
        contentType: null,
        sizeBytes: null,
      },
      update: {},
      select: { id: true, url: true },
    });
    assetByUrl.set(url, asset);
  }

  const usages = refs.flatMap((ref) => {
    const asset = assetByUrl.get(ref.url);
    return asset ? [{ assetId: asset.id, articleId, kind: ref.kind }] : [];
  });
  if (usages.length > 0) {
    await tx.articleMediaUsage.createMany({ data: usages, skipDuplicates: true });
  }
}

/** 文章彻底删除后：对不再被引用的资产入队删除。必须在删除文章的同一事务内调用。 */
export async function enqueueUnusedAssetsAfterArticleDelete(
  tx: Prisma.TransactionClient,
  assetIds: string[]
): Promise<void> {
  for (const assetId of Array.from(new Set(assetIds))) {
    const remaining = await tx.articleMediaUsage.count({ where: { assetId } });
    if (remaining > 0) continue;
    const asset = await tx.articleMediaAsset.findUnique({
      where: { id: assetId },
      select: { id: true, url: true, derivedUrls: true },
    });
    if (!asset) continue;
    // 专题封面引用不在 ArticleMediaUsage 中，必须额外检查，避免误删线上封面资产
    if (await isArticleMediaReferencedByCollection([asset.url, ...asset.derivedUrls], tx)) {
      continue;
    }
    // 其他文章的历史版本可能仍引用该图片；保守保留
    if (await isArticleMediaReferencedByRevision(asset.url)) continue;
    await enqueueMediaDeletions(tx, [asset.url, ...asset.derivedUrls]);
    await tx.articleMediaAsset.delete({ where: { id: asset.id } });
  }
}

/**
 * 判断媒体 URL 是否仍出现在任意文章版本快照中。
 * 历史版本恢复后仍需展示图片，因此清理孤儿媒体时必须保留。
 */
export async function isArticleMediaReferencedByRevision(url: string): Promise<boolean> {
  if (!url) return false;
  try {
    const rows = await prisma.$queryRaw<{ exists: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM "ArticleRevision"
        WHERE POSITION(${url} IN COALESCE("snapshot"->>'content', '')) > 0
           OR ("snapshot"->>'coverImage') = ${url}
      ) AS "exists"
    `;
    return rows[0]?.exists === true;
  } catch (error) {
    // 查询失败时保守保留文件
    apiConsole.error("[ArticleMedia] 检查版本引用失败:", error);
    return true;
  }
}

/** 上传接口登记资产（best-effort，失败不阻断上传） */
export async function registerArticleMediaAsset(input: {
  url: string;
  filename?: string | null;
  contentType?: string | null;
  sizeBytes?: number | null;
  width?: number | null;
  height?: number | null;
  derivedUrls?: string[];
  createdBy?: string | null;
}): Promise<void> {
  try {
    await prisma.articleMediaAsset.upsert({
      where: { url: input.url },
      create: {
        url: input.url,
        objectKey: input.url,
        derivedUrls: input.derivedUrls ?? [],
        filename: input.filename ?? filenameFromUrl(input.url),
        contentType: input.contentType ?? null,
        sizeBytes: input.sizeBytes ?? null,
        width: input.width ?? null,
        height: input.height ?? null,
        createdBy: input.createdBy ?? null,
      },
      update: {},
    });
  } catch (error) {
    apiConsole.error("[ArticleMedia] 登记媒体资产失败:", error);
  }
}

/**
 * 专题封面同样引用品牌动态媒体资产，但不在 ArticleMediaUsage 中。
 * 清理、删除和媒体库统计都必须检查专题封面，避免误删线上封面。
 */
export async function isArticleMediaReferencedByCollection(
  urls: string | readonly string[],
  client: Pick<Prisma.TransactionClient, "articleCollection"> | typeof prisma = prisma
): Promise<boolean> {
  const candidates = Array.from(
    new Set((Array.isArray(urls) ? urls : [urls]).map((url) => url.trim()).filter(Boolean))
  );
  if (candidates.length === 0) return false;
  try {
    const cover = await client.articleCollection.findFirst({
      where: { coverImage: { in: candidates } },
      select: { id: true },
    });
    return Boolean(cover);
  } catch (error) {
    // 查询失败时保守保留，宁可延迟清理也不能误删封面
    apiConsole.error("[ArticleMedia] 检查专题封面引用失败:", error);
    return true;
  }
}

/** 清理超过宽限期且没有任何文章/专题引用的媒体资产 */
export async function purgeOrphanArticleMedia(limit = 50): Promise<number> {
  const cutoff = new Date(Date.now() - ORPHAN_GRACE_MS);
  const candidates = await prisma.articleMediaAsset.findMany({
    where: { createdAt: { lt: cutoff }, usages: { none: {} } },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { id: true, url: true, derivedUrls: true },
  });

  let purged = 0;
  for (const candidate of candidates) {
    if (await isArticleMediaReferencedByRevision(candidate.url)) continue;
    if (await isArticleMediaReferencedByCollection([candidate.url, ...candidate.derivedUrls])) {
      continue;
    }
    const claimed = await prisma.$transaction(async (tx) => {
      const fresh = await tx.articleMediaAsset.findFirst({
        where: { id: candidate.id, usages: { none: {} } },
        select: { id: true },
      });
      if (!fresh) return false;
      if (
        await isArticleMediaReferencedByCollection([candidate.url, ...candidate.derivedUrls], tx)
      ) {
        return false;
      }
      await enqueueMediaDeletions(tx, [candidate.url, ...candidate.derivedUrls]);
      await tx.articleMediaAsset.delete({ where: { id: candidate.id } });
      return true;
    });
    if (claimed) purged += 1;
  }
  return purged;
}
