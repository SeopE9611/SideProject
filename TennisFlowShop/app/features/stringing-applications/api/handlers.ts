import { adminShippingConflictMessage, getAdminStringingShipping, isAdminStringingShippingClosed } from "@/app/features/stringing-applications/lib/admin-shipping";
import { APPLICATION_STATUSES } from "@/lib/application-status";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { resolveRequiredPassCountFromInput } from "@/app/features/stringing-applications/lib/package-pricing";
import { matchesStringingNiceSession } from "@/lib/payments/nice/stringing-attempt";
import { isMemberIntentMutation } from "@/app/features/stringing-applications/api/member-submission-intent";
import { resolvePaymentLifecycle } from "@/lib/payments/payment-lifecycle-view";
import { getStringingNiceCheckoutView } from "@/lib/payments/nice/stringing-checkout-view";
import { orderCancelSnapshot, isOrderCancellationInFlight, OrderCancelConflict } from "@/lib/orders/cancel-write-guard";
import { saveStringingParentOrder, submitStringingApplicationCore } from "@/app/features/stringing-applications/api/submit-core";
import { normalizeCollection } from "@/app/features/stringing-applications/lib/collection";
import { guardVisitReservation } from "@/app/features/stringing-applications/lib/visitReservationGuard";
import {
  getNiceStringingPaymentLabel, isStandaloneNiceStringing, isStringingWorkStatus, needsStringingNicePaymentCheck,
  STRINGING_PAYMENT_REQUIRED_MESSAGE,
} from "@/lib/payments/nice/stringing-payment-policy";
import { getCustomerTransactionPaymentStatusLabel } from "@/app/mypage/_lib/flow-display";
import {
  buildSlotSummaryForDate,
  loadStringingSettings,
  validateBookingWindow,
} from "@/app/features/stringing-applications/lib/slotEngine";
import {
  buildItemSummary,
  compactId,
  formatCollectionMethod,
  formatVisitReservation,
  maskPhone,
  previewText,
  truthyField,
} from "@/lib/admin-alerts/formatters";
import { sendAdminOperationalAlert } from "@/lib/admin-alerts/sendAdminOperationalAlert";
import {
  normalizeOrderStatus,
  normalizePaymentStatus,
  normalizeRentalAmountTotal,
} from "@/lib/admin-ops-normalize";
import { appendAdminAudit } from "@/lib/admin/appendAdminAudit";
import { getPortfolioDemoAdminMutationBlock } from "@/lib/admin/portfolio-demo-readonly.server";
import { appendAudit } from "@/lib/audit";
import {
  signApplicationAccessToken,
  verifyAccessToken,
  verifyOrderAccessToken,
  hasGuestOrderAccess,
} from "@/lib/auth.utils";
import { RefundAccountSchema } from "@/lib/cancel-request/refund-account";
import { getGuestRentalAccessClaims } from "@/lib/auth/guest-resource-access.server";
import clientPromise, { getDb } from "@/lib/mongodb";
import { normalizeOrderShippingMethod } from "@/lib/order-shipping";
import {
  resolveHistoricalOrderItemPrice,
  resolveHistoricalStringingItemPrice,
} from "@/lib/orders/historical-order-item-price";
import { revertConsumption } from "@/lib/passes.service";
import { cancelNicePaymentByTid, getNicePaymentByTid } from "@/lib/payments/nice/server";
import { tossPaymentSessions } from "@/lib/payments/toss/session";
import { createHash, randomUUID } from "node:crypto";
import { calcStringingMountingFeeByProductId } from "@/lib/pricing";
import { getEffectiveProductPrice, getProductPriceDisplayMeta } from "@/lib/product-pricing";
import {
  buildCancelRefundSubject,
  recordCancelRefundSignal,
} from "@/lib/risk/recordCancelRefundSignal";
import { normalizeEmailForSearch } from "@/lib/search-email";
import {
  findCourierCatalogItem,
  getCourierDisplayName,
  normalizeCourierCode,
} from "@/lib/shipping/courier-map";
import {
  isValidTrackingNumberLength,
  normalizeTrackingNumber,
} from "@/lib/shipping/tracking-number";
import { isOrderCanceledStatus, isOrderRefundedStatus, isStringingCanceledStatus, isStringingCompletedStatus, normalizeStatusText } from "@/lib/status/flow-status";
import { ServicePassConsumption } from "@/lib/types/pass";
import { HistoryItem, HistoryRecord } from "@/lib/types/stringing-application-db";
import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";

export const INPROGRESS_STATUSES = ["draft", "검토 중", "접수완료", "작업 중"] as const;
const ORDER_TERMINAL_STATUSES = new Set(["취소", "결제취소", "환불", "구매확정", "완료"]);
const ORDER_SHIPPING_PHASE_STATUSES = new Set(["배송중", "배송완료"]);

type ServicePickupMethod = "SELF_SEND" | "COURIER_VISIT" | "SHOP_VISIT";

function normalizeServicePickupMethod(raw: unknown): ServicePickupMethod | null {
  if (raw === "SELF_SEND" || raw === "COURIER_VISIT" || raw === "SHOP_VISIT") return raw;
  if (raw === "COURIER_PICKUP") return "COURIER_VISIT";
  if (raw === "VISIT") return "SHOP_VISIT";
  return null;
}

function toCollectionMethodFromServicePickup(
  raw: unknown,
): "self_ship" | "courier_pickup" | "visit" {
  const pickup = normalizeServicePickupMethod(raw);
  if (pickup === "SHOP_VISIT") return "visit";
  if (pickup === "COURIER_VISIT") return "courier_pickup";
  return "self_ship";
}
type CancelStatus = "none" | "requested" | "approved" | "rejected";
type LinkedPaymentSource = "order" | "rental" | "application" | "package" | null;

type LinkedTransactionStatusSummary = {
  id: string;
  source: "order" | "rental";
  status: string | null;
  paymentStatus: string | null;
  paymentStatusLabel: string;
  paymentMethod: string | null;
  paymentProvider: string | null;
  totalAmount: number | null;
};

type LinkedPaymentPayload = {
  source: LinkedPaymentSource;
  status: string | null;
  method: string | null;
  provider: string | null;
  easyPayProvider?: string | null;
  tid?: string | null;
  bank?: string | null;
  depositor?: string | null;
  cardDisplayName?: string | null;
  cardCompany?: string | null;
  cardLabel?: string | null;
  approvedAt?: string | null;
  niceSync?: {
    lastSyncedAt?: string | null;
    pgStatus?: string | null;
    source?: string | null;
    resultCode?: string | null;
    resultMsg?: string | null;
    canceledAt?: string | null;
    cancelAmount?: number | null;
  } | null;
  rawSummary?: {
    orderId?: string | null;
    resultCode?: string | null;
    resultMsg?: string | null;
    goodsName?: string | null;
  } | null;
};

function buildStringingAlertSummary(app: any) {
  const details = app?.stringDetails ?? {};
  const lineSummary = Array.isArray(details.lines)
    ? details.lines
        .slice(0, 3)
        .map((line: any) =>
          [
            line?.racketType,
            line?.stringName,
            [line?.tensionMain, line?.tensionCross].filter(Boolean).join("/"),
          ]
            .filter(Boolean)
            .join(" · "),
        )
        .filter(Boolean)
        .join("\n")
    : "";
  return lineSummary || buildItemSummary(app?.stringItems) || details.racketType || "";
}

function buildStringingAlertFields(
  app: any,
  fallback: any,
  guestOrderId?: string | null,
  guestRentalId?: string | null,
) {
  const details = app?.stringDetails ?? {};
  const paymentInfo = app?.paymentInfo ?? {};
  const orderId = app?.orderId || fallback?.orderId || guestOrderId;
  const rentalId = app?.rentalId || fallback?.rentalId || guestRentalId;
  const isBankTransfer = /무통장|계좌|bank|transfer/i.test(String(paymentInfo.method ?? ""));
  return [
    truthyField(
      "신청자명",
      app?.name ||
        app?.guestName ||
        app?.userSnapshot?.name ||
        fallback?.name ||
        fallback?.customerName,
    ),
    truthyField(
      "연락처",
      maskPhone(app?.phone || app?.contactPhone || app?.shippingInfo?.phone || fallback?.phone),
    ),
    {
      name: "접수 방식",
      value:
        formatCollectionMethod(
          app?.collectionMethod ||
            app?.shippingInfo?.collectionMethod ||
            fallback?.serviceType ||
            fallback?.pickupMethod,
        ) || "확인 필요",
    },
    {
      name: "방문 예약",
      value: formatVisitReservation(
        details.preferredDate ?? fallback?.preferredDate ?? fallback?.date,
        details.preferredTime ?? fallback?.preferredTime ?? fallback?.time,
        app?.visitDurationMinutes,
        app?.visitSlotCount,
      ),
    },
    truthyField("라켓/스트링", buildStringingAlertSummary(app)),
    truthyField(
      "패키지",
      app?.packageApplied
        ? `패키지 사용${app?.packageRedeemedAt ? ` · ${String(app.packageRedeemedAt)}` : ""}`
        : "",
    ),
    truthyField("결제상태", app?.paymentStatus),
    truthyField(
      "결제수단",
      [
        paymentInfo.method,
        isBankTransfer ? paymentInfo.bank : "",
        isBankTransfer ? paymentInfo.depositor : "",
      ]
        .filter(Boolean)
        .join(" · "),
    ),
    truthyField("요청사항", previewText(details.requirements, 100)),
    {
      name: "연결 여부",
      value: orderId
        ? `주문 연결 ${compactId(orderId)}`
        : rentalId
          ? `대여 연결 ${compactId(rentalId)}`
          : "단독 신청",
    },
  ].filter(Boolean) as Array<{ name: string; value: string }>;
}

function normalizeCancelStatus(raw: any): CancelStatus {
  const v = typeof raw === "string" ? raw.trim() : "";
  if (!v) return "none";
  if (v === "요청") return "requested";
  if (v === "승인") return "approved";
  if (v === "거절") return "rejected";
  if (v === "requested" || v === "approved" || v === "rejected" || v === "none") return v;
  return "none";
}

function toReasonPreview(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

function maskRefundAccount(account: any) {
  if (!account || typeof account !== "object") return null;
  const digits = String(account.accountNumber ?? "").replace(/\D/g, "");
  return {
    bankLabel: typeof account.bankLabel === "string" ? account.bankLabel : null,
    holder: typeof account.holder === "string" ? account.holder : null,
    accountLast4: digits ? digits.slice(-4) : null,
  };
}

function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return null;
}

function nullableTrim(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function toNullableFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeLinkedPaymentStatus(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const original = raw.trim();
  if (!original) return null;
  const normalized = original.toLowerCase();

  if (["결제완료", "paid", "done", "approved", "success"].includes(normalized)) return "결제완료";
  if (["결제대기", "ready", "pending", "waiting"].includes(normalized)) return "결제대기";
  if (["결제취소", "취소", "cancelled", "canceled"].includes(normalized)) return "결제취소";
  if (["결제실패", "실패", "failed", "failure"].includes(normalized)) return "결제실패";

  return original;
}

function buildLinkedTransactionStatusSummary(
  source: "order" | "rental",
  doc: any,
): LinkedTransactionStatusSummary {
  const paymentInfo = doc?.paymentInfo ?? {};
  const paymentStatus = nullableTrim(doc?.paymentStatus) ?? nullableTrim(paymentInfo?.status);
  const paymentMethod = nullableTrim(paymentInfo?.method) ?? nullableTrim(doc?.paymentMethod);
  const paymentProvider = nullableTrim(paymentInfo?.provider) ?? nullableTrim(doc?.paymentProvider);
  const totalAmount =
    source === "order"
      ? (toNullableFiniteNumber(doc?.totalPrice) ??
        toNullableFiniteNumber(doc?.total) ??
        toNullableFiniteNumber(doc?.finalAmount) ??
        toNullableFiniteNumber(doc?.totalAmount))
      : normalizeRentalAmountTotal(doc);

  return {
    id: String(doc?._id ?? ""),
    source,
    status: nullableTrim(doc?.status),
    paymentStatus: normalizeLinkedPaymentStatus(paymentStatus),
    paymentStatusLabel: getCustomerTransactionPaymentStatusLabel({
      paymentStatus,
      paymentMethod,
      paymentProvider,
      totalPrice: totalAmount,
    }),
    paymentMethod,
    paymentProvider,
    totalAmount,
  };
}

function buildLinkedPaymentFromDoc(
  source: Exclude<LinkedPaymentSource, "application" | "package" | null>,
  doc: any,
): LinkedPaymentPayload {
  const paymentInfo = (doc as any)?.paymentInfo ?? {};
  const niceSyncRaw = paymentInfo?.niceSync;
  const paymentStatus = nullableTrim(doc?.paymentStatus) ?? nullableTrim(paymentInfo?.status);
  const normalizedStatus = normalizeLinkedPaymentStatus(paymentStatus);

  return {
    source,
    status: normalizedStatus,
    method: nullableTrim(paymentInfo?.method) ?? nullableTrim(doc?.paymentMethod),
    provider: nullableTrim(paymentInfo?.provider) ?? nullableTrim(doc?.paymentProvider),
    easyPayProvider:
      typeof paymentInfo?.easyPayProvider === "string" ? paymentInfo.easyPayProvider : null,
    tid: typeof paymentInfo?.tid === "string" ? paymentInfo.tid : null,
    bank: typeof paymentInfo?.bank === "string" ? paymentInfo.bank : null,
    depositor: typeof paymentInfo?.depositor === "string" ? paymentInfo.depositor : null,
    cardDisplayName:
      typeof paymentInfo?.cardDisplayName === "string" ? paymentInfo.cardDisplayName : null,
    cardCompany: typeof paymentInfo?.cardCompany === "string" ? paymentInfo.cardCompany : null,
    cardLabel: typeof paymentInfo?.cardLabel === "string" ? paymentInfo.cardLabel : null,
    approvedAt: toIsoOrNull(paymentInfo?.approvedAt),
    niceSync: niceSyncRaw
      ? {
          lastSyncedAt: toIsoOrNull(niceSyncRaw.lastSyncedAt),
          pgStatus: typeof niceSyncRaw.pgStatus === "string" ? niceSyncRaw.pgStatus : null,
          source: typeof niceSyncRaw.source === "string" ? niceSyncRaw.source : null,
          resultCode: typeof niceSyncRaw.resultCode === "string" ? niceSyncRaw.resultCode : null,
          resultMsg: typeof niceSyncRaw.resultMsg === "string" ? niceSyncRaw.resultMsg : null,
          canceledAt: toIsoOrNull(niceSyncRaw.canceledAt),
          cancelAmount:
            typeof niceSyncRaw.cancelAmount === "number" ? niceSyncRaw.cancelAmount : null,
        }
      : null,
    rawSummary: paymentInfo?.rawSummary
      ? {
          orderId:
            typeof paymentInfo.rawSummary.orderId === "string"
              ? paymentInfo.rawSummary.orderId
              : null,
          resultCode:
            typeof paymentInfo.rawSummary.resultCode === "string"
              ? paymentInfo.rawSummary.resultCode
              : null,
          resultMsg:
            typeof paymentInfo.rawSummary.resultMsg === "string"
              ? paymentInfo.rawSummary.resultMsg
              : null,
          goodsName:
            typeof paymentInfo.rawSummary.goodsName === "string"
              ? paymentInfo.rawSummary.goodsName
              : null,
        }
      : null,
  };
}

type StringingCancelPaymentContext = {
  packageApplied: boolean;
  status: string | null;
  provider: string;
};

type AdminCancelRefundContext = {
  paymentStatusAtCancel: string | null;
  paymentMethodAtCancel: string | null;
  paymentProviderAtCancel: string | null;
  refundRequired: boolean;
  refundMethod:
    | "package_restore"
    | "nicepay_cancel_required"
    | "nicepay_cancelled"
    | "manual_bank_refund_required"
    | "none"
    | "manual_review_required";
  refundNote: string;
};

function normalizePaymentProvider(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase();
}

function resolveAdminCancelRefundContext(appDoc: any): AdminCancelRefundContext {
  const packageApplied = Boolean(appDoc?.packageApplied || appDoc?.packageInfo?.applied);
  const paymentInfo = appDoc?.paymentInfo ?? {};
  const paymentStatusAtCancel =
    normalizeLinkedPaymentStatus(appDoc?.paymentStatus ?? paymentInfo?.status) ??
    (typeof appDoc?.paymentStatus === "string" && appDoc.paymentStatus.trim()
      ? appDoc.paymentStatus.trim()
      : null);
  const paymentMethodAtCancel =
    typeof appDoc?.paymentMethod === "string" && appDoc.paymentMethod.trim()
      ? appDoc.paymentMethod.trim()
      : typeof paymentInfo?.method === "string" && paymentInfo.method.trim()
        ? paymentInfo.method.trim()
        : null;
  const paymentProviderAtCancel =
    typeof paymentInfo?.provider === "string" && paymentInfo.provider.trim()
      ? paymentInfo.provider.trim()
      : typeof appDoc?.paymentProvider === "string" && appDoc.paymentProvider.trim()
        ? appDoc.paymentProvider.trim()
        : null;

  if (packageApplied) {
    return {
      paymentStatusAtCancel,
      paymentMethodAtCancel,
      paymentProviderAtCancel,
      refundRequired: false,
      refundMethod: "package_restore",
      refundNote: "패키지 사용 회차 복원 대상입니다.",
    };
  }

  if (paymentStatusAtCancel !== "결제완료") {
    return {
      paymentStatusAtCancel,
      paymentMethodAtCancel,
      paymentProviderAtCancel,
      refundRequired: false,
      refundMethod: "none",
      refundNote: "결제 전 상태로 별도 환불 처리는 필요하지 않습니다.",
    };
  }

  const paymentMethod = normalizePaymentProvider(paymentMethodAtCancel);
  const paymentProvider = normalizePaymentProvider(paymentProviderAtCancel);
  const paymentText = `${paymentMethod} ${paymentProvider} ${normalizePaymentProvider(paymentInfo?.tid)} ${normalizePaymentProvider(paymentInfo?.cardCompany)} ${normalizePaymentProvider(paymentInfo?.cardLabel)}`;

  if (
    paymentProvider === "nicepay" ||
    paymentMethod === "nicepay" ||
    paymentText.includes("card") ||
    paymentText.includes("카드")
  ) {
    return {
      paymentStatusAtCancel,
      paymentMethodAtCancel,
      paymentProviderAtCancel,
      refundRequired: true,
      refundMethod: "nicepay_cancel_required",
      refundNote: "NICEPAY 결제취소 연동 확인 대상입니다.",
    };
  }

  if (
    paymentMethod.includes("bank") ||
    paymentMethod.includes("무통장") ||
    paymentMethod.includes("계좌") ||
    paymentProvider.includes("bank") ||
    paymentProvider.includes("은행")
  ) {
    return {
      paymentStatusAtCancel,
      paymentMethodAtCancel,
      paymentProviderAtCancel,
      refundRequired: true,
      refundMethod: "manual_bank_refund_required",
      refundNote: "수동 환불 처리가 별도로 필요합니다.",
    };
  }

  return {
    paymentStatusAtCancel,
    paymentMethodAtCancel,
    paymentProviderAtCancel,
    refundRequired: true,
    refundMethod: "manual_review_required",
    refundNote: "결제수단 확인 후 환불 필요 여부를 수동 검토해야 합니다.",
  };
}

function isStandaloneStringingApplication(appDoc: any): boolean {
  const paymentSource = String(appDoc?.paymentSource ?? "").trim();
  return (
    !appDoc?.orderId &&
    !appDoc?.rentalId &&
    !paymentSource.startsWith("order:") &&
    !paymentSource.startsWith("rental:")
  );
}

function pickStandaloneStringingNiceOrderId(appDoc: any): string {
  const paymentInfo = appDoc?.paymentInfo ?? {};
  return String(
    paymentInfo?.rawSummary?.orderId ??
      paymentInfo?.orderId ??
      appDoc?.niceOrderId ??
      appDoc?.paymentOrderId ??
      "",
  ).trim();
}

function buildApprovedStringingCancelRequest(params: {
  appDoc: any;
  now: Date;
  adminUserId: string;
  mode: "request_approve" | "admin_direct";
  reason?: string;
}) {
  const existingReq = params.appDoc?.cancelRequest ?? {};
  if (params.mode === "admin_direct") {
    return {
      ...existingReq,
      status: "approved" as const,
      reasonCode: "관리자 직접 취소",
      reasonText: params.reason ?? "",
      requestedAt: existingReq.requestedAt ?? params.now,
      processedAt: params.now,
      handledAt: params.now,
      processedByAdminId: params.adminUserId,
      approvedAt: params.now,
    };
  }

  return {
    ...existingReq,
    status: "approved" as const,
    reasonCode: existingReq.reasonCode ?? "기타",
    reasonText: existingReq.reasonText ?? "",
    requestedAt: existingReq.requestedAt ?? params.now,
    processedAt: params.now,
    handledAt: params.now,
    processedByAdminId: params.adminUserId,
    approvedAt: params.now,
  };
}

function requiresStandaloneNiceCancellation(appDoc: Document): boolean {
  return isStandaloneStringingApplication(appDoc) &&
    normalizePaymentProvider(appDoc.paymentInfo?.provider) === "nicepay" &&
    Boolean(String(appDoc.paymentInfo?.tid ?? "").trim()) &&
    appDoc.paymentStatus === "결제완료";
}

function isStandaloneNiceCancelLocked(appDoc: Document): boolean {
  const claim = appDoc.cancelRequest?.pgCancelClaim;
  return ["processing", "needs_reconciliation", "pg_canceled"].includes(claim?.status) ||
    Boolean(claim?.postAttemptedAt) || hasUnresolvedStringingNiceApproval(appDoc);
}

function hasUnresolvedStringingNiceApproval(appDoc: Document): boolean {
  return ["approving", "approval_unknown", "approved_unapplied", "cancel_pending", "cancel_failed", "cancel_unknown"]
    .includes(appDoc.nicePaymentAttempt?.status);
}

function hasUntrackedStringingNicePayment(appDoc: Document): boolean {
  return isStandaloneStringingApplication(appDoc) && appDoc.paymentMethod === "nicepay" &&
    normalizePaymentProvider(appDoc.paymentInfo?.provider) === "nicepay" && !appDoc.nicePaymentAttempt &&
    appDoc.paymentStatus === "결제대기";
}

function standaloneNiceCancelConflict(message = "결제 취소 상태가 변경되었습니다. 최신 상태를 확인해주세요.") {
  return NextResponse.json({ ok: false, errorCode: "NICE_CANCEL_STATE_CONFLICT", message }, { status: 409 });
}

function hasStandaloneNiceCancelEvidence(appDoc: Document): boolean {
  const claim = appDoc.cancelRequest?.pgCancelClaim;
  const sync = appDoc.paymentInfo?.niceSync;
  return normalizePaymentProvider(appDoc.paymentInfo?.provider) === "nicepay" &&
    claim?.status === "pg_canceled" && typeof claim.token === "string" &&
    appDoc.paymentStatus === "결제취소" && appDoc.paymentInfo?.status === "canceled" &&
    sync?.pgStatus === "canceled" && sync.tid === appDoc.paymentInfo?.tid &&
    sync.originalOrderId === pickStandaloneStringingNiceOrderId(appDoc) &&
    Number.isSafeInteger(sync.totalAmount) && sync.totalAmount > 0 &&
    sync.totalAmount === Number(appDoc.totalPrice);
}

class StringingCancelWriteError extends Error {
  constructor(readonly response: Response) { super("STRINGING_CANCEL_WRITE_FAILED"); }
}

function stringingCancellationSnapshot(expected: Document): Document {
  const snapshot: Document = { _id: expected._id };
  for (const key of [
    "status", "orderId", "rentalId", "paymentSource", "paymentMethod", "cancelRequest", "userConfirmedAt",
    "paymentStatus", "paymentInfo", "totalPrice", "servicePaid", "packageApplied", "packagePassId", "nicePaymentAttempt",
    "meta", "stockDeduction", "stockRestore", "stringDetails", "stringItems", "updatedAt", "paymentNiceSync",
  ]) snapshot[key] = expected[key] ?? null;
  return snapshot;
}

function stringingWorkflowSnapshot(app: Document): Document {
  const snapshot = stringingCancellationSnapshot(app);
  for (const key of [
    "adminWorkflowVersion", "userId", "guestName", "guestPhone", "guestEmail", "contactEmail", "contactPhone",
    "submittedAt", "collectionMethod", "shippingInfo", "paidAt", "paidAmount", "payment",
    "packageInfo", "packageRedeemedAt",
  ]) snapshot[key] = app[key] ?? null;
  return snapshot;
}

export function getStringingWorkflowRevision(app: Document) {
  return createHash("sha256")
    .update(JSON.stringify([stringingWorkflowSnapshot(app), app.history?.length ?? 0]))
    .digest("hex");
}

function stringingWorkflowWriteFilter(app: Document) {
  const historyLength = Array.isArray(app.history) ? app.history.length : 0;
  return {
    ...stringingWorkflowSnapshot(app),
    [`history.${historyLength}`]: { $exists: false },
    ...(historyLength > 0 ? { [`history.${historyLength - 1}`]: { $exists: true } } : {}),
  };
}

function getPendingStringingBankAmount(app: Document, now: Date): number | null {
  const info = app.paymentInfo;
  const hasOwner = app.userId != null ? ObjectId.isValid(String(app.userId))
    : Boolean(nullableTrim(app.guestName) && (nullableTrim(app.guestPhone) || nullableTrim(app.guestEmail)));
  if (!hasOwner || app.orderId || app.rentalId || nullableTrim(app.paymentSource) ||
      !["검토 중", "접수완료", "작업 중"].includes(app.status) || app.userConfirmedAt ||
      !["", "none", "rejected", "거절"].includes(normalizeStatusText(app.cancelRequest?.status)) ||
      app.cancelRequest?.pgCancelClaim || app.packageApplied || app.packageInfo?.applied ||
      app.packagePassId || app.packageRedeemedAt || app.nicePaymentAttempt || app.paymentNiceSync ||
      app.servicePaid === true || app.paidAt != null || app.paidAmount != null || app.payment?.paidAt != null ||
      normalizeStatusText(app.paymentMethod) !== "bank_transfer" ||
      !["bank", "bank_transfer"].includes(normalizeStatusText(info?.provider)) ||
      !["결제대기", "입금대기", "미결제", "pending"].includes(normalizeStatusText(app.paymentStatus)) ||
      !["결제대기", "입금대기", "미결제", "pending"].includes(normalizeStatusText(info?.status)) ||
      info?.tid || info?.paymentKey || info?.rawSummary || info?.niceSync || info?.approvedAt != null) return null;

  const view = resolvePaymentLifecycle({ kind: "stringing", record: app }, now);
  return view.paymentState === "transfer" && !view.refundStatus &&
    view.amount !== null && view.amount > 0 && view.amount === app.totalPrice ? view.amount : null;
}

async function withStandaloneCancelTransaction<T>(
  db: Db, expected: Document, operation: (session: ClientSession) => Promise<T>,
  filter = stringingCancellationSnapshot(expected),
): Promise<T> {
  if (!isStandaloneStringingApplication(expected) ||
      !["draft", "검토 중", "접수완료"].includes(String(expected.status)) ||
      hasUntrackedStringingNicePayment(expected) ||
      (isStandaloneNiceCancelLocked(expected) && !hasStandaloneNiceCancelEvidence(expected))) {
    throw new StringingCancelWriteError(NextResponse.json(
      { error: "현재 상태에서는 독립 신청서를 취소할 수 없습니다." }, { status: 409 },
    ));
  }
  const session = db.client.startSession();
  try {
    const result = await session.withTransaction(async () => {
      // Claim the same application before touching resources. A concurrent
      // link, submission, cancellation or stock-marker write must conflict.
      const claimed = await db.collection("stringing_applications").updateOne(
        filter, { $set: { status: "취소" } }, { session },
      );
      if (!claimed.matchedCount) throw new StringingCancelWriteError(NextResponse.json(
        { error: "신청서가 변경되었습니다. 최신 상태를 확인해주세요." }, { status: 409 },
      ));
      return operation(session);
    });
    if (result === undefined) throw new Error("STRINGING_CANCEL_TRANSACTION_FAILED");
    return result;
  } catch (error) {
    if (hasStandaloneNiceCancelEvidence(expected)) {
      throw new StringingCancelWriteError(NextResponse.json({
        ok: false, errorCode: "NICE_CANCEL_FINALIZATION_PENDING",
        message: "PG 취소는 확인됐지만 내부 취소 후처리가 완료되지 않았습니다. 같은 관리자 취소 API에서 PG POST 없이 후처리를 다시 시도해주세요.",
      }, { status: error instanceof StringingCancelWriteError ? error.response.status : 500 }));
    }
    throw error;
  } finally {
    await session.endSession();
  }
}

async function prepareStandaloneStringingCancellation(params: {
  db: Db;
  appDoc: Document;
  now: Date;
  adminUserId: string;
  mode: "request_approve" | "admin_direct";
  reason?: string;
}) {
  const { db, now, mode } = params;
  let appDoc = params.appDoc;
  if (hasUnresolvedStringingNiceApproval(appDoc) || hasUntrackedStringingNicePayment(appDoc)) {
    return { ok: false as const, response: standaloneNiceCancelConflict("승인 결과 확인이 필요한 신청서는 결제 상태 확인 후 취소해주세요.") };
  }
  let niceCancelSucceeded = false;
  let niceCancelAttempted = false;
  const isNice = normalizePaymentProvider(appDoc.paymentInfo?.provider) === "nicepay" &&
    (requiresStandaloneNiceCancellation(appDoc) || isStandaloneNiceCancelLocked(appDoc) ||
      Boolean(appDoc.cancelRequest?.pgCancelClaim));

  if (isNice && !hasStandaloneNiceCancelEvidence(appDoc)) {
    if (!isStandaloneStringingApplication(appDoc) ||
        !["검토 중", "접수완료"].includes(String(appDoc.status)) ||
        appDoc.cancelRequest?.pgCancelClaim?.status === "processing") {
      return { ok: false as const, response: standaloneNiceCancelConflict("취소 처리 중이거나 자동 취소할 수 없는 상태입니다. 진행 중 선점은 자동 만료시키지 않습니다.") };
    }
    const tid = String(appDoc.paymentInfo?.tid ?? "").trim();
    const niceOrderId = pickStandaloneStringingNiceOrderId(appDoc);
    const amount = Number(appDoc.totalPrice);
    if (!tid || !niceOrderId || !Number.isSafeInteger(amount) || amount <= 0) {
      return { ok: false as const, response: standaloneNiceCancelConflict("원 결제 TID·주문번호·금액을 확인해야 합니다. 자동 취소하지 않았습니다.") };
    }
    const clientKey = String(process.env.NICEPAY_CLIENT_KEY ?? process.env.NICEPAY_CLIENT_ID ?? "").trim();
    const secretKey = String(process.env.NICEPAY_SECRET_KEY ?? "").trim();
    if (!clientKey || !secretKey) {
      return { ok: false as const, response: NextResponse.json({ ok: false, errorCode: "NICE_CANCEL_CONFIG_MISSING", message: "NICE 취소 설정이 누락되어 취소를 진행할 수 없습니다." }, { status: 502 }) };
    }

    // Return이 신청서만 저장하고 아직 처리 중인 구간에서는 PG 단계에 진입하지 않는다.
    const approval = await tossPaymentSessions(db).findOne({
      provider: "nicepay", flowType: "stringing_application", niceOrderId,
      applicationId: String(appDoc._id), mongoOrderId: String(appDoc._id),
      paymentKey: tid, amount, status: "approved",
    });
    if (!approval || appDoc.servicePaid !== true) {
      return { ok: false as const, response: standaloneNiceCancelConflict("결제 Return 완료 증거를 확인할 수 없습니다. 결제 세션과 PG 상태를 수동 확인해주세요.") };
    }

    const previousClaim = appDoc.cancelRequest?.pgCancelClaim;
    const reconciliationOnly = previousClaim?.status === "needs_reconciliation" ||
      Boolean(previousClaim?.postAttemptedAt);
    const token = randomUUID();
    const applications = db.collection("stringing_applications");
    const claimed = await applications.updateOne(stringingCancellationSnapshot(appDoc), {
      $set: { cancelRequest: {
        ...(appDoc.cancelRequest ?? {}),
        pgCancelClaim: { ...(previousClaim ?? {}), status: "processing", token, claimedAt: now, updatedAt: now },
      } },
    });
    if (!claimed.matchedCount) return { ok: false as const, response: standaloneNiceCancelConflict() };
    const ownedFilter = { _id: appDoc._id, "cancelRequest.pgCancelClaim.token": token };
    let postMayHaveRun = false;
    let cancelConfirmed = false;
    let lookupStarted = false;
    let lookupComplete = false;
    const setPhase = async (status: "failed" | "needs_reconciliation", reason: string) => {
      const saved = await applications.updateOne(ownedFilter, { $set: {
        "cancelRequest.pgCancelClaim.status": status,
        "cancelRequest.pgCancelClaim.updatedAt": new Date(),
        "cancelRequest.pgCancelClaim.reason": reason,
      } });
      if (!saved.matchedCount) throw new Error("NICE_CANCEL_CLAIM_LOST");
    };
    try {
      const current = await applications.findOne(ownedFilter);
      if (!current) throw new Error("NICE_CANCEL_CLAIM_LOST");
      appDoc = current;
      lookupStarted = true;
      const pgRaw = await getNicePaymentByTid({ tid, clientKey, secretKey });
      lookupComplete = true;
      const pgStatus = String(pgRaw.status ?? pgRaw.Status ?? "").trim().toLowerCase().replace("cancelled", "canceled");
      const pgAmount = Number(pgRaw.amount ?? pgRaw.totalAmount);
      const balance = pgRaw.balanceAmt === undefined || pgRaw.balanceAmt === "" ? NaN : Number(pgRaw.balanceAmt);
      if (pgRaw.tid !== tid || pgRaw.orderId !== niceOrderId || pgAmount !== amount ||
          !Number.isSafeInteger(balance) || balance < 0 ||
          !["paid", "canceled"].includes(pgStatus) ||
          (pgStatus === "canceled" ? balance !== 0 : balance !== amount)) {
        await setPhase("needs_reconciliation", "transaction_identity_amount_or_state_unverified");
        return { ok: false as const, response: standaloneNiceCancelConflict("PG 거래 식별·금액·잔액·전체 취소 여부를 확인해야 합니다. 부분 취소나 미확인 거래는 자동 처리하지 않습니다.") };
      }
      let successRaw = pgRaw;
      if (pgStatus !== "canceled") {
        if (reconciliationOnly) {
          await setPhase("needs_reconciliation", "previous_cancel_result_unresolved");
          return { ok: false as const, response: standaloneNiceCancelConflict("이전 취소 결과가 불확실합니다. 조회상 결제 완료여도 자동 재취소하지 않으므로 수동 재조정이 필요합니다.") };
        }
        // POST 시도 증거를 먼저 저장한다. 이후 장애는 자동 재POST로 복구하지 않는다.
        const marked = await applications.updateOne(stringingCancellationSnapshot(appDoc), { $set: {
          "cancelRequest.pgCancelClaim.postAttemptedAt": new Date(),
        } });
        if (!marked.matchedCount) throw new Error("NICE_CANCEL_CLAIM_LOST");
        postMayHaveRun = true;
        niceCancelAttempted = true;
        successRaw = await cancelNicePaymentByTid({
          tid, orderId: niceOrderId,
          reason: mode === "request_approve" ? "관리자 교체서비스 신청 취소 요청 승인 처리" : "관리자 교체서비스 신청 직접 취소 처리",
          clientKey, secretKey,
        });
        const resultCode = String(successRaw.resultCode ?? successRaw.ResultCode ?? "").trim();
        const resultStatus = String(successRaw.status ?? successRaw.Status ?? "").trim().toLowerCase().replace("cancelled", "canceled");
        if (resultCode !== "0000" || (resultStatus && resultStatus !== "canceled") ||
            (successRaw.tid && successRaw.tid !== tid) ||
            (successRaw.balanceAmt !== undefined && Number(successRaw.balanceAmt) !== 0)) {
          await setPhase("needs_reconciliation", "cancel_response_requires_verification");
          return { ok: false as const, response: NextResponse.json({ ok: false, errorCode: "NICE_CANCEL_NEEDS_RECONCILIATION", message: "NICE 취소 응답을 확인해야 합니다. 자동 재취소하지 않습니다." }, { status: 502 }) };
        }
      }
      cancelConfirmed = true;
      const latest = await applications.findOne(ownedFilter);
      if (!latest || latest.paymentInfo?.tid !== tid || pickStandaloneStringingNiceOrderId(latest) !== niceOrderId) throw new Error("NICE_CANCEL_CLAIM_LOST");
      const oldSync = latest.paymentInfo?.niceSync;
      const sync = oldSync && typeof oldSync === "object" && !Array.isArray(oldSync) ? oldSync : {};
      const persistedAt = new Date();
      const persisted = await applications.updateOne({
        ...ownedFilter, paymentInfo: latest.paymentInfo, cancelRequest: latest.cancelRequest,
      }, { $set: {
        paymentStatus: "결제취소",
        paymentInfo: { ...latest.paymentInfo, status: "canceled", niceSync: {
          ...sync, lastSyncedAt: persistedAt.toISOString(), source: "stringing_admin_cancel",
          pgStatus: "canceled", tid, originalOrderId: niceOrderId, totalAmount: amount, cancelAmount: amount,
          resultCode: String(successRaw.resultCode ?? successRaw.ResultCode ?? "0000"),
          resultMsg: String(successRaw.resultMsg ?? successRaw.ResultMsg ?? ""),
          canceledAt: String(successRaw.canceledAt ?? successRaw.cancelDate ?? persistedAt.toISOString()),
        } },
        "cancelRequest.pgCancelClaim.status": "pg_canceled",
        "cancelRequest.pgCancelClaim.updatedAt": persistedAt,
      } });
      if (!persisted.matchedCount) throw new Error("NICE_CANCEL_EVIDENCE_SAVE_FAILED");
      const confirmed = await applications.findOne(ownedFilter);
      if (!confirmed || !hasStandaloneNiceCancelEvidence(confirmed)) throw new Error("NICE_CANCEL_EVIDENCE_SAVE_FAILED");
      appDoc = confirmed;
    } catch {
      const reconciliation = postMayHaveRun || cancelConfirmed || reconciliationOnly;
      try { await setPhase(reconciliation ? "needs_reconciliation" : "failed", reconciliation ? "cancel_outcome_or_evidence_unresolved" : "lookup_or_pre_cancel_failure"); }
      catch { /* DB 장애 시 기존 processing/POST 시도 기록을 유지하며 자동 재선점하지 않는다. */ }
      return { ok: false as const, response: NextResponse.json({
        ok: false,
        errorCode: reconciliation ? "NICE_CANCEL_NEEDS_RECONCILIATION" : lookupStarted && !lookupComplete ? "NICE_PAYMENT_LOOKUP_FAILED" : "NICE_CANCEL_FAILED",
        message: reconciliation ? "취소 결과 또는 성공 증거 저장을 확인해야 합니다. PG 조회·수동 재조정이 필요하며 자동 재취소하지 않습니다." : "PG 취소 이전 단계에 실패했습니다. 거래 조회부터 다시 확인해주세요.",
      }, { status: 502 }) };
    }
  }
  if (isNice) {
    if (!hasStandaloneNiceCancelEvidence(appDoc)) return { ok: false as const, response: standaloneNiceCancelConflict() };
    niceCancelSucceeded = true;
  }
  return {
    ok: true as const,
    application: appDoc,
    updatedCancelRequest: buildApprovedStringingCancelRequest({ ...params, appDoc }),
    paymentUpdateFields: {
      paymentStatus: "결제취소",
      paymentInfo: { ...(appDoc.paymentInfo ?? {}), status: "canceled" },
    },
    niceCancelSucceeded,
    niceCancelMetadata: { niceCancelAttempted, niceCancelSucceeded },
  };
}

function getObjectIdFromPaymentSource(
  paymentSource: string,
  prefix: "order" | "rental",
): ObjectId | null {
  const marker = `${prefix}:`;
  if (!paymentSource.startsWith(marker)) return null;
  const rawId = paymentSource.slice(marker.length).trim();
  if (!ObjectId.isValid(rawId)) return null;
  return new ObjectId(rawId);
}

function getObjectIdFromField(value: unknown): ObjectId | null {
  if (!value) return null;
  const rawId = String(value).trim();
  if (!ObjectId.isValid(rawId)) return null;
  return new ObjectId(rawId);
}

async function resolveStringingCancelPaymentContext(
  db: any,
  appDoc: any,
): Promise<StringingCancelPaymentContext> {
  const packageApplied = Boolean(appDoc?.packageApplied || appDoc?.packageInfo?.applied);
  if (packageApplied) {
    return { packageApplied: true, status: "패키지 적용 완료", provider: "" };
  }

  const paymentSourceRaw = String(appDoc?.paymentSource ?? "").trim();
  const orderObjectId =
    getObjectIdFromPaymentSource(paymentSourceRaw, "order") ??
    getObjectIdFromField(appDoc?.orderId);
  const rentalObjectId =
    getObjectIdFromPaymentSource(paymentSourceRaw, "rental") ??
    getObjectIdFromField(appDoc?.rentalId);

  let linkedPayment: LinkedPaymentPayload | null = null;
  if (paymentSourceRaw.startsWith("order:") && orderObjectId) {
    const order = await db
      .collection("orders")
      .findOne({ _id: orderObjectId }, { projection: { paymentStatus: 1, paymentInfo: 1 } });
    if (order) linkedPayment = buildLinkedPaymentFromDoc("order", order);
  }

  if (!linkedPayment && paymentSourceRaw.startsWith("rental:") && rentalObjectId) {
    const rental = await db
      .collection("rental_orders")
      .findOne({ _id: rentalObjectId }, { projection: { paymentStatus: 1, paymentInfo: 1 } });
    if (rental) linkedPayment = buildLinkedPaymentFromDoc("rental", rental);
  }

  if (!linkedPayment && orderObjectId) {
    const order = await db
      .collection("orders")
      .findOne({ _id: orderObjectId }, { projection: { paymentStatus: 1, paymentInfo: 1 } });
    if (order) linkedPayment = buildLinkedPaymentFromDoc("order", order);
  }

  if (!linkedPayment && rentalObjectId) {
    const rental = await db
      .collection("rental_orders")
      .findOne({ _id: rentalObjectId }, { projection: { paymentStatus: 1, paymentInfo: 1 } });
    if (rental) linkedPayment = buildLinkedPaymentFromDoc("rental", rental);
  }

  const fallbackPaymentInfo = appDoc?.paymentInfo ?? {};
  return {
    packageApplied: false,
    status: linkedPayment?.status ?? normalizeLinkedPaymentStatus(appDoc?.paymentStatus),
    provider: normalizePaymentProvider(
      linkedPayment?.provider ??
        fallbackPaymentInfo?.provider ??
        appDoc?.paymentProvider ??
        appDoc?.paymentMethod,
    ),
  };
}

function getApplicationLines(stringDetails: any): any[] {
  // 통합 플로우 우선(lines) + 레거시(racketLines) fallback
  if (Array.isArray(stringDetails?.lines)) return stringDetails.lines;
  if (Array.isArray(stringDetails?.racketLines)) return stringDetails.racketLines;
  return [];
}

async function resolveInboundTrackingPolicy(db: any, appDoc: any, preloadedOrder?: any | null) {
  const collectionMethod = normalizeCollection(
    appDoc?.collectionMethod ?? appDoc?.shippingInfo?.collectionMethod ?? "self_ship",
  );

  let order = preloadedOrder ?? null;
  if (!order && appDoc?.orderId && ObjectId.isValid(String(appDoc.orderId))) {
    order = await db
      .collection("orders")
      .findOne({ _id: new ObjectId(String(appDoc.orderId)) }, { projection: { items: 1 } });
  }

  const orderHasRacket =
    Array.isArray(order?.items) && order.items.some((it: any) => it?.kind === "racket");
  const inboundRequired = appDoc?.rentalId ? false : appDoc?.orderId ? !orderHasRacket : true;
  const needsInboundTracking = inboundRequired && collectionMethod === "self_ship";

  return {
    collectionMethod,
    inboundRequired,
    needsInboundTracking,
    orderHasRacket,
  };
}

async function requireAdminUserFromAccessToken() {
  const cookieStore = await cookies();
  const token = cookieStore.get("accessToken")?.value;
  if (!token) {
    return {
      ok: false as const,
      response: new NextResponse("Unauthorized", { status: 401 }),
    };
  }

  const payload = verifyAccessToken(token);
  const userId = (payload as any)?.sub;
  if (!payload || typeof userId !== "string" || !ObjectId.isValid(userId)) {
    return {
      ok: false as const,
      response: new NextResponse("Unauthorized", { status: 401 }),
    };
  }

  const db = await getDb();
  const me = await db
    .collection("users")
    .findOne({ _id: new ObjectId(userId) }, { projection: { role: 1 } });
  if (!me || me.role !== "admin") {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    };
  }

  return { ok: true as const, db, userId };
}

function pickStringProductObjectIdFromApplicationDoc(appDoc: any): ObjectId | null {
  const toObjectIdIfValid = (value: unknown): ObjectId | null => {
    if (value == null) return null;
    const str = String(value).trim();
    if (!str || str === "custom" || !ObjectId.isValid(str)) return null;
    return new ObjectId(str);
  };

  const fromStringTypes = Array.isArray(appDoc?.stringDetails?.stringTypes)
    ? appDoc.stringDetails.stringTypes.find((v: unknown) => String(v).trim() !== "custom")
    : null;
  const fromStringTypesObjectId = toObjectIdIfValid(fromStringTypes);
  if (fromStringTypesObjectId) return fromStringTypesObjectId;

  const fromStringItems = Array.isArray(appDoc?.stringItems)
    ? appDoc.stringItems.find((item: any) => {
        const productId = item?.productId ?? item?.id;
        return typeof productId === "string" && productId.trim() && productId.trim() !== "custom";
      })
    : null;
  const fromStringItemsObjectId = toObjectIdIfValid(
    fromStringItems?.productId ?? fromStringItems?.id,
  );
  if (fromStringItemsObjectId) return fromStringItemsObjectId;

  const lines = Array.isArray(appDoc?.stringDetails?.lines)
    ? appDoc.stringDetails.lines
    : Array.isArray(appDoc?.stringDetails?.racketLines)
      ? appDoc.stringDetails.racketLines
      : [];
  const fromLines = lines.find(
    (line: any) =>
      typeof line?.stringProductId === "string" &&
      line.stringProductId.trim() &&
      line.stringProductId.trim() !== "custom",
  );
  const fromLinesObjectId = toObjectIdIfValid(fromLines?.stringProductId);
  if (fromLinesObjectId) return fromLinesObjectId;

  return toObjectIdIfValid(appDoc?.meta?.stringProductId);
}

function resolveVariantStockDeduction(
  appDoc: any,
): { mode: string; colorValue?: string; gaugeValue?: string } | null {
  const candidates = [
    appDoc?.stockDeduction,
    appDoc?.stringing?.stockDeduction,
    appDoc?.selectedString?.stockDeduction,
    appDoc?.stringProduct?.stockDeduction,
  ];
  for (const item of candidates) {
    if (item && typeof item === "object" && typeof item.mode === "string") {
      return item as { mode: string; colorValue?: string; gaugeValue?: string };
    }
  }
  return null;
}

async function restoreStringingVariantStockIfNeeded(db: any, appDoc: any, now: Date, session?: ClientSession) {
  const stockDeduction = resolveVariantStockDeduction(appDoc);
  const mode = String(stockDeduction?.mode ?? "").trim();
  const alreadyRestored = Boolean(appDoc?.stockRestore?.variantStockRestoredAt);
  if (mode !== "variant" || alreadyRestored) {
    return {
      restored: false,
      skippedReason: "not_required",
      setFields: {} as Record<string, unknown>,
    };
  }

  const selectedColor =
    typeof stockDeduction?.colorValue === "string" && stockDeduction.colorValue.trim()
      ? stockDeduction.colorValue.trim()
      : typeof appDoc?.meta?.selectedColor === "string" && appDoc.meta.selectedColor.trim()
        ? appDoc.meta.selectedColor.trim()
        : undefined;
  const selectedGauge =
    typeof stockDeduction?.gaugeValue === "string" && stockDeduction.gaugeValue.trim()
      ? stockDeduction.gaugeValue.trim()
      : typeof appDoc?.meta?.selectedGauge === "string" && appDoc.meta.selectedGauge.trim()
        ? appDoc.meta.selectedGauge.trim()
        : undefined;
  if (!selectedColor || !selectedGauge) {
    if (session) throw new StringingCancelWriteError(NextResponse.json(
      { error: "복원할 재고 옵션을 확인할 수 없습니다." }, { status: 409 },
    ));
    return {
      restored: false,
      skippedReason: "missing_selection",
      setFields: {} as Record<string, unknown>,
    };
  }

  const stringProductObjectId = pickStringProductObjectIdFromApplicationDoc(appDoc);
  if (!stringProductObjectId) {
    if (session) throw new StringingCancelWriteError(NextResponse.json(
      { error: "복원할 상품을 확인할 수 없습니다." }, { status: 409 },
    ));
    return {
      restored: false,
      skippedReason: "missing_product_id",
      setFields: {} as Record<string, unknown>,
    };
  }

  const quantity = 1;
  const restoreResult = await db.collection("products").updateOne(
    {
      _id: stringProductObjectId,
      sold: { $gte: quantity },
      variantInventories: {
        $elemMatch: {
          colorValue: selectedColor,
          gaugeValue: selectedGauge,
        },
      },
    },
    {
      $inc: {
        productRevision: 1,
        "variantInventories.$[variant].stock": quantity,
        "colorInventories.$[color].stock": quantity,
        "gaugeInventories.$[gauge].stock": quantity,
        "inventory.stock": quantity,
        sold: -quantity,
      },
    },
    {
      session,
      arrayFilters: [
        {
          "variant.colorValue": selectedColor,
          "variant.gaugeValue": selectedGauge,
        },
        { "color.value": selectedColor },
        { "gauge.value": selectedGauge },
      ],
    },
  );

  if (!restoreResult.matchedCount || !restoreResult.modifiedCount) {
    return {
      restored: false,
      skippedReason: "restore_failed",
      errorResponse: NextResponse.json(
        {
          error: "신청서 취소 중 옵션 조합 재고 복구에 실패했습니다.",
          code: "VARIANT_STOCK_RESTORE_FAILED",
        },
        { status: 409 },
      ),
      setFields: {} as Record<string, unknown>,
    };
  }

  return {
    restored: true,
    skippedReason: null,
    setFields: {
      "stockRestore.variantStockRestoredAt": now,
      "stockRestore.variantStockRestoreReason": "stringing_application_cancelled",
    } as Record<string, unknown>,
  };
}

async function restoreStringingGaugeStockIfNeeded(
  db: any,
  appDoc: any,
  now: Date,
  restoreReason = "cancel_approved",
  session?: ClientSession,
) {
  if (resolveVariantStockDeduction(appDoc)?.mode === "variant") {
    return {
      restored: false,
      skippedReason: "variant_mode",
      setFields: {} as Record<string, unknown>,
    };
  }
  const selectedGauge =
    typeof appDoc?.meta?.selectedGauge === "string" && appDoc.meta.selectedGauge.trim()
      ? appDoc.meta.selectedGauge.trim()
      : undefined;
  const hasDeducted = Boolean(appDoc?.meta?.gaugeStockDeductedAt);
  const alreadyRestored = Boolean(appDoc?.meta?.gaugeStockRestoredAt);

  if (session && hasDeducted && !alreadyRestored && !selectedGauge) {
    throw new StringingCancelWriteError(NextResponse.json(
      { error: "복원할 재고 옵션을 확인할 수 없습니다." }, { status: 409 },
    ));
  }
  if (!hasDeducted || alreadyRestored || !selectedGauge) {
    return {
      restored: false,
      skippedReason: "not_required",
      setFields: {} as Record<string, unknown>,
    };
  }

  const stringProductObjectId = pickStringProductObjectIdFromApplicationDoc(appDoc);
  if (!stringProductObjectId) {
    console.error(
      "[restoreStringingGaugeStockIfNeeded] missing string product id for deducted application",
      {
        applicationId: appDoc?._id ? String(appDoc._id) : null,
        selectedGauge,
      },
    );
    if (session) throw new StringingCancelWriteError(NextResponse.json(
      { error: "복원할 상품을 확인할 수 없습니다." }, { status: 409 },
    ));
    return {
      restored: false,
      skippedReason: "missing_product_id",
      setFields: {} as Record<string, unknown>,
    };
  }

  const restoreResult = await db.collection("products").updateOne(
    {
      _id: stringProductObjectId,
      sold: { $gte: 1 },
      "gaugeInventories.value": selectedGauge,
    },
    {
      $inc: {
        productRevision: 1,
        "gaugeInventories.$.stock": 1,
        "inventory.stock": 1,
        sold: -1,
      },
    },
    { session },
  );

  if (!restoreResult.matchedCount || !restoreResult.modifiedCount) {
    return {
      restored: false,
      skippedReason: "restore_failed",
      errorResponse: NextResponse.json(
        {
          error: "스트링 게이지(굵기) 재고 복구에 실패했습니다.",
          code: "GAUGE_STOCK_RESTORE_FAILED",
        },
        { status: 409 },
      ),
      setFields: {} as Record<string, unknown>,
    };
  }

  return {
    restored: true,
    skippedReason: null,
    setFields: {
      "meta.gaugeStockRestoredAt": now,
      "meta.gaugeStockRestoreReason": restoreReason,
    } as Record<string, unknown>,
  };
}

async function restoreStringingColorStockIfNeeded(
  db: any,
  appDoc: any,
  now: Date,
  restoreReason = "cancel_approved",
  session?: ClientSession,
) {
  if (resolveVariantStockDeduction(appDoc)?.mode === "variant") {
    return {
      restored: false,
      skippedReason: "variant_mode",
      setFields: {} as Record<string, unknown>,
    };
  }
  const selectedColor =
    typeof appDoc?.meta?.selectedColor === "string" && appDoc.meta.selectedColor.trim()
      ? appDoc.meta.selectedColor.trim()
      : undefined;
  const hasDeducted = Boolean(appDoc?.meta?.colorStockDeductedAt);
  const alreadyRestored = Boolean(appDoc?.meta?.colorStockRestoredAt);
  if (session && hasDeducted && !alreadyRestored && !selectedColor) {
    throw new StringingCancelWriteError(NextResponse.json(
      { error: "복원할 재고 옵션을 확인할 수 없습니다." }, { status: 409 },
    ));
  }
  if (!hasDeducted || alreadyRestored || !selectedColor) {
    return {
      restored: false,
      skippedReason: "not_required",
      setFields: {} as Record<string, unknown>,
    };
  }

  const stringProductObjectId = pickStringProductObjectIdFromApplicationDoc(appDoc);
  if (!stringProductObjectId) {
    if (session) throw new StringingCancelWriteError(NextResponse.json(
      { error: "복원할 상품을 확인할 수 없습니다." }, { status: 409 },
    ));
    return {
      restored: false,
      skippedReason: "missing_product_id",
      setFields: {} as Record<string, unknown>,
    };
  }
  const hasGaugeDeducted = Boolean(appDoc?.meta?.gaugeStockDeductedAt);
  const restoreResult = await db.collection("products").updateOne(
    {
      _id: stringProductObjectId,
      "colorInventories.value": selectedColor,
      ...(hasGaugeDeducted ? {} : { sold: { $gte: 1 } }),
    },
    {
      $inc: hasGaugeDeducted
        ? { productRevision: 1, "colorInventories.$.stock": 1 }
        : { productRevision: 1, "colorInventories.$.stock": 1, "inventory.stock": 1, sold: -1 },
    },
    { session },
  );
  if (!restoreResult.matchedCount || !restoreResult.modifiedCount) {
    return {
      restored: false,
      skippedReason: "restore_failed",
      errorResponse: NextResponse.json(
        {
          error: "스트링 색상 재고 복구에 실패했습니다.",
          code: "COLOR_STOCK_RESTORE_FAILED",
        },
        { status: 409 },
      ),
      setFields: {} as Record<string, unknown>,
    };
  }
  return {
    restored: true,
    skippedReason: null,
    setFields: {
      "meta.colorStockRestoredAt": now,
      "meta.colorStockRestoreReason": restoreReason,
    } as Record<string, unknown>,
  };
}

// ================= GET (단일 신청서 조회) =================
export async function handleGetStringingApplication(req: Request, id: string, isAdmin = false) {
  const client = await clientPromise;
  const db = await getDb();

  try {
    // 단일 조회 핸들러의 id 검사
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    }
    const app = await db.collection("stringing_applications").findOne({ _id: new ObjectId(id) });
    if (!app) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    // 1순위: 새 표준 필드(app.stringItems)가 있으면 그대로 사용
    let stringItems: {
      id: string;
      name: string;
      mountingFee?: unknown;
      quantity: number;
    }[] = [];

    if (Array.isArray((app as any).stringItems) && (app as any).stringItems.length > 0) {
      stringItems = (app as any).stringItems.map((it: any) => ({
        id: it.productId ?? it.id ?? "custom",
        name: it.name ?? "알 수 없는 상품",
        mountingFee: it.mountingFee,
        quantity: typeof it.quantity === "number" && it.quantity > 0 ? it.quantity : 1,
      }));
    } else {
      // 2순위: 과거 구조(stringDetails.stringTypes + customStringName) 기반으로 복원
      stringItems = await Promise.all(
        (app.stringDetails?.stringTypes || []).map(async (prodId: string, index: number) => {
          const historicalLine = getApplicationLines(app.stringDetails)?.[index];
          if (prodId === "custom") {
            return {
              id: "custom",
              name: app.stringDetails?.customStringName ?? "커스텀 스트링",
              mountingFee: historicalLine?.mountingFee,
              quantity: 1,
            };
          }
          const prod = await db
            .collection("products")
            .findOne({ _id: new ObjectId(prodId) }, { projection: { name: 1 } });
          return {
            id: prodId,
            name: prod?.name ?? "알 수 없는 상품",
            mountingFee: historicalLine?.mountingFee,
            quantity: 1,
          };
        }),
      );
    }

    // 현재 catalog 가격은 과거 신청 가격으로 사용하지 않는다. 저장된 snapshot만 표시한다.
    const items = stringItems.map((item) => {
      const priceSnapshot = resolveHistoricalStringingItemPrice({
        mountingFee: item.mountingFee,
        isExplicitFree: Boolean((app as any).packageApplied),
      });
      return {
        id: item.id,
        name: item.name,
        price: priceSnapshot.displayPrice,
        priceSnapshotStatus: priceSnapshot.snapshotStatus,
        quantity: item.quantity,
      };
    });

    const total = items.every((item) => item.priceSnapshotStatus === "confirmed")
      ? items.reduce((sum, item) => sum + (item.price ?? 0) * item.quantity, 0)
      : null;

    // 주문 조회 전에 “주문에 취소요청이 걸린 상태인지” 판단
    const applicationPaymentSourceRaw = String((app as any).paymentSource ?? "").trim();
    const orderObjectId =
      getObjectIdFromPaymentSource(applicationPaymentSourceRaw, "order") ??
      getObjectIdFromField(app.orderId);
    let order: any = null;
    if (orderObjectId) {
      order = await db.collection("orders").findOne(
        { _id: orderObjectId },
        {
          projection: {
            items: 1,
            status: 1,
            paymentStatus: 1,
            paymentInfo: 1,
            paymentMethod: 1,
            paymentProvider: 1,
            totalPrice: 1,
            total: 1,
            finalAmount: 1,
            totalAmount: 1,
            cancelRequest: 1,
            shippingInfo: 1,
            servicePickupMethod: 1,
          },
        },
      );
    }

    const rentalObjectId =
      getObjectIdFromPaymentSource(applicationPaymentSourceRaw, "rental") ??
      getObjectIdFromField((app as any).rentalId);
    const linkedRental = rentalObjectId
      ? await db.collection("rental_orders").findOne(
          { _id: rentalObjectId },
          {
            projection: {
              status: 1,
              paymentStatus: 1,
              paymentInfo: 1,
              paymentMethod: 1,
              paymentProvider: 1,
              amount: 1,
              cancelRequest: 1,
              returnedAt: 1,
              depositRefundedAt: 1,
            },
          },
        )
      : null;

    const rawOrderItems = (order?.items ?? []) as any[];

    const orderStrings = await Promise.all(
      rawOrderItems.map(async (oi) => {
        const productId = String(oi.productId ?? oi.id ?? "").trim();
        const prod = ObjectId.isValid(productId)
          ? await db
              .collection("products")
              .findOne(
                { _id: new ObjectId(productId) },
                { projection: { name: 1, price: 1, inventory: 1, mountingFee: 1 } },
              )
          : null;
        const effectivePrice = prod ? getEffectiveProductPrice(prod) : null;
        const priceMeta = prod ? getProductPriceDisplayMeta(prod) : {};

        return {
          id: productId,
          name: oi.name ?? prod?.name ?? "알 수 없는 상품",
          mountingFee: prod?.mountingFee ?? 0,
          effectivePrice,
          regularPrice: priceMeta.regularPrice ?? null,
          salePrice: priceMeta.salePrice ?? null,
          discountAmount: priceMeta.discountAmount ?? null,
          discountRate: priceMeta.discountRate ?? null,
        };
      }),
    );
    const linkedOrderItems = rawOrderItems.map((oi) => {
      const productId = String(oi.productId ?? oi.id ?? "").trim();
      const priceDisplay = resolveHistoricalOrderItemPrice(oi);

      return {
        id: productId,
        productName: String(oi.name ?? oi.productName ?? "주문 상품"),
        quantity: typeof oi.quantity === "number" ? oi.quantity : 1,

        // 기존 호환용. 화면에서는 이 값을 판매가로 사용.
        price: priceDisplay.displayPrice,
        regularPrice: priceDisplay.regularPrice,
        salePrice: priceDisplay.salePrice,
        discountAmount: priceDisplay.discountAmount,
        discountRate: priceDisplay.discountRate,
        priceSnapshotStatus: priceDisplay.snapshotStatus,

        stringPrice: typeof oi.stringPrice === "number" ? oi.stringPrice : null,
        stringingFee:
          typeof oi.stringingFee === "number"
            ? oi.stringingFee
            : typeof oi.mountingFee === "number"
              ? oi.mountingFee
              : null,
        selectedGauge: oi.selectedGauge ?? null,
        selectedColor: oi.selectedColor ?? null,
        selectedColorLabel: oi.selectedColorLabel ?? oi.selectedColor ?? null,
        stringName: oi.stringName ?? oi.selectedStringName ?? null,
        racketName: oi.racketName ?? oi.name ?? oi.productName ?? null,
      };
    });

    const linkedOrderPickupMethod = (() => {
      if (!order) return null;
      const pickup = normalizeServicePickupMethod((order as any).servicePickupMethod);
      const codeFromPickup =
        pickup === "SHOP_VISIT"
          ? "visit"
          : pickup === "COURIER_VISIT" || pickup === "SELF_SEND"
            ? "courier"
            : undefined;

      const shippingRaw =
        (order as any).shippingInfo?.shippingMethod ??
        (order as any).shippingInfo?.deliveryMethod ??
        null;
      const code = normalizeOrderShippingMethod(shippingRaw) ?? codeFromPickup;
      if (!code) return null;
      return code === "courier" ? "delivery" : code;
    })();

    // -------------------------------------------
    //고객→매장 "입고/운송장" 필요 여부 판단
    // - rentalId 연결: 매장 라켓 기반 → 고객 입고 불필요
    // - orderId 연결 + 주문 items 중 kind==='racket' 포함: 매장 라켓(구매) 기반 → 고객 입고 불필요
    // - 그 외(스트링만 구매+교체 / 단독 신청): 고객 라켓 기반 → 입고 필요
    // - 운송장 필요: 입고가 필요 + self_ship(자가발송)인 경우
    // -------------------------------------------
    const { collectionMethod, inboundRequired, needsInboundTracking, orderHasRacket } =
      await resolveInboundTrackingPolicy(db, app, order);

    // 체크박스 옵션으로 그대로 사용
    const purchasedStrings = orderStrings;
    const sd = app.stringDetails || {};

    // 라켓별 세부 장착 정보(lines 우선 + racketLines fallback) 정리
    const racketLines = getApplicationLines(sd).map((line: any, index: number) => {
      // 저장된 racketType 이 있으면 우선 사용, 없으면 racketLabel 로 보정
      const rawName =
        (line.racketType && String(line.racketType).trim()) ||
        (line.racketLabel && String(line.racketLabel).trim()) ||
        "";

      const racketName = rawName || "";

      return {
        // key 용 ID – 기존 DB에 id가 있으면 그대로 쓰고, 없으면 index 기반으로 생성
        id: String(line.id ?? `${index}`),

        // 라켓 이름: null 허용 (없을 수도 있으니)
        racketLabel: racketName || null,
        racketType: racketName, // 클라이언트에서 바로 쓸 수 있게 별도 필드 제공

        // 어떤 스트링 상품을 장착하는지
        stringProductId: line.stringProductId ?? "",
        stringName: line.stringName ?? "",

        // 메인/크로스 텐션
        tensionMain: line.tensionMain ?? "",
        tensionCross: line.tensionCross ?? "",

        // 라켓별 메모
        note: line.note ?? "",

        // 한 자루당 장착비 – 숫자가 아니면 0으로 방어
        mountingFee: typeof line.mountingFee === "number" ? line.mountingFee : 0,
      };
    });

    // === 패키지 사용 정보 계산 ===
    // - 제출 시점 로직과 동일하게, 라켓 라인 개수를 사용 회차로 간주
    const usingLinesForPackage = Array.isArray(racketLines) && racketLines.length > 0;
    const packageUseCount = usingLinesForPackage ? racketLines.length : 1;

    // 조건 없이 항상 packageInfo 객체 생성
    const packageInfo = {
      // 실제 패키지 차감 여부 (true면 사용, false면 미사용)
      applied: !!(app as any).packageApplied,

      // 이번 신청이 패키지 기준으로 몇 회에 해당하는지
      useCount: packageUseCount,

      // 패스 관련 정보 (있으면 값, 없으면 null)
      passId: (app as any).packagePassId ? String((app as any).packagePassId) : null,
      passTitle: null,
      packageSize: null,
      usedCount: null,
      remainingCount: null,
      redeemedAt: (app as any).packageRedeemedAt
        ? (app as any).packageRedeemedAt.toISOString()
        : null,
      expiresAt: null,
    };

    // === service_pass_consumptions 차감 이력 조회 ===
    const rawConsumptions = await db
      .collection<ServicePassConsumption>("service_pass_consumptions")
      .find({ applicationId: app._id })
      .sort({ usedAt: 1 })
      .toArray();

    const packageConsumptions = rawConsumptions.map((c) => ({
      id: c._id.toString(),
      passId: c.passId.toString(),
      usedAt: c.usedAt instanceof Date ? c.usedAt.toISOString() : new Date(c.usedAt).toISOString(),
      count: typeof c.count === "number" ? c.count : 1,
      reverted: !!c.reverted,
    }));

    const paymentSourceRaw = String((app as any).paymentSource ?? "").trim();
    const explicitOrderSource = getObjectIdFromPaymentSource(paymentSourceRaw, "order");
    const explicitRentalSource = getObjectIdFromPaymentSource(paymentSourceRaw, "rental");
    const linkedOrderSummary = order ? buildLinkedTransactionStatusSummary("order", order) : null;
    const linkedRentalSummary = linkedRental
      ? buildLinkedTransactionStatusSummary("rental", linkedRental)
      : null;
    const primaryLinkedSource: "order" | "rental" | null = explicitOrderSource
      ? "order"
      : explicitRentalSource
        ? "rental"
        : linkedOrderSummary && !linkedRentalSummary
          ? "order"
          : linkedRentalSummary && !linkedOrderSummary
            ? "rental"
            : null;
    const hasPackageApplied = !!(app as any).packageApplied;
    const linkedPayment: LinkedPaymentPayload = hasPackageApplied
      ? {
          source: "package",
          status: "패키지 적용 완료",
          method: "패키지 사용",
          provider: null,
          easyPayProvider: null,
          tid: null,
          bank: null,
          depositor: null,
          cardDisplayName: null,
          cardCompany: null,
          cardLabel: null,
          approvedAt: toIsoOrNull((app as any).packageRedeemedAt),
          niceSync: null,
          rawSummary: null,
        }
      : primaryLinkedSource === "order" && order
        ? buildLinkedPaymentFromDoc("order", order)
        : primaryLinkedSource === "rental" && linkedRental
          ? buildLinkedPaymentFromDoc("rental", linkedRental)
          : {
              source: "application",
              status:
                nullableTrim(app.paymentStatus) ?? nullableTrim((app as any).paymentInfo?.status),
              method:
                nullableTrim((app as any).paymentInfo?.method) ?? nullableTrim(app.paymentMethod),
              provider:
                nullableTrim((app as any).paymentInfo?.provider) ??
                nullableTrim((app as any).paymentProvider),
              easyPayProvider:
                typeof (app as any).paymentInfo?.easyPayProvider === "string"
                  ? (app as any).paymentInfo.easyPayProvider
                  : null,
              tid:
                typeof (app as any).paymentInfo?.tid === "string"
                  ? (app as any).paymentInfo.tid
                  : null,
              bank:
                typeof (app as any).paymentInfo?.bank === "string"
                  ? (app as any).paymentInfo.bank
                  : typeof app.shippingInfo?.bank === "string"
                    ? app.shippingInfo.bank
                    : null,
              depositor:
                typeof (app as any).paymentInfo?.depositor === "string"
                  ? (app as any).paymentInfo.depositor
                  : typeof app.shippingInfo?.depositor === "string"
                    ? app.shippingInfo.depositor
                    : null,
              cardDisplayName:
                typeof (app as any).paymentInfo?.cardDisplayName === "string"
                  ? (app as any).paymentInfo.cardDisplayName
                  : null,
              cardCompany:
                typeof (app as any).paymentInfo?.cardCompany === "string"
                  ? (app as any).paymentInfo.cardCompany
                  : null,
              cardLabel:
                typeof (app as any).paymentInfo?.cardLabel === "string"
                  ? (app as any).paymentInfo.cardLabel
                  : null,
              approvedAt: toIsoOrNull((app as any).paymentInfo?.approvedAt),
              niceSync: (app as any).paymentInfo?.niceSync
                ? {
                    lastSyncedAt: toIsoOrNull((app as any).paymentInfo.niceSync.lastSyncedAt),
                    pgStatus:
                      typeof (app as any).paymentInfo.niceSync.pgStatus === "string"
                        ? (app as any).paymentInfo.niceSync.pgStatus
                        : null,
                    source:
                      typeof (app as any).paymentInfo.niceSync.source === "string"
                        ? (app as any).paymentInfo.niceSync.source
                        : null,
                    resultCode:
                      typeof (app as any).paymentInfo.niceSync.resultCode === "string"
                        ? (app as any).paymentInfo.niceSync.resultCode
                        : null,
                    resultMsg:
                      typeof (app as any).paymentInfo.niceSync.resultMsg === "string"
                        ? (app as any).paymentInfo.niceSync.resultMsg
                        : null,
                    canceledAt: toIsoOrNull((app as any).paymentInfo.niceSync.canceledAt),
                    cancelAmount:
                      typeof (app as any).paymentInfo.niceSync.cancelAmount === "number"
                        ? (app as any).paymentInfo.niceSync.cancelAmount
                        : null,
                  }
                : null,
              rawSummary: (app as any).paymentInfo?.rawSummary
                ? {
                    orderId:
                      typeof (app as any).paymentInfo.rawSummary.orderId === "string"
                        ? (app as any).paymentInfo.rawSummary.orderId
                        : null,
                    resultCode:
                      typeof (app as any).paymentInfo.rawSummary.resultCode === "string"
                        ? (app as any).paymentInfo.rawSummary.resultCode
                        : null,
                    resultMsg:
                      typeof (app as any).paymentInfo.rawSummary.resultMsg === "string"
                        ? (app as any).paymentInfo.rawSummary.resultMsg
                        : null,
                    goodsName:
                      typeof (app as any).paymentInfo.rawSummary.goodsName === "string"
                        ? (app as any).paymentInfo.rawSummary.goodsName
                        : null,
                  }
                : null,
            };

    const niceCheckout = await getStringingNiceCheckoutView(db, app);
    const now = new Date();
    return NextResponse.json({
      id: app._id.toString(),
      orderId: app.orderId?.toString() || null,
      rentalId: (app as any).rentalId?.toString?.() || null,
      paymentSource: paymentSourceRaw || null,
      linkedOrderSummary,
      linkedRentalSummary,
      primaryLinkedSource,
      linkedOrderPickupMethod,
      linkedOrderItems,
      // 사용자 확정 시각 (없으면 null)
      userConfirmedAt:
        (app as any).userConfirmedAt instanceof Date
          ? (app as any).userConfirmedAt.toISOString()
          : typeof (app as any).userConfirmedAt === "string"
            ? (app as any).userConfirmedAt
            : null,
      // 주문 cancelRequest도 한글/영문 혼재 가능 → 표준화해서 내려야 UI가 안 깨짐
      orderCancelStatus: normalizeCancelStatus(order?.cancelRequest?.status) ?? "none",
      orderStatus: order?.status ?? null,
      orderPaymentStatus: order?.paymentStatus ?? null,
      customer: {
        name: app.customer?.name ?? app.userSnapshot?.name ?? app.guestName ?? "-",
        email: app.customer?.email ?? app.userSnapshot?.email ?? app.guestEmail ?? "-",
        phone: app.customer?.phone ?? app.shippingInfo?.phone ?? app.guestPhone ?? "",
        address: app.customer?.address ?? app.shippingInfo?.address ?? "",
        addressDetail: app.customer?.addressDetail ?? app.shippingInfo?.addressDetail ?? "",
        postalCode: app.customer?.postalCode ?? app.shippingInfo?.postalCode ?? "",
      },
      // Date/string 혼재 방어 (NextResponse.json에서 Date는 ISO로 직렬화되지만, 명시해두면 안전)
      requestedAt:
        app.createdAt instanceof Date ? app.createdAt.toISOString() : (app.createdAt ?? null),
      desiredDateTime: app.desiredDateTime,
      status: app.status,
      paymentStatus: app.paymentStatus,
      ...(isAdmin ? {
        workflowRevision: getStringingWorkflowRevision(app),
        pendingBankAmount: getPendingStringingBankAmount(app, now),
      } : {}),
      niceCheckout,
      paymentLifecycle: !order && !linkedRental
        ? resolvePaymentLifecycle({ kind: "stringing", record: app, stringingCheckout: niceCheckout }, now)
        : undefined,
      nicePaymentCheckAvailable: !!app.nicePaymentAttempt?.orderId && app.paymentInfo?.provider === "nicepay",
      workPaymentCheckRequired: needsStringingNicePaymentCheck(app),
      niceStringingPaymentLabel: getNiceStringingPaymentLabel(app),
      linkedPayment,
      shippingInfo: app.shippingInfo || null,
      collectionMethod,
      inboundRequired,
      needsInboundTracking,
      memo: app.memo || "",
      photos: app.photos || [],
      stringDetails: {
        racketType: sd.racketType ?? "",
        preferredDate: sd.preferredDate ?? "",
        preferredTime: sd.preferredTime ?? "",
        requirements: sd.requirements ?? "",
        stringTypes: Array.isArray(sd.stringTypes) ? sd.stringTypes : [],
        stringItems,
        racketLines,
        ...(sd.customStringName ? { customStringName: sd.customStringName } : {}),
      },
      // 방문 예약 슬롯 정보 (없으면 null)
      visitSlotCount:
        typeof (app as any).visitSlotCount === "number" ? (app as any).visitSlotCount : null,
      visitDurationMinutes:
        typeof (app as any).visitDurationMinutes === "number"
          ? (app as any).visitDurationMinutes
          : null,

      lines: racketLines,
      items,
      total,
      totalPrice: toNullableFiniteNumber(app.totalPrice),
      packageInfo,
      packageConsumptions,
      // 신청 취소 요청 정보
      cancelRequest: (() => {
        const effectiveCancelRequest =
          app.cancelRequest ??
          ((app as any).status === "취소" && (app as any).adminCancel
            ? {
                status: "approved",
                reasonCode: "관리자 직접 취소",
                reasonText: (app as any).adminCancel.reason ?? "",
                requestedAt: (app as any).adminCancel.canceledAt ?? (app as any).updatedAt ?? null,
                handledAt: (app as any).adminCancel.canceledAt ?? null,
                refundAccount: null,
              }
            : null);
        return effectiveCancelRequest
          ? {
              status: normalizeCancelStatus(effectiveCancelRequest.status),
              reasonCode: effectiveCancelRequest.reasonCode ?? undefined,
              reasonText: effectiveCancelRequest.reasonText ?? undefined,
              requestedAt: effectiveCancelRequest.requestedAt ?? null,
              handledAt: effectiveCancelRequest.handledAt ?? null,
              refundAccount: effectiveCancelRequest.refundAccount ?? null,
            }
          : { status: "none", refundAccount: null };
      })(),

      history: (app.history ?? []).map((record: HistoryRecord) => ({
        status: record.status,
        date: record.date,
        description: record.description,
      })),
      purchasedStrings,
      orderStrings,
      orderHasRacket,
    });
  } catch (e) {
    console.error("[GET stringing_application]", e);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

// ================= PATCH (기존 소유권 가드를 통과한 수정) =================
export async function handlePatchStringingApplication(req: Request, id: string, auth: { isAdmin: boolean } = { isAdmin: false }) {
  try {
    const client = await clientPromise;
    const db = await getDb();
    const body: unknown = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "올바른 수정 정보를 입력해주세요." }, { status: 400 });
    }
    const input = body as Record<string, unknown>;
    const ordinaryFields = ["name", "email", "phone", "address", "addressDetail", "postalCode", "depositor", "stringDetails"];
    const financialFields = ["stringItems", "totalPrice"];
    for (const key of Object.keys(input)) {
      if (financialFields.includes(key)) {
        return NextResponse.json({ error: auth.isAdmin ? "이 API에서는 안전한 구성·금액 변경을 지원하지 않습니다." : "수정 권한이 없는 필드입니다." }, { status: auth.isAdmin ? 409 : 403 });
      }
      if (!ordinaryFields.includes(key)) return NextResponse.json({ error: "수정 권한이 없는 필드입니다." }, { status: 403 });
      if (key !== "stringDetails" && typeof input[key] !== "string") return NextResponse.json({ error: "수정 항목은 문자열이어야 합니다." }, { status: 400 });
    }
    if ("stringDetails" in input) {
      const details = input.stringDetails;
      if (!details || typeof details !== "object" || Array.isArray(details)) return NextResponse.json({ error: "스트링 수정 정보 형식이 올바르지 않습니다." }, { status: 400 });
      for (const key of Object.keys(details)) {
        if (["stringTypes", "customStringName", "racketType", "stringItems", "totalPrice", "lines"].includes(key)) {
          // 결제 준비와 공유하는 선점 없이 금액·장착 구성을 변경하지 않는다.
          return NextResponse.json({ error: auth.isAdmin ? "이 API에서는 안전한 구성·금액 변경을 지원하지 않습니다." : "수정 권한이 없는 필드입니다." }, { status: auth.isAdmin ? 409 : 403 });
        }
        if (!["desiredDateTime", "requirements"].includes(key)) return NextResponse.json({ error: "수정 권한이 없는 필드입니다." }, { status: 403 });
        if (typeof (details as Record<string, unknown>)[key] !== "string") return NextResponse.json({ error: "예약 시간과 요청사항은 문자열이어야 합니다." }, { status: 400 });
      }
    }
    if (!Object.keys(input).some((key) => key !== "stringDetails") &&
        (!input.stringDetails || Object.keys(input.stringDetails).length === 0)) {
      return NextResponse.json({ error: "수정할 항목이 없습니다." }, { status: 400 });
    }
    const { name, email, phone, address, addressDetail, postalCode, depositor } = input as Record<string, string | undefined>;
    const stringDetails = input.stringDetails as { desiredDateTime?: string; requirements?: string } | undefined;

    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid application ID" }, { status: 400 });
    }

    const app = await db.collection("stringing_applications").findOne({ _id: new ObjectId(id) });
    if (!app) return NextResponse.json({ error: "Application not found" }, { status: 404 });

    const isVisit = normalizeCollection(app.collectionMethod ?? app.shippingInfo?.collectionMethod) === "visit";
    const protectReservationFields = stringDetails?.desiredDateTime !== undefined;
    const protectVisit = isVisit && protectReservationFields;
    const snapshot: Document = {
      _id: app._id, status: app.status ?? null, cancelRequest: app.cancelRequest ?? null,
      collectionMethod: app.collectionMethod ?? null,
      "shippingInfo.collectionMethod": app.shippingInfo?.collectionMethod ?? null,
      stringDetails: app.stringDetails ?? null, stringItems: app.stringItems ?? null,
      visitSlotCount: app.visitSlotCount ?? null, visitDurationMinutes: app.visitDurationMinutes ?? null,
      updatedAt: app.updatedAt ?? null,
      paymentStatus: app.paymentStatus ?? null, paymentInfo: app.paymentInfo ?? null, nicePaymentAttempt: app.nicePaymentAttempt ?? null,
      servicePaid: app.servicePaid ?? null, packageApplied: app.packageApplied ?? null,
      orderId: app.orderId ?? null, rentalId: app.rentalId ?? null,
      customer: app.customer ?? null, shippingInfo: app.shippingInfo ?? null,
    };
    const patch = async (session: ClientSession) => {
    const appDoc = await db.collection("stringing_applications").findOne(snapshot, { session });
    if (!appDoc) throw Object.assign(new Error("신청서가 변경되었습니다. 최신 상태를 확인해주세요."), { status: 409 });
    if (hasUnresolvedStringingNiceApproval(appDoc) || (protectVisit && appDoc.nicePaymentAttempt?.status === "ready")) {
      throw Object.assign(new Error("결제 시도가 진행 중이거나 결과 확인이 필요합니다."), { status: 409 });
    }
    if (!auth.isAdmin) {
      const canceling = (document: Document) => isOrderCancellationInFlight(document) || isStandaloneNiceCancelLocked(document) ||
        ![undefined, null, "none", "rejected"].includes(document.cancelRequest?.status) ||
        /취소|환불|cancel|refund/i.test(String(document.paymentStatus ?? "") + " " + String(document.paymentInfo?.status ?? ""));
      if (!(INPROGRESS_STATUSES as readonly string[]).includes(String(appDoc.status ?? "")) || canceling(appDoc)) {
        throw Object.assign(new Error("현재 신청 상태에서는 수정할 수 없습니다."), { status: 409 });
      }
      // 부모의 취소 선점도 같은 트랜잭션의 실제 부모 쓰기와 충돌하게 한다.
      const parentId = appDoc.orderId ?? appDoc.rentalId;
      if (parentId) {
        if (!ObjectId.isValid(String(parentId)) || (appDoc.orderId && appDoc.rentalId)) throw Object.assign(new Error("연결 정보를 확인해야 합니다."), { status: 409 });
        const parents = db.collection(appDoc.orderId ? "orders" : "rental_orders");
        const parent = await parents.findOne({ _id: new ObjectId(String(parentId)) }, { session });
        if (!parent || canceling(parent)) throw Object.assign(new Error("취소 처리 중인 연결 신청서는 수정할 수 없습니다."), { status: 409 });
        const previousTime = parent.updatedAt instanceof Date ? parent.updatedAt.getTime()
          : typeof parent.updatedAt === "string" ? Date.parse(parent.updatedAt) : NaN;
        const updatedAt = new Date(Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0));
        if (!Number.isFinite(updatedAt.getTime())) throw Object.assign(new Error("연결 문서의 수정 시각을 확인해야 합니다."), { status: 409 });
        const savedParent = await parents.updateOne({ ...orderCancelSnapshot(parent), updatedAt: parent.updatedAt ?? null }, {
          $set: { updatedAt: typeof parent.updatedAt === "string" ? updatedAt.toISOString() : updatedAt },
        }, { session });
        if (!savedParent.acknowledged || savedParent.matchedCount !== 1 || savedParent.modifiedCount !== 1) throw Object.assign(new Error("연결 상태가 변경되었습니다."), { status: 409 });
      }
    }
    let slotCount = 1;
    if (protectVisit) {
      if (isStringingCanceledStatus(appDoc.status) || isStandaloneNiceCancelLocked(appDoc) ||
          ![undefined, null, "none", "rejected"].includes(appDoc.cancelRequest?.status)) {
        throw Object.assign(new Error("취소 처리 중이거나 취소된 신청서의 예약은 변경할 수 없습니다."), { status: 409 });
      }
      if (appDoc.visitSlotCount != null) {
        if (typeof appDoc.visitSlotCount !== "number" || !Number.isFinite(appDoc.visitSlotCount)) {
          throw Object.assign(new Error("기존 예약 슬롯 수를 확인해야 합니다."), { status: 409 });
        }
        slotCount = Math.max(1, Math.floor(appDoc.visitSlotCount));
      }

    }

    const setFields: any = {};
    const pushHistory: any[] = [];

    // 고객정보 변경
    if (name || email || phone || address || addressDetail || postalCode) {
      // 기존 customer 병합
      const baseCustomer = appDoc.customer ?? {
        name: appDoc.userSnapshot?.name ?? appDoc.guestName ?? "",
        email: appDoc.userSnapshot?.email ?? appDoc.guestEmail ?? "",
        phone: appDoc.guestPhone ?? appDoc.shippingInfo?.phone ?? "",
        address: appDoc.shippingInfo?.address ?? "",
        addressDetail: appDoc.shippingInfo?.addressDetail ?? "",
        postalCode: appDoc.shippingInfo?.postalCode ?? "",
      };
      setFields.customer = {
        ...baseCustomer,
        ...(name ? { name } : {}),
        ...(email ? { email } : {}),
        ...(phone ? { phone } : {}),
        ...(address ? { address } : {}),
        ...(addressDetail ? { addressDetail } : {}),
        ...(postalCode ? { postalCode } : {}),
      };
      setFields.searchEmailLower = normalizeEmailForSearch(setFields.customer.email);
      pushHistory.push({
        status: "고객정보수정",
        date: new Date(),
        description: "고객 정보를 수정했습니다.",
      });
    }

    // 결제정보 변경
    if (depositor !== undefined) {
      setFields["shippingInfo.depositor"] = depositor;
      pushHistory.push({
        status: "입금자명 수정",
        date: new Date(),
        description: `입금자명을 "${depositor}"(으)로 수정했습니다.`,
      });
    }

    // 스트링 세부정보 변경
    let hasTimeChange = false; //
    if (stringDetails) {
      //  스트링 관련 필드 변경 감지
      hasTimeChange = typeof stringDetails.desiredDateTime !== "undefined";

      // 날짜/시간
      if (hasTimeChange) {
        const parsed = typeof stringDetails.desiredDateTime === "string"
          ? /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::00(?:\.000)?)?$/.exec(stringDetails.desiredDateTime) : null;
        const date = parsed?.[1] ?? "";
        const time = parsed ? `${parsed[2]}:${parsed[3]}` : "";
        const calendarDate = new Date(`${date}T00:00:00.000Z`);
        if (!parsed || !Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== date) {
          throw Object.assign(new Error("올바른 예약 날짜와 시간을 입력해주세요."), { status: 400 });
        }
        if (protectVisit && (date !== appDoc.stringDetails?.preferredDate || time !== appDoc.stringDetails?.preferredTime)) {
          const reservation = await guardVisitReservation({ db, date, time, slotCount, session, excludeApplicationId: appDoc._id });
          setFields.visitDurationMinutes = reservation.durationMinutes;
        }
        setFields["stringDetails.preferredDate"] = date;
        setFields["stringDetails.preferredTime"] = time;
        setFields.desiredDateTime = stringDetails.desiredDateTime;
      }

      if (hasTimeChange) {
        pushHistory.push({
          status: "스트링 정보 수정",
          date: new Date(),
          description: "스트링 세부 정보를 수정했습니다.",
        });
      }

      if (
        typeof stringDetails.requirements !== "undefined" &&
        stringDetails.requirements !== appDoc.stringDetails?.requirements
      ) {
        setFields["stringDetails.requirements"] = stringDetails.requirements;
        pushHistory.push({
          status: "요청사항 수정",
          date: new Date(),
          description: "요청사항을 수정했습니다.",
        });
      }
    }

    if (Object.keys(setFields).length === 0 && pushHistory.length === 0) return NextResponse.json({ success: true });

    // 실제 업데이트
    const result = await db
      .collection("stringing_applications")
      .updateOne(snapshot, {
        $set: setFields,
        $push: { history: { $each: pushHistory } },
      } as any, { session });

    if (!result.acknowledged || result.matchedCount !== 1 || result.modifiedCount !== 1) {
      throw Object.assign(new Error("신청서가 변경되었습니다. 최신 상태를 확인해주세요."), { status: 409 });
    }

    // 동기화: 연결된 일반 주문서가 있으면 고객 정보 / 입금자명 반영
    if (appDoc.orderId && ObjectId.isValid(appDoc.orderId)) {
      const ordersColl = db.collection("orders");
      const order = await ordersColl.findOne({
        _id: new ObjectId(appDoc.orderId),
      }, { session });
      if (order) {
        // 고객 정보 동기화
        if (setFields.customer) {
          await ordersColl.updateOne({ _id: new ObjectId(appDoc.orderId) }, {
            $set: {
              customer: {
                ...((order as any).customer ?? {}),
                name: setFields.customer.name,
                email: setFields.customer.email,
                phone: setFields.customer.phone,
                address: setFields.customer.address,
                addressDetail: setFields.customer.addressDetail ?? "",
                postalCode: setFields.customer.postalCode,
              },
            },
            $push: {
              history: {
                status: "고객정보수정(동기화)",
                date: new Date(),
                description: "스트링 신청서에서 고객 정보를 동기화했습니다.",
              },
            },
          } as any, { session });
        }

        // 입금자명(depositor) 동기화 (스트링 신청서에서 변경된 경우)
        if (typeof depositor !== "undefined") {
          await ordersColl.updateOne({ _id: new ObjectId(appDoc.orderId) }, {
            $set: { "shippingInfo.depositor": depositor },
            $push: {
              history: {
                status: "입금자명 수정(동기화)",
                date: new Date(),
                description: "스트링 신청서에서 입금자명을 동기화했습니다.",
              },
            },
          } as any, { session });
        }
      }
    }

    return NextResponse.json({ success: true });
    };
    const session = client.startSession();
    try {
      const response = await session.withTransaction(() => patch(session));
      if (!response) throw Object.assign(new Error("예약 변경을 완료할 수 없습니다."), { status: 409 });
      return response;
    } finally {
      await session.endSession();
    }
  } catch (e: any) {
    if (e?.status) {
      return NextResponse.json({ error: e.message ?? "요청 처리 실패" }, { status: e.status });
    }
    console.error("[PATCH stringing_application]", e);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

// ========== 신청서의 상태 업데이트 ==========
function isCancelApplicationStatus(status: unknown): boolean {
  return String(status ?? "").trim() === "취소";
}

async function hasStringingWorkPaymentEvidence(db: Db, app: Document, now: Date) {
  const provider = normalizeStatusText(app.paymentInfo?.provider);
  const online = isStandaloneNiceStringing(app) || provider === "tosspayments";
  const pgOrderId = nullableTrim(app.paymentInfo?.rawSummary?.orderId);
  const session = online && pgOrderId ? await tossPaymentSessions(db).findOne({
    flowType: "stringing_application",
    applicationId: String(app._id),
    ...(provider === "tosspayments"
      ? { provider: "toss", tossOrderId: pgOrderId }
      : { provider: "nicepay", niceOrderId: pgOrderId }),
  }) : null;
  if (online && (!session || session.status !== "approved" ||
      (app.nicePaymentAttempt && !matchesStringingNiceSession(app.nicePaymentAttempt, session)))) {
    return false;
  }

  const view = resolvePaymentLifecycle({ kind: "stringing", record: app, session: session ?? undefined }, now);
  if (view.needsPaymentCheck || view.refundStatus) return false;
  if (view.paymentState === "package_applied") {
    if (app.packageApplied !== true || !app.packagePassId || !ObjectId.isValid(String(app.packagePassId)) || !app.userId) return false;
    const passId = new ObjectId(String(app.packagePassId));
    const expectedCount = resolveRequiredPassCountFromInput({
      lines: getApplicationLines(app.stringDetails),
      stringTypes: app.stringDetails?.stringTypes,
    });
    if (!expectedCount) return false;
    const [pass, charges] = await Promise.all([
      db.collection("service_passes").findOne({ _id: passId }),
      db.collection<ServicePassConsumption>("service_pass_consumptions")
        .find({ applicationId: app._id, reverted: { $ne: true } }).toArray(),
    ]);
    return Boolean(pass && String(pass.userId) === String(app.userId) && pass.status !== "cancelled" &&
      Number.isSafeInteger(pass.usedCount) && pass.usedCount >= expectedCount &&
      charges.length === 1 && String(charges[0].passId) === String(passId) && (charges[0].count ?? 1) === expectedCount &&
      Array.isArray(pass.redemptions) && pass.redemptions.some((entry) =>
        String(entry.applicationId) === String(app._id) && !entry.reverted));
  }

  return view.paymentState === "paid" && view.evidence.internalApplication === "verified" &&
    view.amount !== null && view.amount > 0 && view.amount === app.totalPrice &&
    (online ? view.evidence.approval === "verified" && app.servicePaid === true
      : view.reason === "settled" && view.evidence.approval === "not_applicable");
}

export async function handleUpdateApplicationStatus(
  req: Request,
  context: { params: { id: string } },
  legacyAdmin?: { db: Db; userId: string },
) {
  const adminAuth = legacyAdmin ? { ok: true as const, ...legacyAdmin } : await requireAdminUserFromAccessToken();
  if (!adminAuth.ok) return adminAuth.response;

  const demoMutationBlock = getPortfolioDemoAdminMutationBlock(req);
  if (demoMutationBlock) return demoMutationBlock;

  const csrf = verifyAdminCsrf(req);
  if (!csrf.ok) return csrf.res;

  const { id } = context.params;
  if (!ObjectId.isValid(id)) return new NextResponse("Invalid ID", { status: 400 });

  const body: Record<string, unknown> | null = await req.json().catch(() => null);
  const { action, status: requestedStatus, expectedStatus, expectedRevision, requestId,
    expectedAmount, depositVerified } = body ?? {};
  const bankConfirmation = action === "confirm_bank_transfer" && !legacyAdmin && requestedStatus === undefined;
  const status = bankConfirmation ? expectedStatus : requestedStatus;
  const allowedStatuses: readonly string[] = legacyAdmin ? APPLICATION_STATUSES : [...APPLICATION_STATUSES, "draft", "취소"];
  if ((action !== undefined && !bankConfirmation) || typeof status !== "string" || !allowedStatuses.includes(status) ||
      typeof expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(expectedRevision) ||
      (bankConfirmation && (typeof expectedAmount !== "number" || !Number.isSafeInteger(expectedAmount) || expectedAmount <= 0 || depositVerified !== true || !requestId)) ||
      typeof expectedStatus !== "string" || !expectedStatus.trim() || expectedStatus.length > 100 ||
      (requestId !== undefined && (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(requestId)))) {
    return NextResponse.json({ error: "이전 상태와 변경 요청을 확인할 수 없습니다. 화면을 새로고침해 주세요." }, { status: 400 });
  }

  const db = adminAuth.db;
  const actorId = ObjectId.isValid(adminAuth.userId) ? new ObjectId(adminAuth.userId) : adminAuth.userId;
  const applicationId = new ObjectId(id);
  const applications = db.collection("stringing_applications");
  const beforeAppDoc = await applications.findOne({ _id: applicationId });
  if (!beforeAppDoc) return NextResponse.json({ error: "신청서를 찾을 수 없습니다." }, { status: 404 });

  const linkedSource = normalizeStatusText(beforeAppDoc.paymentSource);
  if (beforeAppDoc.orderId || beforeAppDoc.rentalId || /^(order|rental):/.test(linkedSource)) {
    return NextResponse.json({
      error: "주문/대여와 연결된 신청서는 부모 거래의 진행 단계에서 변경해 주세요.",
    }, { status: 409 });
  }

  const conflict = () => NextResponse.json({
    error: "신청서가 변경되었습니다. 최신 상태를 확인해 주세요.",
    code: "STRINGING_STATUS_CONFLICT",
  }, { status: 409 });
  const noop = () => NextResponse.json({ success: true, noop: true });
  const receipt = (doc: Document) => requestId && Array.isArray(doc.history)
    ? doc.history.find((entry) => entry?.adminStatusChange?.requestId === requestId) : null;
  const isReplay = (doc: Document, entry = receipt(doc)) => {
    const saved = entry?.adminStatusChange;
    return Boolean(saved && saved.expectedStatus === expectedStatus && saved.expectedRevision === expectedRevision &&
      saved.actorId === String(actorId) && saved.action === action &&
      (bankConfirmation ? saved.amount === expectedAmount && doc.paymentStatus === "결제완료"
        : doc.status === status && entry.status === status));
  };
  const previousReceipt = receipt(beforeAppDoc);
  if (previousReceipt) return isReplay(beforeAppDoc, previousReceipt) ? noop() : conflict();
  if (beforeAppDoc.status !== expectedStatus || getStringingWorkflowRevision(beforeAppDoc) !== expectedRevision) return conflict();
  if (!bankConfirmation && beforeAppDoc.status === status) return noop();

  const now = new Date();
  const filter = stringingWorkflowWriteFilter(beforeAppDoc);
  const version = new ObjectId().toHexString();
  const adminStatusChange = requestId ? {
    requestId, expectedStatus, expectedRevision, actorId: String(actorId),
    ...(bankConfirmation ? { action, amount: expectedAmount } : {}),
  } : undefined;
  if (bankConfirmation) {
    const amount = getPendingStringingBankAmount(beforeAppDoc, now);
    if (amount === null || amount !== expectedAmount) {
      return NextResponse.json({ error: "입금 대기 상태, 신청 소유 정보 또는 저장 금액을 다시 확인해 주세요." }, { status: 409 });
    }
    const saved = await db.collection<{
      history?: Array<HistoryRecord & { adminStatusChange?: typeof adminStatusChange }>;
    }>("stringing_applications").updateOne(filter, {
      $set: {
        paymentStatus: "결제완료", servicePaid: true, paidAt: now,
        "paymentInfo.status": "paid", "paymentInfo.total": amount,
        updatedAt: now, adminWorkflowVersion: version,
      },
      $push: { history: {
        status: beforeAppDoc.status, date: now, description: "관리자가 무통장입금 내역을 확인했습니다.",
        adminStatusChange,
      } },
    });
    if (!saved.matchedCount) {
      const latest = await applications.findOne({ _id: applicationId });
      return latest && isReplay(latest) ? noop() : conflict();
    }
    await appendAdminAudit(db, {
      type: "stringing_application.update", actorId, targetId: applicationId,
      message: "단독 교체서비스 무통장입금 확인",
      diff: {
        before: { paymentStatus: beforeAppDoc.paymentStatus },
        after: { paymentStatus: "결제완료", amount, paidAt: now },
        metadata: { changedKeys: ["paymentStatus", "paymentInfo", "servicePaid", "paidAt"] },
      },
    }, req);
    return NextResponse.json({ success: true });
  }

  const wasCanceled = isCancelApplicationStatus(beforeAppDoc.status);
  const willBeCanceled = isCancelApplicationStatus(status);
  const standaloneNice = isStandaloneNiceStringing(beforeAppDoc);
  const paymentReversed = [
    beforeAppDoc.paymentStatus, beforeAppDoc.paymentInfo?.status,
    beforeAppDoc.paymentInfo?.niceSync?.pgStatus, beforeAppDoc.paymentNiceSync?.pgStatus,
  ].some((value) => isOrderRefundedStatus(value) || isOrderCanceledStatus(value) ||
    ["부분취소", "partialcanceled", "partialcancelled", "partial_canceled", "partial_cancelled"].includes(normalizeStatusText(value)));
  const shippingClosed = isAdminStringingShippingClosed({
    status: beforeAppDoc.status,
    userConfirmedAt: beforeAppDoc.userConfirmedAt,
  });
  if (!willBeCanceled && (shippingClosed || isOrderCanceledStatus(beforeAppDoc.status) ||
      ["완료", "done", "completed", "취소처리중", "cancel_processing", "cancelprocessing"].includes(normalizeStatusText(beforeAppDoc.status)) ||
      paymentReversed ||
      ["requested", "요청", "approved", "승인", "approved_pending_pg_cancel", "approved_pending_finalization"].includes(normalizeStatusText(beforeAppDoc.cancelRequest?.status)))) {
    return NextResponse.json({ error: "취소·환불 또는 종료 상태에서는 작업 상태를 변경할 수 없습니다." }, { status: 409 });
  }
  if (status === "draft" && (standaloneNice || beforeAppDoc.paidAt != null)) {
    return NextResponse.json({ error: "카드 신청 또는 입금 확인된 신청은 임시저장으로 되돌릴 수 없습니다." }, { status: 409 });
  }
  if (willBeCanceled && beforeAppDoc.paidAt != null) {
    return NextResponse.json({ error: "입금이 확인된 신청은 전용 취소 경로에서 처리해 주세요." }, { status: 409 });
  }
  if (isStandaloneNiceCancelLocked(beforeAppDoc) ||
      (willBeCanceled && (requiresStandaloneNiceCancellation(beforeAppDoc) || hasUntrackedStringingNicePayment(beforeAppDoc)))) {
    return standaloneNiceCancelConflict("NICEPAY 취소 진행·재조정은 전용 관리자 취소 API에서 처리해주세요.");
  }
  if (isStringingWorkStatus(status)) {
    const shipping = getAdminStringingShipping({
      collectionMethod: beforeAppDoc.collectionMethod,
      shippingInfo: beforeAppDoc.shippingInfo,
    });
    if (shipping.hasConflict) {
      return NextResponse.json({ error: adminShippingConflictMessage }, { status: 409 });
    }
    try {
      if (needsStringingNicePaymentCheck(beforeAppDoc) || !await hasStringingWorkPaymentEvidence(db, beforeAppDoc, now)) {
        return NextResponse.json({
          error: standaloneNice ? STRINGING_PAYMENT_REQUIRED_MESSAGE : "입금 또는 패키지 사용 근거를 확인한 뒤 작업을 진행해 주세요.",
          code: "STRINGING_PAYMENT_CHECK_REQUIRED",
        }, { status: 409 });
      }
    } catch (error) {
      console.error("[handleUpdateApplicationStatus] payment evidence unavailable", error);
      return NextResponse.json({ error: "결제 근거를 조회할 수 없습니다. 잠시 후 다시 확인해 주세요." }, { status: 503 });
    }
  }

  const finalize = async (session?: ClientSession) => {
    let gaugeRestore: any = {
      restored: false,
      skippedReason: "not_checked",
      setFields: {} as Record<string, unknown>,
    };
    let variantRestore: any = {
      restored: false,
      skippedReason: "not_checked",
      setFields: {} as Record<string, unknown>,
    };
    if (willBeCanceled && !wasCanceled) {
      variantRestore = await restoreStringingVariantStockIfNeeded(db, beforeAppDoc, now, session);
      if (variantRestore.errorResponse) {
        if (session) throw new StringingCancelWriteError(variantRestore.errorResponse);
        return variantRestore.errorResponse;
      }
      gaugeRestore = await restoreStringingGaugeStockIfNeeded(
        db,
        beforeAppDoc,
        now,
        "status_changed_to_cancel",
        session,
      );
      if (gaugeRestore.errorResponse) {
        if (session) throw new StringingCancelWriteError(gaugeRestore.errorResponse);
        return gaugeRestore.errorResponse;
      }
    }

    // description 따로 준비
    const description = `신청서 상태가 [${status}]로 변경되었습니다.`;

    // historyEntry 객체 구성
    const historyEntry = {
      status,
      date: now,
      description,
      ...(adminStatusChange && { adminStatusChange }),
    };

    // 상태 + 이력 함께 업데이트
    const colorRestore =
      status === "취소"
        ? await restoreStringingColorStockIfNeeded(db, beforeAppDoc, now, "status_changed_to_cancel", session)
        : { setFields: {} };
    if ((colorRestore as any).errorResponse) {
      if (session) throw new StringingCancelWriteError((colorRestore as any).errorResponse);
      return (colorRestore as any).errorResponse;
    }
    if (session && beforeAppDoc.packageApplied && beforeAppDoc.packagePassId) {
      await revertConsumption(db, beforeAppDoc.packagePassId, beforeAppDoc._id, { session });
    }
    const updateOps: any = {
      $set: {
        status,
        updatedAt: now,
        adminWorkflowVersion: version,
        ...(variantRestore.setFields ?? {}),
        ...(gaugeRestore.setFields ?? {}),
        ...((colorRestore as any).setFields ?? {}),
      },
      $push: { history: { $each: [historyEntry] } },
    };

    // draft가 아니면 TTL 필드 제거(삭제 대상에서 제외)
    if (status !== "draft") {
      updateOps.$unset = { expireAt: "" };
    }

    const result = await db
      .collection("stringing_applications")
      .updateOne(
        session
          ? { _id: new ObjectId(id) }
          : filter,
        updateOps, { session },
      );

    // 신청서를 찾지 못했을 경우
    if (result.matchedCount === 0) {
      if (session) throw new Error("STRINGING_CANCEL_SAVE_FAILED");
      const latest = await applications.findOne({ _id: applicationId });
      if (latest) return isReplay(latest) ? noop() : conflict();
      return NextResponse.json({ error: "신청서를 찾을 수 없습니다." }, { status: 404 });
    }

    return true;
  };
  let finalized;
  try {
    finalized = willBeCanceled && !requiresStandaloneNiceCancellation(beforeAppDoc)
      ? await withStandaloneCancelTransaction(db, beforeAppDoc, finalize, filter)
      : await finalize();
  } catch (error) {
    if (error instanceof StringingCancelWriteError) {
      if (error.response.status === 409 && requestId) {
        const latest = await applications.findOne({ _id: applicationId });
        if (latest && isReplay(latest)) return noop();
      }
      return error.response;
    }
    console.error("[handleUpdateApplicationStatus] cancellation transaction failed", error);
    return NextResponse.json({ error: "신청서 취소 저장에 실패했습니다." }, { status: 500 });
  }
  if (finalized instanceof Response) return finalized;

  const appDoc = await db.collection("stringing_applications").findOne({ _id: new ObjectId(id) });
  if (!appDoc) {
    return NextResponse.json({ error: "신청서를 찾을 수 없습니다." }, { status: 404 });
  }

  await appendAdminAudit(
    db,
    {
      type: "stringing_application.update",
      actorId,
      targetId: new ObjectId(id),
      message: "관리자 스트링잉 신청 상태 변경",
      diff: {
        before: {
          status: beforeAppDoc?.status ?? null,
          paymentStatus: normalizeLinkedPaymentStatus(beforeAppDoc?.paymentStatus ?? null),
          serviceType: beforeAppDoc?.serviceType ?? null,
        },
        after: {
          status,
          paymentStatus: normalizeLinkedPaymentStatus(appDoc?.paymentStatus ?? null),
          serviceType: appDoc?.serviceType ?? null,
        },
        metadata: {
          changedKeys: ["status"],
          actor: {
            id: String(adminAuth.userId),
            email: null,
            name: null,
            role: "admin",
          },
        },
      },
    },
    req,
  );

  //  정상 처리 시 성공 응답 반환
  return NextResponse.json({ success: true });
}

// ======== 스트링 신청서 취소 요청 (마이페이지) ========
export async function handleStringingCancelRequest(
  req: Request,
  { params }: { params: { id: string } },
) {
  try {
    // 인증/인가는 route.ts에서 선행 처리

    // 1) 파라미터 검증
    const { id } = params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }

    const db = await getDb();
    const col = db.collection("stringing_applications");

    const appDoc = await col.findOne({ _id: new ObjectId(id) });
    if (!appDoc) {
      return NextResponse.json({ error: "신청서를 찾을 수 없습니다." }, { status: 404 });
    }

    const paymentSourceRaw = String((appDoc as any).paymentSource ?? "").trim();
    if ((appDoc as any).rentalId || paymentSourceRaw.startsWith("rental:")) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "대여와 연결된 교체서비스 신청은 신청서 상세에서 단독으로 취소 요청할 수 없습니다.",
        },
        { status: 409 },
      );
    }

    // 3) 현재 상태가 취소 요청 가능한 상태인지 체크
    //    (완료/반송/취소는 요청 불가)
    if (["교체완료", "반송완료", "취소"].includes(appDoc.status)) {
      return NextResponse.json(
        { error: "이미 처리된 신청은 취소 요청을 할 수 없습니다." },
        { status: 400 },
      );
    }

    // 4) 요청 바디에서 사유 코드/자유 입력값 받기 (없으면 기본값)
    const body = await req.json().catch(() => ({}));
    const { reasonCode, reasonText } = (body ?? {}) as {
      reasonCode?: string;
      reasonText?: string;
    };

    const paymentContext = await resolveStringingCancelPaymentContext(db, appDoc);
    const needsRefundAccount =
      !paymentContext.packageApplied &&
      paymentContext.status === "결제완료" &&
      paymentContext.provider !== "nicepay";

    let refundAccount: { bank: string; account: string; holder: string } | undefined;
    if (needsRefundAccount) {
      const parsedRefundAccount = RefundAccountSchema.safeParse(
        (body as any)?.refundAccount ?? null,
      );
      if (!parsedRefundAccount.success) {
        return NextResponse.json(
          {
            ok: false,
            errorCode: "INVALID_REFUND_ACCOUNT",
            message: "환불 계좌 정보를 정확히 입력해주세요.",
            fieldErrors: parsedRefundAccount.error.flatten().fieldErrors,
          },
          { status: 400 },
        );
      }
      refundAccount = parsedRefundAccount.data;
    }

    const reasonLabelMap: Record<string, string> = {
      CHANGE_MIND: "단순 변심",
      WRONG_INFO: "신청 정보와 다름",
      SHIPPING_ISSUE: "배송 관련 문제",
      OTHER: "기타",
    };

    let reasonLabel: string;
    if (!reasonCode) {
      reasonLabel = "기타";
    } else if (reasonLabelMap[reasonCode]) {
      // 코드값으로 들어온 경우
      reasonLabel = reasonLabelMap[reasonCode];
    } else {
      // 이미 한글 라벨(예: '다른 상품으로 대체', '상품 정보와 다름')로 들어온 경우
      reasonLabel = reasonCode.trim();
    }

    const extra = reasonText?.trim() ? ` (${reasonText.trim()})` : "";

    const historyEntry: HistoryRecord = {
      status: "취소요청",
      date: new Date(),
      description: `고객이 신청 취소를 요청했습니다. 사유: ${reasonLabel}${extra} · ${needsRefundAccount ? "환불 계좌 정보가 등록되었습니다." : "환불계좌 입력 없이 접수되었습니다."}`,
    };

    // 5) 신청서 문서에 취소 요청 정보 + 히스토리 추가
    const now = new Date();
    const nextCancelRequest = {
      status: "requested",
      reasonCode: reasonCode ?? "OTHER",
      reasonText: reasonText ?? "",
      requestedAt: now,
      ...(refundAccount ? { refundAccount } : {}),
    };

    if (isStandaloneNiceCancelLocked(appDoc)) {
      return standaloneNiceCancelConflict("PG 취소 진행·재조정 중에는 취소 요청을 변경할 수 없습니다.");
    }
    const saved = await col.updateOne(stringingCancellationSnapshot(appDoc), {
      $set: {
        cancelRequest: nextCancelRequest,
      },
      // history 타입이 any라서 push에 as any 한 번 감싸줌
      $push: { history: historyEntry as any },
    } as any);
    if (!saved.matchedCount) return standaloneNiceCancelConflict();

    await sendAdminOperationalAlert({
      kind: "cancel_requested",
      title: "⚠️ 취소 요청 접수",
      summary: "교체서비스 신청 취소 요청이 접수되었습니다. 관리자 상세에서 확인해 주세요.",
      href: `/admin/applications/stringing/${id}`,
      dedupeKey: `cancel_requested:stringing_application:${id}:${now.toISOString()}`,
      priority: "high",
      fields: [
        { name: "대상", value: "교체서비스 신청" },
        { name: "신청번호", value: id },
        ...buildStringingAlertFields(appDoc, {}, null, null).slice(0, 7),
        { name: "사유", value: previewText(reasonText || reasonLabel, 100) || reasonLabel },
        { name: "환불계좌", value: needsRefundAccount ? "등록됨" : "미필요/미입력" },
      ],
    });

    const subject = buildCancelRefundSubject({
      userId: (appDoc as any).userId ? String((appDoc as any).userId) : null,
      applicationId: id,
    });

    try {
      await appendAudit(
        db,
        {
          type: "stringing_cancel_request_created",
          actorId: (appDoc as any).userId ? String((appDoc as any).userId) : undefined,
          targetId: id,
          message: "교체서비스 신청 취소 요청 생성",
          diff: {
            targetType: "stringing_application",
            applicationId: id,
            actorRole: "user",
            reasonCode: nextCancelRequest.reasonCode,
            reasonTextPreview: toReasonPreview(nextCancelRequest.reasonText),
            refundAccountMasked: maskRefundAccount(nextCancelRequest.refundAccount),
            prevCancelStatus: appDoc.cancelRequest?.status ?? null,
            nextCancelStatus: nextCancelRequest.status,
            applicationStatus: appDoc.status ?? null,
          },
        },
        req,
      );
    } catch (error) {
      console.error("[handleStringingCancelRequest] appendAudit failed", error);
    }

    await recordCancelRefundSignal(db, {
      eventType: "stringing_cancel_request_created",
      subjectKey: subject.subjectKey,
      subjectType: subject.subjectType,
      targetType: "stringing_application",
      targetId: id,
      actorRole: "user",
      reasonCode: nextCancelRequest.reasonCode,
      status: nextCancelRequest.status,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[handleStringingCancelRequest] error", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

// ======== 스트링 신청서 취소 요청 "승인" (관리자) ========
export async function handleStringingCancelApprove(
  req: Request,
  { params }: { params: { id: string } },
) {
  try {
    const adminAuth = await requireAdminUserFromAccessToken();
    if (!adminAuth.ok) return adminAuth.response;

    const demoMutationBlock = getPortfolioDemoAdminMutationBlock(req);
    if (demoMutationBlock) return demoMutationBlock;

    // 파라미터 검증
    const { id } = params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }

    const db = adminAuth.db;
    const col = db.collection("stringing_applications");
    const _id = new ObjectId(id);

    let appDoc: Document | null = await col.findOne({ _id });
    if (!appDoc) {
      return NextResponse.json({ error: "신청서를 찾을 수 없습니다." }, { status: 404 });
    }
    const paymentSource = String(appDoc.paymentSource ?? "").trim();
    if (
      appDoc.orderId ||
      appDoc.rentalId ||
      paymentSource.startsWith("order:") ||
      paymentSource.startsWith("rental:")
    ) {
      return NextResponse.json(
        {
          error:
            "주문/대여와 연결된 신청서는 신청서 상세에서 단독으로 취소 승인할 수 없습니다. 연결된 주문/대여 상세에서 취소/환불을 처리해주세요.",
        },
        { status: 409 },
      );
    }

    // 취소 요청이 없는 경우 / 이미 처리된 경우 방어
    const cur = normalizeCancelStatus(appDoc.cancelRequest?.status);
    if (!appDoc.cancelRequest || cur !== "requested") {
      return NextResponse.json({ error: "처리할 취소 요청이 없습니다." }, { status: 400 });
    }

    const now = new Date();
    const cancellation = await prepareStandaloneStringingCancellation({
      db,
      appDoc,
      now,
      adminUserId: adminAuth.userId,
      mode: "request_approve",
    });
    if (!cancellation.ok) return cancellation.response;
    appDoc = cancellation.application;
    const finalizationApplication = appDoc;

    const finalize = async (session?: ClientSession) => {
      const variantRestore = await restoreStringingVariantStockIfNeeded(db, finalizationApplication, now, session);
      const gaugeRestore = await restoreStringingGaugeStockIfNeeded(db, finalizationApplication, now, undefined, session);
      const colorRestore = await restoreStringingColorStockIfNeeded(db, finalizationApplication, now, undefined, session);
      if (variantRestore.errorResponse) {
        if (session) throw new StringingCancelWriteError(variantRestore.errorResponse);
        return variantRestore.errorResponse;
      }
      if (gaugeRestore.errorResponse) {
        if (session) throw new StringingCancelWriteError(gaugeRestore.errorResponse);
        return gaugeRestore.errorResponse;
      }
      if (colorRestore.errorResponse) {
        if (session) throw new StringingCancelWriteError(colorRestore.errorResponse);
        return colorRestore.errorResponse;
      }

      // 히스토리 한 줄 구성
      const historyEntry: HistoryRecord = {
        status: "취소",
        date: now,
        description: "관리자가 신청 취소를 승인했습니다.",
      };

      // 패키지 사용분 복원 (패키지 사용 + passId가 있을 때만)
      if (finalizationApplication.packageApplied && finalizationApplication.packagePassId) {
        try {
          await revertConsumption(db, finalizationApplication.packagePassId as ObjectId, _id, { session });
        } catch (e) {
          if (session) throw e;
          // 패키지 복원 실패해도 취소 자체는 진행
          console.error("[handleStringingCancelApprove] revertConsumption error", e);
        }
      }

      // 신청 상태를 "취소"로 변경 + 결제/취소요청 상태 정리
      const saved = await col.updateOne({ _id }, {
        $set: {
          status: "취소",
          cancelRequest: cancellation.updatedCancelRequest,
          ...cancellation.paymentUpdateFields,
          ...variantRestore.setFields,
          ...gaugeRestore.setFields,
          ...colorRestore.setFields,
        },
        $push: { history: historyEntry as any },
      } as any, { session });
      if (session && !saved.matchedCount) throw new Error("STRINGING_CANCEL_SAVE_FAILED");

      return { gaugeRestore, colorRestore };
    };
    const finalized = await withStandaloneCancelTransaction(db, appDoc, finalize);
    if (finalized instanceof Response) return finalized;
    const { gaugeRestore, colorRestore } = finalized;

    await appendAdminAudit(
      db,
      {
        type: "stringing_cancel_request_approved",
        actorId: adminAuth.userId,
        targetId: id,
        message: "관리자 교체서비스 신청 취소 요청 승인",
        diff: {
          targetType: "stringing_application",
          applicationId: id,
          actorRole: "admin",
          metadata: {
            actor: {
              id: String(adminAuth.userId),
              email: null,
              name: null,
              role: "admin",
            },
          },
          reasonCode: appDoc.cancelRequest?.reasonCode ?? null,
          reasonTextPreview: toReasonPreview(appDoc.cancelRequest?.reasonText),
          refundAccountMasked: maskRefundAccount(appDoc.cancelRequest?.refundAccount),
          prevCancelStatus: appDoc.cancelRequest?.status ?? null,
          nextCancelStatus: "approved",
          applicationStatus: "취소",
        },
      },
      req,
    );

    const subject = buildCancelRefundSubject({
      userId: (appDoc as any).userId ? String((appDoc as any).userId) : null,
      applicationId: id,
    });

    await recordCancelRefundSignal(db, {
      eventType: "stringing_cancel_request_approved",
      subjectKey: subject.subjectKey,
      subjectType: subject.subjectType,
      targetType: "stringing_application",
      targetId: id,
      actorRole: "admin",
      reasonCode: appDoc.cancelRequest?.reasonCode ?? null,
      status: "approved",
      metadata: cancellation.niceCancelMetadata,
    });

    const updated = await col.findOne({ _id });

    return NextResponse.json({
      ok: true,
      success: true,
      application: updated,
      gaugeStockRestore: gaugeRestore.restored ? "restored" : gaugeRestore.skippedReason,
      colorStockRestore: colorRestore.restored ? "restored" : colorRestore.skippedReason,
    });
  } catch (error) {
    if (error instanceof StringingCancelWriteError) return error.response;
    console.error("[handleStringingCancelApprove] error", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

// ======== 스트링 신청서 관리자 직접 취소 (관리자) ========
export async function handleStringingAdminCancel(
  req: Request,
  { params }: { params: { id: string } },
) {
  try {
    const adminAuth = await requireAdminUserFromAccessToken();
    if (!adminAuth.ok) return adminAuth.response;

    const demoMutationBlock = getPortfolioDemoAdminMutationBlock(req);
    if (demoMutationBlock) return demoMutationBlock;

    const { id } = params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }

    let body: any = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }

    const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
    if (!reason) {
      return NextResponse.json({ error: "관리자 취소 사유를 입력해주세요." }, { status: 400 });
    }

    const db = adminAuth.db;
    const col = db.collection("stringing_applications");
    const _id = new ObjectId(id);

    let appDoc: Document | null = await col.findOne({ _id });
    if (!appDoc) {
      return NextResponse.json({ error: "신청서를 찾을 수 없습니다." }, { status: 404 });
    }

    if (isStringingCanceledStatus(appDoc.status)) {
      return NextResponse.json({ error: "이미 취소된 신청입니다." }, { status: 400 });
    }

    if (isStringingCompletedStatus(appDoc.status)) {
      return NextResponse.json(
        { error: "교체완료 상태의 신청은 직접 취소할 수 없습니다." },
        { status: 400 },
      );
    }

    if (appDoc.status === "작업 중") {
      return NextResponse.json(
        { error: "작업 중 상태의 신청은 운영상 위험하므로 직접 취소할 수 없습니다." },
        { status: 400 },
      );
    }

    const cancellableStatuses = new Set(["검토 중", "접수완료"]);
    if (!cancellableStatuses.has(String(appDoc.status ?? ""))) {
      return NextResponse.json(
        { error: "검토 중 또는 접수완료 상태의 신청만 직접 취소할 수 있습니다." },
        { status: 400 },
      );
    }

    const paymentSource = String(appDoc.paymentSource ?? "").trim();
    if (
      appDoc.orderId ||
      appDoc.rentalId ||
      paymentSource.startsWith("order:") ||
      paymentSource.startsWith("rental:")
    ) {
      return NextResponse.json(
        { error: "주문/대여와 연결된 신청서는 해당 주문/대여 상세에서 취소 처리해야 합니다." },
        { status: 409 },
      );
    }

    const now = new Date();
    const refundContext = resolveAdminCancelRefundContext(appDoc);
    const cancellation = await prepareStandaloneStringingCancellation({
      db,
      appDoc,
      now,
      adminUserId: adminAuth.userId,
      mode: "admin_direct",
      reason,
    });
    if (!cancellation.ok) return cancellation.response;
    appDoc = cancellation.application;
    const finalizationApplication = appDoc;

    const adminCancelRefundNote = cancellation.niceCancelSucceeded
      ? "NICEPAY 결제취소가 완료되었습니다."
      : refundContext.refundNote;
    const finalize = async (session?: ClientSession) => {
      const variantRestore = await restoreStringingVariantStockIfNeeded(db, finalizationApplication, now, session);
      const gaugeRestore = await restoreStringingGaugeStockIfNeeded(db, finalizationApplication, now, undefined, session);
      const colorRestore = await restoreStringingColorStockIfNeeded(
        db,
        finalizationApplication,
        now,
        "admin_direct_cancel",
        session,
      );
      if (variantRestore.errorResponse) {
        if (session) throw new StringingCancelWriteError(variantRestore.errorResponse);
        return variantRestore.errorResponse;
      }
      if (gaugeRestore.errorResponse) {
        if (session) throw new StringingCancelWriteError(gaugeRestore.errorResponse);
        return gaugeRestore.errorResponse;
      }
      if (colorRestore.errorResponse) {
        if (session) throw new StringingCancelWriteError(colorRestore.errorResponse);
        return colorRestore.errorResponse;
      }

      if (finalizationApplication.packageApplied && finalizationApplication.packagePassId) {
        try {
          await revertConsumption(db, finalizationApplication.packagePassId as ObjectId, _id, { session });
        } catch (e) {
          if (session) throw e;
          console.error("[handleStringingAdminCancel] revertConsumption error", e);
        }
      }

      const historyEntry: HistoryRecord = {
        status: "취소",
        date: now,
        description: `관리자가 직접 신청을 취소했습니다. 취소 사유: ${reason} ${adminCancelRefundNote}`,
      };

      const saved = await col.updateOne({ _id }, {
        $set: {
          status: "취소",
          cancelRequest: cancellation.updatedCancelRequest,
          ...cancellation.paymentUpdateFields,
          adminCancel: {
            reason,
            canceledAt: now,
            canceledBy: adminAuth.userId,
            paymentStatusAtCancel: refundContext.paymentStatusAtCancel,
            paymentMethodAtCancel: refundContext.paymentMethodAtCancel,
            paymentProviderAtCancel: refundContext.paymentProviderAtCancel,
            refundRequired: cancellation.niceCancelSucceeded ? false : refundContext.refundRequired,
            refundMethod: cancellation.niceCancelSucceeded
              ? "nicepay_cancelled"
              : refundContext.refundMethod,
            refundNote: adminCancelRefundNote,
          },
          ...variantRestore.setFields,
          ...gaugeRestore.setFields,
          ...colorRestore.setFields,
        },
        $push: { history: historyEntry as any },
      } as any, { session });
      if (session && !saved.matchedCount) throw new Error("STRINGING_CANCEL_SAVE_FAILED");

      return { gaugeRestore, colorRestore };
    };
    const finalized = await withStandaloneCancelTransaction(db, appDoc, finalize);
    if (finalized instanceof Response) return finalized;
    const { gaugeRestore, colorRestore } = finalized;

    await appendAdminAudit(
      db,
      {
        type: "stringing_admin_direct_cancelled",
        actorId: adminAuth.userId,
        targetId: id,
        message: "관리자 교체서비스 신청 직접 취소",
        diff: {
          targetType: "stringing_application",
          applicationId: id,
          actorRole: "admin",
          prevStatus: appDoc.status ?? null,
          nextStatus: "취소",
          reasonTextPreview: toReasonPreview(reason),
          paymentStatusAtCancel: refundContext.paymentStatusAtCancel,
          paymentMethodAtCancel: refundContext.paymentMethodAtCancel,
          paymentProviderAtCancel: refundContext.paymentProviderAtCancel,
          refundRequired: cancellation.niceCancelSucceeded ? false : refundContext.refundRequired,
          refundMethod: cancellation.niceCancelSucceeded
            ? "nicepay_cancelled"
            : refundContext.refundMethod,
          metadata: {
            actor: {
              id: String(adminAuth.userId),
              email: null,
              name: null,
              role: "admin",
            },
          },
        },
      },
      req,
    );

    const subject = buildCancelRefundSubject({
      userId: (appDoc as any).userId ? String((appDoc as any).userId) : null,
      applicationId: id,
    });

    await recordCancelRefundSignal(db, {
      eventType: "stringing_admin_direct_cancelled",
      subjectKey: subject.subjectKey,
      subjectType: subject.subjectType,
      targetType: "stringing_application",
      targetId: id,
      actorRole: "admin",
      reasonCode: "admin_direct_cancel",
      status: "approved",
      metadata: {
        refundRequired: cancellation.niceCancelSucceeded ? false : refundContext.refundRequired,
        refundMethod: cancellation.niceCancelSucceeded
          ? "nicepay_cancelled"
          : refundContext.refundMethod,
        paymentStatusAtCancel: refundContext.paymentStatusAtCancel,
        paymentMethodAtCancel: refundContext.paymentMethodAtCancel,
        paymentProviderAtCancel: refundContext.paymentProviderAtCancel,
        ...cancellation.niceCancelMetadata,
      },
    });

    const updated = await col.findOne({ _id });

    return NextResponse.json({
      ok: true,
      success: true,
      application: updated,
      gaugeStockRestore: gaugeRestore.restored ? "restored" : gaugeRestore.skippedReason,
      colorStockRestore: colorRestore.restored ? "restored" : colorRestore.skippedReason,
    });
  } catch (error) {
    if (error instanceof StringingCancelWriteError) return error.response;
    console.error("[handleStringingAdminCancel] error", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

// ======== 스트링 신청서 취소 요청 "거절" (관리자) ========
export async function handleStringingCancelReject(
  req: Request,
  { params }: { params: { id: string } },
) {
  try {
    const adminAuth = await requireAdminUserFromAccessToken();
    if (!adminAuth.ok) return adminAuth.response;

    const demoMutationBlock = getPortfolioDemoAdminMutationBlock(req);
    if (demoMutationBlock) return demoMutationBlock;

    const { id } = params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }

    const db = adminAuth.db;
    const col = db.collection("stringing_applications");
    const _id = new ObjectId(id);

    const appDoc: any = await col.findOne({ _id });
    if (!appDoc) {
      return NextResponse.json({ error: "신청서를 찾을 수 없습니다." }, { status: 404 });
    }

    const cur = normalizeCancelStatus(appDoc.cancelRequest?.status);
    if (!appDoc.cancelRequest || cur !== "requested") {
      return NextResponse.json({ error: "처리할 취소 요청이 없습니다." }, { status: 400 });
    }

    // 관리자 거절 사유(선택)를 body에서 받기
    const body = await req.json().catch(() => ({}));
    const { reason }: { reason?: string } = body ?? {};
    const trimmed = reason?.trim();

    const now = new Date();
    const descSuffix = trimmed ? ` 사유: ${trimmed}` : "";

    const historyEntry: HistoryRecord = {
      status: "취소거절",
      date: now,
      description: `관리자가 신청 취소 요청을 거절했습니다.${descSuffix}`,
    };

    if (isStandaloneNiceCancelLocked(appDoc)) {
      return standaloneNiceCancelConflict("PG 취소 진행·재조정 중에는 취소 요청을 변경할 수 없습니다.");
    }
    const saved = await col.updateOne(stringingCancellationSnapshot(appDoc), {
      $set: {
        "cancelRequest.status": "rejected",
        "cancelRequest.rejectedAt": now,
        "cancelRequest.rejectReason": trimmed ?? "",
      },
      $push: { history: historyEntry as any },
    } as any);
    if (!saved.matchedCount) return standaloneNiceCancelConflict();

    await appendAdminAudit(
      db,
      {
        type: "stringing_cancel_request_rejected",
        actorId: adminAuth.userId,
        targetId: id,
        message: "관리자 교체서비스 신청 취소 요청 거절",
        diff: {
          targetType: "stringing_application",
          applicationId: id,
          actorRole: "admin",
          metadata: {
            actor: {
              id: String(adminAuth.userId),
              email: null,
              name: null,
              role: "admin",
            },
          },
          reasonCode: appDoc.cancelRequest?.reasonCode ?? null,
          reasonTextPreview: toReasonPreview(trimmed ?? appDoc.cancelRequest?.reasonText),
          refundAccountMasked: maskRefundAccount(appDoc.cancelRequest?.refundAccount),
          prevCancelStatus: appDoc.cancelRequest?.status ?? null,
          nextCancelStatus: "rejected",
          applicationStatus: appDoc.status ?? null,
        },
      },
      req,
    );

    const subject = buildCancelRefundSubject({
      userId: (appDoc as any).userId ? String((appDoc as any).userId) : null,
      applicationId: id,
    });

    await recordCancelRefundSignal(db, {
      eventType: "stringing_cancel_request_rejected",
      subjectKey: subject.subjectKey,
      subjectType: subject.subjectType,
      targetType: "stringing_application",
      targetId: id,
      actorRole: "admin",
      reasonCode: appDoc.cancelRequest?.reasonCode ?? null,
      status: "rejected",
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[handleStringingCancelReject] error", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

// ========== 배송 정보 수정 (스트링 신청서 + 연결된 주문서) ==========
export async function handleUpdateShippingInfo(
  req: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { id } = params;
    const body = await req.json();

    const db = await getDb();
    const app = await db.collection("stringing_applications").findOne({ _id: new ObjectId(id) });

    if (!app) {
      return new NextResponse("신청서를 찾을 수 없습니다.", { status: 404 });
    }

    const newShippingInfo = body.shippingInfo;
    if (!newShippingInfo) {
      return new NextResponse("배송 정보가 필요합니다.", { status: 400 });
    }

    const normalizeMethod = (raw: unknown): "delivery" | "quick" | "visit" | null => {
      const s = String(raw ?? "")
        .trim()
        .toLowerCase();
      if (!s) return null;
      if (["visit", "pickup", "방문", "방문수령", "매장"].includes(s)) return "visit";
      if (["quick", "퀵", "퀵배송"].includes(s)) return "quick";
      if (["delivery", "courier", "parcel", "ship", "shipping", "택배", "택배배송"].includes(s))
        return "delivery";
      return null;
    };

    const linkedOrder = (app as any).orderId
      ? await db.collection("orders").findOne(
          { _id: new ObjectId((app as any).orderId) },
          {
            projection: {
              shippingInfo: 1,
              servicePickupMethod: 1,
              status: 1,
              paymentStatus: 1,
              paymentInfo: 1, cancelRequest: 1,
            },
          },
        )
      : null;

    if ((app as any).orderId && (!linkedOrder || isOrderCancellationInFlight(linkedOrder) ||
        isCancelApplicationStatus(app.status) ||
        ["requested", "approved"].includes(normalizeCancelStatus(app.cancelRequest?.status) ?? ""))) {
      throw new OrderCancelConflict("취소 처리 중이거나 종료된 연결 주문/신청서는 배송 정보를 변경할 수 없습니다.");
    }

    const deriveVisitContext = (doc: any, order: any): boolean => {
      const collectionRaw = doc?.collectionMethod ?? doc?.shippingInfo?.collectionMethod;
      if (normalizeCollection(collectionRaw) === "visit") return true;

      const linkedPickup = (() => {
        if (!order) return null;
        const pickup = normalizeServicePickupMethod((order as any).servicePickupMethod);
        const codeFromPickup =
          pickup === "SHOP_VISIT"
            ? "visit"
            : pickup === "COURIER_VISIT" || pickup === "SELF_SEND"
              ? "courier"
              : undefined;
        const shippingRaw =
          (order as any).shippingInfo?.shippingMethod ??
          (order as any).shippingInfo?.deliveryMethod ??
          null;
        return normalizeOrderShippingMethod(shippingRaw) ?? codeFromPickup ?? null;
      })();
      if (linkedPickup === "visit") return true;

      const shippingMethodRaw =
        doc?.shippingInfo?.shippingMethod ?? doc?.shippingInfo?.deliveryMethod;
      return normalizeMethod(shippingMethodRaw) === "visit";
    };

    const isOriginalVisitContext = deriveVisitContext(app as any, linkedOrder);
    const nextMethodNormalized = normalizeMethod((newShippingInfo as any)?.shippingMethod);

    if (isOriginalVisitContext) {
      if (nextMethodNormalized && nextMethodNormalized !== "visit") {
        return NextResponse.json(
          {
            ok: false,
            message:
              "방문 수령 신청은 배송 방식 변경이 불가합니다. 예외 전환은 별도 관리자 절차를 통해 진행해주세요.",
          },
          { status: 400 },
        );
      }
    } else if (nextMethodNormalized === "visit") {
      return NextResponse.json(
        {
          ok: false,
          message: "일반 배송 신청은 방문 수령으로 변경할 수 없습니다.",
        },
        { status: 400 },
      );
    }

    // 기존 배송 정보와 병합 (신청서 기준)
    const mergedShippingInfo: any = {
      ...(app as any).shippingInfo,
      ...newShippingInfo,
    };

    const isInvoiceCourierShipping =
      Boolean((newShippingInfo as any).invoice) &&
      (nextMethodNormalized === "delivery" ||
        normalizeMethod(mergedShippingInfo.shippingMethod) === "delivery");

    if (isInvoiceCourierShipping) {
      const invoice = (newShippingInfo as any).invoice || {};
      const normalizedCourier = normalizeCourierCode(invoice.courier);
      const courierItem = findCourierCatalogItem(normalizedCourier);

      if (!courierItem) {
        return NextResponse.json({ success: false, message: "INVALID_COURIER" }, { status: 400 });
      }

      if (courierItem.code === "ems") {
        return NextResponse.json(
          {
            success: false,
            message: "EMS는 현재 운송장 등록을 지원하지 않습니다.",
          },
          { status: 400 },
        );
      }

      const normalizedTracking = normalizeTrackingNumber(invoice.trackingNumber);

      if (!normalizedTracking) {
        return NextResponse.json(
          { success: false, message: "운송장 번호를 입력해주세요." },
          { status: 400 },
        );
      }

      if (!isValidTrackingNumberLength(normalizedTracking)) {
        return NextResponse.json(
          {
            success: false,
            message: "운송장 번호는 숫자 9~20자리로 입력해주세요.",
          },
          { status: 400 },
        );
      }

      mergedShippingInfo.invoice = {
        ...mergedShippingInfo.invoice,
        courier: normalizedCourier,
        trackingNumber: normalizedTracking,
      };
      newShippingInfo.invoice = {
        ...newShippingInfo.invoice,
        courier: normalizedCourier,
        trackingNumber: normalizedTracking,
      };
    }

    // 실제 DB $set 에 사용할 필드
    const setFields: any = {
      shippingInfo: mergedShippingInfo,
    };

    // estimatedDate 가 있으면 invoice.shippedAt 이 비어있는 경우 채워주기
    if (typeof mergedShippingInfo.estimatedDate === "string") {
      const est = mergedShippingInfo.estimatedDate;
      if (!mergedShippingInfo.invoice) mergedShippingInfo.invoice = {};
      if (!mergedShippingInfo.invoice.shippedAt) {
        mergedShippingInfo.invoice.shippedAt = est;
      }
    }

    // 이력 작성을 위한 이전/이후 값 준비
    const prevShippingInfo: any = (app as any).shippingInfo || {};
    const prevSelfShip: any = prevShippingInfo.selfShip || {};
    const prevInvoice: any = prevShippingInfo.invoice || {};

    const nextSelfShip: any = mergedShippingInfo.selfShip || {};
    const nextInvoice: any = mergedShippingInfo.invoice || {};

    const now = new Date();
    const historyEntries: HistoryRecord[] = [];

    // 매장 발송 정보(방식/예정일/운송장) 통합 로그
    const prevMethod = (prevShippingInfo.shippingMethod ?? null) as string | null;
    const nextMethod = (mergedShippingInfo.shippingMethod ?? null) as string | null;

    const prevEst = (prevShippingInfo.estimatedDate ?? null) as string | null;
    const nextEst = (mergedShippingInfo.estimatedDate ?? null) as string | null;

    const prevTrackingStore =
      ((prevInvoice.trackingNumber as string | undefined) || "").trim() || null;
    const nextTrackingStore =
      ((nextInvoice.trackingNumber as string | undefined) || "").trim() || null;

    const prevCourierStore = ((prevInvoice.courier as string | undefined) || "").trim() || null;
    const nextCourierStore = ((nextInvoice.courier as string | undefined) || "").trim() || null;

    const changedMethod = prevMethod !== nextMethod;
    const changedEst = prevEst !== nextEst;
    const changedTracking = prevTrackingStore !== nextTrackingStore;
    const changedCourier = prevCourierStore !== nextCourierStore;

    // "처음 등록인지" 여부: 이전에는 아무 정보도 없었는데 이번에 뭔가 생긴 경우
    const hasPrevStoreShipping = Boolean(
      prevMethod || prevEst || prevTrackingStore || prevCourierStore,
    );
    const hasNextStoreShipping = Boolean(
      nextMethod || nextEst || nextTrackingStore || nextCourierStore,
    );
    const isStoreRegister = !hasPrevStoreShipping && hasNextStoreShipping;

    const storeChanges: string[] = [];

    if (changedMethod && nextMethod) {
      const methodLabel =
        nextMethod === "delivery"
          ? "택배"
          : nextMethod === "quick"
            ? "퀵배송"
            : nextMethod === "visit"
              ? "매장 방문 수령"
              : nextMethod;
      storeChanges.push(`방식: ${methodLabel}`);
    }

    if (changedEst) {
      storeChanges.push(`예정일: ${nextEst ?? "-"}`);
    }

    if (changedCourier && nextCourierStore) {
      const courierLabel = getCourierDisplayName(nextCourierStore);
      storeChanges.push(`택배사: ${courierLabel}`);
    }

    if (changedTracking && nextTrackingStore) {
      storeChanges.push(`운송장번호 끝자리 ${nextTrackingStore.slice(-4)}`);
    }

    if (storeChanges.length > 0) {
      historyEntries.push({
        status: isStoreRegister ? "매장 발송 정보 등록" : "매장 발송 정보 수정",
        date: now,
        description: `관리자가 매장 발송 정보를 ${isStoreRegister ? "등록" : "수정"}했습니다. (${storeChanges.join(", ")})`,
      });
    }

    // 자가 발송(사용자 → 매장) 운송장 등록/수정 로그
    if (newShippingInfo.selfShip) {
      const prevTracking = (prevSelfShip.trackingNo || "").trim();
      const nextTracking = (nextSelfShip.trackingNo || "").trim();
      const prevCourier = (prevSelfShip.courier || "").trim();
      const nextCourier = (nextSelfShip.courier || "").trim();
      const courierLabel = getCourierDisplayName(nextCourier);

      if (nextTracking && !prevTracking) {
        // 최초 등록
        historyEntries.push({
          status: "자가발송 운송장 등록",
          date: now,
          description: `사용자가 자가 발송 운송장을 등록했습니다. (택배사: ${courierLabel}, 운송장번호 끝자리 ${nextTracking.slice(-4)})`,
        });
      } else if (
        nextTracking &&
        prevTracking &&
        (nextTracking !== prevTracking || nextCourier !== prevCourier)
      ) {
        // 번호 또는 택배사 변경
        historyEntries.push({
          status: "자가발송 운송장 수정",
          date: now,
          description: `사용자가 자가 발송 운송장을 수정했습니다. (택배사: ${courierLabel}, 운송장번호 끝자리 ${nextTracking.slice(-4)})`,
        });
      }
    }

    // collectionMethod 정규화 (신청서 최상위 + shippingInfo 모두 반영)
    if (typeof newShippingInfo.collectionMethod === "string") {
      const normalized = normalizeCollection(newShippingInfo.collectionMethod);

      // 주문 병합용
      newShippingInfo.collectionMethod = normalized;
      // 신청서 shippingInfo 저장용
      mergedShippingInfo.collectionMethod = normalized;
      // 신청서 문서 최상위 필드
      setFields.collectionMethod = normalized;
    }

    // 신청서 업데이트 (배송 정보 + history)
    const updateDoc: any = {
      $set: setFields,
    };

    if (historyEntries.length > 0) {
      updateDoc.$push = {
        history: {
          $each: historyEntries as any[],
        },
      };
    }

    if (!(app as any).orderId) {
      const standaloneNice = isStandaloneNiceStringing(app);
      if (standaloneNice && typeof newShippingInfo.collectionMethod === "string" &&
          (normalizeCollection(newShippingInfo.collectionMethod) === "visit") !==
          (normalizeCollection(app.collectionMethod ?? app.shippingInfo?.collectionMethod ?? "") === "visit")) {
        return NextResponse.json({ error: "카드 결제 신청서의 방문 예약 방식은 배송 정보에서 변경할 수 없습니다." }, { status: 409 });
      }
      if (needsStringingNicePaymentCheck(app) && (changedMethod || changedEst || changedTracking || changedCourier ||
          newShippingInfo.invoice || newShippingInfo.estimatedDate)) {
        return NextResponse.json({ error: STRINGING_PAYMENT_REQUIRED_MESSAGE, code: "STRINGING_PAYMENT_CHECK_REQUIRED" }, { status: 409 });
      }
      if (hasUnresolvedStringingNiceApproval(app) ||
          (app.nicePaymentAttempt?.status === "ready" && typeof newShippingInfo.collectionMethod === "string")) {
        return standaloneNiceCancelConflict("결제 시도가 진행 중이거나 결과 확인이 필요합니다.");
      }
      const saved = await db.collection("stringing_applications").updateOne(
        standaloneNice || app.nicePaymentAttempt
          ? { ...stringingCancellationSnapshot(app), shippingInfo: app.shippingInfo ?? null }
          : { _id: new ObjectId(id) }, updateDoc,
      );
      if (!saved.matchedCount) return standaloneNiceCancelConflict();
      return NextResponse.json({ success: true });
    }

    const client = await clientPromise;
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        const appSaved = await db.collection("stringing_applications").updateOne({
          _id: app._id, orderId: app.orderId ?? null, status: app.status ?? null,
          cancelRequest: app.cancelRequest ?? null, shippingInfo: app.shippingInfo ?? null,
        }, updateDoc, { session });
        if (!appSaved.matchedCount) throw new OrderCancelConflict();

        // 연결된 주문에도 동일 병합
        if ((app as any).orderId) {
          const orderShipping = (linkedOrder as any)?.shippingInfo || {};
          const mergedOrderShippingInfo = {
            ...orderShipping,
            ...newShippingInfo,
          };

          const linkedOrderStatusRaw = String((linkedOrder as any)?.status ?? "").trim();
          const linkedOrderStatus = normalizeOrderStatus(linkedOrderStatusRaw);
          const linkedOrderPaymentStatus = normalizePaymentStatus(
            String(
              (linkedOrder as any)?.paymentStatus ?? (linkedOrder as any)?.paymentInfo?.status ?? "",
            ).trim(),
          );
          const linkedOrderPaid =
            linkedOrderPaymentStatus === "결제완료" || linkedOrderStatus === "결제완료";
          const shouldAutoTransitLinkedOrder =
            !isOriginalVisitContext &&
            isStoreRegister &&
            linkedOrderPaid &&
            !ORDER_TERMINAL_STATUSES.has(linkedOrderStatus) &&
            !ORDER_SHIPPING_PHASE_STATUSES.has(linkedOrderStatus);

          const orderUpdateDoc: any = {
            $set: {
              shippingInfo: mergedOrderShippingInfo,
            },
          };

          if (shouldAutoTransitLinkedOrder) {
            orderUpdateDoc.$set.status = "배송중";
            orderUpdateDoc.$push = {
              history: {
                status: "배송중",
                date: now,
                description:
                  "스트링 신청서 배송정보 최초 등록에 따라 연결 주문 상태가 자동으로 배송중으로 전환되었습니다.",
              },
            };
          }

          const orderSaved = await db.collection("orders").updateOne({
            ...orderCancelSnapshot(linkedOrder!), shippingInfo: linkedOrder!.shippingInfo ?? null,
          }, orderUpdateDoc, { session });
          if (!orderSaved.matchedCount) throw new OrderCancelConflict();
        }

      });
    } finally {
      await session.endSession();
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof OrderCancelConflict) {
      return NextResponse.json({ success: false, message: err.message }, { status: 409 });
    }
    console.error("[PATCH /api/applications/stringing/[id]/shipping] error:", err);
    return new NextResponse("서버 오류 발생", { status: 500 });
  }
}

// ========== 신청서의 history 필드 조회 (날짜 내림차순 + 페이지네이션) =========
export async function handleGetApplicationHistory(
  req: NextRequest,
  context: { params: { id: string } },
) {
  const { id } = context.params;

  const url = new URL(req.url);
  const page = parseInt(url.searchParams.get("page") || "1", 10);
  const limit = parseInt(url.searchParams.get("limit") || "5", 10);
  const skip = (page - 1) * limit;

  if (!ObjectId.isValid(id)) {
    return NextResponse.json({ error: "Invalid application ID" }, { status: 400 });
  }

  const client = await clientPromise;
  const db = await getDb();
  const application = await db
    .collection("stringing_applications")
    .findOne({ _id: new ObjectId(id) }, { projection: { history: 1 } });

  if (!application) {
    return NextResponse.json({ error: "Application not found" }, { status: 404 });
  }

  // 날짜 내림차순 정렬
  const allLogs = (application.history || []).sort(
    (a: HistoryItem, b: HistoryItem) => new Date(b.date).getTime() - new Date(a.date).getTime(),
  );

  // 페이징
  const paginated = allLogs.slice(skip, skip + limit);

  return NextResponse.json({
    history: paginated.map((entry: HistoryItem) => ({
      status: entry.status,
      date: entry.date,
      description: entry.description,
    })),
    total: allLogs.length,
  });
}
// ================= 신청 취소 "요청" =================
export async function handleApplicationCancelRequest(
  req: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { id } = params;

    // 1) ID 검증
    if (!ObjectId.isValid(id)) {
      return new NextResponse("유효하지 않은 신청 ID입니다.", { status: 400 });
    }
    const _id = new ObjectId(id);

    // 2) DB/신청서 조회
    const db = await getDb();
    const applications = db.collection("stringing_applications");
    const existing: any = await applications.findOne({ _id });

    if (!existing) {
      return new NextResponse("신청서를 찾을 수 없습니다.", { status: 404 });
    }

    // 3) 인증 (accessToken 기반) – 마이페이지 신청 목록과 동일 패턴
    const cookieStore = await cookies();
    const token = cookieStore.get("accessToken")?.value;
    if (!token) {
      return new NextResponse("인증이 필요합니다.", { status: 401 });
    }

    const payload = verifyAccessToken(token);
    if (!payload?.sub) {
      return new NextResponse("인증이 필요합니다.", { status: 401 });
    }

    // 4) 권한 체크
    //    - userId 가 있는 신청서: 해당 사용자만 취소 요청 가능
    //    - guest 신청( userId 없음 ): 마이페이지에서 보이지 않으므로 여기서는 차단
    if (existing.userId) {
      const isOwner = payload.sub === existing.userId.toString();
      if (!isOwner) {
        return new NextResponse("신청서를 취소할 권한이 없습니다.", {
          status: 403,
        });
      }
    } else {
      // userId 없는 신청서는 여기서 취소 요청 허용하지 않음 (운영 정책에 따라 조정 가능)
      return new NextResponse("게스트 신청서는 마이페이지에서 취소 요청을 할 수 없습니다.", {
        status: 403,
      });
    }

    // 5) 비즈니스 룰 체크
    // 5-1) 이미 취소된 신청이면 추가 요청 불가
    if (isStringingCanceledStatus(existing.status)) {
      return new NextResponse("이미 취소된 신청입니다.", { status: 400 });
    }

    // 5-2) 운송장(배송) 정보가 이미 있는 경우 취소 요청 불가
    //      - selfShip.trackingNumber
    //      - shippingInfo.trackingNumber
    const shippingInfo: any = existing.shippingInfo ?? {};
    const trackingCandidates: string[] = [];

    const t1 = shippingInfo?.trackingNumber;
    const t2 = shippingInfo?.selfShip?.trackingNumber ?? shippingInfo?.selfShip?.trackingNo;

    if (typeof t1 === "string") trackingCandidates.push(t1.trim());
    if (typeof t2 === "string") trackingCandidates.push(t2.trim());

    const hasTracking = trackingCandidates.some((v) => v.length > 0);

    if (hasTracking) {
      return new NextResponse("이미 배송이 진행 중이어서 취소 요청을 할 수 없습니다.", {
        status: 400,
      });
    }

    // 6) 요청 body 에서 사유 파싱
    let body: any;
    try {
      body = await req.json();
    } catch {
      body = {};
    }

    const reasonCode: string | undefined =
      typeof body.reasonCode === "string" ? body.reasonCode.trim() : undefined;
    const reasonText: string | undefined =
      typeof body.reasonText === "string" ? body.reasonText.trim() : undefined;

    const paymentContext = await resolveStringingCancelPaymentContext(db, existing);
    const needsRefundAccount =
      !paymentContext.packageApplied &&
      paymentContext.status === "결제완료" &&
      paymentContext.provider !== "nicepay";

    let refundAccount: { bank: string; account: string; holder: string } | undefined;
    if (needsRefundAccount) {
      const parsedRefundAccount = RefundAccountSchema.safeParse(body.refundAccount ?? null);
      if (!parsedRefundAccount.success) {
        return NextResponse.json(
          {
            ok: false,
            errorCode: "INVALID_REFUND_ACCOUNT",
            message: "환불 계좌 정보를 정확히 입력해주세요.",
            fieldErrors: parsedRefundAccount.error.flatten().fieldErrors,
          },
          { status: 400 },
        );
      }
      refundAccount = parsedRefundAccount.data;
    }

    const now = new Date();

    // 7) cancelRequest 필드 구성 (DB에는 Date 타입으로 저장)
    const cancelRequest = {
      status: "requested" as const,
      reasonCode: reasonCode || "기타",
      reasonText: reasonText || "",
      requestedAt: now,
      ...(refundAccount ? { refundAccount } : {}),
      // handledAt / handledByAdminId 등은 승인/거절 시 채움 예정
    };

    // 8) history 한 줄 추가 (신청서 도메인에 맞는 문구 사용)
    const descBase = reasonCode || "사유 미입력";
    const descDetail = reasonText ? ` (${reasonText})` : "";

    const historyEntry: HistoryRecord = {
      status: "취소요청",
      date: now,
      description: `고객이 스트링 교체 서비스 신청 취소를 요청했습니다. 사유: ${descBase}${descDetail} · ${needsRefundAccount ? "환불 계좌 정보가 등록되었습니다." : "환불계좌 입력 없이 접수되었습니다."}`,
    };

    // 9) DB 업데이트
    if (isStandaloneNiceCancelLocked(existing)) {
      return standaloneNiceCancelConflict("PG 취소 진행·재조정 중에는 취소 요청을 변경할 수 없습니다.");
    }
    const saved = await applications.updateOne(stringingCancellationSnapshot(existing), {
      $set: { cancelRequest },
      $push: { history: historyEntry },
    } as any);
    if (!saved.matchedCount) return standaloneNiceCancelConflict();

    await sendAdminOperationalAlert({
      kind: "cancel_requested",
      title: "⚠️ 취소 요청 접수",
      summary: "교체서비스 신청 취소 요청이 접수되었습니다. 관리자 상세에서 확인해 주세요.",
      href: `/admin/applications/stringing/${id}`,
      dedupeKey: `cancel_requested:stringing_application:${id}:${now.toISOString()}`,
      priority: "high",
      fields: [
        { name: "대상", value: "교체서비스 신청" },
        { name: "신청번호", value: id },
        ...buildStringingAlertFields(existing, {}, null, null).slice(0, 7),
        { name: "사유", value: previewText(reasonText || descBase, 100) || descBase },
        { name: "환불계좌", value: needsRefundAccount ? "등록됨" : "미필요/미입력" },
      ],
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("POST /api/applications/stringing/[id]/cancel-request 오류:", err);
    return new NextResponse("서버 오류가 발생했습니다.", { status: 500 });
  }
}

// ================= 신청 취소 "요청 철회" =================
export async function handleApplicationCancelRequestWithdraw(
  req: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { id } = params;

    if (!ObjectId.isValid(id)) {
      return new NextResponse("유효하지 않은 신청 ID입니다.", { status: 400 });
    }
    const _id = new ObjectId(id);

    const db = await getDb();
    const applications = db.collection("stringing_applications");
    const existing: any = await applications.findOne({ _id });

    if (!existing) {
      return new NextResponse("신청서를 찾을 수 없습니다.", { status: 404 });
    }

    // ── 인증 + 권한: 취소 요청과 동일하게 "본인 신청"만 철회 가능 ──
    const cookieStore = await cookies();
    const token = cookieStore.get("accessToken")?.value;
    if (!token) {
      return new NextResponse("인증이 필요합니다.", { status: 401 });
    }

    const payload = verifyAccessToken(token);
    if (!payload?.sub) {
      return new NextResponse("인증이 필요합니다.", { status: 401 });
    }

    if (existing.userId) {
      const isOwner = payload.sub === existing.userId.toString();
      if (!isOwner) {
        return new NextResponse("신청서를 취소할 권한이 없습니다.", {
          status: 403,
        });
      }
    } else {
      return new NextResponse("게스트 신청서는 마이페이지에서 취소 요청을 철회할 수 없습니다.", {
        status: 403,
      });
    }

    // ── 비즈니스 룰 ──
    // 1) 이미 취소된 신청은 철회 의미 없음
    if (isStringingCanceledStatus(existing.status)) {
      return new NextResponse("이미 취소된 신청입니다.", { status: 400 });
    }

    // 2) 운송장 정보가 이미 있으면 철회 불가 (요청 때와 동일 룰)
    const shippingInfo: any = existing.shippingInfo ?? {};
    const trackingCandidates: string[] = [];

    const t1 = shippingInfo?.trackingNumber;
    const t2 = shippingInfo?.selfShip?.trackingNumber ?? shippingInfo?.selfShip?.trackingNo;

    if (typeof t1 === "string") trackingCandidates.push(t1.trim());
    if (typeof t2 === "string") trackingCandidates.push(t2.trim());

    const hasTracking = trackingCandidates.some((v) => v.length > 0);

    if (hasTracking) {
      return new NextResponse("이미 배송이 진행 중이어서 취소 요청을 철회할 수 없습니다.", {
        status: 400,
      });
    }

    // 현재 cancelRequest 상태 확인
    const currentCancel = existing.cancelRequest ?? {};
    const currentStatus = currentCancel.status;

    if (currentStatus !== "requested" && currentStatus !== "요청") {
      return new NextResponse("현재는 취소 요청 상태가 아니어서 철회할 수 없습니다.", {
        status: 400,
      });
    }

    const now = new Date();

    const updatedCancelRequest = {
      ...currentCancel,
      status: "none" as const,
      handledAt: now, // 철회 시각을 handledAt 으로 기록
    };

    const historyEntry: HistoryRecord = {
      status: "취소요청철회",
      date: now,
      description: "고객이 스트링 교체 서비스 신청 취소 요청을 철회했습니다.",
    };

    if (isStandaloneNiceCancelLocked(existing)) {
      return standaloneNiceCancelConflict("PG 취소 진행·재조정 중에는 취소 요청을 변경할 수 없습니다.");
    }
    const saved = await applications.updateOne(stringingCancellationSnapshot(existing), {
      $set: { cancelRequest: updatedCancelRequest },
      $push: { history: historyEntry },
    } as any);
    if (!saved.matchedCount) return standaloneNiceCancelConflict();

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("POST /api/applications/stringing/[id]/cancel-request-withdraw 오류:", err);
    return new NextResponse("서버 오류가 발생했습니다.", { status: 500 });
  }
}

// ================= 신청 취소 "승인" (관리자) =================
export async function handleApplicationCancelApprove(
  req: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { id } = params;

    if (!ObjectId.isValid(id)) {
      return new NextResponse("유효하지 않은 신청 ID입니다.", { status: 400 });
    }
    const _id = new ObjectId(id);

    const db = await getDb();
    const applications = db.collection("stringing_applications");
    const existing: any = await applications.findOne({ _id });

    if (!existing) {
      return new NextResponse("신청서를 찾을 수 없습니다.", { status: 404 });
    }

    // ── 관리자 인증/권한 ──
    const cookieStore = await cookies();
    const token = cookieStore.get("accessToken")?.value;
    if (!token) {
      return new NextResponse("인증이 필요합니다.", { status: 401 });
    }

    const payload = verifyAccessToken(token);
    if (!payload?.sub) {
      return new NextResponse("인증이 필요합니다.", { status: 401 });
    }

    const adminList = (process.env.ADMIN_EMAIL_WHITELIST || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const isAdmin =
      payload.role === "admin" || (payload.email && adminList.includes(payload.email));
    if (!isAdmin) {
      return new NextResponse("관리자만 신청 취소를 승인할 수 있습니다.", {
        status: 403,
      });
    }

    const demoMutationBlock = getPortfolioDemoAdminMutationBlock(req);
    if (demoMutationBlock) return demoMutationBlock;

    if (!isStandaloneStringingApplication(existing)) {
      return NextResponse.json({ error: "연결 주문/대여에서 취소를 처리해주세요." }, { status: 409 });
    }

    // ── 비즈니스 룰 ──
    if (isStringingCanceledStatus(existing.status)) {
      return new NextResponse("이미 취소된 신청입니다.", { status: 400 });
    }

    const currentCancel = existing.cancelRequest ?? {};
    if (currentCancel.status !== "requested") {
      return new NextResponse("현재는 취소 요청 상태가 아니어서 승인할 수 없습니다.", {
        status: 400,
      });
    }

    if (requiresStandaloneNiceCancellation(existing) || isStandaloneNiceCancelLocked(existing)) {
      return standaloneNiceCancelConflict("NICEPAY 취소는 전용 신청 취소 승인 또는 관리자 직접 취소 API에서 처리해주세요.");
    }

    const now = new Date();
    const finalize = async (session?: ClientSession) => {
      const variantRestore = await restoreStringingVariantStockIfNeeded(db, existing, now, session);
      const gaugeRestore = await restoreStringingGaugeStockIfNeeded(db, existing, now, undefined, session);
      const colorRestore = await restoreStringingColorStockIfNeeded(db, existing, now, undefined, session);
      if (variantRestore.errorResponse) {
        if (session) throw new StringingCancelWriteError(variantRestore.errorResponse);
        return variantRestore.errorResponse;
      }
      if (gaugeRestore.errorResponse) {
        if (session) throw new StringingCancelWriteError(gaugeRestore.errorResponse);
        return gaugeRestore.errorResponse;
      }
      if (colorRestore.errorResponse) {
        if (session) throw new StringingCancelWriteError(colorRestore.errorResponse);
        return colorRestore.errorResponse;
      }

      const updatedCancelRequest = {
        ...currentCancel,
        status: "approved" as const,
        handledAt: now,
      };

      const historyEntry: HistoryRecord = {
        status: "취소승인",
        date: now,
        description: "관리자가 신청 취소 요청을 승인했습니다.",
      };

      const saved = await applications.updateOne({ _id }, {
        $set: {
          cancelRequest: updatedCancelRequest,
          status: "취소", // 신청 자체 상태를 "취소"로 전환
          ...variantRestore.setFields,
          ...gaugeRestore.setFields,
          ...colorRestore.setFields,
        },
        $push: { history: historyEntry },
      } as any, { session });
      if (session && !saved.matchedCount) throw new Error("STRINGING_CANCEL_SAVE_FAILED");

      // ] 패키지 사용분 복원
      if (existing.packageApplied && existing.packagePassId) {
        try {
          await revertConsumption(db, existing.packagePassId as ObjectId, _id, { session });
        } catch (err) {
          if (session) throw err;
          console.error("[handleApplicationCancelApprove] revertConsumption error", err);
          // 복원 실패해도 취소 자체는 유지
        }
      }

      return { gaugeRestore, colorRestore };
    };
    const finalized = requiresStandaloneNiceCancellation(existing)
      ? await finalize()
      : await withStandaloneCancelTransaction(db, existing, finalize);
    if (finalized instanceof Response) return finalized;
    const { gaugeRestore, colorRestore } = finalized;

    return NextResponse.json({
      ok: true,
      gaugeStockRestore: gaugeRestore.restored ? "restored" : gaugeRestore.skippedReason,
      colorStockRestore: colorRestore.restored ? "restored" : colorRestore.skippedReason,
    });
  } catch (err) {
    if (err instanceof StringingCancelWriteError) return err.response;
    console.error("POST /api/applications/stringing/[id]/cancel-approve 오류:", err);
    return new NextResponse("서버 오류가 발생했습니다.", { status: 500 });
  }
}

// ================= 신청 취소 "거절" (관리자) =================
export async function handleApplicationCancelReject(
  req: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { id } = params;

    if (!ObjectId.isValid(id)) {
      return new NextResponse("유효하지 않은 신청 ID입니다.", { status: 400 });
    }
    const _id = new ObjectId(id);

    const db = await getDb();
    const applications = db.collection("stringing_applications");
    const existing: any = await applications.findOne({ _id });

    if (!existing) {
      return new NextResponse("신청서를 찾을 수 없습니다.", { status: 404 });
    }

    // ── 관리자 인증/권한 ──
    const cookieStore = await cookies();
    const token = cookieStore.get("accessToken")?.value;
    if (!token) {
      return new NextResponse("인증이 필요합니다.", { status: 401 });
    }

    const payload = verifyAccessToken(token);
    if (!payload?.sub) {
      return new NextResponse("인증이 필요합니다.", { status: 401 });
    }

    const adminList = (process.env.ADMIN_EMAIL_WHITELIST || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const isAdmin =
      payload.role === "admin" || (payload.email && adminList.includes(payload.email));
    if (!isAdmin) {
      return new NextResponse("관리자만 신청 취소를 거절할 수 있습니다.", {
        status: 403,
      });
    }

    const demoMutationBlock = getPortfolioDemoAdminMutationBlock(req);
    if (demoMutationBlock) return demoMutationBlock;

    // ── 비즈니스 룰 ──
    const currentCancel = existing.cancelRequest ?? {};
    if (currentCancel.status !== "requested") {
      return new NextResponse("현재는 취소 요청 상태가 아니어서 거절할 수 없습니다.", {
        status: 400,
      });
    }

    const now = new Date();

    // body 에서 관리자 메모(거절 사유)를 받을 수도 있음 (선택)
    let body: any;
    try {
      body = await req.json();
    } catch {
      body = {};
    }

    const adminMemo: string | undefined =
      typeof body.adminMemo === "string" ? body.adminMemo.trim() : undefined;

    const updatedCancelRequest = {
      ...currentCancel,
      status: "rejected" as const,
      handledAt: now,
    };

    const reasonSuffix = adminMemo ? ` (관리자 메모: ${adminMemo})` : "";

    const historyEntry: HistoryRecord = {
      status: "취소거절",
      date: now,
      description: `관리자가 신청 취소 요청을 거절했습니다.${reasonSuffix}`,
    };

    if (isStandaloneNiceCancelLocked(existing)) {
      return standaloneNiceCancelConflict("PG 취소 진행·재조정 중에는 취소 요청을 변경할 수 없습니다.");
    }
    const saved = await applications.updateOne(stringingCancellationSnapshot(existing), {
      $set: { cancelRequest: updatedCancelRequest },
      $push: { history: historyEntry },
    } as any);
    if (!saved.matchedCount) return standaloneNiceCancelConflict();

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("POST /api/applications/stringing/[id]/cancel-reject 오류:", err);
    return new NextResponse("서버 오류가 발생했습니다.", { status: 500 });
  }
}

// ========== 로그인한 사용자의 스트링 신청서 전체 목록 조회 ==========
export async function handleGetApplicationList() {
  //  인증 처리
  const cookieStore = await cookies();
  const token = cookieStore.get("accessToken")?.value;
  if (!token) return new NextResponse("Unauthorized", { status: 401 });

  const payload = verifyAccessToken(token);
  if (!payload) return new NextResponse("Unauthorized", { status: 401 });
  try {
    // MongoDB 연결
    const client = await clientPromise;
    const db = client.db();

    const userId = new ObjectId(payload.sub);

    // 'stringing_applications' 컬렉션에서 신청서 목록 전체 조회
    const rawList = await db
      .collection("stringing_applications") // 정확한 컬렉션명 주의
      .find({ userId }, { projection: { adminWorkflowVersion: 0, "history.adminStatusChange": 0 } })
      .sort({ createdAt: -1 }) // 최신순 정렬
      .toArray();

    // 각 신청서에 장착 상품 요약(stringSummary) 필드 추가
    const applications = await Promise.all(
      rawList.map(async (doc) => {
        const details: any = (doc as any).stringDetails ?? {};
        const typeIds: string[] = Array.isArray(details.stringTypes) ? details.stringTypes : [];

        // 스트링 이름 목록 생성 (커스텀/상품명 혼합)
        const names = await Promise.all(
          typeIds.map(async (prodId: string) => {
            if (prodId === "custom") {
              return (details.customStringName ?? "커스텀 스트링") as string;
            }
            const prod = await db
              .collection("products")
              .findOne({ _id: new ObjectId(prodId) }, { projection: { name: 1 } });
            return (prod?.name as string) ?? "알 수 없는 스트링";
          }),
        );

        const primaryName = names[0];
        const kinds = names.length;

        let stringSummary: string | undefined;
        if (primaryName) {
          stringSummary = kinds <= 1 ? primaryName : `${primaryName} 외 ${kinds - 1}종`;
        }

        return {
          ...(doc as any),
          stringSummary,
        };
      }),
    );

    // 신청서 목록을 JSON 응답으로 반환
    return NextResponse.json(applications);
  } catch (err) {
    console.error("신청 목록 조회 오류:", err);
    //  에러 발생 시 500 상태와 메시지 반환
    return NextResponse.json({ message: "목록을 불러올 수 없습니다." }, { status: 500 });
  }
}

// ==== 특정 날짜(preferredDate)에 예약된 시간대(preferredTime) 목록을 반환 ====

export async function handleGetReservedTimeSlots(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const date = searchParams.get("date"); // YYYY-MM-DD

    // 0) 날짜 형식 검증
    const isValidDate = (s: string | null | undefined): s is string =>
      typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
    if (!isValidDate(date)) {
      return NextResponse.json({ message: "유효하지 않은 날짜입니다." }, { status: 400 });
    }

    const db = (await clientPromise).db();

    const capRaw = searchParams.get("cap");
    const cap = Number(capRaw);
    const capCount = Math.max(1, Math.floor((Number.isNaN(cap) ? 1 : cap) || 1));

    // 1) 우선 설정을 로드하고, "예약 가능 기간" 검증을 slotEngine 로직으로 수행
    const settings = await loadStringingSettings(db);
    const win = validateBookingWindow(settings, date);
    if (!win.ok) {
      return NextResponse.json(
        {
          message:
            win.message ??
            `예약 가능 기간을 벗어났습니다. (오늘부터 ${win.windowDays}일 이내만 예약 가능)`,
        },
        { status: 400 },
      );
    }

    // 2) slotEngine에 하루 요약 계산을 위임
    const summary = await buildSlotSummaryForDate(db, date, capCount);

    // 3) 그대로 프론트로 반환
    //    - allTimes / reservedTimes / availableTimes / capacity / date / closed
    // 훅이 기대하는 closed 필드를 그대로 전달해 휴무일이 오류처럼 보이는 오해를 방지한다.
    return NextResponse.json(summary, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("[handleGetReservedTimeSlots] error", error);
    return NextResponse.json(
      { message: "예약 시간 조회 중 오류가 발생했습니다." },
      { status: 500 },
    );
  }
}

// ========== 스트링 서비스 신청서 제출(POST) API ==========
export async function handleSubmitStringingApplication(req: Request) {
  const cookieStore = await cookies();
  const token = cookieStore.get("accessToken")?.value;
  const payload = token ? verifyAccessToken(token) : null;
  const userId = payload?.sub ? new ObjectId(payload.sub) : null;
  const orderClaims = verifyOrderAccessToken(cookieStore.get("orderAccessToken")?.value ?? "");
  const rentalClaims = getGuestRentalAccessClaims(cookieStore);
  const guestOrderId =
    orderClaims && "orderId" in orderClaims && hasGuestOrderAccess(orderClaims, orderClaims.orderId)
      ? orderClaims.orderId
      : null;
  const guestRentalId = rentalClaims && "rentalId" in rentalClaims ? rentalClaims.rentalId : null;

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "신청 요청 형식을 확인해 주세요." }, { status: 400 });
    }
    if (body.niceSubmissionIntentId !== undefined && !isMemberIntentMutation(req)) {
      return NextResponse.json({ code: "INVALID_ORIGIN", message: "요청 출처를 확인해 주세요." }, { status: 403 });
    }
    const db = await getDb();

    let result;
    try {
      if (normalizeCollection(body?.shippingInfo?.collectionMethod ?? "self_ship") === "visit") {
        const client = await clientPromise;
        const session = client.startSession();
        try {
          await session.withTransaction(async () => {
            result = await submitStringingApplicationCore({ db, userId, guestOrderId, guestRentalId, input: body, session });
          });
        } finally {
          await session.endSession();
        }
      } else {
        result = await submitStringingApplicationCore({ db, userId, guestOrderId, guestRentalId, input: body });
      }
    } catch (error) {
      if (!body.niceSubmissionKey || body.recoverNiceSubmission || !(error instanceof Error) ||
          !("code" in error) || error.code !== 11000) throw error;
      result = await submitStringingApplicationCore({
        db, userId, guestOrderId, guestRentalId, input: body,
      });
    }
    if (!result) throw new Error("STRINGING_APPLICATION_TRANSACTION_FAILED");

    const applicationId = String(result.applicationId);
    let savedApplication: any = null;
    try {
      savedApplication = await db
        .collection("stringing_applications")
        .findOne({ _id: result.applicationId });
    } catch (error) {
      console.warn("[admin-alerts] stringing lookup failed", { applicationId, error });
    }

    if (!result.replayed) await sendAdminOperationalAlert({
      kind: "stringing_application_submitted",
      title: "🧵 신규 교체서비스 신청",
      summary: "신규 교체서비스 신청이 접수되었습니다. 관리자 상세에서 확인해 주세요.",
      href: `/admin/applications/stringing/${applicationId}`,
      dedupeKey: `stringing_application_submitted:${applicationId}`,
      fields: buildStringingAlertFields(savedApplication, body, guestOrderId, guestRentalId),
    });

    const response = NextResponse.json(
      { message: "success", applicationId: result.applicationId },
      { status: result.replayed ? 200 : 201 },
    );

    const isGuestStandaloneSubmit = !userId && !result.orderObjectId && !result.rentalObjectId;

    if (isGuestStandaloneSubmit) {
      const applicationAccessToken = signApplicationAccessToken({
        applicationId: String(result.applicationId),
      });
      response.cookies.set("applicationAccessToken", applicationAccessToken, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 60 * 60 * 24 * 7,
      });
    }

    return response;
  } catch (e: any) {
    if (e?.status) {
      const code = typeof e.code === "string" &&
        (/^INTENT_[A-Z_]+$/.test(e.code) || ["VISIT_SLOT_UNAVAILABLE", "PAYMENT_DISABLED", "MEMBER_REQUIRED", "OWNER_CHANGED", "INVALID_INTENT"].includes(e.code))
        ? e.code : undefined;
      return NextResponse.json({ message: e.message ?? "요청 처리 실패", ...(code ? { code } : {}) }, { status: e.status });
    }
    console.error("[POST stringing_application]", e);
    return NextResponse.json({ message: "서버 오류 발생" }, { status: 500 });
  }
}

// ================= DRAFT(초안) 생성/재사용 =================
// 목적: /services/apply?orderId=... 진입 시, 해당 주문에 진행 중 신청서가 "항상 1개" 존재하도록 보장
// 불변식: 같은 orderId에 status ∈ INPROGRESS_STATUSES 문서는 동시에 1개만
async function safeJson<T = any>(req: Request): Promise<T | null> {
  try {
    // 본문이 비어 있거나 이미 소비된 경우 에러가 나므로 안전하게 감쌉니다.
    return (await req.json()) as T;
  } catch {
    return null;
  }
}
export async function handleCreateOrGetDraftApplication(req: Request) {
  // 쿼리스트링에서도 orderId를 받는 fallback
  const url = new URL(req.url);
  const qsOrderId = url.searchParams.get("orderId");

  // 본문 JSON은 안전하게 파싱
  const body = await safeJson<{ orderId?: string }>(req);
  const orderId = body?.orderId ?? qsOrderId ?? "";

  // 디버깅: 요청 URL과 파싱된 값 로깅
  console.debug("[stringing drafts] req.url=", String(req.url));
  console.debug(
    "[stringing drafts] qsOrderId=",
    String(qsOrderId),
    "bodyOrderId=",
    body?.orderId,
    "orderId=",
    orderId,
  );

  if (!orderId || !ObjectId.isValid(orderId)) {
    console.warn("[stringing drafts] invalid orderId:", orderId);
    return NextResponse.json({ ok: false, error: "Invalid or missing orderId" }, { status: 400 });
  }
  try {
    const db = await getDb();
    const jar = await cookies();

    // 로그인 사용자/관리자 페이로드
    const at = jar.get("accessToken")?.value ?? null;
    const payload = at ? verifyAccessToken(at) : null;
    const userId = payload?.sub ?? null;
    const isAdmin = payload?.role === "admin";

    const session = db.client.startSession();
    try {
      const response = await session.withTransaction(async () => {
    // 주문·초안 조회와 부모 쓰기를 같은 트랜잭션에서 처리한다.
    const ordersCol = db.collection("orders");
    const order = await ordersCol.findOne({ _id: new ObjectId(orderId) }, { session });
    if (!order) {
      return new Response(JSON.stringify({ message: "주문을 찾을 수 없습니다." }), { status: 404 });
    }

    // 게스트용 쿠키 토큰(있을 수도/없을 수도) → order 조회 후에 일치 여부 판단
    const oax = jar.get("orderAccessToken")?.value ?? null;
    const guestClaims = oax ? verifyOrderAccessToken(oax) : null;
    const guestOrderId =
      guestClaims &&
      "orderId" in guestClaims &&
      hasGuestOrderAccess(guestClaims, guestClaims.orderId)
        ? guestClaims.orderId
        : null;
    // 권한: (주문 소유자) or (관리자) or (게스트 토큰의 orderId 일치)
    const isOwner = !!(order?.userId && String(order.userId) === String(userId));
    const guestOwnsOrder = !!(guestOrderId && guestOrderId === String(order._id));

    if (!isOwner && !isAdmin && !guestOwnsOrder) {
      return new Response(JSON.stringify({ message: "forbidden" }), {
        status: 403,
      });
    }

    if (isAdmin) {
      const demoMutationBlock = getPortfolioDemoAdminMutationBlock(req);
      if (demoMutationBlock) return demoMutationBlock;
    }

    if (isOrderCancellationInFlight(order)) {
      throw new OrderCancelConflict("취소 처리 중이거나 종료된 주문에는 신청할 수 없습니다.");
    }

    // 서비스 대상 확인: withStringService / isStringServiceApplied 둘 다 허용
    const withString =
      Boolean(order?.shippingInfo?.withStringService) || Boolean(order?.isStringServiceApplied);
    if (!withString) {
      return new Response(JSON.stringify({ message: "스트링 서비스 대상 주문이 아닙니다." }), {
        status: 400,
      });
    }

    // 초안 조회 전에 부모를 실제 갱신하여 동시 생성·취소와 쓰기 충돌을 만든다.
    await saveStringingParentOrder(db, order, session);

    const appsCol = db.collection("stringing_applications");

    // 이미 진행중(draft/received) 있으면 재사용
    const existing = await appsCol.findOne({
      orderId: { $in: [order._id, String(order._id)] }, // ObjectId와 string 모두 매칭
      status: { $in: INPROGRESS_STATUSES },
    }, { session });

    const link = `/services/apply?orderId=${orderId}`;
    if (existing) {
      // 초안이면 expireAt 24h 연장 (사용자가 계속 작업 중인 경우 자동 연장)
      if (existing.status === "draft") {
        const extended = await appsCol.updateOne(
          { _id: existing._id, status: "draft" },
          {
            $set: {
              expireAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
              updatedAt: new Date().toISOString(),
            },
          },
          { session },
        );
        if (!extended.matchedCount) throw new OrderCancelConflict();
      }
      return new Response(
        JSON.stringify({
          applicationId: String(existing._id),
          orderId,
          link,
          reused: true,
        }),
        { status: 200 },
      );
    }

    // 주문의 선택에 따라 기본 수거방식 결정
    const initialCollectionMethod: "self_ship" | "courier_pickup" | "visit" =
      (order as any)?.shippingInfo?.deliveryMethod === "방문수령"
        ? "visit"
        : toCollectionMethodFromServicePickup((order as any)?.servicePickupMethod);

    // 없으면 초안 생성
    const now = new Date();
    const doc = {
      userId: userId ? new ObjectId(userId) : null,
      orderId: order._id,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),

      // 최소 스키마 기본값(고아 draft 방지)
      customer: {
        name:
          (order as any)?.customer?.name ??
          (order as any)?.userSnapshot?.name ??
          (order as any)?.guestInfo?.name ??
          "",
        email:
          (order as any)?.customer?.email ??
          (order as any)?.userSnapshot?.email ??
          (order as any)?.guestInfo?.email ??
          "",
        phone:
          (order as any)?.customer?.phone ??
          (order as any)?.shippingInfo?.phone ??
          (order as any)?.guestInfo?.phone ??
          "",
      },
      searchEmailLower: normalizeEmailForSearch(
        (order as any)?.customer?.email ??
          (order as any)?.userSnapshot?.email ??
          (order as any)?.guestInfo?.email ??
          null,
      ),

      stringDetails: { stringTypes: [], customStringName: "" },

      shippingInfo: {
        name: (order as any)?.shippingInfo?.name ?? (order as any)?.customer?.name ?? "",
        phone: (order as any)?.shippingInfo?.phone ?? (order as any)?.customer?.phone ?? "",
        email: (order as any)?.customer?.email ?? undefined,
        address: (order as any)?.shippingInfo?.address ?? "",
        addressDetail: (order as any)?.shippingInfo?.addressDetail ?? "",
        postalCode: (order as any)?.shippingInfo?.postalCode ?? "",
        depositor: (order as any)?.shippingInfo?.depositor ?? null,
        bank: (order as any)?.paymentInfo?.bank ?? null,
        deliveryRequest: (order as any)?.shippingInfo?.deliveryRequest ?? "",
        collectionMethod: initialCollectionMethod,
      },

      collectionMethod: initialCollectionMethod,
      pickup: null,

      stringItems: [],
      totalPrice: 0,

      usedPackage: { passId: undefined, consumed: false },

      status: "draft",
      expireAt: new Date(now.getTime() + 24 * 60 * 60 * 1000), // TTL
      history: [
        {
          status: "draft",
          date: now.toISOString(),
          description: "주문 기반 자동 초안 생성",
        },
      ],
    };

    const result = await appsCol.insertOne(doc, { session });
    if (!result.acknowledged) throw new OrderCancelConflict();

    return new Response(
      JSON.stringify({
        applicationId: String(result.insertedId),
        orderId,
        link,
        reused: false,
      }),
      { status: 201 },
    );
      });
      if (!response) throw new OrderCancelConflict();
      return response;
    } finally {
      await session.endSession();
    }
  } catch (e) {
    if (e instanceof OrderCancelConflict || (e instanceof Error && "code" in e && e.code === 11000)) {
      return NextResponse.json({ message: "주문 또는 신청서가 변경되었습니다. 최신 상태를 확인해주세요." }, { status: 409 });
    }
    console.error("[stringing drafts] error:", e);
    return new Response(JSON.stringify({ message: "서버 오류" }), {
      status: 500,
    });
  }
}
