import type { Document, Filter } from "mongodb";
import { mongoPaymentEventDate, parsePaymentEventDate } from "@/lib/date/payment-event-date";

const LINKED_PAYMENT_SOURCE = /^\s*(order|rental):/;
const VALID_IDENTIFIER = /^\S(?:.*\S)?$/;
const PAID_INFO_STATUS = ["결제완료", "paid"];
const CLEAR_PG_STATUS = [null, undefined, "paid"];
const CLEAR_CANCEL_REQUEST = [null, undefined, "none", "rejected", "거절"];
const WORK_STATUSES = ["접수완료", "작업 중", "교체완료"];

export const STRINGING_PAYMENT_REQUIRED_MESSAGE = "카드 결제 승인을 확인한 뒤 작업을 진행해주세요.";

export function isStandaloneNiceStringing(app: Document) {
  return !app.orderId && !app.rentalId && !app.packageApplied &&
    !LINKED_PAYMENT_SOURCE.test(String(app.paymentSource ?? "")) &&
    (app.paymentMethod === "nicepay" || app.paymentInfo?.provider === "nicepay" || app.nicePaymentAttempt != null);
}

export function needsStringingNicePaymentCheck(app: Document) {
  if (!isStandaloneNiceStringing(app)) return false;
  const info = app.paymentInfo;
  const attempt = app.nicePaymentAttempt;
  const approvedAt = parsePaymentEventDate(info?.approvedAt);
  if (app.servicePaid !== true || app.paymentStatus !== "결제완료" ||
      info?.provider !== "nicepay" || !PAID_INFO_STATUS.includes(info.status) ||
      !CLEAR_PG_STATUS.includes(info.niceSync?.pgStatus) ||
      info.niceSync?.cancelHistory || info.niceSync?.canceledAt ||
      !CLEAR_CANCEL_REQUEST.includes(app.cancelRequest?.status) || app.cancelRequest?.pgCancelClaim ||
      typeof info.tid !== "string" || !VALID_IDENTIFIER.test(info.tid) ||
      typeof info.rawSummary?.orderId !== "string" || !VALID_IDENTIFIER.test(info.rawSummary.orderId) ||
      !Number.isSafeInteger(app.totalPrice) || app.totalPrice <= 0 ||
      info.rawSummary.totalAmount !== app.totalPrice || !approvedAt) return true;
  return attempt != null && (attempt.status !== "approved" || attempt.resultCode !== "0000" ||
    attempt.tid !== info.tid || attempt.orderId !== info.rawSummary.orderId || attempt.amount !== app.totalPrice ||
    parsePaymentEventDate(attempt.approvedAt)?.getTime() !== approvedAt.getTime());
}

export function getNiceStringingPaymentLabel(app: Document) {
  if (!isStandaloneNiceStringing(app)) return null;
  const attempt = app.nicePaymentAttempt;
  const sync = app.paymentInfo?.niceSync;
  if ((app.paymentStatus === "결제취소" && sync?.pgStatus === "canceled" && parsePaymentEventDate(sync.canceledAt)) ||
      (attempt?.status === "canceled" && parsePaymentEventDate(attempt.canceledAt))) return "PG 취소 확인";
  if (!needsStringingNicePaymentCheck(app)) return "결제완료";
  switch (attempt?.status) {
    case "unstarted": return "카드 결제 미시도";
    case "ready": return "카드 결제 진행 대기";
    case "approving": return "PG 승인 처리 중";
    case "expired": return "승인 전 결제 시도 종료";
    case "declined": return "PG 승인 거절";
    default: return "PG 승인 확인 필요";
  }
}

export function isStringingWorkStatus(status: string) {
  return WORK_STATUSES.includes(status);
}

// 운영 집계에서 상세/상태 변경과 같은 승인 증거를 검사한다.
const verifiedApproval: Filter<Document> = {
  servicePaid: true, paymentStatus: "결제완료", "paymentInfo.provider": "nicepay",
  "paymentInfo.status": { $in: PAID_INFO_STATUS }, "paymentInfo.niceSync.pgStatus": { $in: [null, "paid"] },
  "paymentInfo.niceSync.cancelHistory": null, "paymentInfo.niceSync.canceledAt": null,
  "cancelRequest.status": { $in: [null, "none", "rejected", "거절"] }, "cancelRequest.pgCancelClaim": null,
  "paymentInfo.tid": VALID_IDENTIFIER, "paymentInfo.rawSummary.orderId": VALID_IDENTIFIER,
  totalPrice: { $type: "number", $gt: 0, $lte: Number.MAX_SAFE_INTEGER },
  $expr: { $and: [
    { $eq: ["$paymentInfo.rawSummary.totalAmount", "$totalPrice"] },
    { $eq: [{ $mod: [{ $convert: { input: "$totalPrice", to: "double", onError: 0, onNull: 0 } }, 1] }, 0] },
    { $ne: [mongoPaymentEventDate("$paymentInfo.approvedAt"), null] },
  ] },
  $or: [
    { nicePaymentAttempt: null },
    {
      "nicePaymentAttempt.status": "approved", "nicePaymentAttempt.resultCode": "0000",
      $expr: { $and: [
        { $eq: ["$nicePaymentAttempt.tid", "$paymentInfo.tid"] },
        { $eq: ["$nicePaymentAttempt.orderId", "$paymentInfo.rawSummary.orderId"] },
        { $eq: ["$nicePaymentAttempt.amount", "$totalPrice"] },
        { $eq: [mongoPaymentEventDate("$nicePaymentAttempt.approvedAt"), mongoPaymentEventDate("$paymentInfo.approvedAt")] },
      ] },
    },
  ],
};

export const stringingNeedsNicePaymentCheckFilter: Filter<Document> = {
  orderId: { $in: [null, ""] }, rentalId: { $in: [null, ""] }, packageApplied: { $ne: true },
  paymentSource: { $not: LINKED_PAYMENT_SOURCE },
  $or: [{ paymentMethod: "nicepay" }, { "paymentInfo.provider": "nicepay" }, { nicePaymentAttempt: { $ne: null } }],
  $nor: [verifiedApproval],
};
