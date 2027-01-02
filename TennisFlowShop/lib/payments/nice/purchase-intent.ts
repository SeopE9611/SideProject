import { createHmac, timingSafeEqual } from "node:crypto";
import { ObjectId, type Db, type ClientSession, type UpdateFilter } from "mongodb";
import type { NextResponse } from "next/server";
import { findPaymentOrder, orderPaymentContext, type OrderPaymentContext } from "@/app/features/orders/api/order-recovery";
import { parsePaymentEventDate } from "@/lib/date/payment-event-date";
import { isCancelFinalizedOrderStatus, isExternallyCanceledPayment } from "@/lib/orders/cancel-finalization";
import { verifiedNiceCancelEvents } from "@/lib/payments/nice/cancel-events";
import { niceOrderWriteFilter } from "@/lib/payments/nice/order-write-guard";
import { hasNiceSessionApprovalEvidence } from "@/lib/payments/nice/session-evidence";
import { tossPaymentSessions, type TossPaymentSession } from "@/lib/payments/toss/session";

type OrderFlow = "checkout_order" | "racket_order";
export type NicePurchaseFlow = OrderFlow | "rental_order" | "package_order";
type Flow = NicePurchaseFlow;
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
  if (flow === "rental_order" || flow === "package_order") {
    return digest("nice-purchase-content-v1", canonical({ flow, userId, amount, payload }));
  }
  const { items, racketId, shippingInfo, servicePickupMethod, guestInfo, pointsToUse, stringingApplicationInput, paymentInfo } = payload;
  return digest("nice-purchase-content-v1", canonical({
    flow, userId, amount, items, racketId, shippingInfo, servicePickupMethod, guestInfo, pointsToUse,
    stringingApplicationInput, paymentInfo,
  }));
}

export function nicePurchaseReceiptCookie(flow: Flow) {
  return {
    checkout_order: "niceCheckoutReceipt",
    racket_order: "niceRacketReceipt",
    rental_order: "niceRentalReceipt",
    package_order: "nicePackageReceipt",
  }[flow];
}

function receipt(slot: Slot) {
  return digest("nice-purchase-receipt-v1", [slot._id, slot.revision, slot.completedOrderId]);
}

function slots(db: Db) {
  return db.collection<Slot>("nice_purchase_intents");
}

function hasFinalizedNiceReversal(order: import("mongodb").Document, payment: Pick<OrderPaymentContext, "orderId" | "paymentKey" | "amount">) {
  const info = order.paymentInfo;
  const sync = info?.niceSync;
  if (info?.provider !== "nicepay" || info.tid !== payment.paymentKey ||
    info.rawSummary?.orderId !== payment.orderId ||
    (info.rawSummary.totalAmount ?? info.total) !== payment.amount ||
    (info.total !== undefined && info.total !== payment.amount) ||
    (order.totalPrice !== undefined && order.totalPrice !== payment.amount) ||
    (sync?.originalOrderId && sync.originalOrderId !== payment.orderId) ||
    (sync?.resultCode && sync.resultCode !== "0000") ||
    order.status === "취소처리중" ||
    ["approved_pending_pg_cancel", "approved_pending_finalization"].includes(order.cancelRequest?.status) ||
    ["processing", "needs_reconciliation"].includes(order.cancelRequest?.pgCancelClaim?.status)) return false;

  const normalize = (value: unknown) => String(value ?? "").trim().toLowerCase().replace("cancelled", "canceled");
  const pgStatus = normalize(sync?.pgStatus);
  if (normalize(info.status) !== pgStatus ||
    (order.paymentNiceSync?.pgStatus && normalize(order.paymentNiceSync.pgStatus) !== pgStatus)) return false;
  if (pgStatus === "partialcanceled") {
    return order.paymentStatus === "부분취소" && !isCancelFinalizedOrderStatus(order.status) &&
      order.cancelRequest?.status !== "approved" && Boolean(verifiedNiceCancelEvents(sync.cancelHistory, payment.amount, pgStatus));
  }
  if (pgStatus !== "canceled" || !["결제취소", "환불완료"].includes(order.paymentStatus) ||
    !isCancelFinalizedOrderStatus(order.status)) return false;
  if (verifiedNiceCancelEvents(sync.cancelHistory, payment.amount, pgStatus)) return true;
  // 관리자 전체 취소는 이전 PG 조회 이력과 마지막 취소액을 함께 저장할 수 있다.
  if (order.cancelRequest?.status !== "approved" || !parsePaymentEventDate(order.cancelRequest.processedAt) ||
    sync.originalOrderId !== payment.orderId || !parsePaymentEventDate(sync.canceledAt) || !sync.cancelOrderId ||
    !Number.isSafeInteger(sync.cancelAmount) || sync.cancelAmount <= 0) return false;
  if (!sync.cancelHistory) return sync.cancelAmount === payment.amount;
  const paidHistory = verifiedNiceCancelEvents(sync.cancelHistory, payment.amount, "paid");
  if (paidHistory?.length === 0) return sync.cancelAmount === payment.amount;
  const earlier = verifiedNiceCancelEvents(sync.cancelHistory, payment.amount, "partialcanceled");
  return Boolean(earlier && earlier.reduce((sum, event) => sum + event.amount, sync.cancelAmount) === payment.amount);
}

// 호출부가 접근 권한을 확인한 주문에서 완료 세션과 PAY-S02 거래 근거를 대조한다.
export async function verifiedNicePurchaseForOrder(
  db: Db, input: { flow: OrderFlow; userId: string | null; orderId: string; pgOrderId: string }, allowFinalizedReversal = false, transaction?: ClientSession,
): Promise<TossPaymentSession | null> {
  const session = await tossPaymentSessions(db).findOne({
    provider: "nicepay", flowType: input.flow, userId: input.userId, niceOrderId: input.pgOrderId,
    mongoOrderId: input.orderId, status: "approved",
  }, { session: transaction });
  if (!session?.nicePurchaseIntent || !hasNiceSessionApprovalEvidence(session) ||
    session.niceAutoCancel || session.failureCode) return null;
  const payment = orderPaymentContext(session, "nicepay", session.paymentKey ?? "");
  if (!payment || session.confirmedPaymentSummary?.orderId !== payment.orderId ||
    session.confirmedPaymentSummary.totalAmount !== payment.amount) return null;
  const order = await findPaymentOrder(db, payment, input.orderId, transaction);
  if (order.state !== "matched" || !order.order.idemRecovery?.payment) return null;
  if (order.paid && !niceOrderWriteFilter(order.order, "paid").$expr) return session;
  return allowFinalizedReversal && hasFinalizedNiceReversal(order.order, payment) ? session : null;
}

// 대여는 주문과 재고·포인트 처리가 같은 트랜잭션에 속하고, 패키지는 연결 이용권을 별도로 확인한다.
export async function verifiedNiceServiceOrder(
  db: Db, session: TossPaymentSession, internalId?: string | null, allowReversal = false, transaction?: ClientSession,
): Promise<string | null> {
  const { userId, flowType, niceOrderId, paymentKey, amount, confirmedPaymentSummary } = session;
  if (session.provider !== "nicepay" || !niceOrderId || !paymentKey || !hasNiceSessionApprovalEvidence(session) ||
    session.niceAutoCancel || session.failureCode === "NICE_PAYMENT_STATE_CONFLICT" ||
    (session.status !== "approved" && session.status !== "processing") ||
    (internalId && !ObjectId.isValid(internalId)) || (userId !== null && !ObjectId.isValid(userId))) return null;
  if (session.nicePurchaseIntent && (!confirmedPaymentSummary || confirmedPaymentSummary.orderId !== niceOrderId ||
    confirmedPaymentSummary.totalAmount !== amount)) return null;
  const owner = userId === null ? null : new ObjectId(userId);
  const filter = {
    ...(internalId ? { _id: new ObjectId(internalId) } : {}),
    userId: owner,
    "paymentInfo.provider": "nicepay",
    "paymentInfo.tid": paymentKey,
    "paymentInfo.rawSummary.orderId": niceOrderId,
    "paymentInfo.rawSummary.totalAmount": amount,
  };
  const majority = transaction ? { session: transaction } : { readConcern: { level: "majority" as const } };
  const pending = (order: import("mongodb").Document) =>
    ["approved_pending_pg_cancel", "approved_pending_finalization"].includes(order.cancelRequest?.status) ||
    ["processing", "needs_reconciliation"].includes(order.cancelRequest?.pgCancelClaim?.status);
  const reversed = (order: import("mongodb").Document) => allowReversal &&
    ["결제취소", "환불완료"].includes(order.paymentStatus) &&
    hasFinalizedNiceReversal(order, { orderId: niceOrderId, paymentKey, amount });
  if (flowType === "rental_order" && session.rentalPayload) {
    const { racketId, days, stringing, pointsToUse } = session.rentalPayload;
    if (!ObjectId.isValid(racketId)) return null;
    const order = await db.collection("rental_orders").findOne({
      ...filter, idemKey: `nice:rental:${niceOrderId}`, racketId: new ObjectId(racketId), days,
      "paymentInfo.total": amount, "amount.total": amount, pointsUsed: pointsToUse ?? 0, paidAt: { $exists: true },
    }, majority);
    if (!order || pending(order) || !parsePaymentEventDate(order.paidAt)) return null;
    const deposit = order.paymentInfo?.depositRefund;
    const depositReturned = order.paymentStatus === "부분취소" && deposit?.status === "completed" &&
      deposit.provider === "nicepay" && deposit.tid === paymentKey && deposit.pgStatus === "partialcanceled" &&
      deposit.amount > 0 && deposit.amount === order.amount?.deposit && parsePaymentEventDate(order.depositRefundedAt);
    const paid = ["paid", "out", "returned"].includes(order.status) && !isExternallyCanceledPayment({
      paymentStatus: order.paymentStatus, paymentInfo: order.paymentInfo, paymentNiceSync: order.paymentNiceSync,
    }) && (order.paymentStatus === "결제완료" || depositReturned);
    const reversalOrder = order.status === "canceled" && order.cancelRequest?.status === "approved"
      ? { ...order, status: "취소" } : order;
    if (!paid && !reversed(reversalOrder)) return null;
    if (stringing?.requested && (!order.isStringServiceApplied ||
      typeof order.stringingApplicationId !== "string" || !ObjectId.isValid(order.stringingApplicationId) ||
      !await db.collection("stringing_applications").findOne({
        _id: new ObjectId(order.stringingApplicationId), rentalId: order._id, userId: owner,
      }, majority))) return null;
    return String(order._id);
  }
  if (flowType !== "package_order" || !owner || !session.packagePayload) return null;
  const order = await db.collection("packageOrders").findOne({
    ...filter, "meta.niceOrderId": niceOrderId, "packageInfo.id": session.packagePayload.packageId, totalPrice: amount,
  }, majority);
  if (!order || pending(order) ||
    (!(order.paymentStatus === "결제완료" && order.status === "결제완료" && !isExternallyCanceledPayment({
      paymentStatus: order.paymentStatus, paymentInfo: order.paymentInfo, paymentNiceSync: order.paymentNiceSync,
    })) && !reversed(order))) return null;
  const pass = await db.collection("service_passes").findOne({
    orderId: order._id, userId: owner, orderItemId: `package:${order.packageInfo.id}:${order.packageInfo.sessions}`,
  }, majority);
  return pass ? String(order._id) : null;
}

export async function verifiedNiceServiceIntent(
  db: Db, flow: "rental_order" | "package_order", userId: string | null, internalId: string, pgOrderId: unknown,
) {
  if (typeof pgOrderId !== "string" || !pgOrderId) return undefined;
  const saved = await tossPaymentSessions(db).findOne({
    provider: "nicepay", flowType: flow, userId, niceOrderId: pgOrderId,
  });
  if (!saved?.nicePurchaseIntent || await verifiedNiceServiceOrder(db, saved, internalId, true) !== internalId) return undefined;
  return saved.nicePurchaseIntent;
}

type PurchaseInput = Parameters<typeof prepareNicePurchase>[1];

function purchaseIdentity(input: Pick<PurchaseInput, "flow" | "userId" | "guestProof" | "previousScope" | "previousRevision">) {
  const { flow, userId, guestProof } = input;
  if (userId === null && (flow === "package_order" || !/^[a-f0-9]{64}$/.test(guestProof ?? ""))) return null;
  if ((flow === "rental_order" || flow === "package_order") && userId !== null && !ObjectId.isValid(userId)) return null;
  const scope = digest("nice-purchase-scope-v1", [flow, userId === null ? ["guest", guestProof] : ["member", userId]]);
  if (userId === null && input.previousScope && input.previousScope !== scope) return null;
  const previousRevision = !input.previousScope || input.previousScope === scope ? input.previousRevision : null;
  return { scope, previousRevision };
}

// 가격 변경 안내로 진행 중 거래의 확인 절차를 가리지 않는다. 기존 슬롯을 교체하거나 복구하지 않는다.
export async function canReviewNiceQuote(db: Db, input: Parameters<typeof purchaseIdentity>[0]) {
  const identity = purchaseIdentity(input);
  if (!identity) return false;
  const { scope, previousRevision } = identity;
  const current = await slots(db).findOne({ _id: scope });
  if (!current) return !previousRevision && (input.userId !== null || !input.previousScope);
  return current.state === "ready" && (!previousRevision || previousRevision === current.revision);
}

export async function prepareNicePurchase(
  db: Db, input: { flow: Flow; userId: string | null; guestProof: string | null; payload: Record<string, unknown>;
    amount: number; completionReceipt?: string; previousRevision?: string | null; previousScope?: string | null; startNew?: boolean; hasGuestOrderAccess?: (orderId: string) => boolean },
  transaction?: ClientSession,
  revision = new ObjectId().toHexString(),
): Promise<NicePurchaseIntent | null> {
  const { flow, userId, amount, payload, completionReceipt } = input;
  const identity = purchaseIdentity(input);
  if (!identity) return null;
  const { scope, previousRevision } = identity;
  const contents = fingerprint(flow, userId, amount, payload);
  const collection = slots(db);
  const options = transaction ? { session: transaction } : { writeConcern };
  const next = { revision, fingerprint: contents, amount, state: "ready" as const };
  // 기존 비회원 시도는 scope가 없는 구버전 기록도 기존 슬롯에서만 검증한다.
  if (userId !== null || !(input.previousScope || previousRevision)) {
    const inserted = await collection.updateOne({ _id: scope },
      { $setOnInsert: { _id: scope, ...next } }, { upsert: true, ...options }).catch((error: unknown) => {
        if (!transaction && error && typeof error === "object" && "code" in error && error.code === 11000) return null;
        throw error;
      });
    if (inserted && !inserted.acknowledged) return null;
    if (inserted?.upsertedCount === 1) return { scope, revision };
  }
  let current = await collection.findOne({ _id: scope }, { session: transaction });
  if (!current || (previousRevision && previousRevision !== current.revision)) return null;
  if (current.state === "ready" && current.fingerprint === contents) return { scope, revision: current.revision };
  if (current.state !== "ready") {
    if (previousRevision || !input.startNew || !current.claim) return null;
    const claim = current.claim;
    const storedSession = await tossPaymentSessions(db).findOne({ _id: claim.sessionId }, { session: transaction });
    let orderId = current.completedOrderId ?? storedSession?.mongoOrderId;
    let completed: TossPaymentSession | null = null;
    if (flow === "rental_order" || flow === "package_order") {
      if (!storedSession || storedSession.flowType !== flow || storedSession.userId !== userId ||
        storedSession.niceOrderId !== claim.orderId || !claimOwner(storedSession, claim.tid)) return null;
      orderId = await verifiedNiceServiceOrder(db, storedSession, orderId, true, transaction) ?? undefined;
      completed = storedSession;
    } else if (orderId) {
      completed = await verifiedNicePurchaseForOrder(db, {
        flow, userId, orderId, pgOrderId: claim.orderId,
      }, current.state === "completed", transaction);
    }
    if (!orderId || !completed?._id?.equals(claim.sessionId) || completed.paymentKey !== claim.tid ||
      completed.nicePurchaseIntent?.scope !== scope || completed.nicePurchaseIntent?.revision !== current.revision ||
      completed.amount !== current.amount || sessionTerms(completed)?.fingerprint !== current.fingerprint) return null;

    const hasReceipt = current.state === "completed" && completionReceipt && /^[a-f0-9]{64}$/.test(completionReceipt) &&
      timingSafeEqual(Buffer.from(receipt(current), "hex"), Buffer.from(completionReceipt, "hex"));
    if (userId === null && !hasReceipt && !input.hasGuestOrderAccess?.(orderId)) return null;
    if (current.state === "claimed") {
      const recovered = await storeNicePurchaseCompletion(db, completed, claim.tid, orderId, transaction);
      if (!recovered) return null;
      current = recovered;
    }
  }

  // 장바구니 교체와 완료 후 새 구매 모두 현재 revision을 선점한 요청만 반영한다.
  const replaced = await collection.updateOne({ _id: scope, revision: current.revision, state: current.state },
    { $set: next, $unset: { claim: "", completedOrderId: "" } }, options);
  return replaced.acknowledged && replaced.matchedCount === 1 ? { scope, revision } : null;
}

function sessionTerms(session: TossPaymentSession) {
  const { nicePurchaseIntent, flowType, amount } = session;
  if (!nicePurchaseIntent || (flowType !== "checkout_order" && flowType !== "racket_order" &&
    flowType !== "rental_order" && flowType !== "package_order")) return null;
  const payload = {
    checkout_order: session.checkoutPayload,
    racket_order: session.racketPayload,
    rental_order: session.rentalPayload,
    package_order: session.packagePayload,
  }[flowType];
  if (!payload) return null;
  const { scope, revision } = nicePurchaseIntent;
  return { _id: scope, revision, amount, fingerprint: fingerprint(flowType, session.userId, amount, payload) };
}

export async function claimNicePurchase(db: Db, session: TossPaymentSession, tid: string, transaction?: ClientSession) {
  const terms = sessionTerms(session);
  if (!terms || !session._id || !session.niceOrderId || session.provider !== "nicepay") return false;
  const result = await slots(db).updateOne({ ...terms, state: "ready" },
    { $set: { state: "claimed", claim: { sessionId: session._id, orderId: session.niceOrderId, tid } } }, transaction ? { session: transaction } : { writeConcern });
  return result.acknowledged && result.matchedCount === 1;
}

function claimOwner(session: TossPaymentSession, tid: string) {
  const terms = sessionTerms(session);
  if (!terms || !session._id || !session.niceOrderId || !tid) return null;
  return { ...terms, "claim.sessionId": session._id, "claim.orderId": session.niceOrderId, "claim.tid": tid };
}

export function releaseDeclinedNicePurchase(db: Db, session: TossPaymentSession, tid: string) {
  return releaseNicePurchaseClaim(db, session, tid);
}

export async function releaseNicePurchaseClaim(db: Db, session: TossPaymentSession, tid: string) {
  const owner = claimOwner(session, tid);
  if (!owner) return false;
  const result = await slots(db).updateOne({ ...owner, state: "claimed" },
    { $set: { state: "ready" }, $unset: { claim: "" } }, { writeConcern });
  return result.acknowledged && result.matchedCount === 1;
}

// The administrator must validate current evidence and audit the mutation in this transaction.
export async function recoverNicePurchaseClaim(
  db: Db, session: TossPaymentSession, tid: string, completedOrderId: string | null, transaction: ClientSession,
) {
  const owner = claimOwner(session, tid);
  if (!owner) return false;
  const update: UpdateFilter<Slot> = completedOrderId
    ? { $set: { state: "completed", completedOrderId } }
    : { $set: { state: "ready" }, $unset: { claim: "" } };
  const result = await slots(db).updateOne({ ...owner, state: "claimed" }, update, { session: transaction });
  return result.acknowledged && result.matchedCount === 1;
}

async function storeNicePurchaseCompletion(db: Db, session: TossPaymentSession, tid: string, orderId: string, transaction?: ClientSession) {
  const owner = claimOwner(session, tid);
  if (!owner) return null;
  const collection = slots(db);
  try {
    await collection.updateOne({ ...owner, state: "claimed" },
      { $set: { state: "completed", completedOrderId: orderId } }, transaction ? { session: transaction } : { writeConcern });
  } catch (error) {
    if (transaction) throw error;
  }
  const filter = { ...owner, state: "completed" as const, completedOrderId: orderId };
  if (transaction) return collection.findOne(filter, { session: transaction });
  return collection.findOne(filter, { readConcern: { level: "majority" } }).catch(() => null);
}

// 완료 확인에 실패해도 주문 응답은 유지하고 새 구매용 영수증은 발급하지 않는다.
export async function completeNicePurchase(
  db: Db, session: TossPaymentSession, tid: string, orderId: string, response: NextResponse,
) {
  if (!sessionTerms(session)) return response;
  const confirmed = await storeNicePurchaseCompletion(db, session, tid, orderId);
  if (confirmed) response.cookies.set(nicePurchaseReceiptCookie(session.flowType as Flow), receipt(confirmed),
    { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/payments/nice" });
  return response;
}
