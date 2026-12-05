import { protectsOfflinePayment } from "@/lib/offline/payment-accounting";
import { NextResponse } from "next/server";
import { ObjectId, type ClientSession } from "mongodb";
import { requireAdmin } from "@/lib/admin.guard";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { appendAdminAudit } from "@/lib/admin/appendAdminAudit";

function toObjectIds(ids: unknown[]): ObjectId[] {
  const uniqueIds = Array.from(
    new Set(
      ids.filter((id): id is string => typeof id === "string").filter((id) => ObjectId.isValid(id)),
    ),
  );

  return uniqueIds.map((id) => new ObjectId(id));
}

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
  const ids = Array.isArray(body?.ids) ? body.ids : [];
  const objectIds = toObjectIds(ids);

  if (objectIds.length === 0) {
    return NextResponse.json({ message: "삭제할 오프라인 기록을 선택해주세요." }, { status: 400 });
  }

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
              customerSnapshot: 1,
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

      if (records.length === 0) {
        return { status: "not_found" as const };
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
        { _id: { $in: records.map((record: any) => record._id) } },
        { session },
      );

      for (const customerId of customerIds) {
        await rebuildOfflineCustomerStats(guard.db, customerId, guard.admin._id, session);
      }

      return {
        status: "deleted" as const,
        deletedCount: deleteResult.deletedCount,
        recordIds: records.map((record: any) => String(record._id)),
      };
    });
  } finally {
    await session.endSession();
  }

  if (!transactionResult) {
    throw new Error("오프라인 기록 선택 삭제 transaction 결과가 없습니다.");
  }

  if (transactionResult.status === "not_found") {
    return NextResponse.json(
      { message: "삭제할 오프라인 기록을 찾을 수 없습니다." },
      { status: 404 },
    );
  }

  if (transactionResult.status === "blocked") {
    return NextResponse.json(
      {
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
