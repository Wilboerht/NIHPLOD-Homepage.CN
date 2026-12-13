import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { SITE_URL } from "@/lib/site-url";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const QuerySchema = z.object({
  q: z.string().trim().max(60).optional().default(""),
  limit: z.coerce.number().int().min(1).max(20).default(12),
});

function imageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  if (/^https:\/\//i.test(value)) return value;
  if (/^http:\/\//i.test(value)) return value.replace(/^http:/i, "https:");
  if (value.startsWith("/")) return `${SITE_URL}${value}`;
  return null;
}

export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "support:conversations:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话回复" } },
        { status: 403 }
      );
    }
    const limited = await checkAdminRateLimit(request, "admin-read");
    if (limited) return limited;

    const parsed = QuerySchema.safeParse({
      q: request.nextUrl.searchParams.get("q") || undefined,
      limit: request.nextUrl.searchParams.get("limit") || undefined,
    });
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "搜索参数无效" } },
        { status: 400 }
      );
    }

    const query = parsed.data.q;
    const products = await prisma.product.findMany({
      where: {
        published: true,
        category: { visible: true },
        ...(query
          ? {
              OR: [
                { name: { contains: query, mode: "insensitive" as const } },
                { nameEn: { contains: query, mode: "insensitive" as const } },
                { slug: { contains: query, mode: "insensitive" as const } },
              ],
            }
          : {}),
      },
      orderBy: [{ order: "asc" }, { updatedAt: "desc" }],
      take: parsed.data.limit,
      select: {
        id: true,
        name: true,
        price: true,
        capacity: true,
        category: { select: { name: true } },
        images: { take: 1, orderBy: { order: "asc" }, select: { url: true } },
      },
    });

    return NextResponse.json({
      success: true,
      data: {
        products: products.map((product) => ({
          id: product.id,
          name: product.name,
          price: Number(product.price).toString(),
          capacity: product.capacity,
          category: product.category.name,
          image: imageUrl(product.images[0]?.url),
        })),
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] product search failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "搜索产品失败" } },
      { status: 500 }
    );
  }
}
