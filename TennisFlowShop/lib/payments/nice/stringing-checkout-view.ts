import type { Document } from "mongodb";
import { normalizeCollection } from "@/app/features/stringing-applications/lib/collection";
import { isStringingCanceledStatus } from "@/lib/status/flow-status";
import { canStartStringingNiceAttempt } from "./stringing-attempt";
import { isStandaloneNiceStringing, needsStringingNicePaymentCheck } from "./stringing-payment-policy";

export type StringingNiceCheckoutView = {
  state: "available" | "check_required" | "paid" | "canceled";
  amount: number | null;
  readyAttemptId?: string;
  visit: boolean;
  preferredDate: string | null;
  preferredTime: string | null;
};

export function getStringingNiceCheckoutView(app: Document): StringingNiceCheckoutView | null {
  if (!isStandaloneNiceStringing(app) || app.status === "draft") return null;
  const attempt = app.nicePaymentAttempt;
  const readyAttemptId = attempt?.status === "ready" && typeof attempt.id === "string" && /^[a-f\d]{24}$/i.test(attempt.id)
    ? attempt.id : undefined;
  const canContinue = canStartStringingNiceAttempt(app) &&
    (["unstarted", "expired", "declined", "canceled"].includes(attempt?.status) ||
      (readyAttemptId && attempt.amount === app.totalPrice && !attempt.approvalStartedAt && !attempt.tid &&
        !attempt.approvedAt && !attempt.cancelStartedAt && !attempt.canceledAt && !attempt.resultCode && !attempt.releasedAt));
  const visit = normalizeCollection(app.collectionMethod ?? app.shippingInfo?.collectionMethod) === "visit";
  return {
    state: isStringingCanceledStatus(app.status) || app.paymentStatus === "결제취소" ? "canceled"
      : !needsStringingNicePaymentCheck(app) ? "paid"
        : canContinue ? "available" : "check_required",
    amount: Number.isSafeInteger(app.totalPrice) && app.totalPrice > 0 ? app.totalPrice : null,
    readyAttemptId: canContinue ? readyAttemptId : undefined,
    visit,
    preferredDate: visit && typeof app.stringDetails?.preferredDate === "string" ? app.stringDetails.preferredDate : null,
    preferredTime: visit && typeof app.stringDetails?.preferredTime === "string" ? app.stringDetails.preferredTime : null,
  };
}
