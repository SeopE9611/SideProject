import type { ClientSession, Db, Document } from "mongodb";
import { resolveAdminRentalWork } from "@/lib/admin/rental-work";
import { getLinkedRentalApplications } from "@/lib/admin/rental-stringing-flow.server";
import { isOrderCancellationInFlight } from "@/lib/orders/cancel-write-guard";
import { isRentalStringingComplete } from "@/lib/rental-stringing-flow";
import { tossPaymentSessions } from "@/lib/payments/toss/session";

const pgCancelPending = ["processing", "needs_reconciliation", "pg_canceled"];

export const rentalBeforeCancellation = {
  $or: [{ cancelRequest: null }, { "cancelRequest.status": "rejected" }],
  "cancelRequest.pgCancelClaim.status": { $nin: pgCancelPending },
};

const outboundTrackingPaths = [
  "shipping.outbound.trackingNumber",
  "shipping.outbound.trackingNo",
  "shipping.outbound.tracking_no",
];

export const rentalWithoutOutboundTracking = {
  $nor: outboundTrackingPaths.map((path) => ({ [path]: /\S/ })),
};

export function hasRentalOutboundTracking(rental: Document) {
  const outbound = rental.shipping?.outbound;
  return [outbound?.trackingNumber, outbound?.trackingNo, outbound?.tracking_no]
    .some((value) => typeof value === "string" && /\S/.test(value));
}

export const rentalAwaitingHandover = {
  status: "paid",
  outAt: null,
  returnedAt: null,
  depositRefundedAt: null,
  ...rentalBeforeCancellation,
};

export class RentalHandoverError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) {
    super(message);
  }
}

export async function readAdminRentalHandoverPayment(db: Db, rental: Document, session?: ClientSession) {
  const payment = rental.paymentInfo;
  const orderId = payment?.rawSummary?.orderId;
  const niceOrderId = typeof orderId === "string" && orderId.trim() ? orderId : null;
  const nice = payment?.provider === "nicepay";

  // 레거시 NICE 거래는 저장된 승인 근거를 사용하며, 세션이 있으면 함께 대조한다.
  try {
    const sessions = nice && niceOrderId
      ? await tossPaymentSessions(db).find({ $or: [
        { niceOrderId },
        { provider: "nicepay", flowType: "rental_order", mongoOrderId: String(rental._id) },
      ] }, { session }).limit(2).toArray()
      : [];
    const lookupFailed = sessions.length > 1 || !Number.isSafeInteger(rental.amount?.total) ||
      (nice && ((payment.niceOrderId != null && payment.niceOrderId !== niceOrderId) ||
        (typeof rental.idemKey === "string" && rental.idemKey.startsWith("nice:rental:") &&
          rental.idemKey !== `nice:rental:${niceOrderId}`)));
    return resolveAdminRentalWork(rental, new Date(), null, { session: sessions[0], lookupFailed });
  } catch (error) {
    // MongoDB가 표시한 트랜잭션 재시도 신호는 호출부에 전달한다.
    if (session) throw error;
    return resolveAdminRentalWork(rental, new Date(), null, { lookupFailed: true });
  }
}

export async function assertRentalHandover(
  db: Db,
  rental: Document,
  session: ClientSession,
  operation: "out" | "shipping" | "stringing",
) {
  if (rental.status !== "paid" || rental.outAt || rental.returnedAt || rental.depositRefundedAt) {
    throw new RentalHandoverError("INVALID_STATE", 409, "현재 대여 상태에서 처리할 수 없습니다.");
  }
  if ((rental.cancelRequest != null && rental.cancelRequest.status !== "rejected") ||
      pgCancelPending.includes(rental.cancelRequest?.pgCancelClaim?.status)) {
    throw new RentalHandoverError("RENTAL_CANCEL_REQUEST_ACTIVE", 409, "취소 요청 또는 PG 취소 처리 상태를 먼저 확인해 주세요.");
  }

  const paymentWork = await readAdminRentalHandoverPayment(db, rental, session);
  if (!paymentWork.awaitingHandover || paymentWork.lifecycle.evidence.internalApplication !== "verified") {
    throw new RentalHandoverError("RENTAL_PAYMENT_CHECK_REQUIRED", 409, "결제 승인 및 반영 근거를 확인해 주세요.");
  }

  const hasTracking = hasRentalOutboundTracking(rental);
  if (operation === "out" && String(rental.servicePickupMethod ?? "").trim() !== "SHOP_VISIT" && !hasTracking) {
    throw new RentalHandoverError("OUTBOUND_TRACKING_REQUIRED", 409, "택배 배송 건은 출고 운송장 등록 후 대여를 시작할 수 있습니다.");
  }
  if (operation === "stringing" && hasTracking) {
    throw new RentalHandoverError("INVALID_STATE", 409, "출고 운송장 등록 이후에는 연결 교체 작업 상태를 변경할 수 없습니다.");
  }

  const linked = (await getLinkedRentalApplications(db, [rental], { session, forMutation: true })).get(String(rental._id));
  if (linked?.conflict) {
    throw new RentalHandoverError("RENTAL_STRINGING_LINK_CONFLICT", 409, "연결 교체 신청서의 참조와 소유 정보를 확인해 주세요.");
  }
  const application = linked?.application ?? null;
  if (application && (isOrderCancellationInFlight(application) ||
      ["요청", "승인"].includes(application.cancelRequest?.status))) {
    throw new RentalHandoverError("INVALID_STATE", 409, "연결 교체 신청서의 취소 상태를 먼저 확인해 주세요.");
  }
  if (operation !== "stringing" && (paymentWork.stringingRequired || application) &&
      !isRentalStringingComplete(application?.status)) {
    throw new RentalHandoverError("STRINGING_NOT_COMPLETED", 409, "연결된 교체서비스가 완료된 뒤 출고 또는 대여 시작을 진행할 수 있습니다.");
  }
  return application;
}
