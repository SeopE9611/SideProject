import { ObjectId, type Db, type Document } from "mongodb";
import { tossPaymentSessions, type TossPaymentSession } from "@/lib/payments/toss/session";
import { parsePaymentEventDate } from "@/lib/date/payment-event-date";
import { normalizeCollection } from "@/app/features/stringing-applications/lib/collection";
import { isStringingCanceledStatus } from "@/lib/status/flow-status";
import { canStartStringingNiceAttempt, hasStringingNiceRetryEvidence, matchesStringingNiceSession } from "./stringing-attempt";
import { isStandaloneNiceStringing, needsStringingNicePaymentCheck } from "./stringing-payment-policy";

export type StringingNiceCheckoutView = {
  state: "available" | "visit_required" | "checking" | "check_required" | "paid" | "canceled";
  reason?: "missing_session" | "session_mismatch" | "session_unavailable";
  amount: number | null;
  readyAttemptId?: string;
  paymentWindow?: "unstarted" | "open" | "expired" | "retryable";
  paymentDeadline?: { expiresAt: string; serverTime: string; openedAt?: string };
  visit: boolean;
  preferredDate: string | null;
  preferredTime: string | null;
};

function mayReadAttempt(app: Document) {
  return canStartStringingNiceAttempt(app) &&
    ["unstarted", "ready", "expired", "declined", "canceled"].includes(app.nicePaymentAttempt?.status);
}

export async function getStringingNiceCheckoutViews(db: Db, apps: Document[]) {
  const targets = apps.filter(mayReadAttempt);
  if (!targets.length) return apps.map((app) => toCheckoutView(app));
  const unstarted = targets.filter((app) => app.nicePaymentAttempt.status === "unstarted").map((app) => String(app._id));
  const started = targets.filter((app) => app.nicePaymentAttempt.status !== "unstarted");
  const ids = started.flatMap(({ nicePaymentAttempt: attempt }) =>
    typeof attempt.id === "string" && /^[a-f\d]{24}$/i.test(attempt.id) ? [new ObjectId(attempt.id)] : []);
  try {
    const sessions = tossPaymentSessions(db);
    const filter = { provider: "nicepay" as const, flowType: "stringing_application" as const };
    const [prior, conflicts] = await Promise.all([
      ids.length ? sessions.find({ ...filter, _id: { $in: ids } }, { projection: {
        applicationId: 1, stringingAttemptId: 1, niceOrderId: 1, amount: 1, createdAt: 1, expiresAt: 1,
        status: 1, paymentKey: 1, processingStartedAt: 1, confirmedPaymentSummary: 1, niceAutoCancel: 1, failureCode: 1,
      } }).toArray() : [],
      sessions.distinct("applicationId", { ...filter, $or: [
        { applicationId: { $in: unstarted } },
        { applicationId: { $in: started.map((app) => String(app._id)) }, stringingAttemptId: { $exists: false } },
      ] }),
    ]);
    const priorById = new Map(prior.map((session) => [String(session._id), session]));
    const conflictsById = new Set(conflicts);
    return apps.map((app) => toCheckoutView(app, priorById.get(app.nicePaymentAttempt?.id), conflictsById.has(String(app._id))));
  } catch {
    return apps.map((app) => toCheckoutView(app, undefined, false, true));
  }
}

export async function getStringingNiceCheckoutView(db: Db, app: Document) {
  const [view] = await getStringingNiceCheckoutViews(db, [app]);
  return view;
}

function toCheckoutView(app: Document, prior?: TossPaymentSession, conflict = false, unavailable = false): StringingNiceCheckoutView | null {
  if (!isStandaloneNiceStringing(app) || app.status === "draft") return null;
  const attempt = app.nicePaymentAttempt;
  const readyAttemptId = attempt?.status === "ready" && typeof attempt.id === "string" && /^[a-f\d]{24}$/i.test(attempt.id)
    ? attempt.id : undefined;
  const visit = normalizeCollection(app.collectionMethod ?? app.shippingInfo?.collectionMethod) === "visit";
  let state: StringingNiceCheckoutView["state"] = isStringingCanceledStatus(app.status) || app.paymentStatus === "결제취소" ? "canceled"
    : !needsStringingNicePaymentCheck(app) ? "paid" : attempt?.status === "approving" ? "checking" : "check_required";
  let reason: StringingNiceCheckoutView["reason"];
  if (state === "check_required" && mayReadAttempt(app)) {
    if (unavailable) reason = "session_unavailable";
    else if (conflict) reason = "session_mismatch";
    else if (attempt.status === "unstarted") state = "available";
    else if (!prior) reason = "missing_session";
    else if (prior.applicationId !== String(app._id) || !matchesStringingNiceSession(attempt, prior) ||
        prior.status !== attempt.status || !hasStringingNiceRetryEvidence(attempt, prior, app.totalPrice)) reason = "session_mismatch";
    else state = "available";
  }
  const now = new Date();
  if (state === "available" && visit) {
    const start = parsePaymentEventDate(`${app.stringDetails?.preferredDate}T${app.stringDetails?.preferredTime}:00+09:00`);
    if (!start || start.getTime() <= now.getTime()) state = "visit_required";
  }
  const expiry = state === "available" && readyAttemptId && prior?.status === "ready"
    ? parsePaymentEventDate(prior.expiresAt) : null;
  const opened = expiry ? parsePaymentEventDate(prior?.createdAt) : null;
  return {
    state, reason,
    ...(state === "available" && {
      paymentWindow: attempt?.status === "unstarted" ? "unstarted"
        : expiry ? expiry > now ? "open" : "expired"
          : attempt?.status === "expired" ? "expired" : "retryable",
    }),
    ...(expiry && expiry > now ? { paymentDeadline: { expiresAt: expiry.toISOString(), serverTime: now.toISOString(), openedAt: opened?.toISOString() } } : {}),
    amount: Number.isSafeInteger(app.totalPrice) && app.totalPrice > 0 ? app.totalPrice : null,
    readyAttemptId: state === "available" || state === "visit_required" ? readyAttemptId : undefined,
    visit,
    preferredDate: visit && typeof app.stringDetails?.preferredDate === "string" ? app.stringDetails.preferredDate : null,
    preferredTime: visit && typeof app.stringDetails?.preferredTime === "string" ? app.stringDetails.preferredTime : null,
  };
}
