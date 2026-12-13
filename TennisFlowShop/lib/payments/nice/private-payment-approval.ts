import type { Filter, ObjectId } from "mongodb";
import type { TossPaymentSession } from "@/lib/payments/toss/session";

export const PRIVATE_APPROVAL_PRECLAIM = "PRIVATE_APPROVAL_PRECLAIM";

export function unresolvedPrivateApproval(paymentId: ObjectId, except?: ObjectId): Filter<TossPaymentSession> {
  return {
    ...(except ? { _id: { $ne: except } } : {}),
    provider: "nicepay",
    flowType: "private_payment",
    privatePaymentId: new RegExp(`^${paymentId.toHexString()}$`, "i"),
    $or: [
      { status: { $in: [
        "approved", "approving", "approval_unknown", "approved_unapplied", "cancel_pending", "cancel_unknown",
        "cancel_failed", "approve_succeeded_order_failed", "approve_succeeded_auto_cancel_failed",
        "approve_succeeded_auto_cancel_succeeded",
      ] } },
      { status: "processing", failureCode: { $ne: PRIVATE_APPROVAL_PRECLAIM } },
      { status: { $ne: "declined" }, paymentKey: { $type: "string" } },
      { "niceApprovalEvidence.resultCode": "0000" },
      { "niceApprovedRaw.resultCode": "0000" },
      { "niceApprovedRaw.ResultCode": "0000" },
      { confirmedPaymentSummary: { $exists: true } },
      { niceAutoCancel: { $exists: true } },
    ],
  };
}
