import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin.guard";
import { listNiceReconciliation, parseNiceReconciliationQuery } from "@/lib/payments/nice/reconciliation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const options = { headers: { "Cache-Control": "no-store" } };
  try {
    const guard = await requireAdmin(req, { readOnly: true });
    if (!guard.ok) return guard.res;

    const query = parseNiceReconciliationQuery(new URL(req.url).searchParams);
    const result = await listNiceReconciliation(guard.db, query);
    return NextResponse.json({ ok: true, ...result }, options);
  } catch (error) {
    const invalid = error instanceof Error && error.message === "PAYMENT_RECONCILIATION_INVALID_QUERY";
    return NextResponse.json({
      ok: false,
      errorCode: invalid ? "INVALID_QUERY" : "RECONCILIATION_LOOKUP_FAILED",
      message: invalid ? "대사 조회 조건을 확인해 주세요." : "결제 대사 후보를 조회하지 못했습니다.",
    }, { ...options, status: invalid ? 400 : 503 });
  }
}
