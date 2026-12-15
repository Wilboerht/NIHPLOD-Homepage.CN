import { describe, expect, it } from "vitest";
import {
  auditUserWechatUnionIds,
  summarizeWechatIdentityCoverage,
} from "@/lib/wechat-unionid-audit";

describe("summarizeWechatIdentityCoverage", () => {
  it("按 provider + identityNamespace 统计 UnionID 缺失并忽略非微信身份", () => {
    const stats = summarizeWechatIdentityCoverage([
      { provider: "wechat_miniprogram", identityNamespace: "wechat-mp-skin", unionId: null },
      { provider: "wechat_miniprogram", identityNamespace: "wechat-mp-skin", unionId: "u1" },
      { provider: "wechat_miniprogram", identityNamespace: "wechat-mp-points", unionId: null },
      { provider: "wechat_open", identityNamespace: "", unionId: "u2" },
      { provider: "douyin", identityNamespace: "", unionId: null },
    ]);

    expect(stats).toEqual([
      {
        provider: "wechat_miniprogram",
        identityNamespace: "wechat-mp-points",
        total: 1,
        missingUnionId: 1,
      },
      {
        provider: "wechat_miniprogram",
        identityNamespace: "wechat-mp-skin",
        total: 2,
        missingUnionId: 1,
      },
      { provider: "wechat_open", identityNamespace: "", total: 1, missingUnionId: 0 },
    ]);
  });
});

describe("auditUserWechatUnionIds", () => {
  it("身份行有唯一 UnionID 且旧列为空时列为可回填", () => {
    const result = auditUserWechatUnionIds([
      {
        id: "user-1",
        wechatUnionId: null,
        externalIdentities: [
          { provider: "wechat_miniprogram", unionId: "union-1" },
          { provider: "douyin", unionId: "dy-union" },
        ],
      },
    ]);

    expect(result.legacyMissing).toEqual([{ userId: "user-1", identityUnionIds: ["union-1"] }]);
    expect(result.backfillCandidates).toEqual([{ userId: "user-1", unionId: "union-1" }]);
    expect(result.conflicts).toEqual([]);
    expect(result.unresolvable).toEqual([]);
  });

  it("多个不同身份 UnionID 时列为冲突且不回填", () => {
    const result = auditUserWechatUnionIds([
      {
        id: "user-2",
        wechatUnionId: null,
        externalIdentities: [
          { provider: "wechat_miniprogram", unionId: "union-a" },
          { provider: "wechat_miniprogram", unionId: "union-b" },
        ],
      },
    ]);

    expect(result.legacyMissing).toEqual([
      { userId: "user-2", identityUnionIds: ["union-a", "union-b"] },
    ]);
    expect(result.backfillCandidates).toEqual([]);
    expect(result.conflicts).toEqual([
      {
        userId: "user-2",
        wechatUnionId: null,
        identityUnionIds: ["union-a", "union-b"],
        reasons: ["multiple_identity_union_ids"],
      },
    ]);
  });

  it("旧列与身份行 UnionID 不一致时列为冲突", () => {
    const result = auditUserWechatUnionIds([
      {
        id: "user-3",
        wechatUnionId: "union-old",
        externalIdentities: [{ provider: "wechat_miniprogram", unionId: "union-new" }],
      },
    ]);

    expect(result.conflicts).toEqual([
      {
        userId: "user-3",
        wechatUnionId: "union-old",
        identityUnionIds: ["union-new"],
        reasons: ["legacy_mismatch"],
      },
    ]);
    expect(result.legacyMissing).toEqual([]);
  });

  it("旧列与身份行均为空的微信账号列为不可离线回填", () => {
    const result = auditUserWechatUnionIds([
      {
        id: "user-4",
        wechatUnionId: null,
        externalIdentities: [
          { provider: "wechat_miniprogram", unionId: null },
          { provider: "wechat_miniprogram", unionId: null },
        ],
      },
      {
        id: "user-5",
        wechatUnionId: null,
        externalIdentities: [{ provider: "douyin", unionId: null }],
      },
    ]);

    expect(result.unresolvable).toEqual([{ userId: "user-4", identityCount: 2 }]);
    expect(result.legacyMissing).toEqual([]);
    expect(result.backfillCandidates).toEqual([]);
  });

  it("旧列与所有身份 UnionID 一致时不产生异常", () => {
    const result = auditUserWechatUnionIds([
      {
        id: "user-6",
        wechatUnionId: "union-1",
        externalIdentities: [
          { provider: "wechat_miniprogram", unionId: "union-1" },
          { provider: "wechat_open", unionId: "union-1" },
        ],
      },
    ]);

    expect(result).toEqual({
      conflicts: [],
      legacyMissing: [],
      backfillCandidates: [],
      unresolvable: [],
    });
  });
});
