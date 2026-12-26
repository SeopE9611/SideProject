import { normalizeCollection } from "@/app/features/stringing-applications/lib/collection";
import { hasAnyRegisteredFulfillmentField, normalizeOrderShippingMethod } from "@/lib/order-shipping";
import { isOrderRefundedStatus, isStringingCanceledStatus } from "@/lib/status/flow-status";

type AdminStringingShippingApplication = {
  collectionMethod?: string | null;
  linkedOrderPickupMethod?: string | null;
  shippingInfo?: {
    shippingMethod?: string | null;
    deliveryMethod?: string | null;
    collectionMethod?: string | null;
    estimatedDate?: string | null;
    invoice?: { courier?: string | null; trackingNumber?: string | null } | null;
  } | null;
};

export const adminShippingConflictMessage =
  "방문 수령 기준과 저장된 배송 정보가 충돌합니다. 기존 기록을 확인한 뒤 관리자에게 문의해 주세요.";

export function getAdminStringingShipping(app?: AdminStringingShippingApplication) {
  const shippingInfo = app?.shippingInfo;
  const rawMethod = shippingInfo?.shippingMethod ?? shippingInfo?.deliveryMethod ?? "";
  const storedMethod = normalizeOrderShippingMethod(rawMethod);
  const isVisitPickup =
    normalizeCollection(app?.collectionMethod ?? shippingInfo?.collectionMethod) === "visit" ||
    app?.linkedOrderPickupMethod === "visit" ||
    storedMethod === "visit";

  const hasTracking = Boolean(shippingInfo?.invoice?.trackingNumber?.trim());
  const hasCourier = Boolean(shippingInfo?.invoice?.courier?.trim());
  const hasConflict =
    isVisitPickup && (Boolean(rawMethod.trim() && storedMethod !== "visit") || hasTracking || hasCourier);
  const method = isVisitPickup && !hasConflict ? "visit" : storedMethod;
  const isRegistered = hasAnyRegisteredFulfillmentField({ ...shippingInfo, shippingMethod: rawMethod });

  const actionLabel = method === "visit"
    ? isRegistered ? "방문 수령 정보 수정" : "방문 수령 정보 등록"
    : method === "courier" && !hasTracking
      ? "운송장 등록"
      : isRegistered ? "배송 정보 수정" : "배송 정보 등록";

  return { rawMethod, method, isVisitPickup, isRegistered, hasConflict, actionLabel };
}

export function isAdminStringingShippingClosed(app: { status?: string; userConfirmedAt?: string | null }) {
  return app.status === "취소" || isStringingCanceledStatus(app.status) ||
    isOrderRefundedStatus(app.status) || app.status === "반송완료" || Boolean(app.userConfirmedAt);
}
