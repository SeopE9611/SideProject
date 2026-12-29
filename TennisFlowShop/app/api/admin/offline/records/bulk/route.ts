import { z } from "zod";
import { workRevisionFilter } from "@/lib/offline/work";
import { protectsOfflinePayment } from "@/lib/offline/payment-accounting";
import { NextResponse } from "next/server";
import { ObjectId, type ClientSession } from "mongodb";
import { requireAdmin } from "@/lib/admin.guard";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { appendAdminAudit } from "@/lib/admin/appendAdminAudit";

// 목록 GET의 최대 페이지 크기와 동일하게 제한한다.
const bulkSchema = z.object({
  targets: z.array(z.object({
    id: z.string().regex(/^[a-fA-F0-9]{24}$/).transform(id => id.toLowerCase()),
    expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
  }).strict()).min(1).max(100),
}).strict();

class DeleteConflict extends Error {}

function hasActiveLinkedAccounting(record: any): boolean {
  const points = record?.points ?? {};
  const packageUsage = record?.packageUsage ?? {};

  const hasActivePointGrant = Boolean(
    points.grantTxId && !points.grantRevertTxId && !points.grantRevertedAt,
  );

  const hasActivePointDeduct = Boolean(
    points.deductTxId && !points.deductRevertTxId && !points.deductRevertedAt,
  );

  const hasActivePackageUsage = Boolean(
    packageUsage.consumptionId &&
    !packageUsage.reverted &&
    !packageUsage.revertedAt &&
    !packageUsage.revertedConsumptionId,
  );

  return hasActivePointGrant || hasActivePointDeduct || hasActivePackageUsage;
}

async function rebuildOfflineCustomerStats(
  db: any,
  customerId: ObjectId,
  adminId: ObjectId,
  session: ClientSession,
) {
  const records = await db
    .collection("offline_service_records")
    .find(
      { offlineCustomerId: customerId },
      {
        session,
        projection: {
          occurredAt: 1,
          createdAt: 1,
          payment: 1,
        },
      },
    )
    .toArray();

  const totalPaid = records.reduce((sum: number, record: any) => {
    if (record.payment?.status !== "paid") return sum;

    const amount = Number(record.payment?.amount ?? 0);
    return Number.isFinite(amount) ? sum + amount : sum;
  }, 0);

  const lastVisitedAt =
    records
      .map((record: any) => record.occurredAt ?? record.createdAt)
      .filter(Boolean)
      .map((value: any) => new Date(value))
      .filter((date: Date) => !Number.isNaN(date.getTime()))
      .sort((a: Date, b: Date) => b.getTime() - a.getTime())[0] ?? null;

  await db.collection("offline_customers").updateOne(
    { _id: customerId },
    {
      $set: {
        "stats.visitCount": records.length,
        "stats.totalServiceCount": records.length,
        "stats.totalPaid": totalPaid,
        "stats.lastVisitedAt": lastVisitedAt,
        updatedAt: new Date(),
        updatedBy: adminId,
      },
    },
    { session },
  );
}

export async function DELETE(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;

  const csrf = verifyAdminCsrf(req);
  if (!csrf.ok) return csrf.res;

  const body = await req.json().catch(() => null);
  const parsed = bulkSchema.safeParse(body);
  if (!parsed.success || new Set(parsed.data.targets.map(target => target.id)).size !== parsed.data.targets.length) {
    return NextResponse.json({ code: "INVALID_DELETE_TARGETS", message: "삭제할 작업과 버전을 확인한 후 다시 선택해 주세요." }, { status: 400 });
  }
  const targets = parsed.data.targets;
  const expected = new Map(targets.map(target => [target.id, target.expectedRevision]));
  const objectIds = targets.map(target => new ObjectId(target.id));

  const recordsCol = guard.db.collection("offline_service_records");
  const session = guard.db.client.startSession();
  let transactionResult:
    | { status: "not_found" }
    | { status: "blocked" }
    | { status: "deleted"; deletedCount: number; recordIds: string[] }
    | null = null;

  try {
    transactionResult = await session.withTransaction(async () => {
      const records = await recordsCol
        .find(
          { _id: { $in: objectIds } },
          {
            session,
            projection: {
              _id: 1,
              offlineCustomerId: 1,
              workRevision: 1,
              payment: 1,
              paymentAccounting: 1,
              source: 1,
              revenueExcluded: 1,
              privatePaymentId: 1,
              privatePaymentSync: 1,
              points: 1,
              packageUsage: 1,
            },
          },
        )
        .toArray();

      if (records.length !== targets.length) {
        return { status: "not_found" as const };
      }

      for (const record of records) {
        const revision = record.workRevision === undefined ? 0 : record.workRevision;
        if (expected.get(String(record._id)) !== revision) throw new DeleteConflict();
      }

      const blockedRecords = records.filter((record) => protectsOfflinePayment(record) || hasActiveLinkedAccounting(record));
      if (blockedRecords.length > 0) {
        return { status: "blocked" as const };
      }

      const customerIds = Array.from(
        new Map(
          records
            .map((record: any) => record.offlineCustomerId)
            .filter((id: unknown): id is ObjectId => id instanceof ObjectId)
            .map((id: ObjectId) => [String(id), id]),
        ).values(),
      );

      const deleteResult = await recordsCol.deleteMany(
        { $or: targets.map(({ id, expectedRevision }) => ({
          _id: new ObjectId(id), ...workRevisionFilter(expectedRevision),
        })) },
        { session },
      );

      // 부분 삭제된 세션을 커밋하지 않도록 콜백 안에서 예외를 던진다.
      if (deleteResult.deletedCount !== targets.length) throw new DeleteConflict();

      for (const customerId of customerIds) {
        await rebuildOfflineCustomerStats(guard.db, customerId, guard.admin._id, session);
      }

      return {
        status: "deleted" as const,
        deletedCount: deleteResult.deletedCount,
        recordIds: records.map((record: any) => String(record._id)),
      };
    });
  } catch (error) {
    if (error instanceof DeleteConflict) {
      return NextResponse.json({
        code: "OFFLINE_WORK_CONFLICT",
        message: "선택한 작업 중 변경된 기록이 있습니다. 삭제된 작업은 없습니다. 최신 내용을 확인한 후 다시 선택해 주세요.",
      }, { status: 409 });
    }
    console.error("[offline/records/bulk] transaction failed", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ code: "DELETE_FAILED", message: "삭제 결과를 확인할 수 없습니다. 최신 목록을 확인해 주세요." }, { status: 500 });
  } finally {
    await session.endSession();
  }

  if (!transactionResult) {
    throw new Error("오프라인 기록 선택 삭제 transaction 결과가 없습니다.");
  }

  if (transactionResult.status === "not_found") {
    return NextResponse.json(
      { code: "DELETE_TARGET_MISSING", message: "선택한 작업 중 찾을 수 없는 기록이 있습니다. 최신 목록을 확인해 주세요." },
      { status: 404 },
    );
  }

  if (transactionResult.status === "blocked") {
    return NextResponse.json(
      {
        code: "DELETE_PROTECTED",
        message:
          "결제·환불·개인결제 연결 기록은 삭제할 수 없습니다. 활성 포인트·패키지 처리가 있다면 먼저 해당 처리를 취소해 주세요.",
      },
      { status: 409 },
    );
  }

  await appendAdminAudit(
    guard.db,
    {
      type: "offline_record_bulk_delete",
      actorId: guard.admin._id,
      message: "오프라인 작업/매출 선택 삭제",
      diff: {
        requestedCount: objectIds.length,
        deletedCount: transactionResult.deletedCount,
        ids: transactionResult.recordIds,
      },
    },
    req,
  );

  return NextResponse.json({
    success: true,
    deletedCount: transactionResult.deletedCount,
  });
}
