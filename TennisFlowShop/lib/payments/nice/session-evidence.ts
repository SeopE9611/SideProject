import { parsePaymentEventDate } from "@/lib/date/payment-event-date";
import type { TossPaymentSession } from "@/lib/payments/toss/session";

export function niceSessionApprovalEvidence(raw: Record<string, string>) {
  const code = (raw.resultCode || raw.ResultCode || "").trim();
  const approvedAt = parsePaymentEventDate(raw.paidAt) ?? parsePaymentEventDate(raw.approvedAt);
  return {
    resultCode: /^[a-z0-9_-]{1,32}$/i.test(code) ? code : null,
    ...(approvedAt ? { approvedAt } : {}),
  };
}

export function hasNiceSessionApprovalEvidence(session: TossPaymentSession) {
  if (session.niceApprovalEvidence) {
    return session.niceApprovalEvidence.resultCode === "0000" && Boolean(session.paymentKey);
  }
  const legacy = session.niceApprovedRaw;
  return (legacy?.resultCode || legacy?.ResultCode)?.trim() === "0000";
}
