import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockUserFindUnique = vi.fn();
const mockUserUpdate = vi.fn();
const mockUserUpdateMany = vi.fn();
const mockSendProfileUpdateWebhook = vi.fn();
const mockPrepareAvatarReplacement = vi.fn();
const mockCleanupAvatarUpload = vi.fn();
const mockAuditNicknameBlocked = vi.fn().mockResolvedValue(undefined);
const mockAuditNicknameChange = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
      updateMany: (...args: unknown[]) => mockUserUpdateMany(...args),
    },
    $transaction: async (...args: unknown[]) => {
      const callback = args[0] as (tx: unknown) => Promise<unknown>;
      return callback({ user: { update: (...args: unknown[]) => mockUserUpdate(...args) } });
    },
  },
}));

vi.mock("@/lib/avatar-assets", () => ({
  prepareAvatarReplacement: (...args: unknown[]) => mockPrepareAvatarReplacement(...args),
  cleanupAvatarUpload: (...args: unknown[]) => mockCleanupAvatarUpload(...args),
}));

vi.mock("@/lib/auth", () => ({
  // 直接以固定用户身份执行 handler
  withUserAuth:
    (handler: (req: NextRequest, payload: { id: string }) => unknown) => (req: NextRequest) =>
      handler(req, { id: "user-1" }),
  verifyUserAuth: vi.fn(),
}));

vi.mock("@/lib/consent-status", () => ({
  getConsentStatus: vi.fn().mockResolvedValue({
    required: false,
    missing: [],
    versions: { privacy: "2026-11-19", terms: "2026-11-19" },
  }),
}));

vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: vi.fn(),
}));

vi.mock("next/cache", () => ({
  unstable_cache: (fn: unknown) => fn,
  revalidateTag: vi.fn(),
}));

vi.mock("@/lib/upload", () => ({
  processAndSaveAvatar: vi.fn(),
  validateFileBuffer: vi.fn(),
}));

vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock("@/lib/spent-adjustment-files", () => ({
  isSpentProofMultipartTooLarge: vi.fn().mockReturnValue(false),
}));

vi.mock("@/lib/profile-webhook", () => ({
  sendProfileUpdateWebhook: (...args: unknown[]) => mockSendProfileUpdateWebhook(...args),
  normalizeGender: (g: string | null | undefined) => (g === "male" || g === "female" ? g : null),
}));

vi.mock("@/lib/nickname-audit", () => ({
  auditNicknameBlocked: (...args: unknown[]) => mockAuditNicknameBlocked(...args),
  auditNicknameChange: (...args: unknown[]) => mockAuditNicknameChange(...args),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import { revalidateTag } from "next/cache";
import { PUT, POST } from "@/app/api/user/profile/route";
import { verifyUserAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { isSpentProofMultipartTooLarge } from "@/lib/spent-adjustment-files";
import { processAndSaveAvatar, validateFileBuffer } from "@/lib/upload";

const mockRevalidateTag = revalidateTag as ReturnType<typeof vi.fn>;
const mockVerifyUserAuth = verifyUserAuth as ReturnType<typeof vi.fn>;
const mockRateLimit = rateLimit as ReturnType<typeof vi.fn>;
const mockMultipartTooLarge = isSpentProofMultipartTooLarge as ReturnType<typeof vi.fn>;
const mockProcessAndSaveAvatar = processAndSaveAvatar as ReturnType<typeof vi.fn>;
const mockValidateFileBuffer = validateFileBuffer as ReturnType<typeof vi.fn>;

function putRequest(body: unknown) {
  return new NextRequest(new URL("/api/user/profile", "http://localhost:3000"), {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function putRawRequest(body: string) {
  return new NextRequest(new URL("/api/user/profile", "http://localhost:3000"), {
    method: "PUT",
    body,
    headers: { "Content-Type": "application/json" },
  });
}

const OLD_USER = { nickname: "旧昵称", avatar: null, birthday: null, birthdayLocked: false };
const NEW_USER = {
  id: "user-1",
  phone: "13800000000",
  nickname: "新昵称",
  avatar: null,
  birthday: null,
};

describe("PUT /api/user/profile - profile_update webhook 触发条件", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 生日首次设置的条件写认领默认成功（并发场景由 updateMany 条件保证）
    mockUserUpdateMany.mockResolvedValue({ count: 1 });
    mockSendProfileUpdateWebhook.mockResolvedValue(undefined);
    mockPrepareAvatarReplacement.mockResolvedValue({ previousAvatar: null });
    mockCleanupAvatarUpload.mockResolvedValue(true);
  });

  it("昵称实际变更后应触发 webhook 推送（快照为变更后的公开资料）", async () => {
    mockUserFindUnique.mockResolvedValue(OLD_USER);
    mockUserUpdate.mockResolvedValue(NEW_USER);

    const res = await PUT(putRequest({ nickname: "新昵称" }));

    expect(res.status).toBe(200);
    expect(mockSendProfileUpdateWebhook).toHaveBeenCalledWith("user-1", {
      nickname: "新昵称",
      avatar: null,
      birthday: null,
      gender: null,
    });
  });

  it("提交值与现状一致（无实际变更）时不触发 webhook", async () => {
    mockUserFindUnique.mockResolvedValue({ ...OLD_USER, nickname: "新昵称" });
    mockUserUpdate.mockResolvedValue(NEW_USER);

    const res = await PUT(putRequest({ nickname: "新昵称" }));

    expect(res.status).toBe(200);
    expect(mockSendProfileUpdateWebhook).not.toHaveBeenCalled();
  });

  it("头像变更后应触发 webhook 推送", async () => {
    mockUserFindUnique.mockResolvedValue(OLD_USER);
    mockUserUpdate.mockResolvedValue({
      ...NEW_USER,
      nickname: "旧昵称",
      avatar: "https://nihplod.cn/new.png",
    });

    const res = await PUT(putRequest({ avatar: "https://nihplod.cn/new.png" }));

    expect(res.status).toBe(200);
    expect(mockSendProfileUpdateWebhook).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ avatar: "https://nihplod.cn/new.png" })
    );
  });

  it("清空头像可恢复默认，并将旧资产纳入替换清理", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...OLD_USER,
      avatar: "/uploads/avatars/old.webp",
    });
    mockUserUpdate.mockResolvedValue({ ...NEW_USER, avatar: null });

    const res = await PUT(putRequest({ avatar: "" }));

    expect(res.status).toBe(200);
    expect(mockPrepareAvatarReplacement).toHaveBeenCalledWith(expect.anything(), {
      userId: "user-1",
      nextAvatar: null,
    });
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ avatar: null }) })
    );
  });

  it("仅性别变更也应触发 webhook 推送（快照含新性别）", async () => {
    // 其余字段与现状一致，仅 gender 变化
    mockUserFindUnique.mockResolvedValue({ ...OLD_USER, nickname: "新昵称", gender: null });
    mockUserUpdate.mockResolvedValue({ ...NEW_USER, gender: "female" });

    const res = await PUT(putRequest({ gender: "female" }));

    expect(res.status).toBe(200);
    expect(mockSendProfileUpdateWebhook).toHaveBeenCalledWith("user-1", {
      nickname: "新昵称",
      avatar: null,
      birthday: null,
      gender: "female",
    });
  });

  it("参数校验失败时不触发 webhook", async () => {
    const res = await PUT(putRequest({ nickname: "a".repeat(21) }));

    expect(res.status).toBe(400);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockSendProfileUpdateWebhook).not.toHaveBeenCalled();
  });

  it("已设置生日后清除（null）应被拒绝：生日已锁定（403）", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...OLD_USER,
      birthday: new Date("2000-01-01T00:00:00.000Z"),
      birthdayLocked: true,
    });

    const res = await PUT(putRequest({ birthday: null }));

    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("BIRTHDAY_LOCKED");
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("已设置生日后改值应被拒绝：生日已锁定（403）", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...OLD_USER,
      birthday: new Date("2000-01-01T00:00:00.000Z"),
      birthdayLocked: true,
    });

    const res = await PUT(putRequest({ birthday: "1995-05-20" }));

    expect(res.status).toBe(403);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("未设置生日时可首次设置，并写入锁定标记", async () => {
    mockUserFindUnique.mockResolvedValue(OLD_USER);
    const birthday = new Date("1995-05-20T00:00:00.000Z");
    mockUserUpdate.mockResolvedValue({ ...NEW_USER, birthday });

    const res = await PUT(putRequest({ birthday: "1995-05-20" }));

    expect(res.status).toBe(200);
    // 首次设置生日：通过条件写认领（updateMany）写入并锁定，防并发双设置
    expect(mockUserUpdateMany).toHaveBeenCalledWith({
      where: { id: "user-1", birthday: null, birthdayLocked: false },
      data: { birthday, birthdayLocked: true },
    });
  });

  it("未来日期应被拒绝（400），不触发更新", async () => {
    mockUserFindUnique.mockResolvedValue(OLD_USER);
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const res = await PUT(putRequest({ birthday: future }));

    expect(res.status).toBe(400);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });
});

describe("PUT /api/user/profile - 性别保存与缓存失效", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 生日首次设置的条件写认领默认成功（并发场景由 updateMany 条件保证）
    mockUserUpdateMany.mockResolvedValue({ count: 1 });
    mockSendProfileUpdateWebhook.mockResolvedValue(undefined);
    mockPrepareAvatarReplacement.mockResolvedValue({ previousAvatar: null });
    mockCleanupAvatarUpload.mockResolvedValue(true);
  });

  it("设置性别：落库并立即失效 profile 缓存（expire: 0，保证写后读）", async () => {
    mockUserFindUnique.mockResolvedValue({ ...OLD_USER, gender: null });
    mockUserUpdate.mockResolvedValue({ ...NEW_USER, gender: "male" });

    const res = await PUT(putRequest({ gender: "male" }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.data.user.gender).toBe("male");
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ gender: "male" }) })
    );
    // "max" 会让紧随其后的 GET 仍返回旧资料（stale-while-revalidate），必须用 expire: 0
    expect(mockRevalidateTag).toHaveBeenCalledWith("user-profile", { expire: 0 });
  });

  it("清除性别（保密）：写入 null 并失效缓存", async () => {
    mockUserFindUnique.mockResolvedValue({ ...OLD_USER, gender: "female" });
    mockUserUpdate.mockResolvedValue({ ...NEW_USER, gender: null });

    const res = await PUT(putRequest({ gender: null }));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ gender: null }) })
    );
    expect(mockRevalidateTag).toHaveBeenCalledWith("user-profile", { expire: 0 });
  });

  it("非法性别值返回 400", async () => {
    const res = await PUT(putRequest({ gender: "other" }));

    expect(res.status).toBe(400);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });
});

describe("POST /api/user/profile - 头像上传加固", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVerifyUserAuth.mockResolvedValue({ id: "user-1" });
    mockRateLimit.mockResolvedValue({ success: true });
    mockMultipartTooLarge.mockReturnValue(false);
    mockValidateFileBuffer.mockResolvedValue({ valid: true, detectedType: "image/jpeg" });
    mockPrepareAvatarReplacement.mockResolvedValue({ previousAvatar: null });
    mockCleanupAvatarUpload.mockResolvedValue(true);
    mockProcessAndSaveAvatar.mockResolvedValue({
      url: "/uploads/avatars/new.webp",
      thumbnailUrl: "/uploads/avatars/thumbnail/new.webp",
    });
    mockUserUpdate.mockResolvedValue({
      nickname: "用户",
      avatar: "/uploads/avatars/new.webp",
      birthday: null,
      gender: null,
    });
  });

  function uploadRequest() {
    const form = new FormData();
    form.append(
      "file",
      new File([new Uint8Array([1, 2, 3])], "avatar.jpg", { type: "image/jpeg" })
    );
    return new NextRequest(new URL("/api/user/profile", "http://localhost:3000"), {
      method: "POST",
      body: form,
    });
  }

  it("用户级限流触发应返回 429 RATE_LIMITED", async () => {
    mockRateLimit.mockResolvedValue({ success: false });

    const res = await POST(uploadRequest());

    expect(res.status).toBe(429);
    expect((await res.json()).error.code).toBe("RATE_LIMITED");
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("Content-Length 超过粗筛上限应返回 413 FILE_TOO_LARGE", async () => {
    mockMultipartTooLarge.mockReturnValue(true);

    const res = await POST(uploadRequest());

    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("FILE_TOO_LARGE");
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("上传成功时在同一事务中登记新头像并准备旧头像清理", async () => {
    const res = await POST(uploadRequest());

    expect(res.status).toBe(200);
    expect(mockPrepareAvatarReplacement).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "user-1",
        nextAvatar: "/uploads/avatars/new.webp",
        newUpload: expect.objectContaining({
          thumbnailUrl: "/uploads/avatars/thumbnail/new.webp",
        }),
      })
    );
    expect(mockCleanupAvatarUpload).not.toHaveBeenCalled();
  });

  it("数据库更新失败时补偿删除本次主图和缩略图", async () => {
    mockUserUpdate.mockRejectedValue(new Error("db failed"));

    const res = await POST(uploadRequest());

    expect(res.status).toBe(500);
    expect(mockCleanupAvatarUpload).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/uploads/avatars/new.webp",
        thumbnailUrl: "/uploads/avatars/thumbnail/new.webp",
      })
    );
  });

  it("客户端 MIME 为空时仍按真实图片内容接受上传", async () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([1, 2, 3])], "avatar.jpg"));
    const req = new NextRequest(new URL("/api/user/profile", "http://localhost:3000"), {
      method: "POST",
      body: form,
    });

    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(mockValidateFileBuffer).toHaveBeenCalled();
    expect(mockProcessAndSaveAvatar).toHaveBeenCalled();
  });

  it("超过 5MB 的头像直接返回 413，不进入处理管线", async () => {
    const form = new FormData();
    form.append(
      "file",
      new File([new Uint8Array(5 * 1024 * 1024 + 1)], "avatar.jpg", { type: "image/jpeg" })
    );
    const req = new NextRequest(new URL("/api/user/profile", "http://localhost:3000"), {
      method: "POST",
      body: form,
    });

    const res = await POST(req);

    expect(res.status).toBe(413);
    expect(mockProcessAndSaveAvatar).not.toHaveBeenCalled();
  });

  it("真实类型为 GIF 的头像返回 400（仅允许 JPG/PNG/WebP）", async () => {
    mockValidateFileBuffer.mockResolvedValue({ valid: true, detectedType: "image/gif" });

    const res = await POST(uploadRequest());

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("INVALID_FILE");
    expect(mockProcessAndSaveAvatar).not.toHaveBeenCalled();
  });
});

describe("PUT /api/user/profile - 昵称内容风控", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRateLimit.mockResolvedValue({ success: true });
    mockSendProfileUpdateWebhook.mockResolvedValue(undefined);
    mockPrepareAvatarReplacement.mockResolvedValue({ previousAvatar: null });
    mockCleanupAvatarUpload.mockResolvedValue(true);
    mockAuditNicknameBlocked.mockResolvedValue(undefined);
    mockAuditNicknameChange.mockResolvedValue(undefined);
  });

  it("违规昵称：拒绝落库、返回 NICKNAME_REJECTED 并写审计", async () => {
    const res = await PUT(putRequest({ nickname: "色情" }));

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("NICKNAME_REJECTED");
    expect(mockUserFindUnique).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockAuditNicknameBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        source: "profile_update",
        reason: "banned",
        category: "porn",
      })
    );
  });

  it("零宽字符绕过同样被拦截（归一化后命中）", async () => {
    const res = await PUT(putRequest({ nickname: "色\u200b情" }));

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("NICKNAME_REJECTED");
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("命中拦截且改名限流触发时返回 429", async () => {
    mockRateLimit.mockResolvedValue({ success: false });

    const res = await PUT(putRequest({ nickname: "色情" }));

    expect(res.status).toBe(429);
    expect((await res.json()).error.code).toBe("RATE_LIMITED");
    expect(mockAuditNicknameBlocked).not.toHaveBeenCalled();
  });

  it("正常改名成功：写改名审计（含变更前后值）", async () => {
    mockUserFindUnique.mockResolvedValue(OLD_USER);
    mockUserUpdate.mockResolvedValue(NEW_USER);

    const res = await PUT(putRequest({ nickname: "新昵称" }));

    expect(res.status).toBe(200);
    expect(mockAuditNicknameChange).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        oldNickname: "旧昵称",
        newNickname: "新昵称",
        source: "profile_update",
      })
    );
  });

  it("改名频率超过配额时返回 429 且不落库", async () => {
    mockUserFindUnique.mockResolvedValue(OLD_USER);
    mockRateLimit.mockResolvedValue({ success: false });

    const res = await PUT(putRequest({ nickname: "新昵称" }));

    expect(res.status).toBe(429);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("非法 JSON 请求体返回 400 INVALID_JSON 而非 500", async () => {
    const res = await PUT(putRawRequest("not-json"));

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("INVALID_JSON");
  });
});
