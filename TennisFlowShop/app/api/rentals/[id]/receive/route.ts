import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { verifyAccessToken } from "@/lib/auth.utils";
import { writeRentalHistory } from "@/app/features/rentals/utils/history";
import { assertRentalHandover, hasRentalOutboundTracking, RentalHandoverError, rentalAwaitingHandover } from "@/lib/admin/rental-handover.server";

export async function POST(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const accessToken = (await cookies()).get("accessToken")?.value;
  if (!accessToken) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  let payload: any;
  try {
    payload = verifyAccessToken(accessToken);
  } catch {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const userId = String(payload?.sub ?? "");
  const { id } = await params;
  if (!ObjectId.isValid(userId) || !ObjectId.isValid(id)) {
    return NextResponse.json({ message: "Bad Request" }, { status: 400 });
  }

  const notReady = () =>
    NextResponse.json(
      {
        ok: false,
        code: "RENTAL_NOT_READY_TO_RECEIVE",
        message: "아직 수령 확인을 진행할 수 없습니다.",
      },
      { status: 409 },
    );

  const client = await clientPromise;
  const db = client.db();
  const _id = new ObjectId(id);
  const owner = { _id, userId: new ObjectId(userId) };
  const session = client.startSession();
  try {
    const result = await session.withTransaction(async () => {
      const rentals = db.collection("rental_orders");
      const rental = await rentals.findOne(owner, { session });
      if (!rental) return null;
      if (!hasRentalOutboundTracking(rental)) {
        throw new RentalHandoverError("OUTBOUND_TRACKING_REQUIRED", 409, "출고 운송장을 확인해 주세요.");
      }
      await assertRentalHandover(db, rental, session, "out");

      const now = new Date();
      const outAt = now.toISOString();
      const rawDays = Number(rental.days ?? 7);
      const days = rawDays === 7 || rawDays === 15 || rawDays === 30 ? rawDays : 7;
      const due = new Date(outAt);
      due.setDate(due.getDate() + days);
      const dueAt = due.toISOString();
      const updated = await rentals.updateOne(
        { ...owner, ...rentalAwaitingHandover, "shipping.outbound": rental.shipping.outbound },
        { $set: { status: "out", outAt, dueAt, updatedAt: now } },
        { session },
      );
      if (!updated.matchedCount) {
        throw new RentalHandoverError("INVALID_STATE", 409, "대여 상태가 변경되었습니다.");
      }

      const racketId = String(rental.racketId ?? "");
      if (ObjectId.isValid(racketId)) {
        const rid = new ObjectId(racketId);
        const rackets = db.collection("used_rackets");
        const racket = await rackets.findOne({ _id: rid }, { projection: { quantity: 1 }, session });
        const quantity = Number(racket?.quantity ?? 1);
        if (!Number.isFinite(quantity) || quantity <= 1) {
          await rackets.updateOne(
            { _id: rid, status: { $in: ["available", "rented"] } },
            { $set: { status: "rented", updatedAt: now } },
            { session },
          );
        }
      }

      await writeRentalHistory(db, _id, {
        action: "out",
        from: "paid",
        to: "out",
        actor: { role: "user", id: userId },
        snapshot: { reason: "customer-receive-confirmation" },
      }, session);
      return { ok: true, id, status: "out", outAt, dueAt };
    });
    if (!result) return NextResponse.json({ message: "Not Found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof RentalHandoverError) return notReady();
    throw error;
  } finally {
    await session.endSession();
  }
}
