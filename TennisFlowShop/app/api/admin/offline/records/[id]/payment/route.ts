import { workConflict, workRevisionFilter } from "@/lib/offline/work";
import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin.guard";
import { isSuperAdminRole } from "@/lib/admin/roles";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { appendAudit } from "@/lib/audit";
import { changeOfflinePayment, OfflinePaymentConflict } from "@/lib/offline/payment-accounting";
import { offlineMoneyActionSchema } from "@/lib/offline/validators";

const auditType = "offline_record_payment";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;
  const csrf = verifyAdminCsrf(req);
  if (!csrf.ok) return csrf.res;
  const { id } = await ctx.params;
  if (!ObjectId.isValid(id)) return NextResponse.json({ message: "작업 기록 ID를 확인해 주세요." }, { status: 400 });
  const key = req.headers.get("Idempotency-Key")?.trim();
  const parsed = offlineMoneyActionSchema.safeParse(await req.json().catch(() => null));
  if (!key || key.length > 200 || !parsed.success) {
    return NextResponse.json({ message: "요청 키와 금액, 날짜, 사유를 확인해 주세요." }, { status: 400 });
  }
  const rawRevision = req.headers.get("X-Offline-Work-Revision");
  const expectedRevision = rawRevision && /^(0|[1-9]\d*)$/.test(rawRevision) ? Number(rawRevision) : NaN;
  const action = parsed.data;
  if (action.action === "correct" && !isSuperAdminRole(guard.admin.role)) {
    return NextResponse.json({ message: "금전 정보 정정은 최고 관리자만 할 수 있습니다." }, { status: 403 });
  }

  const _id = new ObjectId(id);
  const fingerprint = createHash("sha256").update(JSON.stringify(action)).digest("hex");
  const records = guard.db.collection("offline_service_records");
  const session = guard.db.client.startSession();
  const now = new Date();

  try {
    const result = await session.withTransaction(async () => {
      const record = await records.findOne({ _id }, { session });
      if (!record) return null;
      // 재시도는 예상 revision 확인보다 먼저 판정한다. 이전 revision의 성공도 감사 문서에 남는다.
      const prior = await guard.db.collection("audits").findOne(
        { type: auditType, targetId: _id, requestId: key },
        { session, projection: { "diff.fingerprint": 1 } },
      );
      if (prior) {
        if (prior.diff?.fingerprint !== fingerprint) throw new OfflinePaymentConflict("같은 요청 키에 다른 내용이 전달됐습니다.");
        return record;
      }

      // 결제 멱등성 재생을 먼저 처리하고, 신규 요청은 처음 확인한 작업 버전도 검사한다.
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision >= Number.MAX_SAFE_INTEGER) return "invalid" as const;
      if ((record.workRevision === undefined ? 0 : record.workRevision) !== expectedRevision) return "conflict" as const;
      const next = changeOfflinePayment(record, action, key, String(guard.admin._id), now);
      const delta = (next.payment.status === "paid" ? next.payment.amount : 0) -
        (record.payment?.status === "paid" ? Number(record.payment.amount ?? 0) : 0);
      const revision = record.paymentAccounting
        ? { "paymentAccounting.revision": action.revision }
        : { paymentAccounting: { $exists: false } };
      const updated = await records.findOneAndUpdate(
        { _id, ...revision, ...workRevisionFilter(expectedRevision) },
        { $inc: { workRevision: 1 }, $set: { payment: next.payment, paymentAccounting: next.accounting, updatedAt: now, updatedBy: guard.admin._id } },
        { session, returnDocument: "after" },
      );
      if (!updated) return await records.findOne({ _id }, { session }) ? "conflict" as const : null;
      if (delta !== 0) {
        if (!record.offlineCustomerId) throw new OfflinePaymentConflict("연결된 고객을 확인할 수 없습니다.");
        const customer = await guard.db.collection("offline_customers").updateOne(
          { _id: record.offlineCustomerId },
          { $inc: { "stats.totalPaid": delta }, $set: { updatedAt: now, updatedBy: guard.admin._id } },
          { session },
        );
        if (customer.matchedCount !== 1) throw new OfflinePaymentConflict("연결된 고객을 확인할 수 없습니다.");
      }
      await appendAudit(guard.db, {
        type: auditType,
        actorId: guard.admin._id,
        targetId: _id,
        requestId: key,
        message: "오프라인 작업 금전 정보 변경",
        diff: {
          action: action.action,
          reason: "reason" in action ? action.reason : null,
          fingerprint,
          before: { payment: record.payment, effective: next.before, revision: action.revision },
          after: { payment: next.payment, accounting: next.accounting },
        },
      }, req, session);
      return updated;
    });
    if (result === "invalid") return NextResponse.json({ message: "작업 버전을 확인해 주세요." }, { status: 400 });
    if (result === "conflict") return NextResponse.json(workConflict, { status: 409 });
    if (!result) return NextResponse.json({ message: "작업 기록을 찾을 수 없습니다." }, { status: 404 });
    return NextResponse.json({ item: { workRevision: result.workRevision ?? 0, payment: result.payment, paymentAccounting: result.paymentAccounting } });
  } catch (error) {
    if (error instanceof OfflinePaymentConflict) return NextResponse.json({ message: error.message }, { status: 409 });
    return NextResponse.json({ message: "금전 정보를 저장하지 못했습니다. 같은 요청으로 다시 시도해 주세요." }, { status: 500 });
  } finally {
    await session.endSession();
  }
}
