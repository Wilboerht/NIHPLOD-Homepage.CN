import { describe, expect, it } from "vitest";
import {
  DEFAULT_EMAIL_SIGNATURE,
  EMAIL_SIGNATURE_LOGO_PATH,
  buildSignedEmailBody,
  renderEmailSignatureHtml,
  renderEmailSignatureText,
} from "@/lib/email/signature";

const LOGO_URL = `https://nihplod.cn${EMAIL_SIGNATURE_LOGO_PATH}`;

describe("company email signature (Co-data parity)", () => {
  it("纯文本签名与 Co-data 当前签名一致", () => {
    expect(renderEmailSignatureText(DEFAULT_EMAIL_SIGNATURE)).toBe(
      [
        "--",
        "NIHPLOD 旎柏",
        "中国官网：https://nihplod.cn/",
        "联系：pr@nihplod.cn",
        "上海市普陀区大渡河路 1460 号（信泰中心）T3 栋 610 室",
      ].join("\n")
    );
  });

  it("HTML 签名使用 100px Logo、强调色链接与地址，顺序与 Co-data 一致", () => {
    const html = renderEmailSignatureHtml(DEFAULT_EMAIL_SIGNATURE, { logoUrl: LOGO_URL });

    expect(html.startsWith('<div style="margin-top:26px;">')).toBe(true);
    expect(html).toContain(`<img src="${LOGO_URL}" alt="NIHPLOD 旎柏" width="100"`);
    expect(html).toContain(
      '中国官网：<a href="https://nihplod.cn/" style="color:#00263e;text-decoration:none;word-break:break-all;">https://nihplod.cn/</a>'
    );
    expect(html).toContain(
      '邮箱：<a href="mailto:pr@nihplod.cn" style="color:#00263e;text-decoration:none;">pr@nihplod.cn</a>'
    );
    expect(html).toContain("上海市普陀区大渡河路 1460 号（信泰中心）T3 栋 610 室");
    expect(html.indexOf("中国官网")).toBeLessThan(html.indexOf("上海市"));
  });

  it("有 Logo 时不再重复输出品牌文字；无 Logo 时回退品牌文字", () => {
    const withLogo = renderEmailSignatureHtml(DEFAULT_EMAIL_SIGNATURE, { logoUrl: LOGO_URL });
    expect(withLogo).not.toContain('font-weight:600;color:#1c1917;">NIHPLOD 旎柏');

    const withoutLogo = renderEmailSignatureHtml(DEFAULT_EMAIL_SIGNATURE);
    expect(withoutLogo).toContain('font-weight:600;color:#1c1917;">NIHPLOD 旎柏</div>');
  });

  it("文字版与 HTML 版同时追加签名", () => {
    const signed = buildSignedEmailBody({
      text: "hello",
      html: "<p>hello</p>",
      addSignature: true,
      config: DEFAULT_EMAIL_SIGNATURE,
      logoUrl: LOGO_URL,
    });

    expect(signed.text).toBe(
      "hello\n\n--\nNIHPLOD 旎柏\n中国官网：https://nihplod.cn/\n联系：pr@nihplod.cn\n上海市普陀区大渡河路 1460 号（信泰中心）T3 栋 610 室"
    );
    expect(signed.html).toContain("<p>hello</p>");
    expect(signed.html).toContain('<div style="margin-top:26px;">');
    expect(signed.html).toContain(`src="${LOGO_URL}"`);
  });

  it("关闭添加签名或签名停用时不追加", () => {
    const html = "<p>hello</p>";
    expect(
      buildSignedEmailBody({
        text: "hello",
        html,
        addSignature: false,
        config: DEFAULT_EMAIL_SIGNATURE,
        logoUrl: LOGO_URL,
      })
    ).toEqual({ text: "hello", html });

    expect(
      buildSignedEmailBody({
        text: "hello",
        html,
        addSignature: true,
        config: { ...DEFAULT_EMAIL_SIGNATURE, enabled: false },
        logoUrl: LOGO_URL,
      })
    ).toEqual({ text: "hello", html });
  });

  it("无 HTML 正文时按 Co-data 段落规则生成 HTML 再追加签名", () => {
    const signed = buildSignedEmailBody({
      text: "第一段\n\n第二段",
      html: null,
      addSignature: true,
      config: DEFAULT_EMAIL_SIGNATURE,
      logoUrl: LOGO_URL,
    });

    expect(signed.html).toContain('<p style="margin:0 0 16px 0;">第一段</p>');
    expect(signed.html).toContain('<p style="margin:0 0 16px 0;">第二段</p>');
    expect(signed.html?.indexOf("第一段")).toBeLessThan(signed.html?.indexOf("第二段") ?? 0);
    expect(signed.html?.indexOf("第二段")).toBeLessThan(
      signed.html?.indexOf('<div style="margin-top:26px;">') ?? 0
    );
  });

  it("管理员修改强调色后链接颜色跟随", () => {
    const html = renderEmailSignatureHtml(
      { ...DEFAULT_EMAIL_SIGNATURE, accentColor: "#FF0000" },
      { logoUrl: LOGO_URL }
    );
    expect(html).toContain("color:#ff0000;text-decoration:none;word-break:break-all;");
  });
});
