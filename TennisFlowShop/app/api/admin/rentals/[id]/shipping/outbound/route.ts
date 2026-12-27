import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { requireAdmin } from "@/lib/admin.guard";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { ObjectId } from "mongodb";
import { appendAdminAudit } from "@/lib/admin/appendAdminAudit";
import { writeRentalHistory } from "@/app/features/rentals/utils/history";
import { assertRentalHandover, hasRentalOutboundTracking, RentalHandoverError, rentalAwaitingHandover } from "@/lib/admin/rental-handover.server";
import { findCourierCatalogItem, normalizeCourierCode } from "@/lib/shipping/courier-map";
import { normalizeTrackingNumber } from "@/lib/shipping/tracking-number";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  // 관리자 인증
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;
  const csrf = verifyAdminCsrf(req);
  if (!csrf.ok) return csrf.res;

  // 파라미터/바디 검증
  const { id } = await params;
  if (!ObjectId.isValid(id))
    return NextResponse.json({ ok: false, message: "BAD_ID" }, { status: 400 });
  const { courier = "", trackingNumber = "", shippedAt } = await req.json().catch(() => ({}));
  const normalizedCourier = normalizeCourierCode(courier);
  const courierItem = findCourierCatalogItem(normalizedCourier);
  const normalizedTrackingNumber = normalizeTrackingNumber(trackingNumber);
  if (!courierItem)
    return NextResponse.json({ ok: false, message: "INVALID_COURIER" }, { status: 400 });
  if (courierItem.code === "ems")
    return NextResponse.json(
      { ok: false, message: "EMS는 현재 운송장 등록을 지원하지 않습니다." },
      { status: 400 },
    );
  if (!normalizedTrackingNumber)
    return NextResponse.json({ ok: false, message: "MISSING_FIELDS" }, { status: 400 });
  if (normalizedTrackingNumber.length < 9 || normalizedTrackingNumber.length > 20)
    return NextResponse.json({ ok: false, message: "INVALID_TRACKING_NUMBER" }, { status: 400 });

  const client = await clientPromise;
  const db = client.db();
  const _id = new ObjectId(id);
  const nextShippedAt = shippedAt ? new Date(shippedAt) : new Date();
  if (!Number.isFinite(nextShippedAt.getTime())) {
    return NextResponse.json({ ok: false, message: "INVALID_SHIPPED_AT" }, { status: 400 });
  }
  const outbound = { courier: normalizedCourier, trackingNumber: normalizedTrackingNumber, shippedAt: nextShippedAt };
  const session = client.startSession();

  try {
    const hadOutbound = await session.withTransaction(async () => {
      const rentals = db.collection("rental_orders");
      const rental = await rentals.findOne({ _id }, { session });
      if (!rental) throw new RentalHandoverError("NOT_FOUND", 404, "NOT_FOUND");
      await assertRentalHandover(db, rental, session, "shipping");
      const previous = rental.shipping?.outbound;
      const hadOutbound = hasRentalOutboundTracking(rental) || Boolean(
        normalizeCourierCode(previous?.courier) ||
        (previous?.shippedAt && Number.isFinite(new Date(previous.shippedAt).getTime())),
      );

      const updated = await rentals.updateOne(
        { _id, ...rentalAwaitingHandover },
        { $set: { "shipping.outbound": outbound, updatedAt: new Date() } },
        { session },
      );
      if (!updated.matchedCount) {
        throw new RentalHandoverError("INVALID_STATE", 409, "대여 상태가 변경되었습니다. 최신 상태를 확인해 주세요.");
      }
      await writeRentalHistory(db, _id, {
        action: hadOutbound ? "outbound-shipping-updated" : "outbound-shipping-set",
        from: "paid",
        to: "paid",
        actor: { role: "admin", id: String(guard.admin._id) },
        snapshot: { outbound },
      }, session);
      return hadOutbound;
    });

    await appendAdminAudit(db, {
      type: "admin.rentals.shipping.outbound.post",
      actorId: guard.admin._id,
      targetId: _id,
      message: hadOutbound ? "출고 운송장 수정" : "출고 운송장 등록",
      diff: { outbound },
    }, req);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (!(error instanceof RentalHandoverError)) throw error;
    return NextResponse.json({ ok: false, code: error.code, message: error.message }, { status: error.status });
  } finally {
    await session.endSession();
  }
}
