import type { NicePurchaseIntent } from "@/lib/payments/nice/purchase-intent";
import { ObjectId, type Db } from "mongodb";

export type PaymentProvider = "toss" | "nicepay";

export type StringingNiceAttemptStatus =
  | "ready" | "expired" | "approving" | "approval_unknown" | "declined"
  | "approved_unapplied" | "cancel_pending" | "cancel_failed" | "cancel_unknown" | "canceled" | "approved";

export type TossPaymentSessionStatus =
  | StringingNiceAttemptStatus
  | "processing"
  | "failed"
  | "confirm_succeeded_order_failed"
  | "approve_succeeded_order_failed"
  | "approve_succeeded_auto_cancel_succeeded"
  | "approve_succeeded_auto_cancel_failed";

export type TossPaymentFlowType =
  | "checkout_order"
  | "package_order"
  | "racket_order"
  | "rental_order"
  | "stringing_application"
  | "private_payment";

export type TossPaymentFailureStage =
  | "session_expired_before_confirm"
  | "confirm_payment"
  | "approve_payment"
  | "verify_auth"
  | "create_order_after_confirm"
  | "create_order_after_approve"
  | "save_package_approval"
  | "load_package_after_approve"
  | "insert_package_after_approve"
  | "apply_package_and_pass_after_approve"
  | "finalize_package_session"
  | "net_cancel_required";

export type TossPaymentSession = {
  _id?: ObjectId;
  provider?: PaymentProvider;
  tossOrderId?: string;
  niceOrderId?: string;
  amount: number;
  status: TossPaymentSessionStatus;
  flowType: TossPaymentFlowType;
  guardedProductIds?: ObjectId[];
  checkoutPayload?: Record<string, unknown>;
  privatePaymentId?: string | null;
  privatePaymentPayload?: {
    title: string;
    amount: number;
    buyerInfo?: { name?: string; phone?: string; email?: string } | null;
  };

  packagePayload?: {
    packageId: string;
    serviceInfo: {
      name: string;
      phone: string;
      email: string;
      serviceRequest?: string;
    };
  };

  rentalPayload?: {
    racketId: string;
    days: 7 | 15 | 30;
    pointsToUse?: number;
    servicePickupMethod?: "SELF_SEND" | "SHOP_VISIT" | "delivery" | "pickup";
    payment?: {
      method?: "nicepay" | "bank_transfer";
      bank?: string;
      depositor?: string;
    } | null;
    shipping?: Record<string, unknown> | null;
    refundAccount?: {
      bank?: string;
      account?: string;
      holder?: string;
    } | null;
    stringing?: {
      requested?: boolean;
      stringId?: string;
    } | null;
    stringingApplicationInput?: Record<string, unknown> | null;
    guestInfo?: {
      name?: string;
      email?: string;
      phone?: string;
    } | null;
  };
  racketPayload?: {
    racketId: string;
    items: Array<{ productId: string; quantity: number; kind: "racket" }>;
    shippingInfo: {
      name: string;
      phone: string;
      address: string;
      addressDetail: string;
      postalCode: string;
      depositor: string;
      deliveryRequest: string;
      shippingMethod: "courier" | "visit";
    };
    servicePickupMethod: "courier" | "visit";
    shippingFee: number;
    totalPrice: number;
    paymentInfo: {
      bank?: string;
    };
    guestInfo?: {
      name?: string;
      email?: string;
      phone?: string;
    } | null;
  };
  userId: string | null;
  guestInfo?: {
    name?: string;
    email?: string;
    phone?: string;
  } | null;
  mongoOrderId?: string | null;
  applicationId?: string | null;
  stringingAttemptId?: string;
  paymentKey?: string | null;
  processingStartedAt?: Date;
  failureStage?: TossPaymentFailureStage;
  failureCode?: string;
  failureMessage?: string;
  confirmedPaymentSummary?: {
    orderId: string;
    method?: string;
    type?: string;
    totalAmount: number;
    approvedAt?: Date;
    card?: {
      issuerCode?: string;
      acquirerCode?: string;
      issuerName?: string;
      acquirerName?: string;
      cardName?: string;
    };
    easyPay?: { provider?: string; amount?: number };
  };
  nicePrepared?: {
    clientId: string;
    orderId: string;
    returnUrl: string;
    goodsName?: string;
  };
  nicePurchaseIntent?: NicePurchaseIntent;
  niceOrderReturnProof?: string;
  niceApprovalEvidence?: { resultCode: string | null; approvedAt?: Date };
  // 구버전 세션의 승인 복구 전용. 신규 세션에는 원본을 기록하지 않는다.
  niceApprovedRaw?: Record<string, string>;
  niceAutoCancel?: {
    attemptedAt: Date;
    resultCode: string;
    resultMsg?: string;
    status: "succeeded" | "failed" | "skipped";
  };
  createdAt: Date;
  updatedAt: Date;
  // 결제 가능 기한. 거래 근거의 삭제 기한으로 사용하지 않는다.
  expiresAt: Date;
};

export async function ensureTossPaymentSessionIndexes(db: Db) {
  await db
    .collection<TossPaymentSession>("toss_payment_sessions")
    .createIndex({ tossOrderId: 1 }, { unique: true, sparse: true });
  await db
    .collection<TossPaymentSession>("toss_payment_sessions")
    .createIndex({ niceOrderId: 1 }, { unique: true, sparse: true });
}

export function tossPaymentSessions(db: Db) {
  return db.collection<TossPaymentSession>("toss_payment_sessions");
}
