import { NextRequest, NextResponse } from "next/server";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { mapBaError } from "@/lib/ba-complaints";
import { baActorStream, baCertificateRequest } from "@/lib/ba-certificate-proxy";
import { prepareCertificateImage, parsePreviewWidth } from "@/lib/ba-certificate-image";
import { createAuditLogStrict } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { apiConsole } from "@/lib/logger";
import type { BaCertificateDetail } from "@/lib/ba-certificates";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await verifyAuth(request);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
      { status: 401 }
    );
  }
  if (!hasAdminPermission(admin, "ba:certificates:read")) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN", message: "无权限查看 BA 证书" } },
      { status: 403 }
    );
  }
  const rate = await checkAdminRateLimit(request, "admin-read", admin.id);
  if (rate) return rate;
  const { id } = await params;

  const detail = await baCertificateRequest<BaCertificateDetail>(
    admin,
    `/api/internal/admin/certificates/${encodeURIComponent(id)}`
  );
  if (!detail.ok) return mapBaError(detail);

  const certificate = detail.data.certificate;
  const isDraft =
    certificate.displayStatus === "PENDING" || certificate.displayStatus === "REJECTED";
  if (!isDraft && !hasAdminPermission(admin, "ba:certificates:download")) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "FORBIDDEN", message: "查看已签发证书预览需要证书下载权限" },
      },
      { status: 403, headers: { "Cache-Control": "no-store, private" } }
    );
  }

  const revealSensitiveRequested = request.nextUrl.searchParams.get("reveal") === "1";
  const canViewSensitive = hasAdminPermission(admin, "ba:certificates:sensitive:read");
  if (revealSensitiveRequested && !canViewSensitive) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN", message: "无权限预览证书完整手机号" } },
      { status: 403, headers: { "Cache-Control": "no-store, private" } }
    );
  }
  let revealSensitive = false;
  if (isDraft && revealSensitiveRequested) {
    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;
    revealSensitive = true;
  }
  const previewPhone = revealSensitive
    ? (certificate.phone ?? certificate.phoneMasked ?? undefined)
    : (certificate.phoneMasked ?? undefined);

  const result = isDraft
    ? await baActorStream(admin, "/api/internal/admin/certificates/preview", {
        method: "POST",
        body: {
          draft: {
            companyName: certificate.companyName,
            shopName: certificate.shopName,
            phone: previewPhone,
            scopeText: certificate.scopeText,
            startDate: certificate.startDate,
            endDate: certificate.endDate,
          },
        },
        timeoutMs: 30000,
      })
    : await baActorStream(
        admin,
        `/api/internal/admin/certificates/${encodeURIComponent(id)}/artifact`,
        { query: { format: "png" }, timeoutMs: 30000 }
      );
  if (!result.ok) return mapBaError(result);
  try {
    await createAuditLogStrict({
      action: "ba_certificate_preview",
      targetType: "ba_certificate",
      targetId: id,
      targetLabel: certificate.certNumber,
      detail: { draft: isDraft, revealSensitive },
      ...adminAuditContext(admin, request, {
        authMethod: revealSensitive ? "step_up" : "session",
      }),
    });
  } catch (error) {
    apiConsole.error("[BaCertificatePreview] 审计写入失败", error);
    return NextResponse.json(
      {
        success: false,
        error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝预览" },
      },
      { status: 503 }
    );
  }
  const width = parsePreviewWidth(request.nextUrl.searchParams.get("w"));
  const formatParam = request.nextUrl.searchParams.get("format");
  const format: "webp" | "png" | undefined =
    formatParam === "webp" ? "webp" : formatParam === "png" ? "png" : undefined;
  const variant = await prepareCertificateImage(result.response, { width, format });

  const headers = new Headers();
  headers.set(
    "Content-Type",
    variant?.contentType || result.response.headers.get("content-type") || "image/png"
  );
  if (variant) headers.set("Content-Length", String(variant.contentLength));
  headers.set("Cache-Control", "private, no-store");
  headers.set("Content-Disposition", "inline");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(variant ? new Uint8Array(variant.body) : result.response.body, {
    status: 200,
    headers,
  });
}
