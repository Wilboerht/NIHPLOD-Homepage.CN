import { describe, it, expect } from "vitest";
import {
  collectArticleContentImageUrls,
  findInvalidArticleImageUrl,
  isManagedArticleImageUrl,
} from "@/lib/article-media";
import { sanitizeArticleHtml } from "@/lib/html-sanitize";

describe("isManagedArticleImageUrl", () => {
  it("允许站内文章/图片目录与站点静态图片", () => {
    expect(isManagedArticleImageUrl("/uploads/articles/a.webp")).toBe(true);
    expect(isManagedArticleImageUrl("/uploads/images/b.png")).toBe(true);
    expect(isManagedArticleImageUrl("/images/og-image.png")).toBe(true);
  });

  it("拒绝外链、协议相对、blob 与危险协议", () => {
    for (const url of [
      "https://evil.example.com/a.jpg",
      "//evil.example.com/a.jpg",
      "blob:https://nihplod.cn/abc",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "",
    ]) {
      expect(isManagedArticleImageUrl(url), url).toBe(false);
    }
  });

  it("拒绝路径穿越", () => {
    expect(isManagedArticleImageUrl("/uploads/articles/../avatars/a.png")).toBe(false);
    expect(isManagedArticleImageUrl("/uploads/articles/%2e%2e/avatars/a.png")).toBe(false);
  });
});

describe("collectArticleContentImageUrls", () => {
  it("提取并去重 img src", () => {
    const html =
      '<p>x</p><img src="/uploads/articles/a.webp" alt=""><img src=\'/uploads/articles/a.webp\'><img src="/uploads/articles/b.webp">';
    expect(collectArticleContentImageUrls(html)).toEqual([
      "/uploads/articles/a.webp",
      "/uploads/articles/b.webp",
    ]);
  });

  it("没有图片时返回空数组", () => {
    expect(collectArticleContentImageUrls("<p>纯文本</p>")).toEqual([]);
    expect(collectArticleContentImageUrls(null)).toEqual([]);
  });

  it("属性值中的 <img> 文本不会被当成真实图片", () => {
    const sanitized = sanitizeArticleHtml(
      '<img alt="x > <img src=https://evil.example.com/a.jpg onerror=alert(1)>" src="/uploads/articles/a.webp">'
    );
    expect(collectArticleContentImageUrls(sanitized)).toEqual(["/uploads/articles/a.webp"]);
    expect(findInvalidArticleImageUrl({ content: sanitized })).toBeNull();
  });
});

describe("findInvalidArticleImageUrl", () => {
  it("封面或正文包含外链图片时返回第一个非法 URL", () => {
    expect(
      findInvalidArticleImageUrl({ coverImage: "https://evil.example.com/a.jpg", content: "" })
    ).toBe("https://evil.example.com/a.jpg");

    expect(
      findInvalidArticleImageUrl({
        coverImage: "/uploads/articles/cover.webp",
        content: '<p>x</p><img src="https://evil.example.com/b.jpg">',
      })
    ).toBe("https://evil.example.com/b.jpg");
  });

  it("全部为站内图片时返回 null", () => {
    expect(
      findInvalidArticleImageUrl({
        coverImage: "/uploads/articles/cover.webp",
        content: '<img src="/uploads/articles/content.webp">',
      })
    ).toBeNull();
  });
});
