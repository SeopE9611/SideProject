import { writeCleanupLog } from "@/lib/cleanup-log.mjs";
import { authorizeCurrentAdmin } from "@/features/admin-auth/admin-authorization";
import { isSameOriginRequest } from "@/features/admin-auth/admin-auth.service";
import { saveAdminInquiryEmailSettings } from "@/features/inquiries/inquiry-email-settings.admin-repository";
import { inquiryEmailSettingsSavedPath, validateInquiryEmailSettingsSave } from "@/features/inquiries/inquiry-email-settings";

export const runtime = "nodejs";
const maximumBytes = 8 * 1024;
const headers = { "Cache-Control": "no-store" };
const response = (body: unknown, status: number) => Response.json(body, { headers, status });

export async function PUT(request: Request) {
  if (!isSameOriginRequest(request)) return response({ ok: false, error: "forbidden" }, 403);
  try {
    const authorization = await authorizeCurrentAdmin("site_content.manage");
    if (!authorization.ok) {
      return response({ ok: false, error: authorization.reason }, authorization.reason === "unauthorized" ? 401 : 403);
    }
    if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      return response({ ok: false, error: "unsupported_media_type" }, 415);
    }
    if (Number(request.headers.get("content-length")) > maximumBytes) {
      return response({ ok: false, error: "payload_too_large" }, 413);
    }
    const body = await request.text();
    if (new TextEncoder().encode(body).byteLength > maximumBytes) {
      return response({ ok: false, error: "payload_too_large" }, 413);
    }
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      return response({ ok: false, error: "invalid_json" }, 400);
    }
    const validation = validateInquiryEmailSettingsSave(json);
    if (!validation.ok) {
      return response({ ok: false, error: "validation", fieldErrors: validation.fieldErrors }, 400);
    }
    const result = await saveAdminInquiryEmailSettings({ ...validation.value, actor: authorization.admin });
    if (result === "edit_conflict") return response({ ok: false, error: result }, 409);
    return response({ ok: true, redirectTo: inquiryEmailSettingsSavedPath }, 200);
  } catch {
    writeCleanupLog(() => console.error("문의 답변 이메일 설정 저장 실패", { reason: "operation_failed" }));
    return response({ ok: false, error: "unavailable" }, 503);
  }
}
