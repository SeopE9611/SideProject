import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin.guard";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { parseNiceReconciliationSelection } from "@/lib/payments/nice/reconciliation";
import { niceRecoveryEnabled } from "@/lib/payments/nice/reconciliation-recovery-policy";
import { recoverNiceReconciliation, type NiceRecoveryRequest } from "@/lib/payments/nice/reconciliation-recovery";
import { readNiceReconciliationJson } from "../read-json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

function parseRequest(input: unknown): NiceRecoveryRequest | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { action, version, ...identifiers } = input as Record<string, unknown>;
  if ((action !== "link_completion" && action !== "release_full_cancel_claim") ||
    typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)) return null;
  const selection = parseNiceReconciliationSelection(identifiers);
  if (!selection?.sessionId || (action === "link_completion") !== Boolean(selection.workId)) return null;
  return { selection: { ...selection, sessionId: selection.sessionId }, action, version };
}

export async function POST(req: Request) {
  const respond = (status: number, body: object) => NextResponse.json(body, {
    status, headers: { "Cache-Control": "no-store" },
  });
  try {
    const guard = await requireAdmin(req, { readOnly: true });
    if (!guard.ok) guard.res.headers.set("Cache-Control", "no-store");
    if (!guard.ok) return guard.res;
    const csrf = verifyAdminCsrf(req);
    if (!csrf.ok) {
      csrf.res.headers.set("Cache-Control", "no-store");
      return csrf.res;
    }
    if (!niceRecoveryEnabled()) return respond(403, { ok: false, message: "이 환경에서는 결제 대사 복구를 실행할 수 없습니다." });

    const input = parseRequest(await readNiceReconciliationJson(req));
    if (!input) return respond(400, { ok: false, message: "복구 유형과 거래 식별자를 확인해 주세요." });

    const result = await recoverNiceReconciliation(guard.db, guard.admin._id, input);
    if (result.ok) return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
    return respond(result.status, { ok: false, message: result.message });
  } catch {
    return respond(503, { ok: false, message: "복구 결과를 확인할 수 없습니다. 거래를 다시 대조해 주세요." });
  }
}
