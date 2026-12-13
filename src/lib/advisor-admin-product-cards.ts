import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import { htmlToPlainText } from "@/lib/html-sanitize";
import {
  isPurchasePlatformKey,
  isValidMiniProgramShortLink,
  PURCHASE_PLATFORM_LABELS,
  resolvePurchasePlatformKey,
} from "@/lib/purchase-platforms";
import { SITE_URL } from "@/lib/site-url";
import {
  sanitizeAdvisorProductCards,
  type AdvisorProductCardsPayload,
} from "@/lib/advisor-product-cards";

function absoluteImage(value: string | null | undefined): string | null {
  if (!value) return null;
  if (/^https:\/\//i.test(value)) return value;
  if (/^http:\/\//i.test(value)) return value.replace(/^http:/i, "https:");
  if (value.startsWith("/")) return `${SITE_URL}${value}`;
  return null;
}

function text(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/[【】[\]<>]/g, " ")
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export async function buildAdminProductCards(
  productIds: string[]
): Promise<AdvisorProductCardsPayload | null> {
  const uniqueIds = [...new Set(productIds)].slice(0, 3);
  if (uniqueIds.length === 0) return null;

  const products = await prisma.product.findMany({
    where: {
      id: { in: uniqueIds },
      published: true,
      category: { visible: true },
    },
    select: {
      id: true,
      name: true,
      price: true,
      capacity: true,
      description: true,
      usage: true,
      benefits: true,
      updatedAt: true,
      category: { select: { name: true } },
      images: { take: 1, orderBy: { order: "asc" }, select: { url: true } },
      purchaseLinks: { orderBy: { order: "asc" } },
    },
  });
  const byId = new Map(products.map((product) => [product.id, product]));
  const ordered = uniqueIds
    .map((id) => byId.get(id))
    .filter((product): product is (typeof products)[number] => Boolean(product));
  if (ordered.length === 0) return null;

  const items = ordered
    .map((product) => {
      const image = absoluteImage(product.images[0]?.url);
      if (!image) return null;
      const purchaseLinks = product.purchaseLinks
        .map((link) => {
          const platformKey =
            (isPurchasePlatformKey(link.platformKey) ? link.platformKey : null) ??
            resolvePurchasePlatformKey(link.platform);
          if (!platformKey) return null;
          const url = /^https?:\/\//i.test(link.url) ? link.url : undefined;
          const miniProgramShortLink =
            typeof link.miniProgramShortLink === "string" &&
            isValidMiniProgramShortLink(link.miniProgramShortLink)
              ? link.miniProgramShortLink
              : undefined;
          if (!url && !miniProgramShortLink) return null;
          return {
            platformKey,
            platform: PURCHASE_PLATFORM_LABELS[platformKey],
            ...(url ? { url } : {}),
            ...(miniProgramShortLink ? { miniProgramShortLink } : {}),
          };
        })
        .filter((link): link is NonNullable<typeof link> => Boolean(link))
        .slice(0, 4);

      return {
        id: product.id,
        name: text(product.name, 80),
        category: text(product.category.name, 40),
        price: Number(product.price).toString(),
        ...(product.capacity ? { capacity: text(product.capacity, 60) } : {}),
        image,
        benefits: product.benefits.map((item) => text(item, 60)).filter(Boolean).slice(0, 4),
        keyIngredients: [],
        description: text(htmlToPlainText(product.description), 220),
        ...(product.usage ? { howToUse: text(htmlToPlainText(product.usage), 260) } : {}),
        ...(purchaseLinks.length ? { purchaseLinks } : {}),
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  if (items.length === 0) return null;
  const catalogVersion = createHash("sha256")
    .update(ordered.map((product) => `${product.id}:${product.updatedAt.toISOString()}`).join("|"))
    .digest("hex")
    .slice(0, 12);

  return sanitizeAdvisorProductCards(
    { version: 1, catalogVersion, items },
    { allowedProductIds: items.map((item) => item.id), catalogVersion }
  );
}
