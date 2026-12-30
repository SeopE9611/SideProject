import { createHash, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";
import { normalizeCollection } from "@/app/features/stringing-applications/lib/collection";
import { guardVisitReservation } from "@/app/features/stringing-applications/lib/visitReservationGuard";
import { parsePaymentEventDate } from "@/lib/date/payment-event-date";
import { tossPaymentSessions, type TossPaymentSession, type StringingNiceAttemptStatus } from "@/lib/payments/toss/session";

export const STRINGING_PAYMENT_CHECK_REQUIRED = "결제 결과를 확인해야 합니다. 중복 결제하지 말고 신청 내역을 확인하거나 관리자에게 문의해주세요.";

export type StringingNiceAttempt = {
  id: string;
  status: StringingNiceAttemptStatus;
  orderId: string;
  amount: number;
  createdAt: Date;
  expiresAt: Date;
  releasedAt?: Date;
  tid?: string;
  approvalStartedAt?: Date;
  approvedAt?: Date;
  canceledAt?: Date;
  cancelStartedAt?: Date;
  resultCode?: string;
};

export class StringingNiceAttemptError extends Error {
  constructor(readonly code: string, message = STRINGING_PAYMENT_CHECK_REQUIRED) { super(message); }
}

export function isStringingNiceApplication(app: Document) {
  return !app.orderId && !app.rentalId && !app.packageApplied &&
    !/^(order|rental):/.test(String(app.paymentSource ?? "")) &&
    app.paymentMethod === "nicepay" && app.paymentInfo?.provider === "nicepay";
}

export function canStartStringingNiceAttempt(app: Document) {
  return isStringingNiceApplication(app) && ["검토 중", "접수완료", "작업 중"].includes(app.status) &&
    app.servicePaid === false && app.paymentStatus === "결제대기" &&
    ["결제대기", "ready"].includes(app.paymentInfo?.status) &&
    !app.paymentInfo?.tid && !app.paymentInfo?.approvedAt &&
    !app.paymentInfo?.niceSync?.pgStatus &&
    [null, undefined, "none", "rejected", "거절"].includes(app.cancelRequest?.status) &&
    !app.cancelRequest?.pgCancelClaim &&
    Number.isSafeInteger(app.totalPrice) && app.totalPrice > 0;
}

export function stringingNiceApplicationSnapshot(app: Document): Document {
  const snapshot: Document = { _id: app._id };
  for (const key of [
    "nicePaymentAttempt", "userId", "status", "orderId", "rentalId", "paymentSource", "packageApplied",
    "paymentMethod", "paymentStatus", "paymentInfo", "servicePaid", "totalPrice",
    "cancelRequest", "stringDetails", "collectionMethod", "shippingInfo", "visitSlotCount", "updatedAt",
  ]) snapshot[key] = app[key] ?? null;
  return snapshot;
}

export async function checkStringingNiceVisit(db: Db, app: Document, session: ClientSession, now: Date) {
  if (normalizeCollection(app.collectionMethod ?? app.shippingInfo?.collectionMethod ?? "") !== "visit") return;
  const date = app.stringDetails?.preferredDate;
  const time = app.stringDetails?.preferredTime;
  const start = parsePaymentEventDate(`${date}T${time}:00+09:00`);
  const slotCount = app.visitSlotCount ?? 1;
  if (!start || start <= now || !Number.isSafeInteger(slotCount) || slotCount < 1) {
    throw new StringingNiceAttemptError("VISIT_SLOT_UNAVAILABLE", "저장된 방문 예약 시간을 확인해주세요.");
  }
  await guardVisitReservation({ db, date, time, slotCount, session, excludeApplicationId: app._id });
}

export const stringingNiceSessionFilter = (applicationId: string) => ({
  provider: "nicepay" as const,
  flowType: "stringing_application" as const,
  applicationId,
});

export function matchesStringingNiceSession(
  attempt: StringingNiceAttempt, session: TossPaymentSession | null,
): session is TossPaymentSession {
  return !!session && ObjectId.isValid(attempt.id) && String(session._id) === attempt.id &&
    session.stringingAttemptId === attempt.id && session.niceOrderId === attempt.orderId &&
    session.amount === attempt.amount && session.expiresAt instanceof Date &&
    attempt.expiresAt instanceof Date && session.expiresAt.getTime() === attempt.expiresAt.getTime();
}

export function hasStringingNiceRetryEvidence(
  attempt: StringingNiceAttempt, session: TossPaymentSession, amount: number,
): boolean {
  const neverStarted = !attempt.tid && !attempt.approvalStartedAt && !session.paymentKey && !session.processingStartedAt;
  switch (attempt.status) {
    case "ready":
      return neverStarted && attempt.amount === amount && !attempt.approvedAt && !attempt.cancelStartedAt &&
        !attempt.canceledAt && !attempt.resultCode && !attempt.releasedAt && !session.confirmedPaymentSummary && !session.niceAutoCancel;
    case "expired":
      return neverStarted;
    case "declined":
      return Boolean(attempt.tid && attempt.resultCode && attempt.resultCode !== "0000" && attempt.approvalStartedAt &&
        session.paymentKey === attempt.tid && session.failureCode === "APPROVAL_DECLINED");
    case "canceled":
      return Boolean(attempt.tid && attempt.canceledAt && attempt.approvedAt && attempt.cancelStartedAt &&
        session.paymentKey === attempt.tid && session.niceAutoCancel?.status === "succeeded");
    default:
      return false;
  }
}

export async function saveStringingNiceAttempt(
  db: Db, session: ClientSession, application: Document, next: StringingNiceAttempt,
  applicationFields: Document = {},
) {
  const saved = await db.collection("stringing_applications").updateOne(
    stringingNiceApplicationSnapshot(application),
    { $set: { ...applicationFields, nicePaymentAttempt: next, updatedAt: new Date() } },
    { session },
  );
  if (!saved.acknowledged || saved.matchedCount !== 1) throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
}

export async function saveStringingNiceSession(
  db: Db, session: ClientSession, current: TossPaymentSession, fields: Partial<TossPaymentSession>,
) {
  const saved = await tossPaymentSessions(db).updateOne(
    { ...stringingNiceSessionFilter(String(current.applicationId)), _id: current._id,
      status: current.status, stringingAttemptId: current.stringingAttemptId, niceOrderId: current.niceOrderId,
      ...(fields.status === "approving" ? { expiresAt: { $gt: new Date() }, $expr: { $gt: ["$expiresAt", "$$NOW"] } } : {}) },
    { $set: { ...fields, updatedAt: new Date() } }, { session },
  );
  if (!saved.acknowledged || saved.matchedCount !== 1) throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
}

// NICEPAY REST v1 Server 승인 매뉴얼의 인증 응답·거래 응답 서명 규칙을 사용한다.
export function verifyStringingNiceSignature(signature: string, material: string) {
  if (!/^[a-f\d]{64}$/i.test(signature)) return false;
  const expected = createHash("sha256").update(material, "utf8").digest();
  return timingSafeEqual(Buffer.from(signature, "hex"), expected);
}

export function verifiedStringingNiceResult(
  raw: Record<string, string>, attempt: Pick<StringingNiceAttempt, "tid" | "orderId" | "amount">, secretKey: string,
) {
  if (!/^[A-Z\d]{4}$/i.test(raw.resultCode ?? "") || !raw.tid ||
      (attempt.tid && raw.tid !== attempt.tid) || raw.orderId !== attempt.orderId ||
      raw.amount !== String(attempt.amount) || !parsePaymentEventDate(raw.ediDate) ||
      !verifyStringingNiceSignature(raw.signature ?? "", raw.tid + raw.amount + raw.ediDate + secretKey)) return null;
  return {
    tid: raw.tid,
    code: raw.resultCode,
    status: raw.status === "cancelled" ? "canceled" : raw.status,
    paidAt: parsePaymentEventDate(raw.paidAt),
    failedAt: parsePaymentEventDate(raw.failedAt),
    canceledAt: parsePaymentEventDate(raw.cancelledAt),
    balance: raw.balanceAmt,
  };
}
