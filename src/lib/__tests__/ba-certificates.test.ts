import { describe, expect, it } from "vitest";
import {
  applyBaScopeChannelSelection,
  baActorCapabilities,
  baActorHeader,
  baCertificateCapabilities,
  extractBaScopePlatforms,
  hasBaCertificateCapability,
  parseBaScopeChannelSelection,
} from "@/lib/ba-certificates";

const base = {
  id: "admin-1",
  email: "owner@example.com",
  name: "Owner",
  role: "owner",
};

describe("BA certificate permissions", () => {
  it("owner receives every certificate capability", () => {
    const capabilities = baCertificateCapabilities(base);
    expect(capabilities).toContain("ba.certificates.issue");
    expect(capabilities).toContain("ba.certificates.revoke");
    expect(capabilities).toContain("ba.certificates.delete");
  });

  it("ba:admin 自动包含全部证书能力", () => {
    const admin = {
      ...base,
      role: "admin",
      permissions: ["ba:admin"],
    };
    expect(hasBaCertificateCapability(admin, "ba.certificates.issue")).toBe(true);
    expect(hasBaCertificateCapability(admin, "ba.certificates.read")).toBe(true);
    expect(baCertificateCapabilities(admin)).toEqual(
      expect.arrayContaining([
        "ba.certificates.read",
        "ba.certificates.issue",
        "ba.certificates.revoke",
        "ba.certificates.delete",
      ])
    );
  });

  it("uses permissionOverrides from verifyAuth, not only resolved permissions", () => {
    const admin = {
      ...base,
      role: "admin",
      permissionOverrides: ["ba:access", "ba:certificates:read"],
    };
    expect(hasBaCertificateCapability(admin, "ba.certificates.read")).toBe(true);
    expect(hasBaCertificateCapability(admin, "ba.certificates.issue")).toBe(false);
  });

  it("BA super admin capability includes complaint and certificate operations", () => {
    const admin = { ...base, role: "admin", permissions: ["ba:admin"] };
    const capabilities = baActorCapabilities(admin);
    expect(capabilities).toContain("ba.admin");
    expect(capabilities).toContain("ba.complaints.delete");
    expect(capabilities).toContain("ba.certificates.issue");
  });

  it("download permission implies read for detail lookup", () => {
    const admin = {
      ...base,
      role: "support",
      permissions: ["ba:certificates:download"],
    };
    expect(baCertificateCapabilities(admin)).toEqual(
      expect.arrayContaining(["ba.certificates.download", "ba.certificates.read"])
    );
  });

  it("explicit issue-only admin can issue without ba:admin or read", () => {
    const admin = {
      ...base,
      role: "admin",
      permissions: ["ba:certificates:issue"],
    };
    expect(hasBaCertificateCapability(admin, "ba.certificates.issue")).toBe(true);
    expect(hasBaCertificateCapability(admin, "ba.certificates.read")).toBe(false);
    const payload = JSON.parse(Buffer.from(baActorHeader(admin), "base64url").toString("utf8")) as {
      baRole: string | null;
    };
    expect(payload.baRole).toBeNull();
  });

  it("actor header contains canonical BA role and capabilities", () => {
    const admin = {
      ...base,
      role: "admin",
      permissions: ["ba:admin", "ba:certificates:issue"],
    };
    const header = baActorHeader(admin);
    const payload = JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as {
      externalAdminId: string;
      baRole: string;
      capabilities: string[];
    };
    expect(payload.externalAdminId).toBe("admin-1");
    expect(payload.baRole).toBe("super_admin");
    expect(payload.capabilities).toContain("ba.certificates.issue");
  });
});

describe("BA certificate channel selection", () => {
  const channels = ["淘宝", "天猫", "京东", "小红书", "抖音", "微信", "线下门店", "其他"];

  it("解析授权范围第二行的预设渠道", () => {
    expect(parseBaScopeChannelSelection("予以下渠道：\n淘宝 | 天猫\n运营说明", channels)).toEqual({
      selected: ["淘宝", "天猫"],
      custom: "",
    });
  });

  it("非预设渠道视为其他并保留自定义名称", () => {
    expect(parseBaScopeChannelSelection("予以下渠道：\n淘宝 | 拼多多\n运营说明", channels)).toEqual({
      selected: ["淘宝", "其他"],
      custom: "拼多多",
    });
  });

  it("单行文本没有渠道选择", () => {
    expect(parseBaScopeChannelSelection("授权范围内容", channels)).toEqual({
      selected: [],
      custom: "",
    });
  });

  it("将选择写入第二行并保留其余说明", () => {
    expect(applyBaScopeChannelSelection("予以下渠道：\n\n运营说明", ["淘宝", "天猫"], "")).toBe(
      "予以下渠道：\n淘宝 | 天猫\n运营说明"
    );
  });

  it("其他平台使用自定义名称，未填写时写入“其他”", () => {
    expect(
      applyBaScopeChannelSelection("予以下渠道：\n\n运营说明", ["淘宝", "其他"], "拼多多")
    ).toBe("予以下渠道：\n淘宝 | 拼多多\n运营说明");
    expect(applyBaScopeChannelSelection("予以下渠道：\n\n运营说明", ["其他"], "  ")).toBe(
      "予以下渠道：\n其他\n运营说明"
    );
  });

  it("选择结果可被再次解析", () => {
    const next = applyBaScopeChannelSelection("予以下渠道：\n\n运营说明", ["京东", "其他"], "拼多多");
    expect(parseBaScopeChannelSelection(next, channels)).toEqual({
      selected: ["京东", "其他"],
      custom: "拼多多",
    });
  });
});

describe("extractBaScopePlatforms", () => {
  it("优先使用渠道列表匹配授权范围中的平台", () => {
    expect(
      extractBaScopePlatforms("本证书授权范围包括天猫、京东、抖音等平台。", [
        "天猫",
        "京东",
        "抖音",
      ])
    ).toEqual(["天猫", "京东", "抖音"]);
  });

  it("去掉授权说明，只保留平台名称", () => {
    expect(extractBaScopePlatforms("本证书授权范围为天猫、京东、抖音平台使用。")).toEqual([
      "天猫",
      "京东",
      "抖音",
    ]);
  });

  it("支持冒号列表与空值", () => {
    expect(extractBaScopePlatforms("授权平台：天猫、京东")).toEqual(["天猫", "京东"]);
    expect(extractBaScopePlatforms("")).toEqual([]);
  });

  it("移除每个平台名称末尾的“平台/渠道”", () => {
    expect(extractBaScopePlatforms("授权范围：天猫平台、京东渠道、抖音")).toEqual([
      "天猫",
      "京东",
      "抖音",
    ]);
  });

  it("优先解析渠道行并保留自定义平台", () => {
    const channels = ["淘宝", "天猫", "其他"];
    expect(extractBaScopePlatforms("予以下渠道：\n淘宝 | 拼多多\n运营说明", channels)).toEqual([
      "淘宝",
      "拼多多",
    ]);
    expect(extractBaScopePlatforms("予以下渠道：\n拼多多\n运营说明", channels)).toEqual(["拼多多"]);
  });
});
