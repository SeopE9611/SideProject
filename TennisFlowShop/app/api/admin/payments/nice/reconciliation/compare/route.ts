import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin.guard";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { parseNiceReconciliationSelection } from "@/lib/payments/nice/reconciliation";
import { compareNiceReconciliation } from "@/lib/payments/nice/reconciliation-compare";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

async function readSelection(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2048) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return parseNiceReconciliationSelection(JSON.parse(text + decoder.decode()));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function POST(req: Request) {
  const options = { headers: { "Cache-Control": "no-store" } };
  try {
    const guard = await requireAdmin(req, { readOnly: true });
    if (!guard.ok) return guard.res;
    const csrf = verifyAdminCsrf(req);
    if (!csrf.ok) return csrf.res;

    const selection = await readSelection(req);
    if (!selection) return NextResponse.json({ ok: false, errorCode: "INVALID_QUERY", message: "대사 거래 식별자를 확인해 주세요." }, { ...options, status: 400 });
    const result = await compareNiceReconciliation(guard.db, selection);
    return NextResponse.json({ ok: true, ...result }, options);
  } catch {
    return NextResponse.json({ ok: false, errorCode: "RECONCILIATION_LOOKUP_FAILED", message: "결제 거래를 대조하지 못했습니다." }, { ...options, status: 503 });
  }
}
