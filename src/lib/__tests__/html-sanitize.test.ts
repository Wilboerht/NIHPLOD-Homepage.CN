/**
 * html-sanitize 工具测试
 * 重点覆盖 htmlToPlainText（小程序等纯文本消费方的展示字段转换）：
 * 块级结构保留换行、列表符号、链接取文字、实体解码、空白规范化
 */
import { describe, it, expect } from "vitest";
import {
  enhanceArticleImageSources,
  htmlToPlainText,
  sanitizeArticleHtml,
  sanitizeHtml,
} from "@/lib/html-sanitize";

describe("htmlToPlainText", () => {
  it("null/undefined/空串返回空字符串", () => {
    expect(htmlToPlainText(null)).toBe("");
    expect(htmlToPlainText(undefined)).toBe("");
    expect(htmlToPlainText("")).toBe("");
  });

  it("单段落剥离标签", () => {
    expect(htmlToPlainText("<p>温和洁面</p>")).toBe("温和洁面");
  });

  it("多个块级元素保留段落换行", () => {
    expect(htmlToPlainText("<p>第一段</p><p>第二段</p>")).toBe("第一段\n第二段");
  });

  it("<br> 转换行，行内标签直接剥离", () => {
    expect(htmlToPlainText("<p>你好<br><strong>粗体</strong>与<em>斜体</em></p>")).toBe(
      "你好\n粗体与斜体"
    );
  });

  it("列表项转项目符号", () => {
    expect(htmlToPlainText("<ul><li>一项</li><li>二项</li></ul>")).toBe("• 一项\n• 二项");
  });

  it("链接保留文字丢弃地址", () => {
    expect(htmlToPlainText('<p>访问 <a href="https://nihplod.cn">官网</a></p>')).toBe("访问 官网");
  });

  it("解码常见实体且避免二次解码", () => {
    expect(htmlToPlainText("<p>A &amp; B &lt;C&gt; &quot;D&quot; &#39;E&#39;&nbsp;F</p>")).toBe(
      "A & B <C> \"D\" 'E' F"
    );
  });

  it("压缩行内空白与连续空行", () => {
    expect(htmlToPlainText("<p>  a   b  </p><p></p><p></p><p>c</p>")).toBe("a b\n\nc");
  });

  it("纯文本（无标签）原样返回", () => {
    expect(htmlToPlainText("取适量于掌心搓揉起泡")).toBe("取适量于掌心搓揉起泡");
  });
});

describe("sanitizeHtml", () => {
  it("保留编辑器可创建的删除线、引用、分隔线与代码块，仍拦截脚本", () => {
    const sanitized = sanitizeHtml(
      "<p><s>删除线</s><blockquote>引用</blockquote><hr><pre><code>const a = 1</code></pre><script>alert(1)</script></p>"
    );
    expect(sanitized).toContain("<s>删除线</s>");
    expect(sanitized).toContain("<blockquote>引用</blockquote>");
    expect(sanitized).toContain("<hr>");
    expect(sanitized).toContain("<pre><code>const a = 1</code></pre>");
    expect(sanitized).not.toContain("script");
    expect(sanitized).not.toContain("alert(1)");
  });

  it("保留有序列表起始序号", () => {
    const sanitized = sanitizeHtml('<ol start="3"><li>从三开始</li></ol>');
    expect(sanitized).toContain('<ol start="3">');
    expect(sanitized).toContain("<li>从三开始</li>");
  });

  it("继续移除事件处理器与 style/class", () => {
    const sanitized = sanitizeHtml(
      '<blockquote class="x" style="color:red" onclick="alert(1)">引用</blockquote>'
    );
    expect(sanitized).toContain("<blockquote>引用</blockquote>");
    expect(sanitized).not.toContain("onclick");
    expect(sanitized).not.toContain("style=");
    expect(sanitized).not.toContain("class=");
  });
});

describe("sanitizeArticleHtml", () => {
  it("允许标题、引用、图片、图注与表格", () => {
    const html =
      '<h2>小节</h2><blockquote>引用</blockquote><figure><img src="/uploads/articles/a.webp" alt="图"><figcaption>图注</figcaption></figure><table><tbody><tr><td>1</td></tr></tbody></table>';
    const sanitized = sanitizeArticleHtml(html);
    expect(sanitized).toContain("<h2>小节</h2>");
    expect(sanitized).toContain("<blockquote>引用</blockquote>");
    expect(sanitized).toContain('src="/uploads/articles/a.webp"');
    expect(sanitized).toContain("<figure>");
    expect(sanitized).toContain("<figcaption>图注</figcaption>");
    expect(sanitized).toContain("<table>");
  });

  it("为正文图片补原生懒加载与异步解码，且不重复已有属性", () => {
    const sanitized = sanitizeArticleHtml(
      '<img src="/uploads/articles/a.webp"><img src="/uploads/articles/b.webp" loading="eager">'
    );
    expect(sanitized).toContain('loading="lazy"');
    expect(sanitized).toContain('decoding="async"');
    expect(sanitized).toContain('loading="eager"');
    expect((sanitized.match(/loading=/g) ?? []).length).toBe(2);
  });

  it("移除脚本、事件处理器、style/class/id", () => {
    const sanitized = sanitizeArticleHtml(
      '<p class="x" style="color:red" id="y" onclick="alert(1)">正文</p><script>alert(1)</script><img src="/uploads/articles/a.webp" onerror="alert(1)">'
    );
    expect(sanitized).toContain("<p>正文</p>");
    expect(sanitized).not.toContain("script");
    expect(sanitized).not.toContain("onclick");
    expect(sanitized).not.toContain("onerror");
    expect(sanitized).not.toContain("style=");
    expect(sanitized).not.toContain("class=");
  });

  it("阻止 javascript:/data: 链接", () => {
    const sanitized = sanitizeArticleHtml(
      '<a href="javascript:alert(1)">x</a><a href="data:text/html,abc">y</a><a href="/products/foo">z</a>'
    );
    expect(sanitized).not.toContain("javascript:");
    expect(sanitized).not.toContain("data:");
    expect(sanitized).toContain('href="/products/foo"');
  });

  it("拒绝 ftp 与协议相对链接，保留 http/mailto/tel", () => {
    const sanitized = sanitizeArticleHtml(
      '<a href="ftp://example.com/x">ftp</a><a href="//evil.example.com/y">proto</a><a href="https://nihplod.cn/z">https</a><a href="mailto:hi@nihplod.cn">mail</a><a href="tel:+8610000000000">tel</a>'
    );
    expect(sanitized).not.toContain("ftp://");
    expect(sanitized).not.toContain("//evil.example.com");
    expect(sanitized).toContain('href="https://nihplod.cn/z"');
    expect(sanitized).toContain('href="mailto:hi@nihplod.cn"');
    expect(sanitized).toContain('href="tel:+8610000000000"');
  });

  it("正文禁止 H1，保留 H2/H3", () => {
    const sanitized = sanitizeArticleHtml("<h1>一级</h1><h2>二级</h2><h3>三级</h3>");
    expect(sanitized).not.toContain("<h1");
    expect(sanitized).toContain("<h2>二级</h2>");
    expect(sanitized).toContain("<h3>三级</h3>");
    expect(sanitized).toContain("一级");
  });

  it("保留 TiPTap 输出表格的单元格结构（列宽等装饰属性被剥离）", () => {
    const sanitized = sanitizeArticleHtml(
      '<table style="min-width: 75px"><colgroup><col style="min-width: 25px"></colgroup><tbody><tr><th colspan="1" rowspan="1"><p>A</p></th></tr><tr><td><p>1</p></td></tr></tbody></table>'
    );
    expect(sanitized).toContain("<table>");
    expect(sanitized).toContain("<th");
    expect(sanitized).toContain("<td");
    expect(sanitized).toContain('colspan="1"');
    expect(sanitized).not.toContain("colgroup");
    expect(sanitized).not.toContain("style=");
  });

  it("为站内正文图片补充响应式 srcset，外链图片不加", () => {
    const html = sanitizeArticleHtml(
      '<img src="/uploads/articles/a.webp" alt="a"><img src="https://evil.example.com/b.jpg" alt="b">'
    );
    const enhanced = enhanceArticleImageSources(html);
    expect(enhanced).toContain("srcset=");
    expect(enhanced).toContain("sizes=");
    expect(enhanced).toContain(
      "/_next/image?url=%2Fuploads%2Farticles%2Fa.webp&amp;w=640&amp;q=75"
    );
    expect(enhanced).not.toContain("evil.example.com%2Fb.jpg");
  });
});
