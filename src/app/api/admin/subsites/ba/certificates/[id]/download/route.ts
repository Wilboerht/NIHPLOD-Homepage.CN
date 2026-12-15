import { NextRequest, NextResponse } from "next/server";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { mapBaError } from "@/lib/ba-complaints";
import { baCertificateRequest, baCertificateStream } from "@/lib/ba-certificate-proxy";
import { createAuditLogStrict } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { apiConsole } from "@/lib/logger";
import type { BaCertificateDetail } from "@/lib/ba-certificates";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await verifyAuth(request);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
      { status: 401, headers: NO_STORE }
    );
  }
  if (!hasAdminPermission(admin, "ba:certificates:download")) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN", message: "无权限下载 BA 证书" } },
      { status: 403, headers: NO_STORE }
    );
  }
  const rate = await checkAdminRateLimit(request, "admin-read", admin.id);
  if (rate) return rate;
  const { id } = await params;
  const format = request.nextUrl.searchParams.get("format") === "pdf" ? "pdf" : "png";

  const detail = await baCertificateRequest<BaCertificateDetail>(
    admin,
    `/api/internal/admin/certificates/${encodeURIComponent(id)}`
  );
  if (!detail.ok) return mapBaError(detail);

  const stream = await baCertificateStream(
    admin,
    `/api/internal/admin/certificates/${encodeURIComponent(id)}/artifact`,
    { query: { format }, timeoutMs: 30000 }
  );
  if (!stream.ok) return mapBaError(stream);

  try {
    await createAuditLogStrict({
      action: "ba_certificate_download",
      targetType: "ba_certificate",
      targetId: id,
      targetLabel: detail.data.certificate.certNumber,
      ...adminAuditContext(admin, request),
      detail: { format },
    });
  } catch (error) {
    apiConsole.error("[BaCertificateDownload] 审计写入失败", error);
    return NextResponse.json(
      {
        success: false,
        error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝下载" },
      },
      { status: 503, headers: NO_STORE }
    );
  }

  const headers = new Headers();
  headers.set(
    "Content-Type",
    stream.response.headers.get("content-type") || "application/octet-stream"
  );
  const length = stream.response.headers.get("content-length");
  if (length) headers.set("Content-Length", length);
  const safeBaseName =
    String(detail.data.certificate.certNumber || "certificate")
      .replace(/[\r\n"\\/:*?<>|]/g, "_")
      .replace(/[^\x20-\x7E]/g, "_")
      .slice(0, 100) || "certificate";
  headers.set("Content-Disposition", `attachment; filename="${safeBaseName}.${format}"`);
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(stream.response.body, { status: 200, headers });
}
