"use client";

import { PaymentLifecycleBadge, PaymentLifecycleSummary } from "@/components/payments/PaymentLifecycleSummary";
import type { PaymentLifecycleView } from "@/lib/payments/payment-lifecycle-view";

import CustomerEditForm from "@/app/features/orders/components/CustomerEditForm";
import MypageDetailCard from "@/app/mypage/_components/MypageDetailCard";
import MypageInfoField from "@/app/mypage/_components/MypageInfoField";
import {
  getCustomerApplicationStatusLabel,
  getCustomerNextActionCopy,
  getCustomerOrderPaymentStatusLabel,
  getCustomerStringingSubmissionLabel,
  isCustomerBankTransferPayment,
} from "@/app/mypage/_lib/flow-display";
import OrderDetailSkeleton from "@/app/mypage/orders/_components/OrderDetailSkeleton";
import RequestEditForm from "@/app/mypage/orders/_components/RequestEditForm";
import AsyncState from "@/components/system/AsyncState";
import { SemanticBadge as Badge } from "@/components/badges/SemanticBadge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { refreshOnce } from "@/lib/auth/refresh-mutex";
import {
  badgeBase,
  badgeSizeSm,
  badgeToneVariant,
  getApplicationStatusTone,
  getPaymentStatusBadgeSpec,
} from "@/lib/badge-style";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import { swrTransientRetryConfig } from "@/lib/fetchers/swrRetryPolicy";
import {
  trackingSWRFetcher,
  type TrackingSWRFetcherError,
} from "@/lib/fetchers/trackingSWRFetcher";
import { formatGaugeLabel } from "@/lib/formatGaugeLabel";
import {
  getOrderStatusLabelForDisplay,
  isVisitPickupOrder,
  orderShippingMethodLabel,
  shouldShowDeliveryOnlyFields,
} from "@/lib/order-shipping";
import { isMountableStringItem } from "@/lib/orders/string-mounting-policy";
import { buildReviewWriteHref } from "@/lib/reviews/review-target";
import { getCourierDisplayName } from "@/lib/shipping/courier-map";
import { getCommonOrderStatusLabel } from "@/lib/status-labels/base";
import { isOrderConfirmedStatus, isOrderDeliveredStatus } from "@/lib/status/flow-status";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { CheckCircle, ChevronDown, CreditCard, ShoppingCart, Truck } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import useSWR, { mutate } from "swr";
import { mypageDetailLayout } from "../../_components/mypage-detail-style";
import MypageDetailHero from "../../_components/MypageDetailHero";
import { OrderStatusBadge } from "./OrderStatusBadge";

const CancelOrderDialog = dynamic(() => import("./CancelOrderDialog"), {
  loading: () => null,
});

const WITHDRAW_TIMEOUT_MS = 12000;

const parseApiMessage = async (res: Response, fallback: string) => {
  const contentType = res.headers.get("content-type") ?? "";

  if (contentType.includes("application/json")) {
    const data = await res.json().catch(() => null);
    if (data && typeof data.message === "string" && data.message.trim()) return data.message;
    if (data && typeof data.error === "string" && data.error.trim()) return data.error;
  }

  const text = await res.text().catch(() => "");
  return text.trim() || fallback;
};

interface OrderItem {
  id: string;
  name: string;
  quantity: number;
  price: number;
  regularPrice?: number | null;
  salePrice?: number | null;
  discountAmount?: number | null;
  discountRate?: number | null;
  imageUrl?: string | null;
  selectedColorImage?: string | null;
  selectedStringName?: string | null;
  stringPrice?: number | null;
  selectedGauge?: string;
  selectedColor?: string;
  selectedColorLabel?: string;
  selectedColorHex?: string;
  mountingFee?: number;
  isMountableString?: boolean;
}

type StringingApplicationPackageInfo = {
  applied?: boolean;
  useCount?: number | null;
  remainingCount?: number | null;
};

interface OrderDetail {
  paymentLifecycle?: PaymentLifecycleView;
  _id: string;
  status: string;
  userConfirmedAt?: string | null;
  date: string;
  customer: {
    name: string;
    email: string;
    phone: string;
    address: string;
    postalCode?: string;
    addressDetail?: string;
  };
  shippingInfo: {
    shippingMethod: string;
    estimatedDate: string;
    withStringService?: boolean;
    deliveryMethod?: string;
    invoice?: {
      courier: string;
      trackingNumber: string;
    };
    deliveryRequest?: string;
    depositor: string;
  };
  paymentStatus: string;
  paymentMethod: string;
  paymentBank?: string | null;
  paymentProvider?: string | null;
  paymentEasyPayProvider?: string | null;
  paymentApprovedAt?: string | null;
  paymentTid?: string | null;
  paymentCardDisplayName?: string | null;
  paymentCardCompany?: string | null;
  paymentCardLabel?: string | null;
  paymentNiceSync?: {
    lastSyncedAt?: string | null;
    pgStatus?: string | null;
    source?: string | null;
    resultCode?: string | null;
    resultMsg?: string | null;
    manualActionRequired?: boolean | null;
    manualActionReason?: string | null;
  } | null;
  paymentInfo?: {
    status?: string | null;
    niceSync?: {
      pgStatus?: string | null;
      resultCode?: string | null;
      resultMsg?: string | null;
      manualActionRequired?: boolean | null;
      manualActionReason?: string | null;
    } | null;
  } | null;
  total: number;
  items: OrderItem[];
  history: Array<any>;
  cancelReason?: string;
  cancelReasonDetail?: string;
  isStringServiceApplied?: boolean;
  stringingApplicationId?: string;

  stringService?: {
    totalSlots?: number | null;
    usedSlots?: number | null;
    remainingSlots?: number | null;
  } | null;
  stringingApplications?: {
    id: string;
    status: string;
    userConfirmedAt?: string | null;
    serviceReviewPending?: boolean;
    createdAt?: string | null;
    updatedAt?: string | null;
    collectionMethod?: string | null;
    preferredDate?: string | null;
    preferredTime?: string | null;
    needsInboundTracking?: boolean;
    racketCount?: number;
    receptionLabel?: string;
    tensionSummary?: string | null;
    stringNames?: string[];
    reservationLabel?: string | null;
    totalPrice?: number | null;
    packageInfo?: StringingApplicationPackageInfo | null;
    requirements?: string | null;
    lines?: Array<{
      id?: string | null;
      racketType?: string | null;
      racketLabel?: string | null;
      stringName?: string | null;
      tensionMain?: string | null;
      tensionCross?: string | null;
      gauge?: string | null;
      color?: string | null;
      colorLabel?: string | null;
      note?: string | null;
    }>;
    shippingInfo?: {
      collectionMethod?: string | null;
      deliveryRequest?: string | null;
      selfShip?: {
        courier?: string | null;
        trackingNo?: string | null;
        shippedAt?: string | null;
        note?: string | null;
      } | null;
    } | null;
  }[];
}
interface Props {
  orderId: string;
  backUrl?: string;
}

type ReviewItemsResponse = {
  ok: boolean;
  orderId?: string;
  items?: Array<{
    productId?: string | null;
    applicationId?: string | null;
    reviewed?: boolean;
  }>;
  counts?: {
    total?: number;
    reviewed?: number;
    remaining?: number;
  };
  nextProductId?: string | null;
  nextApplicationId?: string | null;
  nextReviewContext?: string | null;
};

type OrderTrackingResponse =
  | {
      success: true;
      supported: true;
      displayStatus: string;
      linkUrl: string;
      lastEvent: {
        time: string | null;
        statusText: string | null;
        locationName: string | null;
        description: string | null;
      } | null;
      progresses: Array<{
        time: string | null;
        statusText: string | null;
        locationName: string | null;
        description: string | null;
      }>;
    }
  | {
      success: true;
      supported: false;
      reason: "unsupported_courier";
      message: string;
    }
  | {
      success: false;
      errorCode?:
        | "NOT_FOUND"
        | "BAD_REQUEST"
        | "UNAUTHENTICATED"
        | "FORBIDDEN"
        | "INTERNAL"
        | "UNKNOWN";
      message: string;
    };

const getTrackingFailureMessage = (
  tracking: Extract<OrderTrackingResponse, { success: false }>,
) => {
  if (tracking.errorCode === "UNAUTHENTICATED" || tracking.errorCode === "FORBIDDEN") {
    return "배송조회 서비스 설정을 확인해주세요.";
  }
  if (tracking.errorCode === "BAD_REQUEST") {
    return "운송장 번호 형식이 올바르지 않습니다.";
  }
  return tracking.message || "배송조회 정보를 불러오지 못했습니다.";
};

const getTrackingErrorMessage = (
  trackingData: OrderTrackingResponse | undefined,
  trackingError: unknown,
) => {
  if (trackingData && !trackingData.success && trackingData.message) {
    return trackingData.message;
  }

  const message = (trackingError as TrackingSWRFetcherError | undefined)?.message;
  return message || "배송조회 정보를 불러오지 못했습니다.";
};

// 주문 취소 요청 상태 텍스트를 계산하는 헬퍼
function getCancelRequestLabel(order: any): string | null {
  const cancel = order?.cancelRequest;
  if (!cancel || !cancel.status || cancel.status === "none") return null;

  switch (cancel.status) {
    case "requested":
      return "취소 요청 처리 중입니다. 관리자 확인 후 결과가 반영됩니다.";
    case "approved_pending_pg_cancel":
      return "취소 요청이 승인되어 카드 취소 처리를 기다리고 있습니다.";
    case "approved":
      // 보통 status === '취소'랑 함께 가겠지만, 혹시 모를 비동기 어긋남에 대비해서 안내
      return "취소 요청이 승인되어 주문이 취소되었습니다.";
    case "rejected":
      return "취소 요청이 거절되었습니다. 상세 사유는 관리자에게 문의해주세요.";
    default:
      return null;
  }
}

const paymentDoneKeywords = ["paid", "결제완료", "결제 완료", "완료"];

export default function OrderDetailClient({ orderId, backUrl }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const resolvedBackUrl = backUrl ?? "/mypage?tab=orders";
  const resolvedBackQuery = new URLSearchParams(resolvedBackUrl.split("?")[1] ?? "");
  const resolvedScope = resolvedBackQuery.get("scope");
  const flowScopeQuery = resolvedScope ? `&scope=${encodeURIComponent(resolvedScope)}` : "";

  // 편집 모드 전체 토글
  const [isEditMode, setIsEditMode] = useState(false);
  // 고객 정보 편집
  const [editingCustomer, setEditingCustomer] = useState(false);
  // 배송 요청사항 편집
  const [editingRequest, setEditingRequest] = useState(false);

  // 취소 철회 로딩
  const [isWithdrawingCancelRequest, setIsWithdrawingCancelRequest] = useState(false);
  const [isConfirmingPurchase, setIsConfirmingPurchase] = useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);

  // 주문 상세를 SWR로 가져오기
  const {
    data: orderDetail,
    error: orderError,
    isLoading: isOrderLoading,
    mutate: mutateOrderDetail,
  } = useSWR<OrderDetail>(`/api/orders/${orderId}`, authenticatedSWRFetcher, {
    ...swrTransientRetryConfig,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
  });

  const canTrackDelivery =
    !isVisitPickupOrder(orderDetail?.shippingInfo) &&
    Boolean(orderDetail?.shippingInfo?.invoice?.trackingNumber);
  const {
    data: trackingData,
    error: trackingError,
    isLoading: isTrackingLoading,
    mutate: retryTracking,
  } = useSWR<OrderTrackingResponse>(
    canTrackDelivery ? `/api/orders/${orderId}/tracking` : null,
    trackingSWRFetcher,
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );

  useEffect(() => {
    if (searchParams.get("focus") !== "stringing") return;
    const target = document.getElementById("stringing-service");
    if (!target) return;
    window.requestAnimationFrame(() => {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }, [searchParams, orderDetail?._id]);

  // 완료 상태
  const isVisitPickup = isVisitPickupOrder(orderDetail?.shippingInfo);
  const showDeliveryOnlyFields = shouldShowDeliveryOnlyFields(orderDetail?.shippingInfo);

  // 관리자 상세와 동일하게 shippingMethod -> deliveryMethod 순으로 읽고
  // 공용 정규화 유틸로 라벨을 만든다.
  const shippingMethodValue =
    orderDetail?.shippingInfo?.shippingMethod ?? (orderDetail?.shippingInfo as any)?.deliveryMethod;
  const shippingMethodLabel = orderShippingMethodLabel(shippingMethodValue);
  const displayOrderStatusLabel = getOrderStatusLabelForDisplay(
    getCommonOrderStatusLabel(orderDetail?.status ?? "") ?? orderDetail?.status ?? "",
    orderDetail?.shippingInfo,
  ).trim();
  const shouldShowTrackingSummarySkeleton = isTrackingLoading && !trackingData && !trackingError;
  const shouldShowTrackingStatusNotice = Boolean(
    trackingData &&
    trackingData.success &&
    trackingData.supported &&
    trackingData.displayStatus &&
    trackingData.displayStatus.trim() !== displayOrderStatusLabel,
  );

  const canShowReviewCTA =
    Boolean(orderDetail?.userConfirmedAt) || isOrderConfirmedStatus(orderDetail?.status);
  const canConfirmPurchase = isOrderDeliveredStatus(orderDetail?.status);
  const { data: reviewItemsData, isLoading: isReviewItemsLoading } = useSWR<ReviewItemsResponse>(
    orderDetail?._id && canShowReviewCTA ? `/api/orders/${orderDetail._id}/review-items` : null,
    authenticatedSWRFetcher,
    { revalidateOnFocus: false },
  );

  const items = orderDetail?.items ?? [];
  const reviewedMap = new Map<string, boolean>(
    Array.isArray(reviewItemsData?.items)
      ? reviewItemsData.items
          .filter((it: any) => it?.productId)
          .map((it: any) => [String(it.productId), Boolean(it.reviewed)])
      : [],
  );
  const reviewTotal =
    typeof reviewItemsData?.counts?.total === "number" ? reviewItemsData.counts.total : null;
  const reviewRemaining =
    typeof reviewItemsData?.counts?.remaining === "number"
      ? reviewItemsData.counts.remaining
      : null;
  const reviewsReady = !isReviewItemsLoading && reviewTotal !== null && reviewRemaining !== null;
  const hasReviewTargets = reviewsReady && reviewTotal > 0;
  const allReviewed = hasReviewTargets && reviewRemaining === 0;
  const nextReviewContext = reviewItemsData?.nextReviewContext ?? null;
  const nextReviewProductId = reviewItemsData?.nextProductId ?? null;
  const nextReviewApplicationId = reviewItemsData?.nextApplicationId ?? null;
  const isIntegratedProductStringingReview = nextReviewContext === "product_stringing";
  const firstUnreviewed = reviewsReady
    ? items.find((it) => reviewedMap.get(it.id) === false)
    : undefined;
  // 편집 가능 상태: 배송 중/완료/환불/취소가 아니어야 함
  const nonEditableStatuses = ["배송중", "배송완료", "환불", "취소"];
  const canUserEdit = !nonEditableStatuses.includes(orderDetail?.status ?? "");

  // 날짜/금액 포맷 함수
  const formatDate = (dateString: string | null | undefined) => {
    if (!dateString) return "날짜 없음";
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return "유효하지 않은 날짜";
    return new Intl.DateTimeFormat("ko-KR", {
      year: "numeric",
      month: "long",
      day: "numeric",
    }).format(date);
  };
  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat("ko-KR", {
      style: "currency",
      currency: "KRW",
    }).format(amount);
  };

  const toFinitePriceOrNull = (value: unknown): number | null => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  const resolveOrderItemPriceDisplay = (item: OrderItem) => {
    const rawPrice = toFinitePriceOrNull(item.price);
    const rawSalePrice = toFinitePriceOrNull(item.salePrice);
    const rawRegularPrice = toFinitePriceOrNull(item.regularPrice);
    const rawDiscountRate = toFinitePriceOrNull(item.discountRate);

    const isExplicitFree = rawSalePrice === 0 && rawDiscountRate === 100;

    const displayUnitPrice =
      rawSalePrice !== null && (rawSalePrice > 0 || isExplicitFree)
        ? rawSalePrice
        : (rawPrice ?? 0);

    const regularPrice = rawRegularPrice;
    const hasDiscount = regularPrice !== null && regularPrice > displayUnitPrice;

    return {
      displayUnitPrice,
      regularPrice: hasDiscount ? regularPrice : null,
      hasDiscount,
      discountRate:
        hasDiscount && regularPrice
          ? Math.round(((regularPrice - displayUnitPrice) / regularPrice) * 100)
          : null,
    };
  };

  const formatDateTime = (dateString: string | null | undefined) => {
    if (!dateString) return "-";
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return "-";
    return new Intl.DateTimeFormat("ko-KR", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  };

  // 에러/로딩 처리
  if (orderError) {
    return (
      <main className="w-full">
        <div className="py-4 bp-sm:py-6">
          <AsyncState
            kind="error"
            tone="user"
            variant="page-center"
            resourceName="주문 상세"
            onAction={() => {
              void mutateOrderDetail();
            }}
          />
        </div>
      </main>
    );
  }

  const isInitialLoading = isOrderLoading && !orderDetail;

  if (isInitialLoading) {
    return (
      <main className="w-full">
        <OrderDetailSkeleton />
      </main>
    );
  }

  if (!orderDetail) {
    return (
      <main className="w-full">
        <div className="py-4 bp-sm:py-6">
          <AsyncState
            kind="empty"
            tone="user"
            variant="page-center"
            resourceName="주문 상세"
            title="주문 정보를 찾을 수 없어요"
            description="주문 번호를 확인한 뒤 다시 시도해 주세요."
          />
        </div>
      </main>
    );
  }
  // quantity 기반으로 총 '장착 서비스 대상 스트링 수량' 계산
  const stringServiceItemCount = (orderDetail.items ?? [])
    .filter((item) => isMountableStringItem(item))
    .reduce((sum, item) => sum + (item.quantity ?? 1), 0);

  // remainingSlots 파생값
  const totalSlots = orderDetail.stringService?.totalSlots ?? stringServiceItemCount;
  const usedSlots =
    orderDetail.stringService?.usedSlots ??
    totalSlots - (orderDetail.stringService?.remainingSlots ?? 0);
  const remainingSlots =
    orderDetail.stringService?.remainingSlots ?? Math.max(totalSlots - usedSlots, 0);

  // 이 주문과 연결된 신청서 요약 리스트
  const linkedStringingApps = orderDetail?.stringingApplications ?? [];
  const hasLinkedStringingApps = linkedStringingApps.length > 0;

  const hasSubmittedStringingApplication =
    Boolean(orderDetail?.stringingApplicationId) || orderDetail?.isStringServiceApplied === true;
  const serviceLinkedOrder =
    Boolean(orderDetail?.shippingInfo?.withStringService) || hasSubmittedStringingApplication;
  const stringingSubmissionLabel = getCustomerStringingSubmissionLabel({
    withStringService: serviceLinkedOrder,
    hasSubmittedApplication: hasSubmittedStringingApplication,
  });

  // 리뷰/링크에 사용할 대표 신청 ID
  // - API 계약: stringingApplicationId는 최신 신청서(updatedAt/createdAt desc)
  // - 하위 호환 fallback: 요약 리스트 첫 원소(동일 정렬 계약)
  const primaryStringingAppId =
    orderDetail?.stringingApplicationId ??
    (hasLinkedStringingApps ? linkedStringingApps[0].id : undefined);

  const primaryStringingApp = hasLinkedStringingApps ? linkedStringingApps[0] : undefined;
  const packageUsageInfos = linkedStringingApps.reduce<StringingApplicationPackageInfo[]>(
    (infos, app) => {
      const packageInfo = app.packageInfo;
      if (packageInfo?.applied) {
        infos.push(packageInfo);
      }
      return infos;
    },
    [],
  );
  const packageUsedSlots = packageUsageInfos.reduce(
    (sum, info) => sum + Math.max(0, info.useCount ?? 1),
    0,
  );
  const packageRemainingSlots =
    packageUsageInfos.find((info) => typeof info.remainingCount === "number")?.remainingCount ?? 0;

  const reviewableStringingApp =
    linkedStringingApps.find((app) => app.serviceReviewPending) ?? primaryStringingApp;

  const reviewableStringingAppId = reviewableStringingApp?.id ?? primaryStringingAppId;

  const canShowProductReviewCTA =
    canShowReviewCTA && !serviceLinkedOrder && !isIntegratedProductStringingReview;

  const canShowIntegratedOrderReviewCTA =
    canShowReviewCTA &&
    isIntegratedProductStringingReview &&
    reviewsReady &&
    (reviewRemaining ?? 0) > 0;

  const integratedOrderReviewHref =
    canShowIntegratedOrderReviewCTA && nextReviewProductId
      ? buildReviewWriteHref({
          reviewContext: "product_stringing",
          orderId: orderDetail._id,
          productId: nextReviewProductId,
          applicationId: nextReviewApplicationId ?? reviewableStringingAppId ?? null,
        })
      : null;

  const isOrderCanceled = orderDetail.status === "취소";
  const isPrimaryStringingAppCanceled = primaryStringingApp?.status === "취소";
  const shouldShowInboundShippingBlock = Boolean(
    primaryStringingAppId &&
    primaryStringingApp?.needsInboundTracking === true &&
    !isPrimaryStringingAppCanceled,
  );
  const inboundShippingHref = primaryStringingAppId
    ? `/services/applications/${primaryStringingAppId}/shipping?${new URLSearchParams({ return: `/mypage?tab=orders&flowType=order&flowId=${orderId}&from=orders${flowScopeQuery}` }).toString()}`
    : null;
  const selfShipInfo = primaryStringingApp?.shippingInfo?.selfShip ?? null;
  const hasSelfShipTracking = Boolean(selfShipInfo?.trackingNo);
  const selfShipCourierValue = selfShipInfo?.courier?.trim();
  const selfShipCourierLabel = selfShipCourierValue
    ? getCourierDisplayName(selfShipCourierValue)
    : "미등록";

  // 취소 요청 상태/라벨 계산
  const normalizedStatus = String(orderDetail?.status ?? "")
    .trim()
    .toLowerCase();
  const rawPaymentStatus = String(orderDetail?.paymentStatus ?? "").trim();
  const normalizedPaymentStatus = rawPaymentStatus.toLowerCase();
  const paymentLabel = getCommonOrderStatusLabel(rawPaymentStatus) ?? rawPaymentStatus;

  const normalizedTotalPrice = Number(orderDetail.total);
  const isZeroPaymentOrder = Number.isFinite(normalizedTotalPrice) && normalizedTotalPrice <= 0;

  const paymentDone =
    isZeroPaymentOrder ||
    paymentDoneKeywords.some(
      (keyword) => normalizedPaymentStatus.includes(keyword) || paymentLabel.includes(keyword),
    );

  const isBankTransferPayment = isCustomerBankTransferPayment({
    paymentMethod: orderDetail.paymentMethod,
    paymentProvider: orderDetail.paymentProvider,
    totalPrice: orderDetail.total,
  });

  const isPaymentWaiting = isBankTransferPayment && !paymentDone && !isOrderCanceled;

  const customerPaymentStatusLabel = getCustomerOrderPaymentStatusLabel({
    paymentStatus: orderDetail.paymentStatus,
    paymentMethod: orderDetail.paymentMethod,
    paymentProvider: orderDetail.paymentProvider,
    totalPrice: orderDetail.total,
  });
  const depositorName = orderDetail.shippingInfo?.depositor?.trim();

  const customerPaymentMethodLabel = isZeroPaymentOrder
    ? "결제 불필요"
    : isBankTransferPayment
      ? "무통장입금"
      : orderDetail.paymentEasyPayProvider
        ? `${orderDetail.paymentEasyPayProvider} 간편결제`
        : orderDetail.paymentCardDisplayName ||
          orderDetail.paymentCardLabel ||
          orderDetail.paymentCardCompany ||
          orderDetail.paymentMethod ||
          "결제수단 확인 중";

  const paymentApprovedAtLabel = orderDetail.paymentApprovedAt
    ? formatDateTime(orderDetail.paymentApprovedAt)
    : null;

  const bankAccountLabel = "카카오뱅크 3333-2110-92155";
  const bankAccountHolderLabel = "김재민";

  const isPreparing = ["processing", "preparing", "배송준비", "배송준비중", "처리중"].some(
    (keyword) => normalizedStatus.includes(keyword),
  );
  const isShipped = ["shipped", "배송중"].some((keyword) => normalizedStatus.includes(keyword));
  const isDelivered = isOrderDeliveredStatus(orderDetail.status);
  const isCompleted =
    Boolean(orderDetail?.userConfirmedAt) || isOrderConfirmedStatus(orderDetail.status);

  const cancelLabel = getCancelRequestLabel(orderDetail);
  const cancelRequestAny = (orderDetail as any)?.cancelRequest ?? {};
  const cancelStatus = cancelRequestAny?.status;
  const pgCancelBlocked = cancelRequestAny?.pgCancelBlocked ?? null;
  const paymentNiceSync = orderDetail.paymentNiceSync ?? orderDetail.paymentInfo?.niceSync ?? null;
  const paymentInfoStatus = String(orderDetail.paymentInfo?.status ?? "")
    .trim()
    .toLowerCase();
  const paymentNicePgStatus = String(paymentNiceSync?.pgStatus ?? "")
    .trim()
    .toLowerCase();
  const isPgCancelCompleted =
    orderDetail.paymentStatus === "결제취소" ||
    paymentInfoStatus === "canceled" ||
    paymentNicePgStatus === "cancelled" ||
    paymentNicePgStatus === "canceled";
  const hasNiceUnsettledAmountShortage =
    !isPgCancelCompleted &&
    (paymentNiceSync?.resultCode === "2026" ||
      pgCancelBlocked?.reason === "unsettled_amount_shortage");
  const canWithdrawCancelRequest = cancelStatus === "requested";
  const handleConfirmPurchase = async () => {
    if (!orderDetail?._id || isConfirmingPurchase) return;
    if (!window.confirm("구매 확정 처리하시겠습니까?\n확정 후에는 되돌릴 수 없습니다.")) {
      return;
    }

    try {
      setIsConfirmingPurchase(true);
      const res = await fetch(`/api/orders/${orderDetail._id}/confirm`, {
        method: "POST",
        credentials: "include",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.ok === false) {
        showErrorToast(data?.error || data?.message || "구매 확정 처리 중 오류가 발생했습니다.");
        return;
      }

      showSuccessToast("구매 확정이 완료되었습니다.");
      await Promise.all([mutateOrderDetail(), mutate(`/api/orders/${orderDetail._id}/status`)]);
    } catch (e) {
      console.error(e);
      showErrorToast("구매 확정 처리 중 오류가 발생했습니다.");
    } finally {
      setIsConfirmingPurchase(false);
    }
  };
  const shouldShowInboundShippingTodo =
    shouldShowInboundShippingBlock &&
    inboundShippingHref &&
    !hasSelfShipTracking &&
    !isShipped &&
    !isDelivered &&
    !isCompleted &&
    !canConfirmPurchase &&
    !(canShowProductReviewCTA && Boolean(firstUnreviewed)) &&
    !canShowIntegratedOrderReviewCTA;

  const nextTodo: {
    label: string;
    ctaLabel: string;
    ctaHref?: string;
    onCtaClick?: () => void;
    description?: string;
  } | null = shouldShowInboundShippingTodo
    ? {
        label: isPaymentWaiting
          ? "입금 후 라켓 발송 운송장을 등록해주세요."
          : "라켓 발송 운송장 등록이 필요합니다.",
        description: isPaymentWaiting
          ? "무통장입금 주문은 입금 확인 후 작업이 진행됩니다. 라켓을 먼저 보내실 수는 있지만, 입금이 확인되지 않으면 교체 작업이 시작되지 않습니다."
          : "보유 라켓을 매장으로 보내고 라켓 발송 운송장을 등록해주세요.",
        ctaLabel: "라켓 발송 운송장 등록",
        ctaHref: inboundShippingHref,
      }
    : canConfirmPurchase
      ? {
          label: serviceLinkedOrder
            ? "상품을 받으셨다면 구매 확정을 진행해주세요."
            : "구매 확정이 필요합니다.",
          description: serviceLinkedOrder
            ? "완성 라켓 배송이 완료되었습니다. 상품을 받으셨다면 구매 확정을 진행해주세요."
            : "상품을 받으셨다면 구매 확정을 진행해주세요.",
          ctaLabel: isConfirmingPurchase ? "확정 중…" : "구매 확정",
          onCtaClick: handleConfirmPurchase,
        }
      : canShowIntegratedOrderReviewCTA && integratedOrderReviewHref
        ? {
            label: "스트링·교체서비스 후기를 남겨주세요.",
            description: "상품과 교체서비스 경험을 하나의 후기로 남길 수 있어요.",
            ctaLabel: "후기 작성",
            ctaHref: integratedOrderReviewHref,
          }
        : canShowProductReviewCTA && firstUnreviewed
          ? {
              label: firstUnreviewed.name
                ? `${firstUnreviewed.name} 후기를 남겨주세요.`
                : "상품 후기를 남겨주세요.",
              description: "구매한 상품의 사용 경험을 작성할 수 있어요.",
              ctaLabel: "후기 작성",
              ctaHref: buildReviewWriteHref({
                reviewContext: "product",
                orderId: orderDetail._id,
                productId: firstUnreviewed.id,
              }),
            }
          : null;
  const nextActionCopy = getCustomerNextActionCopy({
    hasTodo: Boolean(nextTodo),
    todoLabel: nextTodo?.label,
    todoDescription: nextTodo?.description,
    isCompleted,
    isCanceled: isOrderCanceled,
  });

  // 상세 헤더에서 "주문 취소 요청" 버튼을 보여줄 수 있는 상태인지 판단
  // - 대기중 / 결제완료 상태에서만 가능
  // - 이미 요청 중(requested)이면 새 요청 버튼 대신 "취소 철회" 배너를 보여주므로 숨김
  // - rejected 는 다시 요청 가능하게 유지
  const canShowCancelButton =
    ["대기중", "결제완료"].includes(orderDetail.status) &&
    (!cancelStatus || cancelStatus === "none" || cancelStatus === "rejected");

  const hasDeliveryRequest = Boolean(orderDetail.shippingInfo.deliveryRequest?.trim());
  const hasAddress = Boolean(orderDetail.customer.address || orderDetail.customer.addressDetail);

  const deliveryAddress = [orderDetail.customer.address, orderDetail.customer.addressDetail]
    .filter(Boolean)
    .join(" ");

  const shippingProgressLabel = shouldShowTrackingStatusNotice
    ? trackingData?.success && trackingData.supported
      ? trackingData.displayStatus
      : displayOrderStatusLabel
    : displayOrderStatusLabel || "상태 확인 중";

  const outboundInvoice = orderDetail.shippingInfo.invoice;
  const hasOutboundTracking = Boolean(outboundInvoice?.trackingNumber);

  const outboundDeliveryLabel = serviceLinkedOrder ? "완성 라켓 배송" : "배송 정보";

  const outboundDeliveryValue = isVisitPickup
    ? "매장 방문 수령"
    : hasOutboundTracking && outboundInvoice
      ? `${getCourierDisplayName(outboundInvoice.courier)} · ${outboundInvoice.trackingNumber}`
      : serviceLinkedOrder
        ? "작업 완료 후 배송 준비"
        : shippingProgressLabel;

  const handleWithdrawCancelRequest = async () => {
    if (!orderDetail?._id || isWithdrawingCancelRequest) return;

    if (!window.confirm("이미 제출한 취소 요청을 취소하시겠습니까?")) {
      return;
    }

    try {
      setIsWithdrawingCancelRequest(true);

      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), WITHDRAW_TIMEOUT_MS);

      let res: Response;
      try {
        res = await fetch(`/api/orders/${orderDetail._id}/cancel-request-withdraw`, {
          method: "POST",
          credentials: "include",
          signal: controller.signal,
        });
      } finally {
        window.clearTimeout(timeout);
      }

      if (res.status === 401 || res.status === 403) {
        const rr = await refreshOnce();
        if (rr.ok) {
          const retryController = new AbortController();
          const retryTimeout = window.setTimeout(
            () => retryController.abort(),
            WITHDRAW_TIMEOUT_MS,
          );
          try {
            res = await fetch(`/api/orders/${orderDetail._id}/cancel-request-withdraw`, {
              method: "POST",
              credentials: "include",
              headers: { "x-suppress-auth-expired": "1" },
              signal: retryController.signal,
            });
          } finally {
            window.clearTimeout(retryTimeout);
          }
        }
      }

      if (!res.ok) {
        throw new Error(await parseApiMessage(res, "취소 요청 처리 중 오류가 발생했습니다."));
      }

      // SWR 캐시 갱신: 마이페이지 목록과 주문 상세를 재검증
      await Promise.all([
        mutateOrderDetail(),

        mutate(
          (key) => typeof key === "string" && key.startsWith("/api/users/me/orders"),
          undefined,
          { revalidate: true },
        ),
      ]);

      showSuccessToast("취소 요청을 철회했습니다.");
    } catch (err) {
      console.error(err);
      if (err instanceof DOMException && err.name === "AbortError") {
        showErrorToast("요청 시간이 초과되었습니다. 네트워크 상태를 확인한 뒤 다시 시도해주세요.");
      } else {
        showErrorToast((err as Error).message || "취소 요청 처리 중 오류가 발생했습니다.");
      }
    } finally {
      setIsWithdrawingCancelRequest(false);
    }
  };

  return (
    <main className="w-full">
      <MypageDetailHero
        variant="transaction"
        headingLevel="h1"
        title={serviceLinkedOrder ? "상품 구매 + 교체서비스 상세" : "주문 상세"}
        description={
          serviceLinkedOrder
            ? "주문 상품, 결제 상태, 교체서비스 진행 정보를 확인하세요."
            : "주문 상품, 결제 상태, 배송 정보를 확인하세요."
        }
        icon={<ShoppingCart className="h-6 w-6 text-foreground" aria-hidden="true" />}
        statusTitle={
          <OrderStatusBadge
            orderId={orderId}
            initialStatus={orderDetail.status}
            shippingMethod={orderDetail.shippingInfo}
          />
        }
        identifier={`주문번호: #${orderId.slice(-6).toUpperCase()}`}
        summary={
          <>
            <MypageInfoField label="주문일" value={formatDate(orderDetail.date)} />
            <MypageInfoField
              label="총 결제금액"
              value={formatCurrency(orderDetail.total)}
            />
          </>
        }
        nextActionTitle={nextTodo ? nextActionCopy.title : undefined}
        nextActionDescription={nextTodo ? nextActionCopy.description : undefined}
        nextActionSlot={
          nextTodo ? (
            <Button
              variant="secondary"
              asChild={Boolean(nextTodo.ctaHref)}
              onClick={nextTodo.onCtaClick}
              disabled={isConfirmingPurchase}
              className="min-h-11 w-full shrink-0 whitespace-normal break-keep bp-sm:w-auto bp-lg:w-full"
            >
              {nextTodo.ctaHref ? (
                <Link href={nextTodo.ctaHref}>{nextTodo.ctaLabel}</Link>
              ) : (
                nextTodo.ctaLabel
              )}
            </Button>
          ) : undefined
        }
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => router.push(backUrl ?? "/mypage?tab=orders")}
              className="min-h-11 w-full whitespace-normal break-keep border-border bg-background bp-sm:w-auto"
            >
              <span className="bp-sm:hidden">목록</span>
              <span className="hidden bp-sm:inline">주문 목록으로 돌아가기</span>
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsEditMode((m) => !m)}
              disabled={!canUserEdit}
              className={cn(
                "min-h-11 w-full whitespace-nowrap bp-sm:w-auto",
                !isEditMode && "border-border bg-background hover:bg-muted/30",
              )}
            >
              {isEditMode ? "수정 종료" : "주문 정보 수정"}
            </Button>

          </>
        }
      />

      <div className={mypageDetailLayout.contentContainer}>
        {/* 취소 요청 상태 안내 배너 */}
        {cancelLabel && (
          <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-warning/35 bg-warning/10 px-3 py-3 text-ui-body-sm text-foreground bp-sm:flex-row bp-sm:items-center bp-sm:justify-between">
            <span className="min-w-0 break-words">{cancelLabel}</span>

            {canWithdrawCancelRequest && (
              <Button
                size="sm"
                variant="outline"
                onClick={handleWithdrawCancelRequest}
                disabled={isWithdrawingCancelRequest}
                className="min-h-11 w-full gap-1.5 whitespace-normal break-keep bp-sm:ml-4 bp-sm:w-auto"
              >
                {isWithdrawingCancelRequest ? "철회 중..." : "취소 요청 철회"}
              </Button>
            )}
          </div>
        )}

        {hasNiceUnsettledAmountShortage && (
          <div className="mb-5 rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 text-ui-body-sm text-foreground shadow-sm shadow-foreground/[0.02] bp-sm:px-5">
            <p className="font-medium text-warning">취소 처리중</p>
            <p className="mt-1 break-keep text-muted-foreground">
              카드 취소는 결제사 처리 상태에 따라 영업일 기준 1~3일 소요될 수 있습니다.
            </p>
          </div>
        )}

        <div className="w-full space-y-5">
          <div className="space-y-5">
            {/* 주문 항목 */}
            <MypageDetailCard
              title="주문 상품"
              description="구매한 상품과 선택 옵션을 확인하세요."
              icon={<ShoppingCart className="h-5 w-5" aria-hidden="true" />}
              variant="transaction"
            >
              <div className="divide-y divide-border/60">
                {orderDetail.items.map((item, idx) => {
                  const optionParts = [
                    `${item.quantity}개`,
                    item.selectedGauge ? `게이지 ${formatGaugeLabel(item.selectedGauge)}` : null,
                    item.selectedColorLabel || item.selectedColor || null,
                  ].filter(Boolean);

                  const priceDisplay = resolveOrderItemPriceDisplay(item);
                  const lineAmount = priceDisplay.displayUnitPrice * item.quantity;
                  const itemImageUrl = item.imageUrl || item.selectedColorImage || null;

                  return (
                    <div key={idx} className="flex gap-3 py-4 first:pt-0 last:pb-0 bp-sm:gap-4">
                      {itemImageUrl ? (
                        <img
                          src={itemImageUrl}
                          alt={item.name || "주문 상품"}
                          className="h-16 w-16 shrink-0 rounded-xl border border-border/60 object-cover bp-sm:h-20 bp-sm:w-20"
                        />
                      ) : (
                        <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border border-border/60 bg-muted/20 bp-sm:h-20 bp-sm:w-20">
                          <ShoppingCart className="h-5 w-5 text-muted-foreground" />
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-col gap-3 bp-sm:flex-row bp-sm:items-start bp-sm:justify-between">
                          <div className="min-w-0">
                            <h4 className="line-clamp-2 break-keep text-ui-body-sm font-medium text-foreground">
                              {item.name}
                            </h4>

                            {optionParts.length > 0 ? (
                              <p className="mt-1 break-keep text-ui-label text-muted-foreground">
                                {optionParts.join(" · ")}
                              </p>
                            ) : null}
                          </div>

                          <div className="shrink-0 text-left bp-sm:text-right">
                            <p className="whitespace-nowrap text-ui-body-sm font-semibold tabular-nums text-foreground">
                              상품가 {formatCurrency(lineAmount)}
                            </p>

                            {priceDisplay.hasDiscount && priceDisplay.regularPrice !== null ? (
                              <p className="whitespace-nowrap text-ui-label tabular-nums text-muted-foreground">
                                정가{" "}
                                <span className="line-through">
                                  {formatCurrency(priceDisplay.regularPrice)}
                                </span>
                                {priceDisplay.discountRate !== null
                                  ? ` · ${priceDisplay.discountRate}% 할인`
                                  : ""}
                              </p>
                            ) : null}
                          </div>
                        </div>

                        {canShowProductReviewCTA &&
                        reviewsReady &&
                        reviewedMap.get(item.id) === true ? (
                          <div className="mt-3">
                            <Button
                              asChild
                              size="sm"
                              variant="secondary"
                              className="min-h-11 w-full bp-sm:w-auto"
                            >
                              <Link href={`/products/${item.id}?tab=reviews`}>
                                작성한 후기 보기
                              </Link>
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </MypageDetailCard>
            {(orderDetail.shippingInfo?.withStringService || hasLinkedStringingApps) && (
              <section id="stringing-service" className="scroll-mt-24 space-y-4">
                <MypageDetailCard
                  title="연결된 교체서비스"
                  description="진행 상태와 핵심 일정을 확인하세요."
                  icon={<Truck className="h-5 w-5" aria-hidden="true" />}
                  contentClassName="space-y-4"
                  variant="transaction"
                >
                  {hasLinkedStringingApps ? (
                    linkedStringingApps.map((app, appIndex) => {
                      const appSelfShipInfo = app.shippingInfo?.selfShip ?? null;
                      const appHasTracking = Boolean(appSelfShipInfo?.trackingNo);
                      const isApplicationCanceled = app.status === "취소";
                      const appNeedsTracking =
                        !isApplicationCanceled && app.needsInboundTracking === true;
                      const appShippingHref = `/services/applications/${app.id}/shipping?${new URLSearchParams({ return: `/mypage?tab=orders&flowType=order&flowId=${orderId}&from=orders${flowScopeQuery}&focus=stringing` }).toString()}`;
                      const lines = app.lines ?? [];
                      const fallbackLine = {
                        id: `${app.id}-summary`,
                        racketLabel: null,
                        racketType: null,
                        stringName: app.stringNames?.join(", ") || null,
                        tensionMain: app.tensionSummary ?? null,
                        tensionCross: null,
                        gauge: null,
                        color: null,
                        colorLabel: null,
                        note: app.requirements ?? null,
                      };
                      const displayLines = lines.length > 0 ? lines : [fallbackLine];
                      const isMultipleLines = displayLines.length > 1;
                      const reservationLabel =
                        app.reservationLabel ??
                        (app.preferredDate && app.preferredTime
                          ? `${app.preferredDate} ${app.preferredTime}`
                          : "예약 불필요");

                      return (
                        <div
                          key={app.id}
                          className="border-b border-border/70 pb-4 last:border-b-0 last:pb-0"
                        >
                          <div className="flex flex-col gap-3 bp-sm:flex-row bp-sm:items-start bp-sm:justify-between">
                            <div className="min-w-0 space-y-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge
                                  variant={badgeToneVariant(getApplicationStatusTone(app.status))}
                                  className="px-2 py-0.5 text-ui-label font-medium"
                                >
                                  {getCustomerApplicationStatusLabel(app.status)}
                                </Badge>
                                <span className="text-ui-body-sm font-semibold text-foreground">
                                  {app.receptionLabel ?? "접수 방식 확인 중"}
                                </span>
                                {linkedStringingApps.length > 1 ? (
                                  <span className="text-ui-label text-muted-foreground">
                                    신청 {appIndex + 1}
                                  </span>
                                ) : null}
                              </div>
                              <div className="grid gap-2 text-ui-body-sm text-foreground bp-sm:grid-cols-2">
                                <p>
                                  <span className="text-muted-foreground">희망 일시:</span>{" "}
                                  {reservationLabel}
                                </p>
                                <p>
                                  <span className="text-muted-foreground">라켓 수:</span>{" "}
                                  {app.racketCount ?? displayLines.length}자루
                                </p>
                              </div>
                            </div>
                          </div>

                          <details className="group mt-4 rounded-xl bg-muted/15">
                            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-3 py-2 text-ui-body-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                              <span>라켓·스트링 상세</span>
                              <ChevronDown
                                className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180"
                                aria-hidden="true"
                              />
                            </summary>
                            <div className="space-y-2 px-3 pb-3 pt-1">
                              {displayLines.map((line, lineIndex) => {
                                const racketLabel =
                                  line.racketLabel || line.racketType || "라켓명 미입력";
                                const normalizedRacketLabel =
                                  racketLabel && racketLabel !== "라켓명 미입력"
                                    ? racketLabel
                                    : null;
                                const racketCardTitle = normalizedRacketLabel ?? "라켓 정보";
                                const stringName =
                                  line.stringName ||
                                  app.stringNames?.join(", ") ||
                                  "스트링명 확인 중";
                                const tensionMain = line.tensionMain || app.tensionSummary || "-";
                                const tensionCross = line.tensionCross || line.tensionMain || null;
                                const requestNote = line.note || app.requirements || null;
                                return (
                                  <div
                                    key={line.id ?? `${app.id}-${lineIndex}`}
                                    className="border-t border-border/60 py-3 text-ui-body-sm first:border-t-0"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="min-w-0">
                                        <p className="line-clamp-1 break-keep font-medium text-foreground">
                                          {racketCardTitle}
                                        </p>
                                        {isMultipleLines ? (
                                          <p className="text-ui-label text-muted-foreground">
                                            {lineIndex + 1}번째 라켓
                                          </p>
                                        ) : null}
                                      </div>
                                      <Badge
                                        variant="outline"
                                        className="max-w-[14rem] shrink-0 whitespace-normal break-keep text-left text-ui-micro leading-snug"
                                      >
                                        {stringName}
                                      </Badge>
                                    </div>
                                    <dl className="mt-3 space-y-2 text-foreground">
                                      <div className="flex gap-2">
                                        <dt className="w-20 shrink-0 text-muted-foreground">
                                          라켓명
                                        </dt>
                                        <dd className="min-w-0 break-words">{racketLabel}</dd>
                                      </div>
                                      <div className="flex gap-2">
                                        <dt className="w-20 shrink-0 text-muted-foreground">
                                          스트링
                                        </dt>
                                        <dd className="min-w-0 break-words">{stringName}</dd>
                                      </div>
                                      {line.gauge || line.colorLabel || line.color ? (
                                        <div className="flex gap-2">
                                          <dt className="w-20 shrink-0 text-muted-foreground">
                                            옵션
                                          </dt>
                                          <dd className="min-w-0 break-words">
                                            {line.gauge
                                              ? `게이지(굵기) ${formatGaugeLabel(line.gauge)}`
                                              : "게이지(굵기) -"}
                                            {" / 색상 "}
                                            {line.colorLabel || line.color || "-"}
                                          </dd>
                                        </div>
                                      ) : null}
                                      <div className="flex gap-2">
                                        <dt className="w-20 shrink-0 text-muted-foreground">
                                          텐션
                                        </dt>
                                        <dd>
                                          메인 {tensionMain}
                                          {tensionCross ? ` / 크로스 ${tensionCross}` : ""}
                                        </dd>
                                      </div>
                                      {requestNote ? (
                                        <div className="flex gap-2">
                                          <dt className="w-20 shrink-0 text-muted-foreground">
                                            요청사항
                                          </dt>
                                          <dd className="min-w-0 whitespace-pre-wrap break-words">
                                            {requestNote}
                                          </dd>
                                        </div>
                                      ) : null}
                                    </dl>
                                  </div>
                                );
                              })}
                            </div>
                          </details>

                          {appNeedsTracking ? (
                            <div className="mt-4 rounded-xl bg-muted/15 px-3 py-3 text-ui-body-sm">
                              {appHasTracking ? (
                                <div className="flex flex-col gap-3 bp-sm:flex-row bp-sm:items-center bp-sm:justify-between">
                                  <div className="min-w-0">
                                    <p className="font-medium text-foreground">
                                      라켓 발송 운송장이 등록되었습니다.
                                    </p>
                                    <p className="mt-1 break-all text-muted-foreground">
                                      {appSelfShipInfo?.courier?.trim()
                                        ? getCourierDisplayName(appSelfShipInfo.courier)
                                        : "택배사 확인 중"}
                                      {appSelfShipInfo?.trackingNo?.trim()
                                        ? ` · ${appSelfShipInfo.trackingNo}`
                                        : ""}
                                    </p>
                                    {appSelfShipInfo?.shippedAt ? (
                                      <p className="mt-1 text-ui-label text-muted-foreground">
                                        발송일: {formatDate(appSelfShipInfo.shippedAt)}
                                      </p>
                                    ) : null}
                                    {appSelfShipInfo?.note ? (
                                      <p className="mt-1 whitespace-pre-wrap break-words text-ui-label text-muted-foreground">
                                        메모: {appSelfShipInfo.note}
                                      </p>
                                    ) : null}
                                  </div>

                                  <Button
                                    asChild
                                    size="sm"
                                    variant="outline"
                                    className="min-h-11 w-full bg-transparent bp-sm:w-auto"
                                  >
                                    <Link href={appShippingHref}>운송장 수정</Link>
                                  </Button>
                                </div>
                              ) : (
                                <div className="flex flex-col gap-3 bp-sm:flex-row bp-sm:items-center bp-sm:justify-between">
                                  <div className="min-w-0">
                                    <p className="font-medium text-foreground">
                                      라켓 발송 전입니다.
                                    </p>
                                    <p className="mt-1 break-keep text-muted-foreground">
                                      {isPaymentWaiting
                                        ? "무통장입금 주문은 입금 확인 후 작업이 진행됩니다. 입금과 라켓 발송을 완료한 뒤 운송장을 등록해주세요."
                                        : "라켓을 매장으로 보내고 운송장을 등록해주세요."}
                                    </p>
                                  </div>

                                  <Button
                                    asChild
                                    size="sm"
                                    variant="highlight_soft"
                                    className="min-h-11 w-full shrink-0 bp-sm:w-auto"
                                  >
                                    <Link href={appShippingHref}>라켓 발송 운송장 등록</Link>
                                  </Button>
                                </div>
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    })
                  ) : !isOrderCanceled && totalSlots > 0 && remainingSlots > 0 ? (
                    <div className="border-l-2 border-warning/60 bg-warning/10 px-3 py-3 text-warning">
                      <p className="font-semibold">이 주문은 교체서비스 신청 대상입니다.</p>
                      <p className="mt-1 text-ui-body-sm">
                        총 {totalSlots}개 중 <strong>{usedSlots}</strong>개를 사용했으며, 남은 교체
                        가능 스트링은 <strong>{remainingSlots}</strong>개입니다.
                      </p>
                      <Button asChild variant="highlight_soft" className="mt-4 min-h-11 w-full bp-sm:w-auto">
                        <Link href={`/services/apply?orderId=${orderDetail._id}`}>
                          {hasSubmittedStringingApplication
                            ? "교체서비스 추가 신청하기"
                            : "교체서비스 신청하기"}
                        </Link>
                      </Button>
                    </div>
                  ) : (
                    <div className="rounded-xl bg-muted/15 p-3 text-ui-body-sm text-muted-foreground">
                      연결된 교체서비스 신청 정보를 확인 중입니다.
                    </div>
                  )}
                </MypageDetailCard>
              </section>
            )}
          </div>

          <aside className="space-y-5">
            {/* 배송·수령 정보 */}
            <MypageDetailCard
              variant="transaction"
              title="배송·수령 정보"
              description="수령·배송 핵심 정보입니다."
              icon={<Truck className="h-5 w-5" aria-hidden="true" />}
            >
              {editingCustomer ? (
                <div>
                  <CustomerEditForm
                    tone="user"
                    initialData={{
                      name: orderDetail.customer.name,
                      email: orderDetail.customer.email,
                      phone: orderDetail.customer.phone,
                      address: orderDetail.customer.address,
                      postalCode: orderDetail.customer.postalCode || "",
                      addressDetail: orderDetail.customer.addressDetail || "",
                    }}
                    orderId={orderId}
                    resourcePath="/api/orders"
                    onSuccess={async () => {
                      await mutateOrderDetail();
                      showSuccessToast(
                        showDeliveryOnlyFields
                          ? "배송지/연락처가 수정되었습니다."
                          : "수령자 정보가 수정되었습니다.",
                      );
                      setEditingCustomer(false);
                    }}
                    onCancel={() => setEditingCustomer(false)}
                  />
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-3">
                    <MypageInfoField label="수령 방법" value={shippingMethodLabel} />

                    {showDeliveryOnlyFields && hasAddress ? (
                      <MypageInfoField
                        label="배송지"
                        value={deliveryAddress}
                        valueClassName="break-keep"
                      />
                    ) : null}

                    <MypageInfoField
                      label={outboundDeliveryLabel}
                      value={outboundDeliveryValue}
                      valueClassName={hasOutboundTracking ? "break-all" : undefined}
                    />

                    {hasDeliveryRequest ? (
                      <MypageInfoField
                        label="배송 요청사항"
                        value={orderDetail.shippingInfo.deliveryRequest}
                        valueClassName="whitespace-pre-wrap break-words"
                      />
                    ) : null}
                  </div>

                  {showDeliveryOnlyFields && orderDetail.shippingInfo.invoice?.trackingNumber ? (
                    <details className="group overflow-hidden rounded-xl bg-muted/10 ring-1 ring-border/40">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-3 text-ui-body-sm font-semibold text-foreground transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                        <span>운송장·배송조회 상세</span>
                        <ChevronDown
                          className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
                          aria-hidden="true"
                        />
                      </summary>
                      <div className="space-y-3 border-t border-border/60 p-3 bp-sm:p-4">
                        <div className="grid gap-3 bp-sm:grid-cols-2 bp-lg:grid-cols-1">
                          <MypageInfoField
                            label="택배사"
                            value={getCourierDisplayName(orderDetail.shippingInfo.invoice.courier)}
                          />
                          <MypageInfoField
                            label="완성 라켓 운송장 번호"
                            value={orderDetail.shippingInfo.invoice.trackingNumber}
                            valueClassName="break-all"
                          />
                        </div>
                        {shouldShowTrackingSummarySkeleton && (
                          <div className="space-y-2">
                            <Skeleton className="h-4 w-40" />
                            <Skeleton className="h-4 w-32" />
                            <Skeleton className="h-4 w-36" />
                            <Skeleton className="h-11 w-full bp-sm:h-8 bp-sm:w-24" />
                          </div>
                        )}
                        {!isTrackingLoading && !trackingError && trackingData && (
                          <div className="space-y-2 border-l-2 border-success/40 bg-success/10 px-3 py-3 text-ui-body-sm">
                            {trackingData.success && trackingData.supported ? (
                              <>
                                <p className="text-foreground">
                                  <span className="text-muted-foreground">실시간 배송 상태:</span>{" "}
                                  {trackingData.displayStatus}
                                </p>
                                {trackingData.lastEvent?.locationName && (
                                  <p className="text-foreground">
                                    <span className="text-muted-foreground">최근 위치:</span>{" "}
                                    {trackingData.lastEvent.locationName}
                                  </p>
                                )}
                                {trackingData.lastEvent?.time && (
                                  <p className="text-foreground">
                                    <span className="text-muted-foreground">최근 갱신:</span>{" "}
                                    {formatDateTime(trackingData.lastEvent.time)}
                                  </p>
                                )}
                                {shouldShowTrackingStatusNotice && (
                                  <div className="space-y-0.5 border-l-2 border-warning/50 bg-warning/10 px-2.5 py-1.5 text-ui-label leading-relaxed text-muted-foreground">
                                    <p>실시간 배송 상태는 택배사 기준이며,</p>
                                    <p>주문 상태와 다를 수 있습니다.</p>
                                  </div>
                                )}
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="min-h-11 w-full bp-sm:w-auto"
                                  onClick={() =>
                                    window.open(
                                      trackingData.linkUrl,
                                      "_blank",
                                      "noopener,noreferrer",
                                    )
                                  }
                                >
                                  배송조회
                                </Button>
                              </>
                            ) : trackingData.success && !trackingData.supported ? (
                              <p className="text-muted-foreground">{trackingData.message}</p>
                            ) : (
                              <p className="text-destructive">
                                {getTrackingFailureMessage(trackingData)}
                              </p>
                            )}
                          </div>
                        )}
                        {trackingError && (
                          <div className="space-y-3">
                            <p className="break-keep text-ui-body-sm text-destructive">
                              {getTrackingErrorMessage(trackingData, trackingError)}
                            </p>
                            <Button
                              size="sm"
                              variant="highlight"
                              wrap="responsive"
                              className="min-h-11 w-full bp-sm:w-auto"
                              onClick={() => retryTracking()}
                            >
                              다시 시도
                            </Button>
                          </div>
                        )}
                      </div>
                    </details>
                  ) : null}

                  {showDeliveryOnlyFields && isEditMode && canUserEdit ? (
                    <div className="rounded-xl border border-warning/35 bg-warning/10 p-3 ring-0">
                      {editingRequest ? (
                        <RequestEditForm
                          initialData={orderDetail.shippingInfo.deliveryRequest || ""}
                          orderId={orderId}
                          onSuccess={async () => {
                            await mutateOrderDetail();
                            showSuccessToast("배송 요청사항이 수정되었습니다.");
                            setEditingRequest(false);
                          }}
                          onCancel={() => setEditingRequest(false)}
                        />
                      ) : (
                        <div className="flex flex-col gap-3 bp-sm:flex-row bp-sm:items-center bp-sm:justify-between">
                          <div className="min-w-0">
                            <p className="text-ui-body-sm font-medium text-foreground">
                              배송 요청사항
                            </p>
                            <p className="mt-1 text-ui-label text-muted-foreground">
                              필요한 경우 배송 요청사항만 수정할 수 있습니다.
                            </p>
                          </div>

                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setEditingRequest(true)}
                            className="min-h-11 w-full hover:bg-warning/10 bp-sm:w-auto"
                          >
                            요청사항 수정
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : null}

                  {shouldShowInboundShippingBlock &&
                  !hasLinkedStringingApps &&
                  hasSelfShipTracking ? (
                    <div className="rounded-xl bg-muted/15 px-3 py-3 text-ui-body-sm">
                      <div className="flex flex-col gap-3 bp-sm:flex-row bp-sm:items-center bp-sm:justify-between">
                        <div className="min-w-0">
                          <p className="font-medium text-foreground">
                            라켓 발송 운송장이 등록되었습니다.
                          </p>
                          <p className="mt-1 break-all text-muted-foreground">
                            {selfShipCourierValue ? selfShipCourierLabel : "택배사 확인 중"}
                            {selfShipInfo?.trackingNo?.trim()
                              ? ` · ${selfShipInfo.trackingNo}`
                              : ""}
                          </p>
                          {selfShipInfo?.shippedAt ? (
                            <p className="mt-1 text-ui-label text-muted-foreground">
                              발송일: {formatDate(selfShipInfo.shippedAt)}
                            </p>
                          ) : null}
                        </div>

                        <Button
                          asChild
                          size="sm"
                          variant="outline"
                          className="min-h-11 w-full bp-sm:w-auto"
                        >
                          <Link href={inboundShippingHref ?? "#"}>운송장 수정</Link>
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
              {isEditMode && canUserEdit && !editingCustomer && (
                <div className="mt-4 flex justify-center border-t border-border/60 bg-muted/50 pt-3">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setEditingCustomer(true)}
                    className="min-h-11 w-full border-border hover:bg-muted/30 bp-sm:w-auto"
                  >
                    {showDeliveryOnlyFields ? "배송지/연락처 수정" : "수령자 정보 수정"}
                  </Button>
                </div>
              )}
            </MypageDetailCard>

            {orderDetail.paymentLifecycle ? <PaymentLifecycleSummary view={orderDetail.paymentLifecycle} /> : null}
            {/* 결제 정보 */}
            <MypageDetailCard
              variant="transaction"
              title="결제 정보"
              description="최종 결제 내역을 확인하세요."
              icon={<CreditCard className="h-5 w-5" aria-hidden="true" />}
            >
              <div className="space-y-3">
                <div className="flex items-start gap-3 border-b border-border/60 py-3 first:pt-0 last:border-b-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <p className="text-ui-label font-medium text-muted-foreground">결제 상태</p>
                    {orderDetail.paymentLifecycle ? <PaymentLifecycleBadge view={orderDetail.paymentLifecycle} /> : (() => {
                      const pay = getPaymentStatusBadgeSpec(
                        isZeroPaymentOrder ? "결제완료" : orderDetail.paymentStatus,
                      );
                      return (
                        <Badge variant={pay.variant} className={cn(badgeBase, badgeSizeSm)}>
                          {customerPaymentStatusLabel}
                        </Badge>
                      );
                    })()}
                  </div>
                </div>

                <div className="space-y-3 border-b border-border/60 py-3 last:border-b-0 last:pb-0">
                  <MypageInfoField label="결제 방식" value={customerPaymentMethodLabel} />

                  {isBankTransferPayment ? (
                    <div className="rounded-xl bg-muted/15 p-3 ring-1 ring-border/40">
                      <p className="text-ui-label font-medium text-muted-foreground">입금 계좌</p>
                      <p className="mt-1 font-medium text-foreground">{bankAccountLabel}</p>
                      <p className="mt-1 text-ui-body-sm text-muted-foreground">
                        예금주: {bankAccountHolderLabel}
                      </p>

                      {depositorName ? (
                        <p className="mt-2 text-ui-body-sm text-foreground">
                          입금자명: {depositorName}
                        </p>
                      ) : null}

                      {isPaymentWaiting ? (
                        <p className="mt-2 break-keep text-ui-label leading-relaxed text-muted-foreground">
                          {serviceLinkedOrder
                            ? "입금 확인 후 주문과 교체서비스 작업이 진행됩니다."
                            : "입금 확인 후 상품 준비가 진행됩니다."}
                        </p>
                      ) : null}
                    </div>
                  ) : paymentApprovedAtLabel ? (
                    <MypageInfoField label="결제 일시" value={paymentApprovedAtLabel} />
                  ) : null}
                </div>

                <div className={mypageDetailLayout.transactionTotalRow}>
                  <span className="text-ui-body-sm font-medium">총 결제금액</span>
                  <strong className="text-ui-section-title tabular-nums">
                    {formatCurrency(orderDetail.total)}
                  </strong>
                </div>
              </div>
            </MypageDetailCard>

            {packageUsedSlots > 0 ? (
              <MypageDetailCard
                variant="transaction"
                title="패키지 사용 내역"
                description="이번 이용에 패키지 이용권이 사용되었습니다."
                contentClassName="space-y-4 text-ui-body-sm"
              >
                <div className="rounded-xl bg-muted/15 p-3 text-foreground">
                  <p className="text-ui-body font-medium">
                    사용 {packageUsedSlots}회 · 남은 {packageRemainingSlots}회
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    {packageRemainingSlots > 0
                      ? `이번 이용에 패키지 ${packageUsedSlots}회가 차감되었습니다.`
                      : "이번 이용으로 패키지를 모두 사용했습니다."}
                  </p>
                </div>
                <Button asChild size="sm" variant="outline" className="min-h-11 w-full bp-sm:w-auto">
                  <Link href="/mypage?tab=passes">패키지 관리로 이동</Link>
                </Button>
              </MypageDetailCard>
            ) : null}

            {allReviewed ? (
              <div
                id="reviews-cta"
                className="mt-4 flex flex-col gap-3 rounded-xl border border-border/60 bg-muted/10 px-3 py-3 bp-sm:flex-row bp-sm:items-center bp-sm:justify-between bp-sm:px-4"
              >
                <div className="flex items-center gap-2.5">
                  <CheckCircle className="h-4 w-4 text-success" aria-hidden="true" />
                  <div>
                    <p className="text-ui-body-sm font-medium text-foreground">후기 작성 완료</p>
                    <p className="text-ui-label text-muted-foreground">
                      작성한 후기는 후기 관리에서 확인할 수 있어요.
                    </p>
                  </div>
                </div>

                <Button asChild size="sm" variant="outline" className="min-h-11 w-full bp-sm:w-auto">
                  <Link href="/mypage?tab=reviews">작성한 후기 보기</Link>
                </Button>
              </div>
            ) : null}

            {canShowCancelButton ? (
              <section className={mypageDetailLayout.managementSection}>
                <div className="min-w-0">
                  <h3 className="text-ui-card-title font-medium text-foreground">주문 관리</h3>
                  <p className="mt-1 break-keep text-ui-body-sm text-muted-foreground">
                    주문 취소가 필요한 경우 취소 요청을 접수할 수 있습니다.
                  </p>
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => setCancelDialogOpen(true)}
                  className="mt-4 min-h-11 w-full shrink-0 whitespace-normal break-keep bp-sm:mt-0 bp-sm:w-auto"
                >
                  취소 요청
                </Button>
              </section>
            ) : null}
          </aside>
        </div>

        {/* 취소 다이얼로그는 실제 요청 시점에만 mount */}
        {cancelDialogOpen && orderDetail?._id ? (
          <CancelOrderDialog
            orderId={String(orderDetail._id)}
            paymentProvider={orderDetail.paymentProvider}
            paymentMethod={orderDetail.paymentMethod}
            paymentStatus={orderDetail.paymentStatus}
            open={cancelDialogOpen}
            onOpenChange={setCancelDialogOpen}
            onSuccess={async () => {
              await mutateOrderDetail();
            }}
          />
        ) : null}
      </div>
    </main>
  );
}
