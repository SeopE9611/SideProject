import { createHash, timingSafeEqual } from "node:crypto";
import type { Db } from "mongodb";
import { cookies } from "next/headers";
import { hasGuestOrderRecoveryCookieAccess } from "@/lib/auth/guest-resource-access.server";
import { findPaymentOrder, orderPaymentContext } from "@/app/features/orders/api/order-recovery";
import { verifyAccessToken } from "@/lib/auth.utils";
import { hasNiceSessionApprovalEvidence } from "@/lib/payments/nice/session-evidence";
import type { TossPaymentSession } from "@/lib/payments/toss/session";

export function niceOrderReturnProof(input: {
  tid: string; orderId: string; amount: number; clientId: string; authToken: string; signature: string;
}) {
  if (!input.tid || !input.authToken || !input.signature || !input.clientId) return undefined;
  return createHash("sha256").update(JSON.stringify([
    input.tid, input.orderId, input.amount, input.clientId, input.authToken, input.signature.toLowerCase(),
  ])).digest("hex");
}

export function matchesNiceOrderApproval(
  approved: Record<string, string>, tid: string, orderId: string, amount: number,
) {
  return (approved.tid || approved.Tid || approved.TID) === tid &&
    (approved.orderId || approved.OrderId || approved.MOID) === orderId &&
    Number(approved.amount || approved.Amount || approved.Amt) === amount;
}

export async function recoverApprovedNiceOrder(
  db: Db,
  session: TossPaymentSession,
  returnProof?: string,
) {
  if (session.failureCode === "NICE_PAYMENT_STATE_CONFLICT" || !hasNiceSessionApprovalEvidence(session) || session.niceAutoCancel?.status === "succeeded") return null;
  const payment = orderPaymentContext(session, "nicepay", session.paymentKey ?? "");
  if (!payment) return null;
  const summary = session.confirmedPaymentSummary;
  if (payment.flow === "checkout_order" && summary &&
    (summary.orderId !== payment.orderId || summary.totalAmount !== payment.amount)) return null;
  const match = await findPaymentOrder(db, payment, session.mongoOrderId);
  if (match.state !== "matched" || !match.paid) return null;

  const saved = session.niceOrderReturnProof;
  const matchesReturn = session.expiresAt instanceof Date && session.expiresAt.getTime() > Date.now() &&
    saved && /^[a-f0-9]{64}$/.test(saved) && returnProof &&
    timingSafeEqual(Buffer.from(saved, "hex"), Buffer.from(returnProof, "hex"));
  const orderId = String(match.order._id);
  const cookieStore = await cookies();

  if (session.userId === null) {
    if ((process.env.GUEST_ORDER_MODE ?? "on").trim() === "off" ||
      (process.env.GUEST_ORDER_MODE ?? "on").trim() === "legacy") return null;
    if (!matchesReturn && !hasGuestOrderRecoveryCookieAccess(cookieStore, orderId)) return null;
  } else if (!matchesReturn &&
    verifyAccessToken(cookieStore.get("accessToken")?.value ?? "")?.sub !== session.userId) return null;

  return match.order;
}
