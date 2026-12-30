import { createHmac, timingSafeEqual } from "node:crypto";
import { ObjectId, type Db, type Document } from "mongodb";
import type { TossPaymentSession } from "@/lib/payments/toss/session";

export const ORDER_IDEMPOTENCY_CONFLICT = "ORDER_IDEMPOTENCY_CONFLICT";
export const GUEST_ORDER_RECOVERY_HEADER = "Guest-Order-Recovery";
const GUEST_RECOVERY_TTL_MS = 15 * 60 * 1000;
const OBJECT_ID = /^[a-f0-9]{24}$/i;

export type OrderPaymentContext = {
  provider: "nicepay" | "toss";
  flow: "checkout_order" | "racket_order";
  sessionId: string;
  orderId: string;
  userId: string | null;
  paymentKey: string;
  amount: number;
};

export type OrderRecoveryRecord = {
  intent: string;
  guestProof?: string;
  guestExpiresAt?: Date;
  payment?: string;
};

export function isReservedOrderKey(key: string) {
  return /^(?:nice|toss|apps-in-toss):/i.test(key.trim());
}

export function hasOrderOwner(order: Document, userId: string | null) {
  if (userId === null) {
    return order.userId === null || (order.userId === undefined && Boolean(order.guestInfo));
  }

  return OBJECT_ID.test(userId) &&
    (typeof order.userId === "string" || order.userId instanceof ObjectId) &&
    String(order.userId).toLowerCase() === userId.toLowerCase();
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, child]) => [key, canonicalize(child)]));
}

function digest(purpose: string, value: unknown) {
  const secret = process.env.ORDER_ACCESS_TOKEN_SECRET || process.env.REFRESH_TOKEN_SECRET;
  if (!secret) throw new Error("ORDER_RECOVERY_SECRET_MISSING");
  return createHmac("sha256", secret).update(JSON.stringify([purpose, canonicalize(value)])).digest("hex");
}

function matchesDigest(saved: unknown, expected: string | undefined) {
  return typeof saved === "string" && /^[0-9a-f]{64}$/.test(saved) && Boolean(expected &&
    timingSafeEqual(Buffer.from(saved, "hex"), Buffer.from(expected, "hex")));
}

export function orderPaymentKey(payment: Pick<OrderPaymentContext, "provider" | "flow" | "orderId">) {
  const provider = payment.provider === "nicepay" ? "nice" : "toss";
  return `${provider}:${payment.flow === "racket_order" ? "racket:" : ""}${payment.orderId}`;
}

export function orderPaymentContext(
  session: TossPaymentSession,
  provider: OrderPaymentContext["provider"],
  paymentKey: string,
): OrderPaymentContext | null {
  const orderId = provider === "nicepay" ? session.niceOrderId : session.tossOrderId;
  if (!session._id || !orderId || !paymentKey || !Number.isSafeInteger(session.amount) ||
    (session.provider && session.provider !== provider) ||
    (session.flowType !== "checkout_order" && session.flowType !== "racket_order") ||
    (session.userId !== null && !OBJECT_ID.test(session.userId))) return null;
  return {
    provider, flow: session.flowType, sessionId: String(session._id), orderId,
    userId: session.userId, paymentKey, amount: session.amount,
  };
}

function paymentDigest(payment: OrderPaymentContext) {
  return digest("order-payment-v1", payment);
}

export function createOrderRecovery(
  idemKey: string,
  intent: unknown,
  guestProof: string | null,
  payment?: OrderPaymentContext,
): OrderRecoveryRecord {
  return {
    intent: digest("order-intent-v1", [idemKey, intent]),
    ...(guestProof && /^[a-f0-9]{64}$/.test(guestProof) ? {
      guestProof: digest("guest-order-proof-v1", [idemKey, guestProof]),
      guestExpiresAt: new Date(Date.now() + GUEST_RECOVERY_TTL_MS),
    } : {}),
    ...(payment ? { payment: paymentDigest(payment) } : {}),
  };
}

export function canRecoverOrder(
  order: Document,
  userId: string | null,
  recovery: OrderRecoveryRecord,
  hasGuestAccess: () => boolean,
) {
  const saved = order.idemRecovery;
  if (!hasOrderOwner(order, userId) || !matchesDigest(saved?.intent, recovery.intent)) return false;
  if (recovery.payment) return matchesDigest(saved?.payment, recovery.payment);
  if (saved?.payment) return false;
  if (userId !== null || hasGuestAccess()) return true;
  return saved?.guestExpiresAt instanceof Date && saved.guestExpiresAt.getTime() > Date.now() &&
    matchesDigest(saved.guestProof, recovery.guestProof);
}

export async function findPaymentOrder(
  db: Db,
  payment: OrderPaymentContext,
  linkedOrderId?: string | null,
  session?: import("mongodb").ClientSession,
) {
  const order = await db.collection("orders").findOne({ idemKey: orderPaymentKey(payment) }, { session });
  if (!order) return { state: "missing" } as const;
  if (!hasOrderOwner(order, payment.userId) || (linkedOrderId && String(order._id) !== linkedOrderId)) {
    return { state: "conflict" } as const;
  }
  const info = order.paymentInfo;
  const recordedAmount = info?.rawSummary?.totalAmount;
  const isNiceCheckout = payment.provider === "nicepay" && payment.flow === "checkout_order";
  // 일반 NICEPAY는 기존 승인 시 서버 계산 금액을 두 필드에 보존했다.
  const matchesAmount = isNiceCheckout
    ? payment.amount > 0 &&
      (recordedAmount === undefined
        ? info?.total === payment.amount && order.totalPrice === payment.amount
        : recordedAmount === payment.amount &&
          (info?.total === undefined || info.total === payment.amount) &&
          (order.totalPrice === undefined || order.totalPrice === payment.amount))
    : Number(recordedAmount) === payment.amount;
  const paid = order.paymentStatus === "결제완료" &&
    (payment.provider === "nicepay" ? info?.provider === "nicepay" && info?.tid === payment.paymentKey
      : info?.provider === "tosspayments" && info?.paymentKey === payment.paymentKey) &&
    info?.rawSummary?.orderId === payment.orderId &&
    matchesAmount;
  const binding = order.idemRecovery?.payment;
  if (binding ? !matchesDigest(binding, paymentDigest(payment)) : !paid) {
    return { state: "conflict" } as const;
  }
  return { state: "matched", order, paid } as const;
}
