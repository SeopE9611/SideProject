import type { Document } from "mongodb";
import { parsePaymentEventDate } from "@/lib/date/payment-event-date";
import { hasNiceSessionApprovalEvidence } from "@/lib/payments/nice/session-evidence";
import type { StringingNiceCheckoutView } from "@/lib/payments/nice/stringing-checkout-view";
import {
  isStandaloneNiceStringing, isStringingWorkStatus, needsStringingNicePaymentCheck,
} from "@/lib/payments/nice/stringing-payment-policy";
import type { TossPaymentFlowType, TossPaymentSession } from "@/lib/payments/toss/session";
import {
  isOrderCanceledStatus, isOrderConfirmedStatus, isOrderDeliveredStatus, isOrderRefundedStatus,
  isRentalReturnedStatus, isStringingCanceledStatus, isStringingCompletedStatus, normalizeStatusText,
} from "@/lib/status/flow-status";

const flows = {
  product_order: "checkout_order",
  product_stringing_order: "checkout_order",
  racket_stringing_order: "checkout_order",
  stringing: "stringing_application",
  rental: "rental_order",
  package: "package_order",
  private_payment: "private_payment",
} as const satisfies Record<string, TossPaymentFlowType>;

type TransactionKind = keyof typeof flows;
type LinkedKind = "product_stringing_order" | "racket_stringing_order" | "rental";
type Source = {
  kind: TransactionKind;
  record?: Document;
  session?: TossPaymentSession;
  lookupFailed?: boolean;
  packagePass?: Document;
  stringingCheckout?: StringingNiceCheckoutView | null;
};

export type PaymentLifecycleInput = Source & { parent?: Source & { kind: LinkedKind } };
type Reversal = "partial_cancel" | "canceled" | "refunded" | null;
type PaymentState =
  | "waiting" | "paid" | "interrupted" | "failed" | "checking" | "expired" | "abandoned"
  | "transfer" | "canceled" | "refunded" | "partial_cancel" | "package_applied" | "not_applicable";
type Reason =
  | "settled" | "verified_attempt" | "pending" | "bank_transfer" | "reversal" | "package_applied"
  | "linked" | "missing_parent" | "lookup_failed" | "session_mismatch" | "processing"
  | "approval_unverified" | "application_unverified" | "insufficient_evidence";
type Evidence = "verified" | "unconfirmed" | "not_applicable";

export type PaymentLifecycleView = {
  kind: TransactionKind;
  method: string | null;
  paymentState: PaymentState;
  businessStatus: string | null;
  refundStatus: Reversal;
  cancelRequestStatus: string | null;
  reason: Reason;
  needsPaymentCheck: boolean;
  deadline: { state: "open" | "elapsed" | "unknown"; expiresAt: string | null };
  amount: number | null;
  rentalDeposit: number | null;
  adminCategory: "work" | "temporary" | "review" | "transfer" | "ended" | null;
  evidence: { approval: Evidence; internalApplication: Evidence };
  failureStage: TossPaymentSession["failureStage"] | null;
  independent: boolean;
};

const uncertain = new Set<TossPaymentSession["status"]>([
  "processing", "approving", "approval_unknown", "approved_unapplied", "cancel_pending", "cancel_failed",
  "cancel_unknown", "confirm_succeeded_order_failed", "approve_succeeded_order_failed",
  "approve_succeeded_auto_cancel_failed",
]);
const paid = (value: unknown) => ["paid", "결제완료", "입금완료"].includes(normalizeStatusText(value));
const waiting = (value: unknown) => ["pending", "결제대기", "입금대기", "미결제"].includes(normalizeStatusText(value));
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;
const money = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const id = (value: unknown) => text(value) ?? (value && typeof value === "object" &&
  "toHexString" in value && typeof value.toHexString === "function" ? text(value.toHexString()) : null);

function sameOwner(record: Document, userId: unknown) {
  if (userId === null) return record.userId === null || (record.userId === undefined && Boolean(record.guestInfo));
  return id(userId) !== null && id(userId) === id(record.userId);
}

function reversal(record: Document, businessStatus: unknown): Reversal {
  const statuses = [
    record.paymentStatus, record.paymentInfo?.status, record.paymentInfo?.niceSync?.pgStatus, businessStatus,
  ];
  if (statuses.some((status) => ["부분취소", "partialcanceled", "partialcancelled"].includes(normalizeStatusText(status)))) {
    return "partial_cancel";
  }
  if (statuses.some((status) => normalizeStatusText(status) !== "결제취소" && isOrderRefundedStatus(status))) return "refunded";
  if (statuses.some((status) => normalizeStatusText(status) === "결제취소" || isOrderCanceledStatus(status))) return "canceled";
  return null;
}

function matchesSession(
  kind: TransactionKind, record: Document | undefined, session: TossPaymentSession, amount: number | null,
) {
  if (session.flowType !== flows[kind] && !(kind === "racket_stringing_order" && session.flowType === "racket_order")) return false;
  if (amount !== null && amount !== session.amount) return false;
  if (!record) return true;
  const info = record.paymentInfo;
  const localId = id(record._id);
  const linkedId = kind === "stringing" ? session.applicationId : session.mongoOrderId ?? session.privatePaymentId;
  const provider = normalizeStatusText(info?.provider);
  const orderId = session.provider === "nicepay" ? session.niceOrderId : session.tossOrderId;
  return Boolean(localId && sameOwner(record, session.userId) &&
    (!linkedId || linkedId === localId) && (session.status !== "approved" || linkedId === localId) &&
    (!provider || provider === (session.provider === "toss" ? "tosspayments" : session.provider)) &&
    (!info?.tid || info.tid === session.paymentKey) &&
    (!info?.paymentKey || info.paymentKey === session.paymentKey) &&
    (!info?.rawSummary?.orderId || info.rawSummary.orderId === orderId) &&
    (!session.confirmedPaymentSummary || (
      session.confirmedPaymentSummary.orderId === orderId && session.confirmedPaymentSummary.totalAmount === session.amount
    )));
}

function packageApplied(record: Document, pass?: Document) {
  return Boolean(pass && id(record._id) && id(record._id) === id(pass.orderId) &&
    id(record.userId) && id(record.userId) === id(pass.userId) &&
    text(record.packageInfo?.id) && money(record.packageInfo?.sessions) &&
    pass.orderItemId === `package:${record.packageInfo.id}:${record.packageInfo.sessions}`);
}

function resolveSource(input: Source, now: Date): PaymentLifecycleView {
  const { kind, record, session, stringingCheckout } = input;
  const doc = record ?? {};
  const info = doc.paymentInfo;
  const businessStatus = text(doc.status);
  const cancelRequestStatus = text(doc.cancelRequest?.status);
  const refundStatus = reversal(doc, businessStatus);
  const method = text(info?.method ?? doc.paymentMethod ?? doc.payment?.method) ??
    (session?.provider || text(info?.provider));
  const bank = ["bank_transfer", "무통장입금", "무통장 입금"].includes(normalizeStatusText(method));
  const domainAmount = kind === "private_payment" ? doc.amount : kind === "rental" ? doc.amount?.total : doc.totalPrice;
  const amounts = [domainAmount, info?.total, info?.rawSummary?.totalAmount, session?.amount]
    .filter((value) => value !== undefined && value !== null);
  const amount = amounts.length && amounts.every((value) => money(value) !== null && value === amounts[0])
    ? money(amounts[0]) : null;
  const amountConflict = amounts.length > 0 && amount === null;
  const statedDeposit = money(doc.amount?.deposit ?? info?.deposit);
  const rentalDeposit = kind === "rental" && amount !== null && statedDeposit !== null && statedDeposit <= amount
    ? statedDeposit : null;
  const expiry = parsePaymentEventDate(session?.expiresAt);
  const clock = parsePaymentEventDate(now);
  const deadline: PaymentLifecycleView["deadline"] = {
    state: expiry && clock ? expiry > clock ? "open" : "elapsed" : "unknown",
    expiresAt: expiry?.toISOString() ?? null,
  };
  const sessionApproved = session && (hasNiceSessionApprovalEvidence(session) || session.status === "approved" ||
    Boolean(session.confirmedPaymentSummary));
  const standalone = kind === "stringing" && isStandaloneNiceStringing(doc);
  const domainPaid = paid(doc.paymentStatus ?? info?.status);
  const paymentTime = parsePaymentEventDate(info?.approvedAt ?? doc.paidAt ?? doc.payment?.paidAt);
  const provider = normalizeStatusText(info?.provider);
  const recordedApproval = amount !== null && amount > 0 && Boolean(paymentTime &&
    text(info?.rawSummary?.orderId) && (
      (provider === "nicepay" && text(info?.tid)) || (provider === "tosspayments" && text(info?.paymentKey))
    ));
  const approval = standalone ? !needsStringingNicePaymentCheck(doc) : recordedApproval;
  const closed = isOrderConfirmedStatus(businessStatus) || isOrderDeliveredStatus(businessStatus) ||
    (kind === "rental" && isRentalReturnedStatus(businessStatus)) ||
    (kind === "stringing" && (isStringingCompletedStatus(businessStatus) || isStringingCanceledStatus(businessStatus)));
  const operational = kind === "stringing" ? isStringingWorkStatus(businessStatus ?? "")
    : ["대기중", "주문접수", "배송중", "paid", "rented"].includes(normalizeStatusText(businessStatus));
  const application = domainPaid && (kind !== "package" ||
    ((bank || session?.status === "approved") && packageApplied(doc, input.packagePass)));
  const result = (paymentState: PaymentState, reason: Reason): PaymentLifecycleView => ({
    kind, method, paymentState, businessStatus, refundStatus, cancelRequestStatus, reason,
    needsPaymentCheck: paymentState === "checking", deadline, amount, rentalDeposit, independent: true,
    adminCategory: paymentState === "checking" ? "review" : paymentState === "transfer" ? "transfer"
      : refundStatus === "canceled" || refundStatus === "refunded" || closed ? "ended"
      : paymentState === "paid" && operational ? "work" : null,
    evidence: {
      approval: bank || paymentState === "not_applicable" ? "not_applicable"
        : approval && reason !== "session_mismatch" ? "verified" : "unconfirmed",
      internalApplication: paymentState === "not_applicable" ? "not_applicable"
        : application && reason !== "session_mismatch" && reason !== "processing" ? "verified" : "unconfirmed",
    },
    failureStage: session?.failureStage ?? null,
  });

  if (input.lookupFailed || stringingCheckout?.reason === "session_unavailable") return result("checking", "lookup_failed");
  if (amountConflict || (bank && Boolean(session?.provider || provider === "nicepay" || provider === "tosspayments")) || (session && !matchesSession(kind, record, session, amount)) ||
      stringingCheckout?.reason === "session_mismatch") return result("checking", "session_mismatch");
  if (session && (uncertain.has(session.status) || session.niceAutoCancel?.status === "failed")) {
    return result("checking", "processing");
  }
  if (refundStatus) return result(refundStatus, "reversal");
  if (session?.status === "approve_succeeded_auto_cancel_succeeded" && session.niceAutoCancel?.status === "succeeded") {
    return { ...result("canceled", "reversal"), refundStatus: "canceled", adminCategory: "ended" };
  }
  if (kind === "stringing" && (doc.packageApplied === true || doc.packageInfo?.applied === true)) {
    return { ...result("package_applied", "package_applied"), amount: null, method: null,
      independent: false, evidence: { approval: "not_applicable", internalApplication: "verified" } };
  }
  if (kind === "stringing" && businessStatus === "draft" && !session && !approval && !domainPaid) {
    return { ...result("not_applicable", "insufficient_evidence"), independent: false };
  }
  if (["processing", "needs_reconciliation"].includes(normalizeStatusText(doc.cancelRequest?.pgCancelClaim?.status)) ||
      ["approved_pending_pg_cancel", "approved_pending_finalization"].includes(normalizeStatusText(cancelRequestStatus))) {
    return result("checking", "processing");
  }
  if (session?.failureStage?.endsWith("after_approve") || session?.failureStage === "save_package_approval" ||
      session?.failureStage === "finalize_package_session") return result("checking", "application_unverified");
  if (domainPaid) {
    if (!bank && (!approval || (session && session.status !== "approved"))) return result("checking", "approval_unverified");
    return application ? result("paid", "settled") : result("checking", "application_unverified");
  }
  if (sessionApproved || approval) return result("checking", "application_unverified");
  if (standalone && (stringingCheckout?.state === "available" || stringingCheckout?.state === "visit_required")) {
    const attempt = doc.nicePaymentAttempt;
    if (attempt?.status === "expired") return result("expired", "verified_attempt");
    if (attempt?.status === "declined") return result("failed", "verified_attempt");
    if (deadline.state !== "elapsed") return result("waiting", "verified_attempt");
  }
  if (session?.status === "failed" && session.failureCode === "SESSION_EXPIRED" &&
      session.failureStage === "session_expired_before_confirm" && !session.paymentKey && !session.processingStartedAt &&
      deadline.state === "elapsed") return result("expired", "verified_attempt");
  if (bank && waiting(doc.paymentStatus ?? info?.status)) return result("transfer", "bank_transfer");
  if ((session?.status === "ready" && deadline.state === "open" && !session.paymentKey && !session.processingStartedAt) ||
      (!session && waiting(doc.paymentStatus ?? info?.status) && !standalone)) return result("waiting", "pending");
  return result("checking", "insufficient_evidence");
}

export function resolvePaymentLifecycle(input: PaymentLifecycleInput, now: Date): PaymentLifecycleView {
  const { record, parent } = input;
  if (input.kind !== "stringing" || !record) return resolveSource(input, now);

  const source = text(record.paymentSource);
  const orderId = id(record.orderId);
  const rentalId = id(record.rentalId);
  if (!orderId && !rentalId && !/^(order|rental):/.test(source ?? "")) return resolveSource(input, now);

  const parentMatches = parent?.record && id(parent.record._id) && !(orderId && rentalId) &&
    (parent.kind === "rental" ? !orderId && rentalId : !rentalId && orderId) === id(parent.record._id) &&
    sameOwner(parent.record, record.userId);
  if (parentMatches && parent) {
    const inherited = resolveSource(parent, now);
    return { ...inherited, kind: input.kind, businessStatus: text(record.status), reason: "linked", independent: false, adminCategory: null };
  }

  return { ...resolveSource({ kind: input.kind, lookupFailed: true }, now),
    businessStatus: text(record.status), reason: "missing_parent", independent: false };
}
