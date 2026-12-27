import { createHash } from "node:crypto";
import type { ClientSession, Db, Document, Filter, MongoClient, UpdateFilter } from "mongodb";
import { readLinkedOrderStagePayment } from "@/lib/admin/linked-order-stage-policy";
import { tossPaymentSessions } from "@/lib/payments/toss/session";

export function orderFulfillmentSnapshot(order: Document): Filter<Document> {
  const historyLength = Array.isArray(order.history) ? order.history.length : 0;
  return {
    _id: order._id,
    status: order.status ?? null,
    updatedAt: order.updatedAt ?? null,
    paymentStatus: order.paymentStatus ?? null,
    paymentInfo: order.paymentInfo ?? null,
    paymentNiceSync: order.paymentNiceSync ?? null,
    paymentMethod: order.paymentMethod ?? null,
    payment: order.payment ?? null,
    idemKey: order.idemKey ?? null,
    totalPrice: order.totalPrice ?? null,
    total: order.total ?? null,
    paidAt: order.paidAt ?? null,
    userId: order.userId ?? null,
    guestInfo: order.guestInfo ?? null,
    cancelRequest: order.cancelRequest ?? null,
    shippingInfo: order.shippingInfo ?? null,
    stringingApplicationId: order.stringingApplicationId ?? null,
    isStringServiceApplied: order.isStringServiceApplied ?? null,
    [`history.${historyLength}`]: { $exists: false },
  };
}

export function getOrderFulfillmentRevision(order: Document) {
  return createHash("sha256").update(JSON.stringify(orderFulfillmentSnapshot(order))).digest("hex");
}

export async function readOrderFulfillmentPayment(db: Db, order: Document, session?: ClientSession) {
  const info = order.paymentInfo;
  // 이전 관리자 입금 확정은 최상위 상태와 확인 이력만 저장했다.
  const legacyBankConfirmation = order.paymentStatus === "결제완료" && info?.status === "pending" &&
    String(info.method ?? "").replace(/\s+/g, "") === "무통장입금" &&
    !info.tid && !info.paymentKey &&
    ["", "manual_bank_transfer", "bank_transfer"].includes(String(info.provider ?? "")) &&
    Array.isArray(order.history) && order.history.some((entry) =>
      entry?.status === "결제완료" && entry.description === "주문 상태가 '결제완료'(으)로 변경되었습니다.");
  const record = legacyBankConfirmation ? { ...order, paymentInfo: { ...info, status: "paid" } } : order;
  const payment = await readLinkedOrderStagePayment(db, record, new Date(), session, { checkReverseSession: true });
  const noChargeBank = !payment.paymentNeedsReview && payment.view.paymentState === "not_applicable" &&
    payment.view.amount === 0 && !payment.paymentSession && !info?.tid && !info?.paymentKey &&
    String(info?.method ?? "").replace(/\s+/g, "") === "무통장입금";
  return { ...payment, canConfirmBankTransfer: payment.canConfirmBankTransfer || noChargeBank };
}

export async function verifyOrderFulfillmentPayment(db: Db, order: Document, session: ClientSession) {
  const payment = await readOrderFulfillmentPayment(db, order, session);
  if (!payment.verified) {
    return !payment.paymentNeedsReview && payment.view.paymentState === "not_applicable" &&
      payment.view.amount === 0 && order.paymentStatus === "결제완료";
  }
  const approved = payment.paymentSession;
  if (!approved) return true;

  // 실제 쓰기로 승인 세션의 동시 변경과 경쟁한다. 승인 또는 취소 상태는 변경하지 않는다.
  const latestTime = new Date(approved.updatedAt).getTime();
  const updatedAt = new Date(Math.max(Date.now(), Number.isFinite(latestTime) ? latestTime + 1 : 0));
  if (!Number.isFinite(updatedAt.getTime())) return false;
  const locked = await tossPaymentSessions(db).updateOne(
    { _id: approved._id, status: "approved", updatedAt: approved.updatedAt ?? null },
    { $set: { updatedAt } },
    { session },
  );
  return locked.modifiedCount === 1;
}

class FulfillmentWriteRejected extends Error {
  constructor(readonly reason: "payment" | "conflict") {
    super(reason);
  }
}

export async function writeVerifiedOrderFulfillment(
  client: MongoClient, db: Db, order: Document, update: UpdateFilter<Document>,
): Promise<"saved" | "payment" | "conflict"> {
  const session = client.startSession();
  const snapshot = orderFulfillmentSnapshot(order);
  try {
    await session.withTransaction(async () => {
      const orders = db.collection("orders");
      const fresh = await orders.findOne(snapshot, { session });
      if (!fresh) throw new FulfillmentWriteRejected("conflict");
      if (!(await verifyOrderFulfillmentPayment(db, fresh, session))) {
        throw new FulfillmentWriteRejected("payment");
      }
      const saved = await orders.updateOne(snapshot, update, { session });
      if (!saved.matchedCount) throw new FulfillmentWriteRejected("conflict");
    });
    return "saved";
  } catch (error) {
    if (error instanceof FulfillmentWriteRejected) return error.reason;
    throw error;
  } finally {
    await session.endSession();
  }
}
