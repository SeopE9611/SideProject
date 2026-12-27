import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { assertRentalHandover, RentalHandoverError, rentalAwaitingHandover, rentalWithoutOutboundTracking } from "@/lib/admin/rental-handover.server";
import { requireAdmin } from "@/lib/admin.guard";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { APPLICATION_STATUSES, type ApplicationStatus } from "@/lib/application-status";

export const dynamic = "force-dynamic";

type StatusBody = {
  status?: unknown;
};

function isApplicationStatus(value: unknown): value is ApplicationStatus {
  return APPLICATION_STATUSES.includes(value as ApplicationStatus);
}

export async function PATCH(req: Request, { params }: { params: Promise<{ rentalId: string }> }) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;

  const csrf = verifyAdminCsrf(req);
  if (!csrf.ok) return csrf.res;

  const { rentalId } = await params;
  if (!ObjectId.isValid(rentalId)) {
    return NextResponse.json(
      { ok: false, message: "유효하지 않은 대여 ID입니다." },
      { status: 400 },
    );
  }

  let body: StatusBody;
  try {
    body = (await req.json()) as StatusBody;
  } catch {
    return NextResponse.json({ ok: false, message: "요청 본문을 확인해주세요." }, { status: 400 });
  }

  if (!isApplicationStatus(body.status)) {
    return NextResponse.json(
      { ok: false, message: "허용되지 않은 교체서비스 상태입니다." },
      { status: 400 },
    );
  }

  const _id = new ObjectId(rentalId);
  const client = await clientPromise;
  const db = client.db();
  const session = client.startSession();

  try {
    const result = await session.withTransaction(async () => {
      const rentals = db.collection("rental_orders");
      const rental = await rentals.findOne({ _id }, { session });
      if (!rental) throw new RentalHandoverError("NOT_FOUND", 404, "대여 주문을 찾을 수 없습니다.");
      const application = await assertRentalHandover(db, rental, session, "stringing");
      if (!application) throw new RentalHandoverError("NOT_FOUND", 404, "연결된 교체서비스 신청서를 찾을 수 없습니다.");

      const previousStatus = String(application.status ?? "").trim();
      const cancelRequestStatus = String(application.cancelRequest?.status ?? "").trim();
      if (!isApplicationStatus(previousStatus) || ["requested", "approved"].includes(cancelRequestStatus)) {
        throw new RentalHandoverError("INVALID_STATE", 409, "취소 상태이거나 취소 요청 처리 중인 신청서는 기존 취소 처리 경로에서 관리해주세요.");
      }

      const nextStatus = body.status;
      const applicationId = String(application._id);
      const response = { ok: true, applicationId, status: nextStatus, rentalStatus: rental.status };
      if (previousStatus === nextStatus) return { ...response, noop: true };

      const now = new Date();
      const previousUpdatedAt = rental.updatedAt instanceof Date ? rental.updatedAt.getTime()
        : typeof rental.updatedAt === "string" ? Date.parse(rental.updatedAt) : NaN;
      const parentUpdatedAt = new Date(Math.max(now.getTime(), Number.isFinite(previousUpdatedAt) ? previousUpdatedAt + 1 : 0));
      if (!Number.isFinite(parentUpdatedAt.getTime())) {
        throw new RentalHandoverError("INVALID_STATE", 409, "대여 수정 시각을 확인해 주세요.");
      }
      // 같은 밀리초에도 부모 쓰기가 실제 변경되어 인도 트랜잭션과 경쟁한다.
      const parent = await rentals.updateOne(
        { _id, ...rentalAwaitingHandover, ...rentalWithoutOutboundTracking },
        { $set: { updatedAt: typeof rental.updatedAt === "string" ? parentUpdatedAt.toISOString() : parentUpdatedAt } },
        { session },
      );
      if (!parent.modifiedCount) {
        throw new RentalHandoverError("INVALID_STATE", 409, "대여 상태가 변경되었습니다. 최신 상태를 확인해 주세요.");
      }

      const update = await db.collection<{ history?: { status: unknown; date: Date; description: string }[] }>("stringing_applications").updateOne(
        {
          _id: application._id,
          status: application.status,
          "cancelRequest.status": { $nin: ["requested", "approved"] },
        },
        {
          $set: { status: nextStatus, updatedAt: now },
          $unset: { expireAt: "" },
          $push: { history: {
            status: nextStatus,
            date: now,
            description: `[관리자 대여 상세 처리] ${previousStatus} → ${nextStatus}`,
          } },
        },
        { session },
      );
      if (!update.matchedCount) {
        throw new RentalHandoverError("INVALID_STATE", 409, "신청서 상태가 변경되었습니다. 새로고침 후 다시 시도해주세요.");
      }
      return { ...response, previousStatus };
    });
    return NextResponse.json(result);
  } catch (error) {
    if (!(error instanceof RentalHandoverError)) throw error;
    return NextResponse.json({ ok: false, code: error.code, message: error.message }, { status: error.status });
  } finally {
    await session.endSession();
  }
}
