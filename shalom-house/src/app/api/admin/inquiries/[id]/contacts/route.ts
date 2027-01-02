import { writeCleanupLog } from "@/lib/cleanup-log.mjs";
import { authorizeCurrentAdmin } from "@/features/admin-auth/admin-authorization";
import { isSameOriginRequest } from "@/features/admin-auth/admin-auth.service";
import { appendAdminInquiryContact } from "@/features/inquiries/inquiry.admin-repository";
import { validateAdminInquiryContact } from "@/features/inquiries/inquiry.validation";

export const runtime = "nodejs";
const maximumBytes = 16 * 1024;
const headers = { "Cache-Control": "no-store" };
const json = (body: unknown, status: number) => Response.json(body, { status, headers });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isSameOriginRequest(request)) return json({ ok: false, error: "forbidden" }, 403);
  if (!/^[0-9a-fA-F]{24}$/.test(id)) return json({ ok: false, error: "not_found" }, 404);

  try {
    const auth = await authorizeCurrentAdmin("inquiries.manage");
    if (!auth.ok) return json({ ok: false, error: auth.reason }, auth.reason === "unauthorized" ? 401 : 403);
    if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json")
      return json({ ok: false, error: "unsupported_media_type" }, 415);
    if (Number(request.headers.get("content-length")) > maximumBytes)
      return json({ ok: false, error: "payload_too_large" }, 413);

    const reader = request.body?.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let text = "";
    let body: unknown;
    try {
      if (reader) {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > maximumBytes) {
            void reader.cancel().catch(() => {});
            return json({ ok: false, error: "payload_too_large" }, 413);
          }
          text += decoder.decode(chunk.value, { stream: true });
        }
      }
      body = JSON.parse(text + decoder.decode());
    } catch {
      void reader?.cancel().catch(() => {});
      return json({ ok: false, error: "invalid_json" }, 400);
    } finally {
      reader?.releaseLock();
    }
    const validation = validateAdminInquiryContact(body);
    if (!validation.ok) return json({ ok: false, error: "validation", fieldErrors: validation.fieldErrors }, 400);
    const result = await appendAdminInquiryContact({ id, ...validation.value, actor: auth.admin });
    if (!result.ok) {
      const status = result.reason === "not_found" ? 404 : result.reason === "invalid_document" ? 503 : 409;
      return json({ ok: false, error: result.reason }, status);
    }
    return json({ ok: true }, 200);
  } catch {
    writeCleanupLog(() => console.error("문의 연락 기록 저장 실패", { reason: "operation_failed" }));
    return json({ ok: false, error: "unavailable" }, 503);
  }
}
