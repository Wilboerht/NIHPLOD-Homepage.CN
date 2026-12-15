import { createAuditLogStrict } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";

interface EmailReadAuditAdmin {
  id: string;
  email: string;
  name: string;
  role: string;
  jti?: string | null;
}

export async function auditEmailRead(input: {
  admin: EmailReadAuditAdmin;
  request: Request;
  action: "email_message_view" | "email_attachment_download";
  targetId: string;
  targetLabel?: string | null;
  detail?: Record<string, unknown>;
}): Promise<void> {
  await createAuditLogStrict({
    action: input.action,
    targetType: "email_message",
    targetId: input.targetId,
    targetLabel: input.targetLabel ?? input.targetId,
    detail: input.detail ?? {},
    ...adminAuditContext(input.admin, input.request),
  });
}
