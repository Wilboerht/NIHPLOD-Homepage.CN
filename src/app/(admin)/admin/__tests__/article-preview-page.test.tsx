import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReactElement } from "react";

const mockGetCurrentAdmin = vi.hoisted(() => vi.fn());
const mockFindUnique = vi.hoisted(() => vi.fn());
const mockRedirect = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_REDIRECT");
  })
);
const mockNotFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  })
);

vi.mock("@/lib/auth", () => ({
  getCurrentAdmin: mockGetCurrentAdmin,
}));

vi.mock("@/lib/prisma", () => ({
  default: {
    article: {
      findUnique: mockFindUnique,
    },
  },
}));

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
  notFound: mockNotFound,
}));

vi.mock("next/link", () => ({
  default: () => null,
}));

vi.mock("next/image", () => ({
  default: () => null,
}));

vi.mock("@/lib/html-sanitize", () => ({
  sanitizeArticleHtml: (html: string) => html,
}));

import ArticlePreviewPage from "../articles/[id]/preview/page";
import { AdminAccessDenied } from "@/components/admin/AdminAccessDenied";

const VALID_CUID = "abcdefghijklmnopqrstuvwx";

type DeniedElement = ReactElement<{
  permissions?: string[];
  mode?: "all" | "any";
}>;

const article = {
  id: VALID_CUID,
  title: "未发布文章",
  slug: "draft-article",
  excerpt: "摘要",
  content: "<p>正文</p>",
  coverImage: null,
  coverImageAlt: null,
  published: false,
  publishedAt: null,
  deletedAt: null,
  authorName: "NIHPLOD",
  updatedAt: new Date(),
  collections: [],
};

function renderPage(id = VALID_CUID) {
  return ArticlePreviewPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve({}),
  });
}

describe("文章预览页服务端门禁", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue(article);
  });

  it("未登录时跳转登录页，且不查询文章", async () => {
    mockGetCurrentAdmin.mockResolvedValue(null);

    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT");
    expect(mockRedirect).toHaveBeenCalledWith("/admin-login?reauth=1");
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it("缺少 articles:read 时返回无权提示，且不查询文章", async () => {
    mockGetCurrentAdmin.mockResolvedValue({
      id: "admin-1",
      email: "hr@test.com",
      name: "HR",
      role: "hr",
      permissionOverrides: [],
    });

    const result = (await renderPage()) as DeniedElement;

    expect(result.type).toBe(AdminAccessDenied);
    expect(result.props.permissions).toEqual(["articles:read"]);
    expect(result.props.mode).toBe("all");
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it("有 articles:read 时正常查询并渲染预览", async () => {
    mockGetCurrentAdmin.mockResolvedValue({
      id: "admin-1",
      email: "ops@test.com",
      name: "Ops",
      role: "ops",
      permissionOverrides: [],
    });

    const result = await renderPage();

    expect(mockFindUnique).toHaveBeenCalledTimes(1);
    expect(result).toBeTruthy();
  });

  it("非法文章 ID 在通过鉴权后才按 404 处理", async () => {
    mockGetCurrentAdmin.mockResolvedValue({
      id: "admin-1",
      email: "ops@test.com",
      name: "Ops",
      role: "ops",
      permissionOverrides: [],
    });

    await expect(renderPage("not-a-cuid")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mockNotFound).toHaveBeenCalled();
  });

  it("非法文章 ID 且未登录时优先跳转登录页，不暴露 ID 校验结果", async () => {
    mockGetCurrentAdmin.mockResolvedValue(null);

    await expect(renderPage("not-a-cuid")).rejects.toThrow("NEXT_REDIRECT");
    expect(mockRedirect).toHaveBeenCalledWith("/admin-login?reauth=1");
    expect(mockNotFound).not.toHaveBeenCalled();
  });
});
