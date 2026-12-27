import type { TossPaymentSession } from "@/lib/payments/toss/session";
import type { Document } from "mongodb";

import { resolvePaymentLifecycle } from "@/lib/payments/payment-lifecycle-view";
import { hasRentalStringingService, isRentalStringingComplete } from "@/lib/rental-stringing-flow";
import { isRentalReturnedStatus } from "@/lib/status/flow-status";

export function resolveAdminRentalWork(
  doc: Document,
  now: Date,
  stringingStatus: string | null,
  { linkConflict = false, linkedApplication = false, session, lookupFailed }: {
    linkConflict?: boolean; linkedApplication?: boolean; session?: TossPaymentSession; lookupFailed?: boolean;
  } = {},
) {
  const lifecycle = resolvePaymentLifecycle({ kind: "rental", record: doc, session, lookupFailed }, now);
  const state = lifecycle.paymentState;
  const status = String(doc.status ?? "").trim().toLowerCase();
  const canceled = ["canceled", "cancelled", "취소", "환불완료"].includes(status) ||
    state === "canceled" || state === "refunded";
  const cancel = ["requested", "요청"].includes(lifecycle.cancelRequestStatus ?? "");
  const paid = state === "paid";
  const depositReview = lifecycle.rentalDepositRefundStatus === "checking";
  const paymentReview = !depositReview && (lifecycle.needsPaymentCheck || state === "partial_cancel");
  const payment = !cancel && (paymentReview ||
    (!canceled && ["waiting", "transfer", "failed", "interrupted"].includes(state)));
  const stringingRequired = hasRentalStringingService(doc) || linkedApplication || stringingStatus !== null;
  const stringingBlocked = linkConflict || (stringingRequired && !isRentalStringingComplete(stringingStatus));
  const awaitingHandover = status === "paid" && paid && !cancel && !canceled && !doc.outAt;
  const handover = awaitingHandover && !stringingBlocked;
  const depositAmount = lifecycle.rentalDeposit ?? Math.floor(Number(doc.amount?.deposit));
  const hasDeposit = Number.isFinite(depositAmount) && depositAmount > 0;
  const deposit = depositReview || (!cancel && !canceled && paid && hasDeposit &&
    isRentalReturnedStatus(status) && lifecycle.rentalDepositRefundStatus === null);

  return {
    lifecycle, canceled, cancel, paid, paymentReview, payment, stringingRequired, stringingBlocked,
    awaitingHandover, handover, hasDeposit, depositReview, deposit,
  };
}
