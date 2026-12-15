import { beforeEach, describe, expect, it, vi } from "vitest";

const deliverMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/wecom-delivery", () => ({
  deliverWecomNotification: deliverMock,
}));
vi.mock("@/lib/site-url", () => ({ SITE_URL: "https://example.com" }));

import { notifyNewEmailMessages } from "@/lib/email/notify";

const message = {
  id: "message-1",
  subject: "测试邮件",
  fromName: "发件人",
  fromAddress: "sender@example.com",
  snippet: "正文摘要",
  receivedAt: new Date("2026-12-10T01:00:00.000Z"),
};

describe("notifyNewEmailMessages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deliverMock.mockResolvedValue({
      status: "sent",
      configured: true,
      sent: ["ops"],
      queued: [],
      failed: [],
    });
  });

  it("综合管理群与运营群都接收新邮件通知，并启用未配置入队留痕", async () => {
    await notifyNewEmailMessages({
      account: {
        id: "account-1",
        address: "inbox@example.com",
        notifyEnabled: true,
        notifyTargets: ["main", "ops"],
      },
      messages: [message],
    });

    expect(deliverMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "ops",
        eventKey: "email.received",
        targetAllowlist: ["main", "ops"],
        enqueueWhenUnconfigured: true,
      })
    );
  });

  it("仅综合管理群目标时只投递综合管理群", async () => {
    await notifyNewEmailMessages({
      account: {
        id: "account-1",
        address: "inbox@example.com",
        notifyEnabled: true,
        notifyTargets: ["main"],
      },
      messages: [message],
    });

    expect(deliverMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: "email.received",
        targetAllowlist: ["main"],
      })
    );
  });

  it("关闭通知或没有目标时不投递", async () => {
    await notifyNewEmailMessages({
      account: {
        id: "account-1",
        address: "inbox@example.com",
        notifyEnabled: false,
        notifyTargets: ["ops"],
      },
      messages: [message],
    });
    await notifyNewEmailMessages({
      account: {
        id: "account-1",
        address: "inbox@example.com",
        notifyEnabled: true,
        notifyTargets: [],
      },
      messages: [message],
    });

    expect(deliverMock).not.toHaveBeenCalled();
  });

  it("restricts notify targets for accounts limited to restricted roles", async () => {
    await notifyNewEmailMessages({
      account: {
        id: "account-1",
        address: "finance@example.com",
        notifyEnabled: true,
        notifyTargets: ["main", "ops"],
        allowedRoles: ["finance"],
      },
      messages: [message],
    });

    expect(deliverMock).not.toHaveBeenCalled();
  });

  it("drops ops target when the account is not accessible to ops", async () => {
    await notifyNewEmailMessages({
      account: {
        id: "account-1",
        address: "support@example.com",
        notifyEnabled: true,
        notifyTargets: ["main", "ops"],
        allowedRoles: ["support"],
      },
      messages: [message],
    });

    expect(deliverMock).toHaveBeenCalledWith(
      expect.objectContaining({ targetAllowlist: ["main"] })
    );
  });

  it("escapes WeCom markdown in subject, sender and snippet", async () => {
    await notifyNewEmailMessages({
      account: {
        id: "account-1",
        address: "inbox@example.com",
        notifyEnabled: true,
        notifyTargets: ["main"],
      },
      messages: [
        {
          ...message,
          subject: "**urgent** [click](https://evil.example)",
          fromName: "Sender\nName",
          snippet: "hello\n> quoted",
        },
      ],
    });

    const content = (deliverMock.mock.calls[0][0] as { content: string }).content;
    expect(content).not.toContain("**urgent**");
    expect(content).toContain("\\*\\*urgent\\*\\*");
    expect(content).not.toContain("\n> quoted");
  });
});
