import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";
import { hasOrderOwner, orderPaymentKey } from "@/app/features/orders/api/order-recovery";
import { isCancelFinalizedOrderStatus } from "@/lib/orders/cancel-finalization";
import { verifiedNiceCancelEvents } from "@/lib/payments/nice/cancel-events";
import { NICE_PAYMENT_CLAIM_LEASE_MS } from "@/lib/payments/nice/server";
import { hasNiceSessionApprovalEvidence } from "@/lib/payments/nice/session-evidence";
import type { TossPaymentSession } from "@/lib/payments/toss/session";

const flows = ["private_payment", "checkout_order", "racket_order", "rental_order", "package_order"] as const;
export type NiceReconciliationFlow = typeof flows[number];
type Flow = NiceReconciliationFlow;
const reasons = [
  "approval_unknown", "approved_work_missing", "session_completion_pending", "claim_stale",
  "claim_owner_mismatch", "private_claim_conflict", "cancel_unknown", "cancel_evidence_missing",
  "claim_remaining_after_cancel", "cancel_work_mismatch", "deposit_mismatch",
  "package_pass_missing", "rental_application_mismatch", "rental_stringing_selection_unconfirmed",
  "identity_unconfirmed", "lookup_limited",
] as const;
type Reason = typeof reasons[number];

type Evidence = {
  approval: "stored" | "unconfirmed";
  cancellation: "verified_full" | "recorded_partial" | "unconfirmed";
  work: "matched" | "missing" | "unconfirmed";
  claim: "matched" | "mismatch" | "none" | "unconfirmed";
};
type Candidate = Evidence & {
  id: string;
  flow: Flow | null;
  sessionId: string | null;
  workId: string | null;
  pgOrderId: string | null;
  tid: string | null;
  amount: number | null;
  sessionStatus: string | null;
  reasons: Reason[];
  adminReviewRequired: true;
  pgLookupRequired: boolean;
  createdAt: string | null;
  updatedAt: string | null;
};
type Draft = { session?: ClientSession; reasons: Set<Reason>; evidence: Evidence; links: Pick<Candidate, "sessionId" | "workId" | "pgOrderId" | "tid" | "amount" | "sessionStatus"> };

const projections = {
  session: {
    provider: 1, flowType: 1, status: 1, userId: 1, amount: 1, niceOrderId: 1,
    paymentKey: 1, mongoOrderId: 1, privatePaymentId: 1, nicePurchaseIntent: 1, "nicePrepared.orderId": 1,
    failureCode: 1, failureStage: 1, processingStartedAt: 1, createdAt: 1, updatedAt: 1,
    "niceApprovalEvidence.resultCode": 1, "niceApprovedRaw.resultCode": 1, "niceApprovedRaw.ResultCode": 1,
    "confirmedPaymentSummary.orderId": 1, "confirmedPaymentSummary.totalAmount": 1,
    "niceAutoCancel.status": 1, "niceAutoCancel.resultCode": 1, "niceAutoCancel.attemptedAt": 1, "rentalPayload.stringing.requested": 1,
    "rentalPayload.stringing.stringId": 1, "rentalPayload.stringing.selectedGauge": 1, "packagePayload.packageId": 1,
  },
  intent: { revision: 1, state: 1, amount: 1, claim: 1 },
  work: {
    userId: 1, idemKey: 1, amount: 1, totalPrice: 1, status: 1,
    paymentStatus: 1, createdAt: 1, updatedAt: 1, paidAt: 1, canceledAt: 1, depositRefundedAt: 1,
    "paymentInfo.provider": 1, "paymentInfo.status": 1, "paymentInfo.tid": 1, "paymentInfo.total": 1,
    "paymentInfo.niceOrderId": 1, "paymentInfo.rawSummary.orderId": 1, "paymentInfo.rawSummary.totalAmount": 1,
    "paymentInfo.niceSync.pgStatus": 1, "paymentInfo.niceSync.originalTid": 1,
    "paymentInfo.niceSync.originalOrderId": 1, "paymentInfo.niceSync.cancelHistory": 1,
    "paymentInfo.depositRefund.status": 1, "paymentInfo.depositRefund.tid": 1, "paymentInfo.depositRefund.provider": 1,
    "paymentInfo.depositRefund.amount": 1, "paymentInfo.depositRefund.updatedAt": 1,
    "paymentInfo.depositRefund.pgStatus": 1, "paymentInfo.depositRefund.pgBalanceAmount": 1,
    "paymentNiceSync.pgStatus": 1, "cancelRequest.status": 1, "cancelRequest.pgCancelClaim.status": 1,
    "cancelRequest.pgCancelClaim.claimExpiresAt": 1, "cancelRequest.pgCancelClaim.updatedAt": 1,
    "cancellationInfo.status": 1, "cancellationInfo.requestedAt": 1,
    "cancellationInfo.rawSummary.resultCode": 1, "cancellationInfo.rawSummary.ResultCode": 1,
    approvalClaim: 1, "packageInfo.id": 1, "packageInfo.sessions": 1,
    "meta.niceOrderId": 1, stringingApplicationId: 1, isStringServiceApplied: 1, "stringing.requested": 1,
  },
} as const;

const sources = [
  { name: "toss_payment_sessions", kind: "session" },
  { name: "nice_purchase_intents", kind: "intent" },
  { name: "privatePayments", kind: "work" },
  { name: "orders", kind: "work" },
  { name: "rental_orders", kind: "work" },
  { name: "packageOrders", kind: "work" },
] as const;
const scanLimit = 30;
const lookupMaxTimeMS = 200;

function oid(value: unknown): ObjectId | null {
  if (value instanceof ObjectId) return value;
  return typeof value === "string" && /^[a-f0-9]{24}$/i.test(value) ? new ObjectId(value) : null;
}
const equalId = (a: unknown, b: unknown) => Boolean(oid(a)?.equals(oid(b)));
const date = (value: unknown): Date | null =>
  value instanceof Date && Number.isFinite(value.getTime()) ? value : null;
const amount = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
const identifier = (value: unknown): string | null =>
  typeof value === "string" && /^[a-z0-9_.:-]{1,128}$/i.test(value) ? value : null;
function isFlow(value: unknown): value is Flow {
  return flows.some((flow) => flow === value);
}
const state = (value: unknown) => typeof value === "string"
  ? value.toLowerCase().replace("cancelled", "canceled") : "";
const isStale = (start: unknown, now: Date, expiry?: unknown) => {
  const end = date(expiry);
  const started = date(start);
  return end ? end <= now : Boolean(started && now.getTime() - started.getTime() >= NICE_PAYMENT_CLAIM_LEASE_MS);
};

function draft(session?: ClientSession): Draft {
  return {
    session, reasons: new Set(), evidence: { approval: "unconfirmed", cancellation: "unconfirmed", work: "unconfirmed", claim: "none" },
    links: { sessionId: null, workId: null, pgOrderId: null, tid: null, amount: null, sessionStatus: null },
  };
}

const lookupSkipped = Symbol("lookupSkipped");
async function readLinked(
  db: Db, collection: string, filter: Document, projection: Document, out: Draft, unique = true,
): Promise<Document | null | typeof lookupSkipped> {
  try {
    const rows = await db.collection(collection).find(filter, { projection, maxTimeMS: lookupMaxTimeMS, ...(out.session ? { session: out.session } : {}) })
      .limit(unique ? 2 : 1).toArray();
    if (rows.length <= 1) return rows[0] ?? null;
    out.reasons.add("identity_unconfirmed");
  } catch (error) {
    if (!(typeof error === "object" && error && "code" in error && error.code === 50)) throw error;
    out.reasons.add("lookup_limited");
  }
  return lookupSkipped;
}

function identity(work: Document) {
  const info = work.paymentInfo;
  return {
    orderId: identifier(info?.rawSummary?.orderId ?? info?.niceOrderId),
    tid: identifier(info?.tid),
    amount: amount(info?.rawSummary?.totalAmount ?? info?.total),
  };
}
function ownerMatches(session: Document, work: Document, flow: Flow) {
  if (flow === "private_payment") return equalId(session.privatePaymentId, work._id);
  if (flow === "checkout_order" || flow === "racket_order") return hasOrderOwner(work, session.userId);
  return session.userId === null ? flow === "rental_order" && work.userId === null : equalId(session.userId, work.userId);
}
function sessionMatchesWork(session: Document, work: Document, flow: Flow) {
  const transaction = identity(work);
  return session.provider === "nicepay" && session.flowType === flow && work.paymentInfo?.provider === "nicepay" &&
    transaction.orderId !== null && transaction.orderId === session.niceOrderId &&
    transaction.tid !== null && transaction.tid === session.paymentKey &&
    transaction.amount !== null && transaction.amount === session.amount &&
    (!session.mongoOrderId || equalId(session.mongoOrderId, work._id)) &&
    (!session.confirmedPaymentSummary || (session.confirmedPaymentSummary.orderId === transaction.orderId &&
      session.confirmedPaymentSummary.totalAmount === transaction.amount)) &&
    ownerMatches(session, work, flow) &&
    (flow !== "package_order" || (work.meta?.niceOrderId === session.niceOrderId &&
      (!session.packagePayload?.packageId || work.packageInfo?.id === session.packagePayload.packageId)));
}

async function readWork(db: Db, session: Document, flow: Flow, out: Draft, projection: Document = projections.work) {
  const linked = oid(flow === "private_payment" ? session.privatePaymentId : session.mongoOrderId);
  if (flow === "private_payment") {
    return linked ? readLinked(db, "privatePayments", { _id: linked }, projection, out) : lookupSkipped;
  }
  const orderId = identifier(session.niceOrderId);
  if (!orderId) return lookupSkipped;
  if (flow === "checkout_order" || flow === "racket_order") {
    const idemKey = orderPaymentKey({ provider: "nicepay", flow, orderId });
    return readLinked(db, "orders", linked ? { _id: linked } : { idemKey }, projection, out);
  }
  if (flow === "rental_order") {
    return readLinked(db, "rental_orders", linked ? { _id: linked } : { idemKey: `nice:rental:${orderId}` }, projection, out);
  }
  return readLinked(db, "packageOrders", linked ? { _id: linked } : { "meta.niceOrderId": orderId }, projection, out);
}

function inspectCancellation(work: Document, flow: Flow, out: Draft, now: Date) {
  const info = work.paymentInfo;
  const sync = info?.niceSync;
  const pgStatus = state(sync?.pgStatus ?? work.paymentNiceSync?.pgStatus ?? info?.status);
  const claim = work.cancelRequest?.pgCancelClaim;
  const deposit = info?.depositRefund;
  const privateCancel = work.cancellationInfo;
  if ([claim?.status, deposit?.status].includes("needs_reconciliation") ||
    (claim?.status === "processing" && isStale(claim.updatedAt, now, claim.claimExpiresAt)) ||
    (privateCancel?.status === "processing" && isStale(privateCancel.requestedAt, now)) ||
    (privateCancel?.status === "failed" && !identifier(privateCancel.rawSummary?.resultCode ?? privateCancel.rawSummary?.ResultCode)) ||
    (deposit?.status === "processing" && isStale(deposit.updatedAt, now))) {
    out.reasons.add("cancel_unknown");
  }

  const fullRecorded = ["결제취소", "환불완료"].includes(work.paymentStatus);
  const partialRecorded = work.paymentStatus === "부분취소" || pgStatus === "partialcanceled";
  const trade = identity(work);
  const depositComplete = flow === "rental_order" && deposit?.status === "completed";
  if (depositComplete) {
    const depositAmount = amount(deposit.amount);
    const validDeposit = trade.tid && deposit.provider === "nicepay" && trade.tid === deposit.tid &&
      date(work.depositRefundedAt instanceof Date ? work.depositRefundedAt : new Date(work.depositRefundedAt ?? "")) &&
      state(deposit.pgStatus) === "partialcanceled" && depositAmount !== null &&
      depositAmount === work.amount?.deposit && trade.amount !== null &&
      deposit.pgBalanceAmount === trade.amount - depositAmount && deposit.pgBalanceAmount > 0;
    if (!validDeposit || (!fullRecorded && (!partialRecorded || pgStatus === "canceled"))) {
      out.reasons.add("deposit_mismatch");
    } else if (!fullRecorded) {
      out.evidence.cancellation = "recorded_partial";
    }
  }

  if (!fullRecorded && pgStatus !== "canceled") {
    if (partialRecorded) out.evidence.cancellation = "recorded_partial";
    if (["approved_pending_pg_cancel", "approved_pending_finalization"].includes(work.cancelRequest?.status)) {
      out.reasons.add("cancel_unknown");
    }
    return;
  }

  const fullVerified = pgStatus === "canceled" && trade.amount && trade.orderId && trade.tid &&
    sync?.originalOrderId === trade.orderId && (!sync.originalTid || sync.originalTid === trade.tid) &&
    validTotal(info?.total, trade.amount) && Boolean(verifiedNiceCancelEvents(sync.cancelHistory, trade.amount, "canceled")?.length);
  if (!fullVerified) out.reasons.add("cancel_evidence_missing");
  else out.evidence.cancellation = "verified_full";

  const finalized = flow === "private_payment" ? privateCancel?.status === "completed"
    : flow === "rental_order" ? work.status === "canceled" && work.cancelRequest?.status === "approved"
    : isCancelFinalizedOrderStatus(work.status);
  if (fullVerified && (!fullRecorded || !finalized)) out.reasons.add("cancel_work_mismatch");
  if (depositComplete && !fullVerified) out.reasons.add("deposit_mismatch");
}

function validTotal(total: unknown, expected: number) {
  return total === undefined || total === expected;
}

async function inspectWork(db: Db, work: Document, flow: Flow, out: Draft, now: Date) {
  inspectCancellation(work, flow, out, now);
  if (work.paymentStatus !== "결제완료") return;
  if (flow === "package_order") {
    const { id, sessions } = work.packageInfo ?? {};
    if (!identifier(id) || !Number.isSafeInteger(sessions) || sessions <= 0 || !oid(work.userId)) {
      out.reasons.add("identity_unconfirmed");
      return;
    }
    const pass = await readLinked(db, "service_passes",
      { orderId: work._id, userId: work.userId, orderItemId: `package:${id}:${sessions}` }, { _id: 1 }, out, false);
    if (pass === null) out.reasons.add("package_pass_missing");
  }
}

async function inspectRentalApplication(db: Db, work: Document, requested: boolean, out: Draft) {
  if (!requested && !work.stringing?.requested && !work.isStringServiceApplied && !work.stringingApplicationId) return;
  const application = oid(work.stringingApplicationId);
  const linked = application ? await readLinked(db, "stringing_applications",
    { _id: application, rentalId: work._id, userId: work.userId }, { _id: 1 }, out) : null;
  if (!work.isStringServiceApplied || linked === null) out.reasons.add("rental_application_mismatch");
}

function claimMatches(session: Document, claim: Document, privateClaim = false) {
  return equalId(claim.sessionId, session._id) && identifier(session.niceOrderId) !== null &&
    session.niceOrderId === claim.orderId && identifier(session.paymentKey) !== null && session.paymentKey === claim.tid &&
    (!privateClaim || (amount(session.amount) !== null && claim.amount === session.amount));
}

function recentSession(session: Document, now: Date) {
  return !isStale(session.processingStartedAt ?? session.updatedAt ?? session.createdAt, now);
}

function activeClaim(slot: Document | null | typeof lookupSkipped) {
  return typeof slot === "object" && slot?.state === "claimed" ? slot.claim : null;
}

function sessionLinks(session: Document, out: Draft) {
  out.links.sessionId = oid(session._id)?.toHexString() ?? null;
  out.links.pgOrderId = identifier(session.niceOrderId);
  out.links.tid = identifier(session.paymentKey);
  out.links.amount = amount(session.amount);
  out.links.sessionStatus = identifier(session.status);
}

async function inspectSession(db: Db, session: Document, flow: Flow, now: Date, out: Draft) {
  const approval = hasNiceSessionApprovalEvidence(session as TossPaymentSession);
  const autoCancel = session.niceAutoCancel?.status;
  const processing = session.status === "processing" || session.status === "approving";
  const canceled = session.status === "approve_succeeded_auto_cancel_succeeded" && autoCancel === "succeeded";
  const cancellationPending = ["approve_succeeded_auto_cancel_failed", "cancel_pending", "cancel_unknown", "cancel_failed"].includes(session.status) ||
    (session.status === "approve_succeeded_order_failed" && flow !== "rental_order");
  const approvalUncertain = session.status === "approval_unknown" ||
    session.failureCode === "NICE_PAYMENT_STATE_CONFLICT" ||
    (session.status === "ready" && Boolean(session.paymentKey || session.niceApprovalEvidence?.resultCode === "0000")) ||
    (processing && Boolean(identifier(session.paymentKey)) && !recentSession(session, now));
  const approved = approval || ["approved", "approved_unapplied", "approve_succeeded_order_failed"].includes(session.status);
  if (!approved && !approvalUncertain && !processing && !autoCancel && !cancellationPending && !canceled) return;
  if (processing && recentSession(session, now) && !session.failureCode) return;
  if (session.failureCode === "PRIVATE_APPROVAL_PRECLAIM" && !session.paymentKey && !approval) return;

  sessionLinks(session, out);
  out.evidence.approval = approval ? "stored" : "unconfirmed";
  if (approvalUncertain && (!approval || session.failureCode === "NICE_PAYMENT_STATE_CONFLICT")) out.reasons.add("approval_unknown");
  if (cancellationPending || autoCancel === "failed") out.reasons.add("cancel_unknown");
  if (session.status === "approve_succeeded_auto_cancel_succeeded" && !canceled) out.reasons.add("cancel_evidence_missing");

  const binding = session.nicePurchaseIntent;
  if (flow !== "private_payment" && identifier(binding?.scope) && identifier(binding?.revision)) {
    const slot = await readLinked(db, "nice_purchase_intents", { _id: binding.scope }, projections.intent, out);
    const claim = activeClaim(slot);
    if (typeof slot === "object" && slot && slot.revision === binding.revision) {
      if (claim) {
        if (equalId(claim.sessionId, session._id)) {
          const matches = claimMatches(session, claim) && amount(slot.amount) !== null && slot.amount === session.amount;
          out.evidence.claim = matches ? "matched" : "mismatch";
          if (!matches) out.reasons.add("claim_owner_mismatch");
          if (!recentSession(session, now)) out.reasons.add("claim_stale");
          if (canceled) {
            out.reasons.delete("claim_stale");
            out.reasons.add("claim_remaining_after_cancel");
          }
        } else if (approved || approvalUncertain) {
          out.evidence.claim = "mismatch";
          out.reasons.add("claim_owner_mismatch");
        }
      }
      if (slot.state === "ready" && processing && approvalUncertain && !recentSession(session, now)) out.reasons.add("claim_stale");
    } else if (slot === null && (processing || approvalUncertain) && !canceled) {
      out.reasons.add("identity_unconfirmed");
      out.evidence.claim = "unconfirmed";
    }
  } else if (flow !== "private_payment" && (approved || approvalUncertain || canceled)) {
    out.reasons.add("identity_unconfirmed");
  }

  // A losing Return may enter processing before the shared slot rejects it.
  if (!approved && !approvalUncertain && !autoCancel && !cancellationPending && !canceled &&
    !(flow === "private_payment" && processing)) return;
  if (!out.links.pgOrderId || (!out.links.tid && approved) || out.links.amount === null ||
    (session.confirmedPaymentSummary && (session.confirmedPaymentSummary.orderId !== session.niceOrderId ||
      session.confirmedPaymentSummary.totalAmount !== session.amount))) {
    if (approved || approvalUncertain || canceled) out.reasons.add("identity_unconfirmed");
    return;
  }

  const work = await readWork(db, session, flow, out);
  if (work === lookupSkipped) {
    if (approved && !out.reasons.has("lookup_limited")) out.reasons.add("identity_unconfirmed");
    return;
  }
  if (!work) {
    out.evidence.work = "missing";
    if (approved && !cancellationPending && !canceled) {
      out.reasons.add("approved_work_missing");
      const selection = session.rentalPayload?.stringing;
      if (flow === "rental_order" && selection?.requested && !selection.selectedGauge) {
        const productId = oid(selection.stringId);
        const product = productId ? await readLinked(db, "products", { _id: productId },
          { price: 1, gaugeOptions: { $slice: 1 }, gaugeInventories: { $slice: 1 } }, out) : null;
        if (product && product !== lookupSkipped &&
          (product.gaugeOptions?.length || product.gaugeInventories?.length)) {
          out.reasons.add("rental_stringing_selection_unconfirmed");
        }
      }
    }
    return;
  }

  const privateClaim = flow === "private_payment" ? work.approvalClaim : null;
  if (privateClaim && (session.paymentKey || equalId(privateClaim.sessionId, session._id))) {
    const matches = claimMatches(session, privateClaim, true) && work.amount === session.amount;
    out.evidence.claim = matches ? "matched" : "mismatch";
    if (!matches || ["결제취소", "환불완료"].includes(work.paymentStatus)) out.reasons.add("private_claim_conflict");
    if (isStale(privateClaim.claimedAt ?? session.processingStartedAt, now)) out.reasons.add("claim_stale");
  }
  if (!sessionMatchesWork(session, work, flow)) {
    if (privateClaim && claimMatches(session, privateClaim, true) && work.paymentStatus === "결제대기") {
      if (approved && !cancellationPending) out.reasons.add("approved_work_missing");
    } else if (approved || approvalUncertain || canceled) out.reasons.add("identity_unconfirmed");
    return;
  }
  out.links.workId = oid(work._id)?.toHexString() ?? null;
  out.evidence.work = "matched";
  if (canceled) out.reasons.add("cancel_work_mismatch");
  await inspectWork(db, work, flow, out, now);
  if (flow !== "private_payment" && out.evidence.cancellation === "verified_full" && out.evidence.claim === "matched") {
    out.reasons.add("claim_remaining_after_cancel");
  }
  if (flow === "rental_order") {
    await inspectRentalApplication(db, work, session.rentalPayload?.stringing?.requested === true, out);
  }
  if (!canceled && approved && !["결제완료", "부분취소", "결제취소", "환불완료"].includes(work.paymentStatus)) {
    out.reasons.add("approved_work_missing");
  }
  if (!canceled && session.status !== "approved" && (approved || session.paymentKey)) out.reasons.add("session_completion_pending");
}

function sourceFlow(collection: string, work: Document): Flow | null {
  switch (collection) {
    case "privatePayments": return "private_payment";
    case "rental_orders": return "rental_order";
    case "packageOrders": return "package_order";
    case "orders":
      // Never infer the flow from a generic payment status or an amount.
      if (typeof work.idemKey === "string" && work.idemKey.startsWith("nice:")) {
        return work.idemKey.startsWith("nice:racket:") ? "racket_order" : "checkout_order";
      }
  }
  return null;
}

function sessionInRange(session: Document, query: Query) {
  return inRange(date(session.createdAt) ?? oid(session._id)?.getTimestamp() ?? null, query);
}

async function inspectSource(db: Db, source: typeof sources[number], row: Document, query: Query) {
  const out = draft();
  let flow: Flow | null = null;
  const now = new Date(query.asOf);
  if (source.kind === "session") {
    if (row.provider !== "nicepay" || !isFlow(row.flowType)) return null;
    flow = row.flowType;
    if (query.flow && flow !== query.flow) return null;
    await inspectSession(db, row, flow, now, out);
  } else if (source.kind === "intent") {
    if (row.state !== "claimed") return null;
    const claim = row.claim;
    const sessionId = oid(claim?.sessionId);
    const session = sessionId ? await readLinked(db, "toss_payment_sessions", { _id: sessionId }, projections.session, out) : null;
    const known = session && session !== lookupSkipped && session.provider === "nicepay" &&
      isFlow(session.flowType) && session.flowType !== "private_payment" ? session : null;
    if (known) {
      flow = known.flowType;
      if (known.nicePurchaseIntent?.scope === row._id && known.nicePurchaseIntent?.revision === row.revision &&
        sessionInRange(known, query) && (known.status !== "ready" && known.status !== "expired" &&
          !["failed", "declined"].includes(known.status))) return null;
    }
    if (!known || !claimMatches(known, claim) || known.nicePurchaseIntent?.scope !== row._id ||
      known.nicePurchaseIntent?.revision !== row.revision || row.amount !== known.amount) {
      out.evidence.claim = known ? "mismatch" : "unconfirmed";
      out.reasons.add(known ? "claim_owner_mismatch" : "identity_unconfirmed");
    } else if (isStale(known.processingStartedAt ?? known.updatedAt, now)) {
      out.evidence.claim = "matched";
      out.reasons.add(known.niceAutoCancel?.status === "succeeded" ? "claim_remaining_after_cancel" : "claim_stale");
    }
    out.links.sessionId = sessionId?.toHexString() ?? null;
    out.links.pgOrderId = identifier(claim?.orderId);
    out.links.tid = identifier(claim?.tid);
    out.links.amount = amount(row.amount);
  } else {
    flow = sourceFlow(source.name, row);
    if (query.flow && flow !== null && flow !== query.flow) return null;
    const claim = source.name === "privatePayments" ? row.approvalClaim : null;
    if (!claim && row.paymentInfo?.provider !== "nicepay") return null;
    const trade = identity(row);
    const orderId = trade.orderId ?? identifier(claim?.orderId);
    const claimId = oid(claim?.sessionId);
    if (orderId || claimId) {
      const linked = await readLinked(db, "toss_payment_sessions",
        orderId ? { niceOrderId: orderId } : { _id: claimId }, projections.session, out);
      if (linked && linked !== lookupSkipped && linked.provider === "nicepay" && isFlow(linked.flowType)) {
        if (flow === null && source.name === "orders" && ["checkout_order", "racket_order"].includes(linked.flowType) &&
          sessionMatchesWork(linked, row, linked.flowType)) flow = linked.flowType;
        const match = flow && (sessionMatchesWork(linked, row, flow) ||
          (claim && claimMatches(linked, claim, true) && ownerMatches(linked, row, flow)));
        if (match) {
          const hasDirectLink = equalId(linked.mongoOrderId, row._id) || equalId(linked.privatePaymentId, row._id);
          const hasLookupKey = flow === "package_order" || (flow === "rental_order"
            ? row.idemKey === `nice:rental:${linked.niceOrderId}`
            : row.idemKey === `nice:${flow === "racket_order" ? "racket:" : ""}${linked.niceOrderId}`);
          if ((hasDirectLink || hasLookupKey) && sessionInRange(linked, query) &&
            (!recentSession(linked, now) || linked.status !== "processing" || linked.failureCode)) return null;
          sessionLinks(linked, out);
          out.evidence.work = "matched";
        } else {
          out.reasons.add("identity_unconfirmed");
        }
      } else if (claim || trade.orderId) {
        out.reasons.add("identity_unconfirmed");
      }
    }
    if (flow) await inspectWork(db, row, flow, out, now);
    if (flow === "rental_order" && row.paymentStatus === "결제완료") {
      await inspectRentalApplication(db, row, false, out);
    }
    if (claim && (!claimId || !out.links.sessionId || ["결제취소", "환불완료"].includes(row.paymentStatus))) {
      out.reasons.add("private_claim_conflict");
    }
    if (claim && isStale(claim.claimedAt, now)) out.reasons.add("claim_stale");
    if (!orderId && (claim || out.reasons.size)) out.reasons.add("identity_unconfirmed");
    out.links.workId = oid(row._id)?.toHexString() ?? null;
    out.links.pgOrderId = orderId;
    out.links.tid = trade.tid ?? identifier(claim?.tid);
    out.links.amount = trade.amount ?? amount(claim?.amount);
  }

  if ((query.flow && flow !== query.flow) || !out.reasons.size) return null;
  const created = rowDate(source, row);
  return {
    id: source.kind === "intent" ? `intent:${createHash("sha256").update(String(row._id)).digest("hex").slice(0, 32)}`
      : `${source.kind === "session" ? "session" : source.name}:${oid(row._id)?.toHexString()}`,
    flow, ...out.links, ...out.evidence, reasons: [...out.reasons].sort(),
    adminReviewRequired: true,
    pgLookupRequired: [...out.reasons].some((reason) => !["session_completion_pending", "package_pass_missing", "rental_application_mismatch"].includes(reason)),
    createdAt: created?.toISOString() ?? null,
    updatedAt: date(row.updatedAt)?.toISOString() ?? null,
  } satisfies Candidate;
}

type Query = { flow: Flow | null; reason: Reason | null; from: string | null; to: string | null; limit: number; asOf: string };
type Position = { source: number; after: string | null };
const invalidQuery = "PAYMENT_RECONCILIATION_INVALID_QUERY";

function parsePeriod(value: string | null) {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(invalidQuery);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error(invalidQuery);
  return date.toISOString();
}

function cursorKey() {
  const secret = process.env.ORDER_ACCESS_TOKEN_SECRET || process.env.REFRESH_TOKEN_SECRET;
  if (!secret) throw new Error("PAYMENT_RECONCILIATION_CURSOR_SECRET_MISSING");
  return createHash("sha256").update("nice-reconciliation-cursor-v1\0").update(secret).digest();
}

function encodeCursor(position: Position, query: Query) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cursorKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify({ position, query })), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

function decodeCursor(cursor: string): { position: Position; query: Query } {
  if (!/^[\w-]{40,1600}$/.test(cursor)) throw new Error(invalidQuery);
  const key = cursorKey();
  try {
    const bytes = Buffer.from(cursor, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
  } catch {
    throw new Error(invalidQuery);
  }
}

function rowDate(source: typeof sources[number], row: Document) {
  return source.kind === "intent" ? oid(row.revision)?.getTimestamp() ?? null
    : date(row.createdAt) ?? oid(row._id)?.getTimestamp() ?? null;
}

function inRange(created: Date | null, query: Query) {
  if (!created) return !query.from && !query.to;
  return created.getTime() <= Date.parse(query.asOf) &&
    (!query.from || created >= new Date(query.from)) && (!query.to || created < new Date(query.to));
}

export function parseNiceReconciliationQuery(params: URLSearchParams, now = new Date()) {
  const flow = params.get("flow");
  const reason = params.get("reason");
  const rawLimit = params.get("limit") ?? "20";
  if ((flow !== null && !isFlow(flow)) || (reason !== null && !reasons.some((item) => item === reason)) ||
    !/^\d{1,2}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > scanLimit) throw new Error(invalidQuery);

  const from = parsePeriod(params.get("from"));
  const end = parsePeriod(params.get("to"));
  const to = end ? new Date(Date.parse(end) + 86_400_000).toISOString() : null;
  if (from && to && from >= to) throw new Error(invalidQuery);

  const encoded = params.get("cursor");
  const decoded = encoded === null ? null : decodeCursor(encoded);
  const query: Query = { flow: flow as Flow | null, reason: reason as Reason | null, from, to, limit: Number(rawLimit),
    asOf: decoded?.query.asOf ?? now.toISOString() };
  if (decoded && JSON.stringify(decoded.query) !== JSON.stringify(query)) throw new Error(invalidQuery);
  return { query, position: decoded?.position ?? { source: 0, after: null } };
}

export async function listNiceReconciliation(db: Db, { query, position }: ReturnType<typeof parseNiceReconciliationQuery>) {
  const items: Candidate[] = [];
  let scanned = 0;
  let sourceIndex = position.source;
  let after = position.after;
  let limited = false;

  // The _id index bounds each request even when a rare filter produces no candidates.
  while (sourceIndex < sources.length && scanned < scanLimit && items.length < query.limit) {
    const source = sources[sourceIndex];
    const remaining = scanLimit - scanned;
    const filter = source.kind === "intent"
      ? { _id: { $gte: "", $lt: after ?? "\uffff" } }
      : { _id: { $gte: new ObjectId("000000000000000000000000"),
        ...(after ? { $lt: new ObjectId(after) } : { $lte: new ObjectId("ffffffffffffffffffffffff") }) } };
    let batch: Document[];
    try {
      batch = await db.collection<Document & { _id: string | ObjectId }>(source.name).find(filter, {
        projection: projections[source.kind], hint: "_id_", maxTimeMS: lookupMaxTimeMS,
      }).sort({ _id: -1 }).limit(remaining).toArray();
    } catch (error) {
      // A not-yet-created work collection has no rows and no _id index.
      if (!(typeof error === "object" && error && "code" in error && error.code === 26)) throw error;
      batch = [];
    }

    let consumed = 0;
    for (const row of batch) {
      scanned++;
      consumed++;
      after = String(row._id);
      if (!inRange(rowDate(source, row), query)) continue;
      const candidate = await inspectSource(db, source, row, query);
      if (candidate?.reasons.includes("lookup_limited")) limited = true;
      if (candidate && (!query.reason || candidate.reasons.includes(query.reason))) items.push(candidate);
      if (items.length === query.limit) break;
    }
    if (consumed === batch.length && batch.length < remaining) {
      sourceIndex++;
      after = null;
    }
  }

  const nextCursor = sourceIndex < sources.length ? encodeCursor({ source: sourceIndex, after }, query) : null;
  return {
    items, nextCursor,
    coverage: { scanned, scanLimit, hasMoreToScan: nextCursor !== null, lookupLimited: limited,
      periodBasis: "createdAt_or_objectId_or_intent_revision_utc", excludedFlows: ["stringing_application"] },
  };
}

export type NiceReconciliationSelection = { sessionId?: string; workId?: string; flow?: Flow };

export function parseNiceReconciliationSelection(input: unknown): NiceReconciliationSelection | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some((key) => !["sessionId", "workId", "flow"].includes(key))) return null;
  const sessionId = oid(value.sessionId)?.toHexString();
  const workId = oid(value.workId)?.toHexString();
  const flow = isFlow(value.flow) ? value.flow : undefined;
  if ((value.sessionId !== undefined && !sessionId) || (value.workId !== undefined && !workId) ||
    (value.flow !== undefined && !flow) || (!sessionId && !(workId && flow))) return null;
  return { sessionId, workId, flow };
}

const comparisonWorkProjection = {
  ...projections.work,
  pointsUsed: 1, "shippingInfo.withStringService": 1,
  // Limit and select only item fields needed for transaction-linked stock evidence.
  comparisonItems: {
    $map: {
      input: { $slice: [{ $cond: [{ $isArray: "$items" }, "$items", []] }, 11] },
      as: "item",
      in: { kind: "$$item.kind", id: "$$item.productId", quantity: "$$item.quantity" },
    },
  },
};

const workCollection: Record<Flow, string> = {
  private_payment: "privatePayments", checkout_order: "orders", racket_order: "orders",
  rental_order: "rental_orders", package_order: "packageOrders",
};
type TargetFailure = "identity_unconfirmed" | "transaction_mismatch" | "claim_owner_mismatch" |
  "selection_changed" | "internal_lookup_limited";
export type NiceReconciliationTarget = {
  flow: Flow;
  session: Document;
  work: Document | null;
  orderId: string;
  tid: string | null;
  amount: number;
  claim: "matched" | "none";
  version: string;
};

export async function readNiceReconciliationTarget(
  db: Db, selection: NiceReconciliationSelection, transaction?: ClientSession,
): Promise<{ target: NiceReconciliationTarget } | { reason: TargetFailure }> {
  const out = draft(transaction);
  const skipped = () => ({ reason: out.reasons.has("lookup_limited") ? "internal_lookup_limited" : "identity_unconfirmed" } as const);
  const sessionProjection = {
    ...projections.session,
    "checkoutPayload.shippingInfo.withStringService": 1,
    "checkoutPayload.pointsToUse": 1,
  };
  let requested: Document | null = null;
  let session: Document | null | typeof lookupSkipped;
  if (selection.sessionId) {
    session = await readLinked(db, "toss_payment_sessions", { _id: oid(selection.sessionId) }, sessionProjection, out);
  } else if (selection.flow && selection.workId) {
    const matched = await readLinked(db, workCollection[selection.flow], { _id: oid(selection.workId) }, comparisonWorkProjection, out);
    if (!matched || matched === lookupSkipped) return skipped();
    requested = matched;
    const orderId = identity(requested).orderId;
    const claimId = selection.flow === "private_payment" ? oid(requested.approvalClaim?.sessionId) : null;
    if (!orderId && !claimId) return skipped();
    session = await readLinked(db, "toss_payment_sessions", claimId ? { _id: claimId } : { niceOrderId: orderId }, sessionProjection, out);
  } else return skipped();

  if (!session || session === lookupSkipped || session.provider !== "nicepay" || !isFlow(session.flowType)) return skipped();
  const flow = session.flowType;
  if (selection.flow && selection.flow !== flow) return { reason: "selection_changed" };
  const orderId = identifier(session.niceOrderId);
  const total = amount(session.amount);
  const summary = session.confirmedPaymentSummary;
  if (!orderId || total === null || (summary && (summary.orderId !== orderId || summary.totalAmount !== total))) return skipped();

  const work = await readWork(db, session, flow, out, comparisonWorkProjection);
  if (work === lookupSkipped) return skipped();
  if ((selection.workId && !equalId(selection.workId, work?._id)) ||
    (requested && !equalId(requested._id, work?._id))) return { reason: "selection_changed" };

  const binding = session.nicePurchaseIntent;
  let currentClaim = flow === "private_payment" ? work?.approvalClaim : undefined;
  let claimRetained = Boolean(currentClaim);
  let slotVersion: unknown = null;
  if (flow !== "private_payment" && binding) {
    if (!identifier(binding.scope) || !identifier(binding.revision)) return skipped();
    const slot = await readLinked(db, "nice_purchase_intents", { _id: binding.scope }, { ...projections.intent, fingerprint: 1 }, out);
    if (!slot || slot === lookupSkipped) return skipped();
    if (slot.revision !== binding.revision) return { reason: "selection_changed" };
    if (slot.amount !== total) return { reason: "claim_owner_mismatch" };
    currentClaim = slot.claim;
    claimRetained = slot.state === "claimed";
    if (slot.state === "claimed" && !currentClaim) return { reason: "claim_owner_mismatch" };
    if (currentClaim && !["claimed", "completed"].includes(slot.state)) return { reason: "claim_owner_mismatch" };
    slotVersion = [binding.scope, slot.revision, slot.state, slot.amount, slot.fingerprint];
  }

  const sessionTid = identifier(session.paymentKey);
  if (session.paymentKey && !sessionTid) return skipped();
  const claimTid = identifier(currentClaim?.tid);
  if (currentClaim && (!claimTid || !equalId(currentClaim.sessionId, session._id) ||
    currentClaim.orderId !== orderId || (sessionTid && sessionTid !== claimTid) ||
    (flow === "private_payment" && (currentClaim.amount !== total || work?.amount !== total)))) {
    return { reason: "claim_owner_mismatch" };
  }
  let tid = sessionTid ?? claimTid;
  if (work) {
    const trade = identity(work);
    // A draft/awaiting-payment document can predate its final NICE payment details.
    const privatePending = flow === "private_payment" && ownerMatches(session, work, flow) &&
      work.paymentStatus === "결제대기" && work.amount === total &&
      !work.paymentInfo?.tid && !trade.orderId && (!work.paymentInfo?.provider || work.paymentInfo.provider === "nicepay");
    const candidateTid = tid ?? trade.tid;
    if (!privatePending && (!candidateTid || !sessionMatchesWork({ ...session, paymentKey: candidateTid }, work, flow) ||
      !validTotal(work.paymentInfo?.total, total) || !validTotal(work.totalPrice, total))) {
      return { reason: "transaction_mismatch" };
    }
    tid = candidateTid;
  }

  // A newly prepared session does not justify a provider request.
  const attempted = tid || session.niceApprovalEvidence?.resultCode === "0000" || summary ||
    (["processing", "approval_unknown", "approving"].includes(session.status) && date(session.processingStartedAt));
  if (!attempted) return skipped();

  return { target: {
    flow, session, work, orderId, tid, amount: total, claim: claimRetained ? "matched" : "none",
    version: JSON.stringify([session._id, session.updatedAt, session.status, orderId, tid, total, slotVersion,
      session.createdAt, session.nicePrepared?.orderId, session.failureCode, session.niceApprovalEvidence?.resultCode,
      currentClaim?.sessionId, currentClaim?.orderId, currentClaim?.tid,
      session.niceAutoCancel, session.checkoutPayload, work]),
  } };
}

type Check = "recorded" | "missing" | "unconfirmed" | "not_applicable";
export type NiceReconciliationWorkEvidence = {
  record: "present" | "missing" | "unconfirmed";
  state: "paid" | "partial" | "canceled" | "pending" | "unconfirmed";
  completionHistory: Check;
  points: Check;
  stock: Check;
  linkedWork: Check;
  checksLimited: boolean;
  deposit: "matched" | "mismatch" | "not_applicable";
  partialBalance: number | null;
};

export async function readNiceReconciliationWork(
  db: Db, target: NiceReconciliationTarget, pg: { state: string; balance: number | null; canceledTotal: number | null },
  transaction?: ClientSession,
): Promise<NiceReconciliationWorkEvidence> {
  const { flow, work } = target;
  const result: NiceReconciliationWorkEvidence = {
    record: work ? "present" : "missing", state: "unconfirmed", completionHistory: "not_applicable",
    points: "not_applicable", stock: "not_applicable", linkedWork: "not_applicable", checksLimited: false,
    deposit: "not_applicable", partialBalance: null,
  };
  if (!work) return result;

  const out = draft(transaction);
  const now = new Date();
  const full = ["결제취소", "환불완료"].includes(work.paymentStatus);
  const partial = work.paymentStatus === "부분취소";
  const recordedPgState = state(work.paymentInfo?.niceSync?.pgStatus ?? work.paymentNiceSync?.pgStatus ?? work.paymentInfo?.status);
  const finalized = flow === "private_payment" ? work.cancellationInfo?.status === "completed"
    : flow === "rental_order" ? work.status === "canceled" && work.cancelRequest?.status === "approved"
    : isCancelFinalizedOrderStatus(work.status);
  if (full || finalized || recordedPgState === "canceled") {
    result.state = full && finalized && recordedPgState === "canceled" ? "canceled" : "unconfirmed";
  } else if (partial) {
    result.state = "partial";
  } else if (work.paymentStatus === "결제완료" &&
    (flow !== "rental_order" || ["paid", "out", "returned"].includes(work.status))) result.state = "paid";
  else if (work.paymentStatus === "결제대기") result.state = "pending";

  if (flow === "private_payment" && result.state === "paid") {
    const history = await readLinked(db, "privatePayments", { _id: work._id, "history.status": "결제완료" }, { _id: 1 }, out);
    result.completionHistory = history === lookupSkipped ? "unconfirmed" : history ? "recorded" : "missing";
  }

  const deposit = work.paymentInfo?.depositRefund;
  if (flow === "rental_order" && pg.state === "partial" && (deposit?.status === "completed" || work.depositRefundedAt)) {
    inspectCancellation(work, flow, out, now);
    result.deposit = result.state === "partial" && deposit?.status === "completed" &&
      !out.reasons.has("deposit_mismatch") && deposit.amount === pg.canceledTotal &&
      deposit.pgBalanceAmount === pg.balance ? "matched" : "mismatch";
  }
  if (result.state === "partial") {
    const sync = work.paymentInfo?.niceSync;
    const tradeBound = sync?.originalOrderId === target.orderId && (!sync.originalTid || sync.originalTid === target.tid);
    if (tradeBound && verifiedNiceCancelEvents(sync.cancelHistory, target.amount, "partialcanceled")?.length) {
      result.partialBalance = sync.cancelHistory.balanceAmount;
    }
  }

  if (flow === "package_order" && (result.state === "paid" || result.state === "partial")) {
    await inspectWork(db, { ...work, paymentStatus: "결제완료" }, flow, out, now);
    result.linkedWork = out.reasons.has("package_pass_missing") ? "missing"
      : out.reasons.has("identity_unconfirmed") || out.reasons.has("lookup_limited") ? "unconfirmed" : "recorded";
  } else if (flow === "package_order" && result.state === "canceled") {
    result.linkedWork = "unconfirmed";
  }

  const rentalRequested = flow === "rental_order" && (target.session.rentalPayload?.stringing?.requested ||
    work.stringing?.requested || work.isStringServiceApplied || work.stringingApplicationId);
  const orderRequested = (flow === "checkout_order" || flow === "racket_order") &&
    (work.shippingInfo?.withStringService || work.stringingApplicationId);
  if (rentalRequested || orderRequested) {
    const applicationId = oid(work.stringingApplicationId);
    const relation = rentalRequested ? "rentalId" : "orderId";
    const link = await readLinked(db, "stringing_applications",
      { ...(applicationId ? { _id: applicationId } : {}), [relation]: work._id, userId: work.userId ?? null }, { status: 1 }, out);
    result.linkedWork = link === lookupSkipped ? "unconfirmed" : !link ? "missing"
      : (result.state === "canceled") !== (link.status === "취소") ? "unconfirmed" : "recorded";
  }

  if (["checkout_order", "racket_order", "rental_order"].includes(flow)) {
    const applied = work.pointsUsed;
    if (applied !== 0) {
      const points = amount(applied);
      result.points = "unconfirmed";
      if (points !== null && oid(work.userId)) {
        const refund = pg.state === "full";
        const refKey = `${flow === "rental_order" ? "rental" : "order"}:${work._id}:spend${refund ? "_reversal" : ""}`;
        const entry = await readLinked(db, "points_transactions",
          { userId: work.userId, refKey, type: refund ? "reversal" : "spend_on_order", status: "confirmed",
            amount: refund ? points : -points }, { _id: 1 }, out);
        if (entry && entry !== lookupSkipped) result.points = "recorded";
      }
    }
  }

  // Only a transaction-linked audit can attest to historical stock movement.
  if (flow === "racket_order" || flow === "checkout_order" || rentalRequested) {
    result.stock = "unconfirmed";
    if (flow === "checkout_order") {
      const items = work.comparisonItems;
      if (Array.isArray(items) && items.length > 0 && items.length <= 10 &&
        items.every((item) => (!item.kind || item.kind === "product") && oid(item.id) && amount(item.quantity))) {
        const quantities = new Map<string, number>();
        for (const item of items) quantities.set(String(item.id), (quantities.get(String(item.id)) ?? 0) + item.quantity);
        const refund = pg.state === "full";
        const readStock = ([id, quantity]: [string, number]) => readLinked(db, "product_stock_events",
          { orderId: String(work._id), productId: oid(id), reason: refund ? "order_canceled" : "order_created",
            changes: { $elemMatch: { axis: "total", delta: refund ? quantity : -quantity } } }, { _id: 1 }, out);
        const audited = [];
        if (transaction) {
          for (const item of quantities) audited.push(await readStock(item));
        } else {
          audited.push(...await Promise.all([...quantities].map(readStock)));
        }
        if (audited.every((entry) => entry && entry !== lookupSkipped)) result.stock = "recorded";
      }
    }
  }
  result.checksLimited = out.reasons.has("lookup_limited");
  return result;
}
