import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    externalIdentity: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
    user: { findUnique: vi.fn() },
  },
}));

import { prisma } from "@/lib/prisma";
import {
  findUserByIdentity,
  findUserByUnionId,
  removeIdentities,
  upsertIdentity,
} from "@/lib/external-identity";

const mockExternalIdentity = prisma.externalIdentity as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
  findFirst: ReturnType<typeof vi.fn>;
  upsert: ReturnType<typeof vi.fn>;
  deleteMany: ReturnType<typeof vi.fn>;
};
const mockUser = prisma.user as unknown as { findUnique: ReturnType<typeof vi.fn> };

describe("external-identity", () => {
  beforeEach(() => vi.clearAllMocks());

  it("小程序按 clientId 命名空间查找身份", async () => {
    mockExternalIdentity.findUnique.mockResolvedValue({ userId: "user-1" });
    mockUser.findUnique.mockResolvedValue({ id: "user-1" });

    await findUserByIdentity("wechat_miniprogram", "openid-1", "mini-a");

    expect(mockExternalIdentity.findUnique).toHaveBeenCalledWith({
      where: {
        provider_identityNamespace_subjectId: {
          provider: "wechat_miniprogram",
          identityNamespace: "mini-a",
          subjectId: "openid-1",
        },
      },
      select: { userId: true },
    });
  });

  it("小程序缺少 clientId 时 fail-closed", async () => {
    await expect(findUserByIdentity("wechat_miniprogram", "openid-1")).rejects.toThrow(
      "必须提供 clientId"
    );
    expect(mockExternalIdentity.findUnique).not.toHaveBeenCalled();
  });

  it("身份不存在时返回 null 且不查用户表", async () => {
    mockExternalIdentity.findUnique.mockResolvedValue(null);
    expect(await findUserByIdentity("wechat_open", "openid-x")).toBeNull();
    expect(mockUser.findUnique).not.toHaveBeenCalled();
  });

  it("UnionID 查询支持 provider 白名单", async () => {
    mockExternalIdentity.findFirst.mockResolvedValue(null);
    await findUserByUnionId("union-1", ["wechat_open", "wechat_miniprogram"]);
    expect(mockExternalIdentity.findFirst).toHaveBeenCalledWith({
      where: {
        unionId: "union-1",
        provider: { in: ["wechat_open", "wechat_miniprogram"] },
      },
      orderBy: { createdAt: "asc" },
      select: { userId: true },
    });
  });

  it("upsert 使用完整命名空间唯一键", async () => {
    mockExternalIdentity.upsert.mockResolvedValue({ id: "ei-1" });
    await upsertIdentity("user-1", "wechat_mp", "openid-1", "union-1", {
      nickname: "测试",
    });

    expect(mockExternalIdentity.upsert).toHaveBeenCalledWith({
      where: {
        provider_identityNamespace_subjectId: {
          provider: "wechat_mp",
          identityNamespace: "",
          subjectId: "openid-1",
        },
      },
      update: { userId: "user-1", unionId: "union-1", metadata: { nickname: "测试" } },
      create: {
        userId: "user-1",
        provider: "wechat_mp",
        identityNamespace: "",
        subjectId: "openid-1",
        unionId: "union-1",
        metadata: { nickname: "测试" },
      },
    });
  });

  it("相同 OpenID 可分别写入不同小程序命名空间", async () => {
    mockExternalIdentity.upsert.mockResolvedValue({ id: "ei-1" });
    const tx = prisma as unknown as Parameters<typeof upsertIdentity>[5];
    for (const clientId of ["mini-a", "mini-b"]) {
      await upsertIdentity(
        "user-1",
        "wechat_miniprogram",
        "same-openid",
        null,
        { mpClientId: clientId },
        tx,
        clientId
      );
    }
    const keys = mockExternalIdentity.upsert.mock.calls.map(
      ([arg]) => arg.where.provider_identityNamespace_subjectId.identityNamespace
    );
    expect(keys).toEqual(["mini-a", "mini-b"]);
  });

  it("removeIdentities 支持 provider 前缀", async () => {
    mockExternalIdentity.deleteMany.mockResolvedValue({ count: 2 });
    expect(await removeIdentities("user-1", "wechat")).toBe(2);
    expect(mockExternalIdentity.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", provider: { startsWith: "wechat" } },
    });
  });
});
