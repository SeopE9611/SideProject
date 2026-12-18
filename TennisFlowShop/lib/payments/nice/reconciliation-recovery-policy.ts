import { createHash } from "node:crypto";
import { orderPaymentKey } from "@/app/features/orders/api/order-recovery";
import type { PgEvidence } from "@/lib/payments/nice/reconciliation-compare";
import type { NiceReconciliationTarget, NiceReconciliationWorkEvidence } from "@/lib/payments/nice/reconciliation";

export type NiceRecoveryAction = "link_completion" | "release_full_cancel_claim";

export function niceRecoveryEnabled() {
  return process.env.NICE_RECONCILIATION_RECOVERY_ENABLED === "true" && process.env.PORTFOLIO_DEMO_MODE !== "true";
}

export function niceRecoveryOffer(target: NiceReconciliationTarget, pg: PgEvidence, work: NiceReconciliationWorkEvidence) {
  const { session, flow, tid, amount, orderId } = target;
  if (flow === "private_payment" || flow === "rental_order" || target.claim !== "matched" ||
    !session.nicePurchaseIntent || !tid || session.paymentKey !== tid || !(session.updatedAt instanceof Date) ||
    session.confirmedPaymentSummary?.orderId !== orderId || session.confirmedPaymentSummary.totalAmount !== amount ||
    work.checksLimited) return null;

  let action: NiceRecoveryAction;
  if (pg.state === "approved" && pg.approvedAt && pg.balance === amount && pg.canceledTotal === 0 &&
    flow === "checkout_order" && session.status === "approved" && !session.failureCode && !session.failureStage &&
    session.niceApprovalEvidence?.resultCode === "0000" &&
    target.work?.paymentInfo?.status === "paid" && !target.work.cancelRequest?.status &&
    !target.work.cancelRequest?.pgCancelClaim?.status && session.mongoOrderId === String(target.work._id) &&
    target.work.idemKey === orderPaymentKey({ provider: "nicepay", flow, orderId }) &&
    work.record === "present" && work.state === "paid" && work.stock === "recorded" &&
    (!session.checkoutPayload?.shippingInfo?.withStringService || work.linkedWork === "recorded") &&
    (Number(session.checkoutPayload?.pointsToUse ?? 0) === 0 || work.points === "recorded") &&
    [work.completionHistory, work.points, work.linkedWork].every((check) => check === "recorded" || check === "not_applicable")) {
    action = "link_completion";
  } else if (pg.state === "full" && pg.balance === 0 && pg.canceledTotal === amount && (pg.cancelCount ?? 0) > 0 &&
    !target.work && work.record === "missing" && session.mongoOrderId === undefined &&
    session.status === "approve_succeeded_auto_cancel_succeeded" &&
    session.failureCode === "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE" &&
    session.failureStage === "create_order_after_approve" && session.niceApprovalEvidence?.resultCode === "0000" &&
    session.niceAutoCancel?.status === "succeeded" && session.niceAutoCancel.resultCode === "0000" &&
    session.niceAutoCancel.attemptedAt instanceof Date) {
    action = "release_full_cancel_claim";
  } else return null;

  const version = createHash("sha256").update(JSON.stringify([action, target.version, pg, work])).digest("hex");
  return { action, version };
}
