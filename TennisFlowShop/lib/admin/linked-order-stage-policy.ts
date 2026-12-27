import { createHash } from "node:crypto";
import type { ClientSession, Db, Document } from "mongodb";
import { isApplicationEligibleForLinkedStage } from "@/lib/admin/linked-flow-stage";
import { canEnterShippingPhase, hasAnyRegisteredFulfillmentField } from "@/lib/order-shipping";
import { resolveOrderPaymentLifecycle } from "@/lib/payments/payment-lifecycle-view";
import { tossPaymentSessions } from "@/lib/payments/toss/session";
import { isStringingCanceledStatus, normalizeStatusText } from "@/lib/status/flow-status";

export function isLinkedOrderStageCandidate(app: Document): boolean {
  return normalizeStatusText(app.status) !== "draft" && !isStringingCanceledStatus(app.status) &&
    isApplicationEligibleForLinkedStage({ status: app.status, cancelRequestStatus: normalizeStatusText(app.cancelRequest?.status) });
}

export function getUniqueLinkedOrderStageApplication<T extends Document>(order: Document, candidates: T[]): T | null {
  const active = candidates.filter(isLinkedOrderStageCandidate);
  const [app] = active;
  if (active.length !== 1 || typeof app?.status !== "string" || !app.status.trim()) return null;
  if (order.stringingApplicationId && String(order.stringingApplicationId) !== String(app._id)) return null;
  return app;
}

export async function readLinkedOrderStagePayment(
  db: Db, order: Document, now: Date, transaction?: ClientSession,
  { checkReverseSession = false } = {},
) {
  const info = order.paymentInfo;
  const provider = normalizeStatusText(info?.provider);
  const pgOrderId = String(info?.rawSummary?.orderId ?? "").trim();
  const sessionKey = provider === "nicepay" ? "niceOrderId" : provider === "tosspayments" ? "tossOrderId" : null;
  const paymentSessionById = sessionKey && pgOrderId
    ? await tossPaymentSessions(db).findOne({ [sessionKey]: pgOrderId }, { session: transaction })
    : null;
  const paymentKey = info?.tid ?? info?.paymentKey;
  const paymentSession = paymentSessionById ?? (checkReverseSession
    ? await tossPaymentSessions(db).findOne({ $or: [
      { mongoOrderId: String(order._id) },
      ...(typeof paymentKey === "string" && paymentKey.trim() ? [{ paymentKey }] : []),
    ] }, { session: transaction })
    : null);
  const view = resolveOrderPaymentLifecycle(order, now, paymentSession ?? undefined);
  const amount = order.totalPrice ?? order.total;
  const amountVerified = typeof amount === "number" && amount > 0 && view.amount === amount;
  const paymentNeedsReview = (checkReverseSession && Boolean(
    (paymentSession && (!sessionKey || paymentSession[sessionKey] !== pgOrderId)) ||
    (info?.niceOrderId && info.niceOrderId !== pgOrderId) ||
    (provider === "nicepay" && typeof order.idemKey === "string" &&
      order.idemKey.startsWith("nice:") &&
      ![`nice:${pgOrderId}`, `nice:racket:${pgOrderId}`].includes(order.idemKey))
  )) || view.needsPaymentCheck || Boolean(view.refundStatus) ||
    [info?.status, info?.niceSync?.pgStatus, order.paymentNiceSync?.pgStatus].some((status) =>
      ["processing", "approving", "approval_unknown", "approved_unapplied", "cancel_pending",
        "cancel_failed", "cancel_unknown", "partialcanceled", "partialcancelled"].includes(normalizeStatusText(status))) ||
    info?.niceSync?.manualActionRequired === true || order.paymentNiceSync?.manualActionRequired === true;
  const verified = !paymentNeedsReview && view.paymentState === "paid" && amountVerified &&
    view.evidence.internalApplication === "verified" &&
    (view.evidence.approval === "verified" || view.evidence.approval === "not_applicable" && view.reason === "settled");
  const canConfirmBankTransfer = !paymentNeedsReview && view.paymentState === "transfer" &&
    amountVerified && !info?.tid && !info?.paymentKey &&
    ["", "bank_transfer", "manual_bank_transfer", "manual", "bank", "무통장입금"].includes(provider);

  return { view, paymentSession, verified, canConfirmBankTransfer, paymentNeedsReview };
}

export type LinkedOrderStagePayment = Awaited<ReturnType<typeof readLinkedOrderStagePayment>>;

export function getLinkedOrderStageShipping(order: Document, application: Document) {
  // 매장 발송 PATCH는 신청서에 저장하고 연결 주문에도 반영한다.
  // 기존 주문에만 저장된 등록 정보는 지원하되 고객 발송 selfShip은 확인 대상에 포함하지 않는다.
  const shipping = hasAnyRegisteredFulfillmentField(application.shippingInfo)
    ? application.shippingInfo : order.shippingInfo;
  return canEnterShippingPhase(shipping);
}

export function getLinkedOrderStageRevision(order: Document, app: Document, payment: LinkedOrderStagePayment) {
  const revisionFields = [
    order._id, order.status, order.updatedAt, order.paymentStatus, order.paymentInfo, order.paymentNiceSync,
    order.totalPrice, order.total, order.paidAt, order.shippingInfo, order.cancelRequest, order.stringingApplicationId,
    app._id, app.orderId, app.status, app.updatedAt, app.shippingInfo, app.cancelRequest,
    payment.paymentSession?.status, payment.paymentSession?.updatedAt,
    payment.verified, payment.canConfirmBankTransfer, payment.paymentNeedsReview,
  ];
  return createHash("sha256").update(JSON.stringify(revisionFields)).digest("hex");
}
