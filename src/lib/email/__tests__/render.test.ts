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

  it("允许远程图片时可通过同源代理加载", () => {
    const doc = renderEmailHtmlDocument({
      html: '<img src="https://cdn.example.com/a.png">',
      text: null,
      allowRemoteImages: true,
      proxyRemoteImages: true,
    });
    expect(doc).toContain("/api/admin/email/images/proxy?url=");
    expect(doc).toContain(encodeURIComponent("https://cdn.example.com/a.png"));
    expect(doc).toContain("img-src 'self' data:;");
  });

  it("background 属性的远程图也走同源代理，关闭时移除", () => {
    const allowed = renderEmailHtmlDocument({
      html: '<table background="https://cdn.example.com/bg.png"></table>',
      text: null,
      allowRemoteImages: true,
      proxyRemoteImages: true,
    });
    expect(allowed).toContain("/api/admin/email/images/proxy?url=");

    const blocked = renderEmailHtmlDocument({
      html: '<table background="https://cdn.example.com/bg.png"></table>',
      text: null,
    });
    expect(blocked).not.toContain("background=");
  });

  it("background 属性的 CID 图解析为内嵌图片", () => {
    const doc = renderEmailHtmlDocument({
      html: '<table background="cid:bg@x"></table>',
      text: null,
      inlineAttachments: [
        {
          id: "att-bg",
          contentId: "bg@x",
          url: "data:image/png;base64,BBBB",
        },
      ],
    });
    expect(doc).toContain('background="data:image/png;base64,BBBB"');
  });

  it("CSS 中的 CID 背景图也会解析为内嵌图片", () => {
    const doc = renderEmailHtmlDocument({
      html: '<div style="background-image:url(\'cid:bg@x\')">x</div>',
      text: null,
      inlineAttachments: [
        {
          id: "att-bg",
          contentId: "bg@x",
          url: "data:image/png;base64,BBBB",
        },
      ],
    });
    expect(doc).toContain("data:image/png;base64,BBBB");
  });

  it("远程 CSS 背景图也走同源代理", () => {
    const doc = renderEmailHtmlDocument({
      html: '<div style="background-image:url(\'https://cdn.example.com/bg.png\')">x</div>',
      text: null,
      allowRemoteImages: true,
      proxyRemoteImages: true,
    });
    expect(doc).toContain("/api/admin/email/images/proxy?url=");
    expect(doc).toContain(encodeURIComponent("https://cdn.example.com/bg.png"));
  });

  it("支持 baseUrl 和协议相对图片", () => {
    const doc = renderEmailHtmlDocument({
      html: '<img src="//cdn.example.com/a.png">',
      text: null,
      allowRemoteImages: true,
      baseUrl: "https://admin.example.com",
    });
    expect(doc).toContain('<base href="https://admin.example.com/" target="_blank">');
    expect(doc).toContain('src="//cdn.example.com/a.png"');
  });

  it("CID 解码百分号编码，并支持已解析的 data URL", () => {
    const doc = renderEmailHtmlDocument({
      html: '<img src="cid:Logo%40Example.com">',
      text: null,
      inlineAttachments: [
        {
          id: "att1",
          contentId: "logo@example.com",
          url: "data:image/png;base64,AAAA",
        },
      ],
    });
    expect(doc).toContain('src="data:image/png;base64,AAAA"');
  });

  it("被屏蔽的远程图片使用占位图而不是裂图", () => {
    const doc = renderEmailHtmlDocument({
      html: '<img src="https://tracker.example.com/a.png">',
      text: null,
    });
    expect(doc).toContain("data-blocked-image");
    expect(doc).toContain("data-remote-src");
    expect(doc).toContain("data:image/svg+xml");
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
