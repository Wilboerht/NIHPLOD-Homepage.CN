import { describe, expect, it } from "vitest";
import { buildEmailSnippet, renderEmailHtmlDocument } from "@/lib/email/render";

describe("email html rendering", () => {
  it("移除脚本并禁用内联事件", () => {
    const doc = renderEmailHtmlDocument({
      html: '<p onclick="alert(1)">hi</p><script>alert(2)</script>',
      text: null,
    });
    expect(doc).not.toContain("<script");
    expect(doc).not.toContain("onclick");
    expect(doc).toContain("hi");
    expect(doc).toContain("Content-Security-Policy");
  });

  it("默认屏蔽远程图片并允许 CID 内联图", () => {
    const doc = renderEmailHtmlDocument({
      html: '<img src="https://tracker.example.com/a.png"><img src="cid:logo@x">',
      text: null,
      inlineAttachments: [{ id: "att1", contentId: "logo@x" }],
    });
    expect(doc).not.toMatch(/<img[^>]*\ssrc="https:\/\/tracker\.example\.com/);
    expect(doc).toContain('data-remote-src="https://tracker.example.com');
    expect(doc).toContain("img-src 'self' data:");
    expect(doc).toContain("data-blocked-image");
    expect(doc).toContain("/api/admin/email/attachments/att1?inline=1");
  });

  it("显式允许后保留远程图片", () => {
    const doc = renderEmailHtmlDocument({
      html: '<img src="https://cdn.example.com/a.png">',
      text: null,
      allowRemoteImages: true,
    });
    expect(doc).toContain("https://cdn.example.com/a.png");
  });

  it("无 HTML 时回退为转义纯文本", () => {
    const doc = renderEmailHtmlDocument({ html: null, text: "<b>hello</b>" });
    expect(doc).toContain("&lt;b&gt;hello&lt;/b&gt;");
  });

  it("摘要优先取纯文本", () => {
    expect(buildEmailSnippet("hello   world", "<p>fallback</p>")).toBe("hello   world");
    expect(buildEmailSnippet(null, "<p>html text</p>")).toBe("html text");
  });

  it("只保留 http(s)/mailto/tel/站内链接", () => {
    const doc = renderEmailHtmlDocument({
      html: '<a href="javascript:alert(1)">a</a><a href="data:text/html,<script>alert(1)</script>">b</a><a href="//evil.example.com">c</a><a href="https://example.com/x">ok</a><a href="/admin">local</a>',
      text: null,
    });
    expect(doc).not.toMatch(/href="javascript:/i);
    expect(doc).not.toMatch(/href="data:/i);
    expect(doc).not.toMatch(/href="\/\/evil\.example\.com"/i);
    expect(doc).toContain('href="https://example.com/x"');
    expect(doc).toContain('href="/admin"');
    expect(doc).toContain('rel="noopener noreferrer"');
  });
});
