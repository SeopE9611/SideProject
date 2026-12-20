import type { Db, ObjectId } from "mongodb";
import { getStringingNiceCheckoutViews } from "@/lib/payments/nice/stringing-checkout-view";
import { stringingNeedsNicePaymentCheckFilter } from "@/lib/payments/nice/stringing-payment-policy";

const RECOVERY_LIMIT = 8;

export async function readMemberCardRecovery(db: Db, userId: ObjectId) {
  const apps = await db.collection("stringing_applications").find({
    ...stringingNeedsNicePaymentCheckFilter,
    userId,
    status: { $nin: ["draft", "취소", "취소완료", "canceled", "cancelled", "환불", "환불완료", "refunded", "거절", "반려", "rejected"] },
    paymentStatus: { $ne: "결제취소" },
  }).sort({ createdAt: -1, _id: -1 }).limit(RECOVERY_LIMIT + 1).toArray();

  const visible = apps.slice(0, RECOVERY_LIMIT);
  const views = await getStringingNiceCheckoutViews(db, visible);
  return {
    hasMore: apps.length > RECOVERY_LIMIT,
    applications: visible.flatMap((app, index) => {
      const checkout = views[index];
      if (!checkout || checkout.state === "paid" || checkout.state === "canceled") return [];
      return [{
        id: String(app._id),
        intentId: app.niceSubmissionIntentId ? String(app.niceSubmissionIntentId) : null,
        createdAt: app.createdAt instanceof Date && Number.isFinite(app.createdAt.getTime()) ? app.createdAt.toISOString() : null,
        amount: checkout.amount,
        state: checkout.state,
        preferredDate: checkout.preferredDate,
        preferredTime: checkout.preferredTime,
      }];
    }),
  };
}

export type MemberCardRecoveryItem = Awaited<ReturnType<typeof readMemberCardRecovery>>["applications"][number];
