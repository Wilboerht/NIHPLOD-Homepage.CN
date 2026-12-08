import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ default: {}, prisma: {} }));
vi.mock("next/cache", () => ({
  unstable_cache: (fn: unknown) => fn,
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

import { buildExcerptFromContent, estimateReadingMinutes } from "@/lib/articles";

describe("estimateReadingMinutes", () => {
  it("空内容按 1 分钟处理", () => {
    expect(estimateReadingMinutes("")).toBe(1);
    expect(estimateReadingMinutes(null)).toBe(1);
  });

  it("中文按 400 字/分钟估算并向上取整", () => {
    expect(estimateReadingMinutes("字".repeat(400))).toBe(1);
    expect(estimateReadingMinutes("字".repeat(401))).toBe(2);
  });

  it("忽略 HTML 标签", () => {
    expect(estimateReadingMinutes(`<p>${"字".repeat(400)}</p>`)).toBe(1);
  });
});

describe("buildExcerptFromContent", () => {
  it("剥离标签并压缩空白", () => {
    expect(buildExcerptFromContent("<p>温和  洁面</p><p>屏障修护</p>")).toBe("温和 洁面 屏障修护");
  });

  it("超长时截断并追加省略号", () => {
    const excerpt = buildExcerptFromContent(`<p>${"字".repeat(200)}</p>`, 50);
    expect(excerpt).toHaveLength(51);
    expect(excerpt.endsWith("…")).toBe(true);
  });

  it("空内容返回空字符串", () => {
    expect(buildExcerptFromContent("")).toBe("");
  });
});
