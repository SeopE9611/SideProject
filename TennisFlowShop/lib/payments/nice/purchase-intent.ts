import { createHmac, timingSafeEqual } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import type { NextResponse } from "next/server";
import { findPaymentOrder, orderPaymentContext } from "@/app/features/orders/api/order-recovery";
import { hasNiceSessionApprovalEvidence } from "@/lib/payments/nice/session-evidence";
import { tossPaymentSessions, type TossPaymentSession } from "@/lib/payments/toss/session";

type Flow = "checkout_order" | "racket_order";
export type NicePurchaseIntent = { scope: string; revision: string };
type Slot = {
  _id: string;
  revision: string;
  fingerprint: string;
  amount: number;
  state: "ready" | "claimed" | "completed";
  claim?: { sessionId: ObjectId; orderId: string; tid: string };
  completedOrderId?: string;
};

export const NICE_PURCHASE_CHECK_MESSAGE =
  "결제 상태를 확인해야 합니다. 다시 결제하지 말고 주문 내역 또는 고객센터에서 확인해 주세요.";

const writeConcern = { w: "majority" as const };

function digest(domain: string, data: unknown) {
  const secret = process.env.ORDER_ACCESS_TOKEN_SECRET || process.env.REFRESH_TOKEN_SECRET;
  if (!secret) throw new Error("NICE_PURCHASE_SECRET_MISSING");
  return createHmac("sha256", secret).update(JSON.stringify([domain, data])).digest("hex");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, child]) => [key, canonical(child)]));
}

function fingerprint(flow: Flow, userId: string | null, amount: number, payload: Record<string, unknown>) {
  const { items, racketId, shippingInfo, servicePickupMethod, guestInfo, pointsToUse, stringingApplicationInput, paymentInfo } = payload;
  return digest("nice-purchase-content-v1", canonical({
    flow, userId, amount, items, racketId, shippingInfo, servicePickupMethod, guestInfo, pointsToUse,
    stringingApplicationInput, paymentInfo,
  }));
}

export function nicePurchaseReceiptCookie(flow: Flow) {
  return flow === "checkout_order" ? "niceCheckoutReceipt" : "niceRacketReceipt";
}

function receipt(slot: Slot) {
  return digest("nice-purchase-receipt-v1", [slot._id, slot.revision, slot.completedOrderId]);
}

function slots(db: Db) {
  return db.collection<Slot>("nice_purchase_intents");
}

// 호출부가 접근 권한을 확인한 주문에서 완료 세션과 PAY-S02 거래 근거를 대조한다.
export async function verifiedNicePurchaseForOrder(
  db: Db, input: { flow: Flow; userId: string | null; orderId: string; pgOrderId: string },
): Promise<TossPaymentSession | null> {
  const session = await tossPaymentSessions(db).findOne({
    provider: "nicepay", flowType: input.flow, userId: input.userId, niceOrderId: input.pgOrderId,
    mongoOrderId: input.orderId, status: "approved",
  });
  if (!session?.nicePurchaseIntent || !hasNiceSessionApprovalEvidence(session) ||
    session.niceAutoCancel || session.failureCode) return null;
  const payment = orderPaymentContext(session, "nicepay", session.paymentKey ?? "");
  if (!payment || session.confirmedPaymentSummary?.orderId !== payment.orderId ||
    session.confirmedPaymentSummary.totalAmount !== payment.amount) return null;
  const order = await findPaymentOrder(db, payment, input.orderId);
  return order.state === "matched" && order.paid ? session : null;
}

export async function prepareNicePurchase(
  db: Db, input: { flow: Flow; userId: string | null; guestProof: string | null; payload: Record<string, unknown>;
    amount: number; completionReceipt?: string; previousRevision?: string | null; previousScope?: string | null; startNew?: boolean },
): Promise<NicePurchaseIntent | null> {
  const { flow, userId, guestProof, amount, payload, completionReceipt } = input;
  if (userId === null && !/^[a-f0-9]{64}$/.test(guestProof ?? "")) return null;
  const scope = digest("nice-purchase-scope-v1", [flow, userId === null ? ["guest", guestProof] : ["member", userId]]);
  const contents = fingerprint(flow, userId, amount, payload);
  const collection = slots(db);
  const revision = new ObjectId().toHexString();
  const next = { revision, fingerprint: contents, amount, state: "ready" as const };
  const inserted = await collection.updateOne({ _id: scope },
    { $setOnInsert: { _id: scope, ...next } }, { upsert: true, writeConcern }).catch((error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === 11000) return null;
      throw error;
    });
  if (inserted && !inserted.acknowledged) return null;
  if (inserted?.upsertedCount === 1) return { scope, revision };
  const current = await collection.findOne({ _id: scope });
  if (!current || current.state === "claimed") return null;
  const previousRevision = !input.previousScope || input.previousScope === scope ? input.previousRevision : null;
  if (previousRevision && previousRevision !== current.revision) return null;
  if (current.state === "ready" && current.fingerprint === contents) return { scope, revision: current.revision };
  if (current.state === "completed") {
    if (previousRevision || !input.startNew) return null;
    const hasReceipt = completionReceipt && /^[a-f0-9]{64}$/.test(completionReceipt) &&
      timingSafeEqual(Buffer.from(receipt(current), "hex"), Buffer.from(completionReceipt, "hex"));
    if (userId === null) {
      if (!hasReceipt) return null;
    } else {
      const claim = current.claim;
      if (!claim || !current.completedOrderId) return null;
      const completed = await verifiedNicePurchaseForOrder(db, {
        flow, userId, orderId: current.completedOrderId, pgOrderId: claim.orderId,
      });
      if (!completed?._id?.equals(claim.sessionId) || completed.paymentKey !== claim.tid ||
        completed.nicePurchaseIntent?.scope !== scope || completed.nicePurchaseIntent?.revision !== current.revision ||
        completed.amount !== current.amount || sessionTerms(completed)?.fingerprint !== current.fingerprint) return null;
    }
  }

  // 장바구니 교체와 완료 후 새 구매 모두 현재 revision을 선점한 요청만 반영한다.
  const replaced = await collection.updateOne({ _id: scope, revision: current.revision, state: current.state },
    { $set: next, $unset: { claim: "", completedOrderId: "" } }, { writeConcern });
  return replaced.acknowledged && replaced.matchedCount === 1 ? { scope, revision } : null;
}

function sessionTerms(session: TossPaymentSession) {
  const { nicePurchaseIntent, flowType, checkoutPayload, racketPayload, amount } = session;
  if (!nicePurchaseIntent || (flowType !== "checkout_order" && flowType !== "racket_order")) return null;
  const payload = flowType === "checkout_order" ? checkoutPayload : racketPayload;
  if (!payload) return null;
  const { scope, revision } = nicePurchaseIntent;
  return { _id: scope, revision, amount, fingerprint: fingerprint(flowType, session.userId, amount, payload) };
}

export async function claimNicePurchase(db: Db, session: TossPaymentSession, tid: string) {
  const terms = sessionTerms(session);
  if (!terms || !session._id || !session.niceOrderId || session.provider !== "nicepay") return false;
  const result = await slots(db).updateOne({ ...terms, state: "ready" },
    { $set: { state: "claimed", claim: { sessionId: session._id, orderId: session.niceOrderId, tid } } }, { writeConcern });
  return result.acknowledged && result.matchedCount === 1;
}

function claimOwner(session: TossPaymentSession, tid: string) {
  const terms = sessionTerms(session);
  if (!terms || !session._id || !session.niceOrderId || !tid) return null;
  return { ...terms, "claim.sessionId": session._id, "claim.orderId": session.niceOrderId, "claim.tid": tid };
}

export async function releaseDeclinedNicePurchase(db: Db, session: TossPaymentSession, tid: string) {
  const owner = claimOwner(session, tid);
  if (!owner) return false;
  const result = await slots(db).updateOne({ ...owner, state: "claimed" },
    { $set: { state: "ready" }, $unset: { claim: "" } }, { writeConcern });
  return result.acknowledged && result.matchedCount === 1;
}

// 완료 확인에 실패해도 주문 응답은 유지하고 새 구매용 영수증은 발급하지 않는다.
export async function completeNicePurchase(
  db: Db, session: TossPaymentSession, tid: string, orderId: string, response: NextResponse,
) {
  const owner = claimOwner(session, tid);
  if (!owner || (session.flowType !== "checkout_order" && session.flowType !== "racket_order")) return response;
  const collection = slots(db);
  await collection.updateOne({ ...owner, state: "claimed" },
    { $set: { state: "completed", completedOrderId: orderId } }, { writeConcern }).catch(() => null);
  const confirmed = await collection.findOne({ ...owner, state: "completed", completedOrderId: orderId }).catch(() => null);
  if (confirmed) response.cookies.set(nicePurchaseReceiptCookie(session.flowType), receipt(confirmed),
    { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/payments/nice" });
  return response;
}
