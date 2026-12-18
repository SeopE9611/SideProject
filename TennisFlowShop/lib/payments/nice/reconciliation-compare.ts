import type { Db } from "mongodb";
import { toKstYmd } from "@/lib/date/kst";
import { parsePaymentEventDate } from "@/lib/date/payment-event-date";
import { normalizeNiceCancelHistory, verifiedNiceCancelEvents } from "@/lib/payments/nice/cancel-events";
import { readNiceReconciliationTarget, readNiceReconciliationWork, type NiceReconciliationSelection } from "@/lib/payments/nice/reconciliation";
import { getNicePaymentByOrderId, getNicePaymentByTid } from "@/lib/payments/nice/server";
import { niceRecoveryOffer } from "@/lib/payments/nice/reconciliation-recovery-policy";
import { verifiedStringingNiceResult } from "@/lib/payments/nice/stringing-attempt";

export type NiceComparisonResult =
  | "approved_work_matched" | "approved_work_missing" | "approved_work_partial"
  | "full_cancel_work_matched" | "full_cancel_work_mismatch"
  | "partial_cancel_matched" | "partial_cancel_work_mismatch"
  | "verified_declined" | "decline_work_mismatch" | "transaction_mismatch" | "claim_owner_mismatch" | "pg_unconfirmed" | "internal_work_unconfirmed";

export type PgEvidence = {
  state: "approved" | "partial" | "full" | "declined" | "unknown";
  approvedAt: string | null;
  failedAt: string | null;
  balance: number | null;
  canceledTotal: number | null;
  cancelCount: number | null;
};

type Target = Extract<Awaited<ReturnType<typeof readNiceReconciliationTarget>>, { target: object }>["target"];

const unknownPg: PgEvidence = { state: "unknown", approvedAt: null, failedAt: null, balance: null, canceledTotal: null, cancelCount: null };

function unknown(result: NiceComparisonResult, reason: string, info = unknownPg) {
  return { result, pg: info, work: null, reasons: [reason], adminReviewRequired: true };
}

function preparedOrderDate(target: Target): string | null {
  const { session, orderId } = target;
  const created = session.createdAt;
  if (!(created instanceof Date) || !Number.isFinite(created.getTime()) || session.nicePrepared?.orderId !== orderId) return null;
  // NICE order IDs created by this service carry the creation timestamp.
  const epoch = /^nicepay_(\d{13})_[a-z0-9]{1,8}$/.exec(orderId);
  if (!epoch) return null;
  const day = toKstYmd(created);
  if (toKstYmd(new Date(Number(epoch[1]))) !== day) return null;
  return day.replace(/-/g, "");
}

function parsePg(raw: Record<string, string>, target: Target, secretKey: string): { evidence: PgEvidence } | { reason: string } {
  const tid = raw.tid;
  if ((tid && target.tid && tid !== target.tid) ||
    (raw.orderId && raw.orderId !== target.orderId) ||
    (/^\d+$/.test(raw.amount ?? "") && Number(raw.amount) !== target.amount)) return { reason: "transaction_mismatch" };
  if (!tid || raw.orderId !== target.orderId || !/^\d+$/.test(raw.amount ?? "") ||
    Number(raw.amount) !== target.amount || (raw.resultCode ?? raw.ResultCode) !== "0000") return { reason: "pg_identity_or_result_missing" };
  const status = (raw.status ?? raw.Status ?? "").trim().toLowerCase().replace("cancelled", "canceled");
  if (status === "failed") {
    const { session } = target;
    const storedCode = session.niceApprovalEvidence?.resultCode;
    const declined = session.failureStage === "approve_payment" &&
      ((session.status === "declined" && session.failureCode === "APPROVAL_DECLINED") ||
        (session.status === "failed" && session.failureCode === "APPROVE_FAILED")) &&
      /^[A-Z\d]{4}$/i.test(storedCode ?? "") && storedCode !== "0000" && target.tid;
    const verified = declined ? verifiedStringingNiceResult(raw, {
      tid: target.tid ?? undefined, orderId: target.orderId, amount: target.amount,
    }, secretKey) : null;
    if (verified?.status === "failed" && verified.failedAt) {
      return { evidence: { ...unknownPg, state: "declined", failedAt: verified.failedAt.toISOString() } };
    }
    return { reason: "decline_evidence_unavailable" };
  }
  if (!["paid", "partialcanceled", "canceled"].includes(status)) return { reason: "pg_status_unconfirmed" };
  const approvedAt = (parsePaymentEventDate(raw.paidAt) ?? parsePaymentEventDate(raw.approvedAt))?.toISOString() ?? null;
  try {
    const { history } = normalizeNiceCancelHistory(raw, { tid, orderId: target.orderId, amount: target.amount });
    const events = verifiedNiceCancelEvents(history, target.amount, status);
    if (!events || (status !== "paid" && !events.length)) return { reason: "pg_cancel_history_unconfirmed" };
    if (status === "paid" && !approvedAt) return { reason: "pg_approval_time_unconfirmed" };
    return { evidence: {
      state: status === "paid" ? "approved" : status === "canceled" ? "full" : "partial",
      approvedAt, failedAt: null, balance: history.balanceAmount, canceledTotal: events.reduce((sum, event) => sum + event.amount, 0),
      cancelCount: events.length,
    } };
  } catch {
    return { reason: "pg_balance_or_history_unconfirmed" };
  }
}

function providerFailure(error: unknown) {
  const kinds = ["timeout", "network", "invalid_response", "provider_http", "provider_business"];
  if (typeof error === "object" && error && "operation" in error && error.operation === "lookup" &&
    "kind" in error && typeof error.kind === "string" && kinds.includes(error.kind)) return `pg_${error.kind}`;
  return "pg_lookup_failed";
}

export async function compareNiceReconciliation(db: Db, selection: NiceReconciliationSelection) {
  if (process.env.PORTFOLIO_DEMO_MODE === "true") return unknown("pg_unconfirmed", "demo_lookup_disabled");
  const current = await readNiceReconciliationTarget(db, selection);
  if ("reason" in current) return unknown(
    current.reason === "claim_owner_mismatch" || current.reason === "transaction_mismatch" ? current.reason : "internal_work_unconfirmed",
    current.reason,
  );
  const { target } = current;
  const orderDate = target.tid ? null : preparedOrderDate(target);
  const lookup = target.tid ? { kind: "tid" as const, tid: target.tid } : orderDate ? { kind: "order" as const, orderDate } : null;
  if (!lookup) return unknown("pg_unconfirmed", "order_date_unconfirmed");

  const clientKey = (process.env.NICEPAY_CLIENT_KEY ?? process.env.NICEPAY_CLIENT_ID ?? "").trim();
  const secretKey = (process.env.NICEPAY_SECRET_KEY ?? "").trim();
  if (!clientKey || !secretKey) return unknown("pg_unconfirmed", "pg_configuration_unavailable");

  let raw: Record<string, string>;
  try {
    raw = lookup.kind === "tid"
      ? await getNicePaymentByTid({ tid: lookup.tid, clientKey, secretKey, quiet: true })
      : await getNicePaymentByOrderId({ orderId: target.orderId, orderDate: lookup.orderDate, clientKey, secretKey });
  } catch (error) {
    return unknown("pg_unconfirmed", providerFailure(error));
  }
  const pg = parsePg(raw, target, secretKey);
  if ("reason" in pg) return unknown(
    pg.reason === "transaction_mismatch" ? "transaction_mismatch" : "pg_unconfirmed", pg.reason,
  );

  const latest = await readNiceReconciliationTarget(db, selection);
  if (!("target" in latest) || latest.target.version !== target.version) {
    return unknown("internal_work_unconfirmed", "selection_changed", pg.evidence);
  }
  const work = await readNiceReconciliationWork(db, latest.target, pg.evidence);
  const reasons: string[] = [];
  let result: NiceComparisonResult;
  if (pg.evidence.state === "approved") {
    if (work.record === "missing" || work.state === "pending") result = "approved_work_missing";
    else if (work.state === "paid" && (work.linkedWork === "missing" || work.completionHistory === "missing")) result = "approved_work_partial";
    else if (work.state === "paid" && work.linkedWork !== "unconfirmed") result = "approved_work_matched";
    else result = "internal_work_unconfirmed";
  } else if (pg.evidence.state === "full") {
    result = work.state === "canceled" ? "full_cancel_work_matched" : "full_cancel_work_mismatch";
    if (target.claim === "matched") reasons.push("retained_claim_requires_review");
  } else if (pg.evidence.state === "declined") {
    result = work.record === "missing" || work.state === "pending" ? "verified_declined" : "decline_work_mismatch";
    if (target.claim === "matched") reasons.push("retained_claim_requires_review");
  } else {
    result = work.state === "partial" && (work.deposit === "matched" ||
      (work.deposit === "not_applicable" && work.partialBalance === pg.evidence.balance))
      ? "partial_cancel_matched" : "partial_cancel_work_mismatch";
  }

  if (work.linkedWork === "missing") reasons.push("linked_work_missing");
  if (work.completionHistory === "missing") reasons.push("completion_history_missing");
  if (work.checksLimited) reasons.push("internal_lookup_limited");
  const missingEvidence = (["completionHistory", "points", "stock", "linkedWork"] as const)
    .filter((key) => work[key] === "unconfirmed");
  if (missingEvidence.length) reasons.push("historical_work_evidence_unconfirmed");
  if (work.deposit === "mismatch") reasons.push("deposit_refund_mismatch");
  const matched = ["approved_work_matched", "full_cancel_work_matched", "partial_cancel_matched", "verified_declined"].includes(result);
  if (!matched) reasons.unshift(result);

  return { result, pg: pg.evidence, work, reasons, adminReviewRequired: reasons.length > 0,
    recovery: niceRecoveryOffer(latest.target, pg.evidence, work),
    transaction: { flow: target.flow, sessionId: String(target.session._id),
      workId: target.work ? String(target.work._id) : null, amount: target.amount } };
}
