import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  supportChatAttachment: {
    count: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  buildSupportChatMediaUrl,
  readSupportChatAttachmentRefs,
  verifySupportChatMediaSignature,
} from "@/lib/support-chat-attachments";
import {
  chinaDayBounds,
  countSupportChatImagesUploadedToday,
  getSupportChatImageQuota,
} from "@/lib/support-chat-quota";

const ATTACHMENT_ID = "clx1234567890abcdefghijk";

function parseSignedUrl(url: string) {
  const parsed = new URL(url, "https://nihplod.cn");
  return {
    exp: parsed.searchParams.get("exp"),
    sig: parsed.searchParams.get("sig"),
  };
}

describe("support chat media", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JWT_ACCESS_SECRET = "test-support-chat-media-secret-32-characters";
  });

  it("生成并校验短时签名 URL", () => {
    const url = buildSupportChatMediaUrl(ATTACHMENT_ID);
    expect(url).toContain(`/api/advisor/chat/media/${ATTACHMENT_ID}`);
    const { exp, sig } = parseSignedUrl(url);
    expect(exp).toBeTruthy();
    expect(sig).toBeTruthy();
    expect(verifySupportChatMediaSignature(ATTACHMENT_ID, exp, sig)).toBe(true);
    expect(verifySupportChatMediaSignature(ATTACHMENT_ID, exp, `${sig}x`)).toBe(false);
    expect(verifySupportChatMediaSignature(ATTACHMENT_ID, exp, "bad")).toBe(false);
  });

  it("过期签名被拒绝", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-11T00:00:00.000Z"));
    const url = buildSupportChatMediaUrl(ATTACHMENT_ID);
    const { exp, sig } = parseSignedUrl(url);
    vi.setSystemTime(new Date(Number(exp) * 1000 + 1));
    expect(verifySupportChatMediaSignature(ATTACHMENT_ID, exp, sig)).toBe(false);
    vi.useRealTimers();
  });

  it("从 metadata 提取附件引用并忽略损坏数据", () => {
    const refs = readSupportChatAttachmentRefs({
      attachments: [
        { attachmentId: ATTACHMENT_ID, type: "image", width: 100, height: 80 },
        { attachmentId: "bad", type: "image" },
        { attachmentId: "clx9876543210abcdefghijk", type: "image", width: "x", height: -1 },
        null,
      ],
    } as never);
    expect(refs).toHaveLength(2);
    expect(refs[0]).toMatchObject({ attachmentId: ATTACHMENT_ID, width: 100, height: 80 });
    expect(refs[1]).toMatchObject({
      attachmentId: "clx9876543210abcdefghijk",
      width: 0,
      height: 0,
    });
  });

  it("中国自然日区间与 AI 看图额度", async () => {
    const bounds = chinaDayBounds(new Date("2026-12-11T10:00:00.000Z"));
    expect(bounds.start.toISOString()).toBe("2026-12-10T16:00:00.000Z");
    expect(bounds.end.toISOString()).toBe("2026-12-11T16:00:00.000Z");

    prismaMock.supportChatAttachment.count.mockResolvedValue(2);
    const quota = await getSupportChatImageQuota("user-1", new Date("2026-12-11T10:00:00.000Z"));
    expect(quota).toEqual({
      limit: 5,
      used: 2,
      remaining: 3,
      resetAt: "2026-12-11T16:00:00.000Z",
    });
    expect(prismaMock.supportChatAttachment.count).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        aiProcessed: true,
        aiProcessedAt: {
          gte: new Date("2026-12-10T16:00:00.000Z"),
          lt: new Date("2026-12-11T16:00:00.000Z"),
        },
      },
    });
  });

  it("防滥用只统计用户上传，不统计客服代发", async () => {
    prismaMock.supportChatAttachment.count.mockResolvedValue(3);
    const now = new Date("2026-12-11T10:00:00.000Z");
    await expect(countSupportChatImagesUploadedToday("user-1", now)).resolves.toBe(3);
    expect(prismaMock.supportChatAttachment.count).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        uploadedByAdminId: null,
        createdAt: {
          gte: new Date("2026-12-10T16:00:00.000Z"),
          lt: new Date("2026-12-11T16:00:00.000Z"),
        },
      },
    });
  });
});
