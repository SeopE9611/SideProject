import { ObjectId, type Db, type Document } from "mongodb";
import { tossPaymentSessions } from "@/lib/payments/toss/session";
import { parsePaymentEventDate } from "@/lib/date/payment-event-date";
import { normalizeCollection } from "@/app/features/stringing-applications/lib/collection";
import { isStringingCanceledStatus } from "@/lib/status/flow-status";
import { canStartStringingNiceAttempt, matchesStringingNiceSession, stringingNiceSessionFilter } from "./stringing-attempt";
import { isStandaloneNiceStringing, needsStringingNicePaymentCheck } from "./stringing-payment-policy";

export type StringingNiceCheckoutView = {
  state: "available" | "visit_required" | "checking" | "check_required" | "paid" | "canceled";
  reason?: "missing_session" | "session_mismatch";
  amount: number | null;
  readyAttemptId?: string;
  visit: boolean;
  preferredDate: string | null;
  preferredTime: string | null;
};

export async function getStringingNiceCheckoutView(db: Db, app: Document): Promise<StringingNiceCheckoutView | null> {
  if (!isStandaloneNiceStringing(app) || app.status === "draft") return null;
  const attempt = app.nicePaymentAttempt;
  const readyAttemptId = attempt?.status === "ready" && typeof attempt.id === "string" && /^[a-f\d]{24}$/i.test(attempt.id)
    ? attempt.id : undefined;
  const visit = normalizeCollection(app.collectionMethod ?? app.shippingInfo?.collectionMethod) === "visit";
  let state: StringingNiceCheckoutView["state"] = isStringingCanceledStatus(app.status) || app.paymentStatus === "결제취소" ? "canceled"
    : !needsStringingNicePaymentCheck(app) ? "paid" : attempt?.status === "approving" ? "checking" : "check_required";
  let reason: StringingNiceCheckoutView["reason"];
  if (state === "check_required" && canStartStringingNiceAttempt(app) &&
      ["unstarted", "ready", "expired", "declined", "canceled"].includes(attempt?.status)) {
    const sessions = tossPaymentSessions(db);
    const filter = stringingNiceSessionFilter(String(app._id));
    if (attempt.status === "unstarted") {
      if (!await sessions.findOne(filter, { projection: { _id: 1 } })) state = "available";
      else reason = "session_mismatch";
    } else if (typeof attempt.id === "string" && /^[a-f\d]{24}$/i.test(attempt.id)) {
      const [prior, legacy] = await Promise.all([
        sessions.findOne({ ...filter, _id: new ObjectId(attempt.id) }),
        sessions.findOne({ ...filter, stringingAttemptId: { $exists: false } }, { projection: { _id: 1 } }),
      ]);
      if (!prior) reason = "missing_session";
      else if (legacy || !matchesStringingNiceSession(attempt, prior) || prior.status !== attempt.status) reason = "session_mismatch";
      else {
        const neverStarted = !attempt.tid && !attempt.approvalStartedAt && !prior.paymentKey && !prior.processingStartedAt;
        const verified = attempt.status === "ready"
          ? neverStarted && attempt.amount === app.totalPrice && !attempt.approvedAt && !attempt.cancelStartedAt &&
            !attempt.canceledAt && !attempt.resultCode && !attempt.releasedAt && !prior.confirmedPaymentSummary && !prior.niceAutoCancel
          : attempt.status === "expired" ? neverStarted
            : attempt.status === "declined"
              ? attempt.tid && attempt.resultCode && attempt.resultCode !== "0000" && attempt.approvalStartedAt &&
                prior.paymentKey === attempt.tid && prior.failureCode === "APPROVAL_DECLINED"
              : attempt.tid && attempt.canceledAt && attempt.approvedAt && attempt.cancelStartedAt &&
                prior.paymentKey === attempt.tid && prior.niceAutoCancel?.status === "succeeded";
        if (verified) state = "available";
        else reason = "session_mismatch";
      }
    }
  }
  if (state === "available" && visit) {
    const start = parsePaymentEventDate(`${app.stringDetails?.preferredDate}T${app.stringDetails?.preferredTime}:00+09:00`);
    if (!start || start.getTime() <= Date.now()) state = "visit_required";
  }
  return {
    state, reason,
    amount: Number.isSafeInteger(app.totalPrice) && app.totalPrice > 0 ? app.totalPrice : null,
    readyAttemptId: state === "available" || state === "visit_required" ? readyAttemptId : undefined,
    visit,
    preferredDate: visit && typeof app.stringDetails?.preferredDate === "string" ? app.stringDetails.preferredDate : null,
    preferredTime: visit && typeof app.stringDetails?.preferredTime === "string" ? app.stringDetails.preferredTime : null,
  };
}
