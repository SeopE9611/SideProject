import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { nextWork, workConflict, workRevisionFilter } from "@/lib/offline/work";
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
    item: { ...doc, workRevision: doc.workRevision === undefined ? 0 : doc.workRevision, lastWorkRequest: undefined, id: String(doc._id), _id: undefined },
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
  const key = req.headers.get("Idempotency-Key")?.trim();
  if (!parsed.success || !key || key.length > 200) {
    return NextResponse.json({ message: "작업 버전, 변경 방식, 요청 키와 입력값을 확인해 주세요." }, { status: 400 });
  }
  const { expectedRevision, mode, ...changes } = parsed.data;
  if (mode === "advance" && (!changes.status || Object.keys(changes).length !== 1)) {
    return NextResponse.json({ message: "작업 진행은 상태만 변경할 수 있습니다." }, { status: 400 });
  }
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([String(guard.admin._id), key, parsed.data])).digest("hex");
  const records = guard.db.collection("offline_service_records");
  const session = guard.db.client.startSession();
  try {
    const result = await session.withTransaction(async () => {
      const existingRecord = await records.findOne({ _id }, { session });
      if (!existingRecord) return null;
      const current = existingRecord.workRevision === undefined ? 0 : existingRecord.workRevision;
      if (current !== expectedRevision) {
        // 직전 성공과 요청자·요청 키·원본 버전·입력이 모두 같은 경우에만 재전송으로 인정한다.
        if (current === expectedRevision + 1 && existingRecord.lastWorkRequest === fingerprint) {
          return { doc: existingRecord, diff: null };
        }
        return "conflict" as const;
      }
      if (mode === "advance" && nextWork({
        kind: existingRecord.kind, status: existingRecord.status, payment: existingRecord.payment,
        privatePaymentSync: existingRecord.privatePaymentSync, packageUsage: existingRecord.packageUsage,
      }).status !== changes.status) {
        throw new OfflinePaymentConflict("현재 작업 상태에서는 해당 단계로 진행할 수 없습니다.");
      }

      const patch: Record<string, unknown> = {};
      for (const field of ["kind", "status", "lines", "memo"] as const) {
        if (changes[field] !== undefined && !isDeepStrictEqual(changes[field], existingRecord[field])) {
          patch[field] = changes[field];
        }
      }
      if (changes.occurredAt && new Date(changes.occurredAt).getTime() !== new Date(existingRecord.occurredAt ?? "").getTime()) {
        patch.occurredAt = new Date(changes.occurredAt);
      }
      const oldPayment = existingRecord.payment ?? {};
      const input = changes.payment;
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
      if (patch.occurredAt && !existingRecord.paymentAccounting && !isExcludedOfflinePayment(existingRecord)) {
        const legacy = legacyOfflinePayment(existingRecord);
        if (legacy) patch.paymentAccounting = legacy;
      }
      if (!Object.keys(patch).length) return { doc: existingRecord, diff: null };
      const diff = { ...patch, updatedAt: new Date(), updatedBy: guard.admin._id };
      const updateResult = await records.updateOne(
        { _id, ...workRevisionFilter(expectedRevision) },
        { $set: { ...diff, lastWorkRequest: fingerprint }, $inc: { workRevision: 1 } },
        { session },
      );
      if (!updateResult.matchedCount) {
        return await records.findOne({ _id }, { session }) ? "conflict" as const : null;
      }
      const doc = await records.findOne({ _id }, { session });
      if (!doc) throw new Error("수정 결과를 확인하지 못했습니다.");
      return { doc, diff };
    });
    if (!result) return NextResponse.json({ message: "작업 기록을 찾을 수 없습니다." }, { status: 404 });
    if (result === "conflict") return NextResponse.json(workConflict, { status: 409 });
    const { doc, diff } = result;
    if (diff) {
      await appendAdminAudit(guard.db, {
        type: "offline_record_update",
        actorId: guard.admin._id,
        targetId: _id,
        message: "오프라인 작업/매출 수정",
        diff,
      }, req);
    }
    return NextResponse.json({
      item: { ...doc, workRevision: doc.workRevision ?? 0, lastWorkRequest: undefined, id: String(doc._id), _id: undefined },
    });
  } catch (error) {
    if (error instanceof OfflinePaymentConflict) return NextResponse.json({ message: error.message }, { status: 409 });
    throw error;
  } finally {
    await session.endSession();
  }
}
