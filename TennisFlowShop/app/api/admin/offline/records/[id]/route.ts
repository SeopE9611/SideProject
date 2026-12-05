import { legacyOfflinePayment, OfflinePaymentConflict, protectsOfflinePayment, isExcludedOfflinePayment } from "@/lib/offline/payment-accounting";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { requireAdmin } from "@/lib/admin.guard";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { appendAdminAudit } from "@/lib/admin/appendAdminAudit";
import { offlineRecordPatchSchema } from "@/lib/offline/validators";

const oid = (id: string) => (ObjectId.isValid(id) ? new ObjectId(id) : null);
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;
  const _id = oid((await ctx.params).id);
  if (!_id) return NextResponse.json({ message: "invalid id" }, { status: 400 });
  const doc = await guard.db.collection("offline_service_records").findOne({ _id });
  if (!doc) return NextResponse.json({ message: "not found" }, { status: 404 });
  return NextResponse.json({
    item: { ...doc, id: String(doc._id), _id: undefined },
  });
}
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;
  const csrf = verifyAdminCsrf(req);
  if (!csrf.ok) return csrf.res;
  const _id = oid((await ctx.params).id);
  if (!_id) return NextResponse.json({ message: "invalid id" }, { status: 400 });
  const body = await req.json().catch(() => null);
  const parsed = offlineRecordPatchSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ message: "invalid body" }, { status: 400 });
  const $set: Record<string, any> = {
    updatedAt: new Date(),
    updatedBy: guard.admin._id,
  };
  if (parsed.data.kind) $set.kind = parsed.data.kind;
  if (parsed.data.status) $set.status = parsed.data.status;
  if (parsed.data.occurredAt) $set.occurredAt = new Date(parsed.data.occurredAt);
  if ("lines" in parsed.data) $set.lines = parsed.data.lines ?? [];
  if ("memo" in parsed.data) $set.memo = parsed.data.memo ?? "";
  const records = guard.db.collection("offline_service_records");
  const session = guard.db.client.startSession();
  let doc: Record<string, any> | null = null;
  try {
    const transactionResult = await session.withTransaction(async () => {
      const existingRecord = await records.findOne({ _id }, { session });
      if (!existingRecord) return null;

      const oldPayment = existingRecord.payment ?? {};
      const input = parsed.data.payment;
      const patch = { ...$set };
      if (input) {
        const changed = (input.status !== undefined && input.status !== oldPayment.status) ||
          (input.method !== undefined && input.method !== oldPayment.method) ||
          (input.amount !== undefined && input.amount !== oldPayment.amount) ||
          (input.paidAt !== undefined && new Date(input.paidAt).getTime() !== new Date(oldPayment.paidAt ?? "").getTime());
        if (changed && (protectsOfflinePayment(existingRecord) || input.paidAt !== undefined ||
            (input.status !== undefined && input.status !== "pending"))) {
          throw new OfflinePaymentConflict("결제 정보는 전용 처리 기능에서 변경해 주세요.");
        }
        if (changed) {
          if (input.method !== undefined) patch["payment.method"] = input.method;
          if (input.amount !== undefined) patch["payment.amount"] = input.amount;
          if (input.status !== undefined) patch["payment.status"] = input.status;
        }
      }
      if (parsed.data.occurredAt && !existingRecord.paymentAccounting && !isExcludedOfflinePayment(existingRecord)) {
        const legacy = legacyOfflinePayment(existingRecord);
        if (legacy) patch.paymentAccounting = legacy;
      }
      const updateResult = await records.updateOne({ _id }, { $set: patch }, { session });
      if (updateResult.matchedCount === 0) return null;
      return records.findOne({ _id }, { session });
    });
    doc = transactionResult ?? null;
  } catch (error) {
    if (error instanceof OfflinePaymentConflict) return NextResponse.json({ message: error.message }, { status: 409 });
    throw error;
  } finally {
    await session.endSession();
  }
  if (!doc) return NextResponse.json({ message: "record not found" }, { status: 404 });

  await appendAdminAudit(
    guard.db,
    {
      type: "offline_record_update",
      actorId: guard.admin._id,
      targetId: _id,
      message: "오프라인 작업/매출 수정",
      diff: $set,
    },
    req,
  );
  return NextResponse.json({
    item: { ...doc, id: String(doc._id), _id: undefined },
  });
}
