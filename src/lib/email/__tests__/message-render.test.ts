import { beforeEach, describe, expect, it, vi } from "vitest";

const { readMock } = vi.hoisted(() => ({ readMock: vi.fn() }));

vi.mock("@/lib/email/attachments", () => ({
  readEmailAttachmentBuffer: readMock,
  resolveInlineImageContentType: () => "image/png",
}));
vi.mock("@/lib/email/antivirus", () => ({
  isEmailAttachmentBlocked: () => false,
}));

import {
  buildInlineImageDataUrls,
  renderEmailMessageDocument,
} from "@/lib/email/message-render";

const attachment = {
  id: "att-1",
  filename: "logo.png",
  contentType: "image/png",
  sizeBytes: 4,
  contentId: "logo@x",
  storageKey: "private-local:logo.png",
  scanStatus: "SKIPPED",
};

describe("email message render", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    readMock.mockResolvedValue(Buffer.from("png"));
  });

  it("把 CID 图片转成 data URL，避免逐图请求", async () => {
    const result = await buildInlineImageDataUrls(
      [attachment],
      '<img src="cid:logo@x">'
    );
    expect(result.unavailable.size).toBe(0);
    expect(result.urls.get("att-1")).toBe("data:image/png;base64,cG5n");
  });

  it("渲染 frame 时使用同源图片代理", async () => {
    const html = await renderEmailMessageDocument({
      html: '<img src="https://cdn.example.com/a.png">',
      text: null,
      attachments: [],
      allowRemoteImages: true,
      baseUrl: "https://nihplod.cn",
    });
    expect(html).toContain("/api/admin/email/images/proxy?url=");
    expect(html).toContain(encodeURIComponent("https://cdn.example.com/a.png"));
  });
});
