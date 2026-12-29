"use client";

import { PaymentLifecycleBadge, PaymentLifecycleSummary } from "@/components/payments/PaymentLifecycleSummary";
import type { PaymentLifecycleView } from "@/lib/payments/payment-lifecycle-view";
import { paymentLifecycleLabel } from "@/lib/payments/payment-lifecycle-presentation";

import { resolveOrderStringingDisplay, type OrderStringingDisplay } from "@/lib/admin/order-stringing-display";

import CustomerEditForm from "@/app/features/orders/components/CustomerEditForm";
import OrderHistory from "@/app/features/orders/components/OrderHistory";
import OrderStatusSelect from "@/app/features/orders/components/OrderStatusSelect";
import PaymentEditForm from "@/app/features/orders/components/PaymentEditForm";
import PaymentMethodDetail from "@/app/features/orders/components/PaymentMethodDetail";
import RequestEditForm from "@/app/features/orders/components/RequestEditForm";
import { adminSurface, adminTypography } from "@/components/admin/admin-typography";
import AdminCancelRequestCard from "@/components/admin/AdminCancelRequestCard";
import AdminCompactField from "@/components/admin/AdminCompactField";
import AdminConfirmDialog from "@/components/admin/AdminConfirmDialog";
import AdminInlineEmpty from "@/components/admin/AdminInlineEmpty";
import AdminInternalNotesCard from "@/components/admin/AdminInternalNotesCard";
import { PortfolioDemoDataBadge } from "@/components/admin/PortfolioDemoDataBadge";
import AdminPageShell from "@/components/admin/AdminPageShell";
import { LinkedDocItem } from "@/components/admin/LinkedDocsCard";
import LinkedFlowStageCard, {
  linkedOrderWorkflowGrid,
  LinkedOrderWorkflowAction,
} from "@/components/admin/LinkedFlowStageCard";
import AsyncState from "@/components/system/AsyncState";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AdminSemanticBadge as Badge } from "@/components/admin/AdminSemanticBadge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  isApplicationClosedForLinkedAutomation,
  isOrderBlockedForLinkedAutomation,
} from "@/lib/admin/linked-flow-stage";
import { inferNextActionForOperationGroup } from "@/lib/admin/next-action-guidance";
import { getAdminOrderPaymentState } from "@/lib/admin/order-payment-display";
import {
  badgeBase,
  badgeSizeSm,
  getPaymentStatusBadgeSpec,
} from "@/lib/badge-style";
import {
  buildAdminCancelRequestView,
  normalizeAdminCancelRequestStatus,
} from "@/lib/cancel-request/admin-cancel-request-view";
import { stringColorLabel } from "@/lib/constants";
import { AdminFetchError, adminMutator, ensureAdminMutationSucceeded } from "@/lib/admin/adminFetcher";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import {
  trackingSWRFetcher,
  type TrackingSWRFetcherError,
} from "@/lib/fetchers/trackingSWRFetcher";
import { formatGaugeLabel } from "@/lib/formatGaugeLabel";
import { formatKoreanPhone } from "@/lib/phone";
import {
  canEnterShippingPhase,
  getOrderDeliveryInfoTitle,
  getOrderStatusLabelForDisplay,
  isVisitPickupOrder,
  orderShippingMethodLabel,
  shouldShowDeliveryOnlyFields,
} from "@/lib/order-shipping";
import { needsOrderCancelFinalization } from "@/lib/orders/cancel-finalization";
import {
  getAdminCancelPolicyMessage,
  isAdminCancelableOrderStatus,
  isAdminForceCancelRequired,
} from "@/lib/orders/cancel-refund-policy";
import { getPaymentDisplaySummary } from "@/lib/payments/payment-display";
import { getCourierDisplayName } from "@/lib/shipping/courier-map";
import { isOrderConfirmedStatus, isOrderDeliveredStatus, isOrderTerminalStatus, isStringingCompletedStatus } from "@/lib/status/flow-status";
import { getCommonApplicationStatusLabel, getCommonOrderStatusLabel } from "@/lib/status-labels/base";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  ArrowLeft,
  Calendar,
  Check,
  ChevronRight,
  ChevronDown,
  Copy,
  CreditCard,
  Edit3,
  Package,
  Pencil,
  ShoppingCart,
  Truck,
  User,
} from "lucide-react";
import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import useSWR, { useSWRConfig } from "swr";
import useSWRInfinite from "swr/infinite";

const AdminCancelOrderDialog = dynamic(
  () => import("@/app/features/orders/components/AdminCancelOrderDialog"),
  { loading: () => null },
);

// useSWRInfinite용 getKey (처리 이력)
const LIMIT = 5; // 페이지 당 이력 개수
const getOrderHistoryKey = (orderId?: string) => (pageIndex: number, prev: any) => {
  // orderId가 없으면 요청 중단
  if (!orderId) return null;
  if (prev && prev.history.length === 0) return null;
  return `/api/orders/${orderId}/history?page=${pageIndex + 1}&limit=${LIMIT}`;
};

// 타입 정의 (서버에서 내려받는 주문 정보 형태)
interface OrderDetail {
  linkedStringingDisplay?: OrderStringingDisplay;
  linkedStageGuard?: {
    revision: string;
    paymentVerified: boolean;
    canConfirmBankTransfer: boolean;
    paymentWaiting: boolean;
    shippingReady: boolean;
  } | null;
  portfolioDemoDataKind?: import("@/types/portfolio-demo").PortfolioDemoDataKind | null;
  _id: string;
  fulfillmentRevision?: string;
  stringingApplicationId?: string;
  isStringServiceApplied?: boolean;
  status: string;
  date: string;
  customer: {
    name: string;
    email: string;
    phone: string;
    address: string;
    addressDetail: string;
    postalCode?: string;
  };
  shippingInfo: {
    shippingMethod: string;
    estimatedDate: string;
    invoice?: {
      courier: string;
      trackingNumber: string;
    };
    deliveryRequest?: string;
    depositor?: string;
    withStringService?: boolean;
  };
  paymentStatus: string;
  paymentLifecycle?: PaymentLifecycleView;
  paymentMethod: string;
  paymentBank?: string;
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
    cancelAmount?: number | null;
    manualActionRequired?: boolean | null;
    manualActionReason?: string | null;
  } | null;
  paymentInfo?: {
    status?: string | null;
    shippingFee?: number | null;
    serviceFee?: number | null;
    pointsUsed?: number | null;
    niceSync?: {
      pgStatus?: string | null;
      resultCode?: string | null;
      resultMsg?: string | null;
      cancelAmount?: number | null;
      manualActionRequired?: boolean | null;
      manualActionReason?: string | null;
    } | null;
  } | null;
  total: number;
  originalTotalPrice?: number | null;
  shippingFee?: number | null;
  serviceFee?: number | null;
  pointsUsed?: number | null;
  items: Array<{
    name: string;
    quantity: number;
    price: number;
    imageUrl?: string | null;
    mountingFee?: number | null;
    isMountableString?: boolean;
    selectedStringName?: string | null;
    stringPrice?: number | null;
    selectedGauge?: string;
    selectedColor?: string;
    selectedColorLabel?: string;
    selectedColorHex?: string;
    stockDeduction?: {
      mode?: string;
      colorValue?: string | null;
      gaugeValue?: string | null;
    } | null;
  }>;
  history: Array<any>; // initialData용 (하지만 useSWRInfinite로 실제 이력 사용)
  cancelReason?: string;
  cancelReasonDetail?: string;
  stringService?: {
    hasStringService: boolean; // 이 주문에 스트링 서비스(패키지/신청 연결)가 있는지
    totalSlots?: number | null; // 패키지 전체 횟수
    usedSlots?: number | null; // 지금까지 사용한 횟수
    remainingSlots?: number | null; // 남은 횟수
    passTitle?: string | null; // (있다면) 패키지 이름
    note?: string | null; // (선택) 설명/메모용
  } | null;
  // 이 주문과 연결된 모든 스트링 신청서 요약 리스트
  latestActiveLinkedApplication?: {
    id: string;
    status: string;
    cancelRequestStatus?: string | null;
    needsInboundTracking?: boolean;
    createdAt?: string | null;
    updatedAt?: string | null;
    receptionLabel?: string | null;
    tensionSummary?: string | null;
    stringNames?: string[];
    totalPrice?: number | null;
    requirements?: string | null;
    lines?: Array<{
      id?: string | null;
      racketType?: string | null;
      racketLabel?: string | null;
      stringName?: string | null;
      gauge?: string | null;
      color?: string | null;
      colorLabel?: string | null;
      tensionMain?: string | null;
      tensionCross?: string | null;
      mountingFee?: number | null;
      note?: string | null;
    }>;
    packageInfo?: {
      applied: boolean;
      useCount: number;
      passId?: string | null;
      passTitle?: string | null;
      packageSize?: number | null;
      usedCount?: number | null;
      remainingCount?: number | null;
      expiresAt?: string | null;
      redeemedAt?: string | null;
    } | null;
    reservationLabel?: string | null;
    racketCount?: number;
    shippingInfo?: {
      deliveryRequest?: string | null;
      selfShip?: {
        courier?: string | null;
        trackingNo?: string | null;
        shippedAt?: string | null;
      } | null;
    } | null;
  } | null;
  stringingApplications?: {
    id: string;
    status: string;
    cancelRequestStatus?: string | null;
    needsInboundTracking?: boolean;
    createdAt?: string | null;
    updatedAt?: string | null;
    receptionLabel?: string | null;
    tensionSummary?: string | null;
    stringNames?: string[];
    totalPrice?: number | null;
    requirements?: string | null;
    lines?: Array<{
      id?: string | null;
      racketType?: string | null;
      racketLabel?: string | null;
      stringName?: string | null;
      gauge?: string | null;
      color?: string | null;
      colorLabel?: string | null;
      tensionMain?: string | null;
      tensionCross?: string | null;
      note?: string | null;
    }>;
    packageInfo?: {
      applied: boolean;
      useCount: number;
      passId?: string | null;
      passTitle?: string | null;
      packageSize?: number | null;
      usedCount?: number | null;
      remainingCount?: number | null;
      expiresAt?: string | null;
      redeemedAt?: string | null;
    } | null;
    reservationLabel?: string | null;
    racketCount?: number;
    shippingInfo?: {
      selfShip?: {
        courier?: string | null;
        trackingNo?: string | null;
        shippedAt?: string | null;
      } | null;
    } | null;
  }[];
  stockDeduction?: {
    mode?: string;
    colorValue?: string | null;
    gaugeValue?: string | null;
  } | null;
  stockRestore?: {
    variantStockRestoredAt?: string | null;
    variantStockRestoreReason?: string | null;
  } | null;
}
type AdminNextActionTone = "urgent" | "warning" | "info" | "success";
type AdminNextActionGuide = {
  tone: AdminNextActionTone;
  title: string;
  description: string;
  actionLabel?: string;
  actionHref?: string;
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

// 메인 컴포넌트
interface Props {
  orderId: string;
  readOnly?: boolean;
}

type CancelRequestConfirmAction = "approveCancel" | "rejectCancel";

function getCancelApproveErrorMessage(error: unknown): string {
  if (error instanceof AdminFetchError) {
    const payload = error.payload;
    if (typeof payload === "string" && payload.trim()) return payload;
    if (payload && typeof payload === "object") {
      if ("errorCode" in payload && payload.errorCode === "NICE_UNSETTLED_AMOUNT_SHORTAGE") {
        return "NICE 미정산금액 부족으로 자동 카드취소가 불가합니다. 입금 후 취소 절차를 진행해 주세요.";
      }
      const message = "message" in payload ? payload.message : undefined;
      const detail = "error" in payload ? payload.error : undefined;
      if (typeof message === "string" && message.trim()) return message;
      if (typeof detail === "string" && detail.trim()) return detail;
      return JSON.stringify(payload);
    }
  }
  return error instanceof Error && error.message ? error.message : "취소 승인 처리 중 오류가 발생했습니다.";
}

const orderTabLabels = {
  work: "업무 처리",
  payment: "결제·취소",
  history: "처리 이력·메모",
} as const;

type OrderDetailTab = keyof typeof orderTabLabels;

function getOrderDetailTabForHash(hash: string): OrderDetailTab | null {
  if (["#admin-order-history", "#admin-order-notes"].includes(hash)) return "history";
  if (["#admin-order-payment", "#admin-order-cancel", "#admin-order-cancel-controls", "#admin-order-cancel-title"].includes(hash)) return "payment";
  if (["#admin-order-action", "#admin-order-items", "#admin-order-linked", "#admin-order-shipping", "#admin-order-customer", "#admin-order-status-controls"].includes(hash)) return "work";
  return null;
}

const v3ContentGrid = "grid min-w-0 items-start gap-4 admin-md:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]";
const v3TabTrigger = "min-h-12 rounded-none border-b-2 border-transparent px-0 text-xs font-semibold transition-colors duration-200 motion-reduce:transition-none sm:px-1 sm:text-sm data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-primary data-[state=active]:shadow-none";
const v3TabContent = "mt-4 min-w-0 data-[state=inactive]:hidden data-[state=active]:motion-safe:animate-in data-[state=active]:motion-safe:fade-in data-[state=active]:motion-safe:duration-250";

export default function OrderDetailClient({ orderId, readOnly = false }: Props) {
  const router = useRouter();
  const { mutate: mutateGlobal } = useSWRConfig();

  // 편집 모드
  const [isEditMode, setIsEditMode] = useState(false);
  // 카드별 편집 토글
  const [editingCustomer, setEditingCustomer] = useState(false);
  const [editingPayment, setEditingPayment] = useState(false);
  const [editingItems, setEditingItems] = useState(false);
  const [editingRequest, setEditingRequest] = useState(false);
  const [isSyncingNice, setIsSyncingNice] = useState(false);
  const orderStatusMutationLock = useRef(false);
  const [detailTab, setDetailTab] = useState<OrderDetailTab>("work");
  const [sectionNavigation, setSectionNavigation] = useState<{ hash: string; focus: boolean } | null>(null);

  useEffect(() => {
    const selectSectionFromHash = () => {
      const hash = window.location.hash;
      if (hash.startsWith("#admin-order-")) setSectionNavigation({ hash, focus: false });
    };
    selectSectionFromHash();
    window.addEventListener("hashchange", selectSectionFromHash);
    return () => window.removeEventListener("hashchange", selectSectionFromHash);
  }, [orderId]);

  useEffect(() => {
    if (!sectionNavigation) return;
    const tab = getOrderDetailTabForHash(sectionNavigation.hash);
    if (tab) setDetailTab(tab);
  }, [sectionNavigation]);

  // 주문 전체 데이터를 SWR로 가져옴
  const {
    data: orderDetail,
    error: orderError,
    isLoading: isOrderLoading,
    mutate: mutateOrder,
  } = useSWR<OrderDetail>(orderId ? `/api/orders/${orderId}` : null, authenticatedSWRFetcher, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
  });
  const hasOrderDetail = Boolean(orderDetail);
  useEffect(() => {
    if (!hasOrderDetail || !sectionNavigation) return;
    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(sectionNavigation.hash.slice(1));
      if (!target || !target.getClientRects().length) return;
      if (target instanceof HTMLDetailsElement) target.open = true;
      if (sectionNavigation.focus) {
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      target.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
      setSectionNavigation(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hasOrderDetail, detailTab, sectionNavigation]);

  // 처리 이력 데이터를 SWRInfinite로 가져옴. (키: `/api/orders/${orderId}/history?…`)
  const {
    data: historyPages,
    mutate: mutateHistory,
  } = useSWRInfinite(getOrderHistoryKey(orderId), authenticatedSWRFetcher, {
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
  } = useSWR<OrderTrackingResponse>(
    canTrackDelivery ? `/api/orders/${orderId}/tracking` : null,
    trackingSWRFetcher,
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );

  // local 상태를 두어 "옵티미스틱 업데이트"가 가능하게 적용
  // 서버에서 받아온 orderDetail.status가 바뀌면 자동 동기화
  const [localStatus, setLocalStatus] = useState<string>(orderDetail?.status || "대기중");

  const [isProcessingCancelRequest, setIsProcessingCancelRequest] = useState(false);
  const [confirmAction, setConfirmAction] = useState<CancelRequestConfirmAction | null>(null);
  const [isRejectDialogOpen, setIsRejectDialogOpen] = useState(false);
  const [rejectMemo, setRejectMemo] = useState("");

  useEffect(() => {
    if (orderDetail && orderDetail.status !== localStatus) {
      setLocalStatus(orderDetail.status);
    }
  }, [orderDetail]);

  const handleNiceSync = async () => {
    if (readOnly || !orderDetail || isSyncingNice) return;
    setIsSyncingNice(true);
    try {
      const json = await adminMutator<{ success?: boolean; error?: string }>(`/api/payments/nice/sync/${orderDetail._id}`, {
        method: "POST",
      });
      if (!json?.success) {
        throw new Error(json?.error || "PG 상태 재동기화에 실패했습니다.");
      }
      await mutateOrder();
      await mutateGlobal(
        (key) =>
          typeof key === "string" &&
          (key.startsWith("/api/orders") || key.startsWith("/api/admin/operations")),
      );
      showSuccessToast("PG 결제 상태를 확인했습니다.");
    } catch (error: any) {
      showErrorToast(error?.message || "PG 상태 재동기화 중 오류가 발생했습니다.");
    } finally {
      setIsSyncingNice(false);
    }
  };

  // 로딩/에러 처리
  if (orderError) {
    return (
      <AsyncState
        kind="error"
        tone="admin"
        variant="page-center"
        resourceName="주문 상세"
        onAction={() => {
          void mutateOrder();
        }}
      />
    );
  }
  if (!orderDetail) {
    if (isOrderLoading) {
      return (
        <AdminPageShell className="space-y-6 py-8">
          <div className="flex items-center justify-between">
            <Skeleton className="h-9 w-48" />
            <div className="flex gap-2">
              <Skeleton className="h-9 w-24" />
              <Skeleton className="h-9 w-24" />
            </div>
          </div>
          <div className="grid grid-cols-4 gap-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-24 rounded-xl" />
            ))}
          </div>
          <div className="grid grid-cols-[1.4fr_1fr] gap-6">
            <Skeleton className="h-[460px] rounded-xl" />
            <Skeleton className="h-[460px] rounded-xl" />
          </div>
        </AdminPageShell>
      );
    }
    return (
      <AsyncState
        kind="empty"
        tone="admin"
        variant="page-center"
        resourceName="주문 상세"
        title="주문 정보를 찾을 수 없습니다"
        description="주문 ID를 확인한 뒤 다시 시도해 주세요."
      />
    );
  }

  // 취소 요청 상태 정보 계산
  const cancelInfo = buildAdminCancelRequestView((orderDetail as any)?.cancelRequest, "order");

  // 실제 cancelRequest.status 를 보고 "요청됨" 상태인지 여부
  const cancelStatus = normalizeAdminCancelRequestStatus(
    (orderDetail as any).cancelRequest?.status,
  );
  const isCancelRequested = cancelStatus === "requested";

  const isCanceled = ["취소", "결제취소", "환불", "취소완료", "취소승인", "환불완료"].includes(
    localStatus,
  );
  const isOrderFulfillmentClosed = isCanceled || isOrderTerminalStatus(localStatus);
  const adminCancelHasTrackingNumber = Boolean(orderDetail?.shippingInfo?.invoice?.trackingNumber);
  const isCancelableByPolicy = isAdminCancelableOrderStatus(localStatus);
  const isForceCancelRequired = isAdminForceCancelRequired(
    localStatus,
    adminCancelHasTrackingNumber,
  );
  const cancelPolicyMessage = getAdminCancelPolicyMessage(
    localStatus,
    adminCancelHasTrackingNumber,
  );

  const shortOrderId = orderDetail._id ? orderDetail._id.slice(-6).toUpperCase() : "-";

  // 대표 stage 카드/연결 가이드용 기준 신청서: 서버에서 선별한 latestActiveLinkedApplication 우선 사용
  const latestLinkedApplication = orderDetail.latestActiveLinkedApplication ?? null;
  const linkedStringingDisplay = orderDetail.linkedStringingDisplay ?? resolveOrderStringingDisplay({
    applications: orderDetail.stringingApplications ?? [],
    activeApplicationId: latestLinkedApplication?.id,
    storedApplicationId: orderDetail.stringingApplicationId,
  });
  const isLinkedStageBlockedByOrder = isOrderBlockedForLinkedAutomation(localStatus);
  const isLinkedStageBlockedByApplication = latestLinkedApplication
    ? isApplicationClosedForLinkedAutomation({
        status: latestLinkedApplication.status,
        cancelRequestStatus: latestLinkedApplication.cancelRequestStatus,
      })
    : false;
  const linkedStageBlockedReason = isLinkedStageBlockedByOrder
    ? `주문 상태(${localStatus})에서는 연결 진행 단계를 변경할 수 없습니다.`
    : isLinkedStageBlockedByApplication
      ? "신청서가 취소되었거나 취소 승인 완료 상태여서 연결 진행 단계를 변경할 수 없습니다."
      : null;

  const shouldShowLinkedSelfShipSummary = latestLinkedApplication?.needsInboundTracking === true;

  // 연결된 교체서비스 신청서 ID(있다면 최신 1개를 우선 사용)
  // - 상품 구매 + 교체서비스가 묶인 케이스에서는 운송장/배송정보를 '신청서'에서 단일 관리하도록 통일.
  const linkedStringingAppId =
    latestLinkedApplication?.id ?? orderDetail.stringingApplicationId ?? null;

  const expectsStringingApplication = orderDetail.shippingInfo?.withStringService === true;

  const hasActiveLinkedStringingApplication = Boolean(linkedStringingAppId);

  const needsStringingApplication =
    expectsStringingApplication && linkedStringingDisplay.kind === "none";

  const isShippingManagedByApplication = hasActiveLinkedStringingApplication;

  const isLinkedStringingOrder =
    expectsStringingApplication ||
    orderDetail.isStringServiceApplied === true ||
    hasActiveLinkedStringingApplication || linkedStringingDisplay.kind !== "none";

  const orderTypeLabel = linkedStringingDisplay.kind === "canceled"
    ? "교체서비스 취소 이력"
    : linkedStringingDisplay.kind === "error"
      ? "교체서비스 연결 확인 필요"
      : latestLinkedApplication
        ? "교체서비스 포함"
        : isLinkedStringingOrder
          ? "교체서비스 신청 확인"
          : "일반 상품 주문";

  // 관리자 상세에서 “수령/배송(사용자가 체크아웃에서 선택한 값)”을 한눈에 보기 위한 배지
  // - 목록(/admin/orders)에서 쓰는 규칙과 동일한 기준으로 표시한다.
  // - 통합건(주문+신청)이라도, 실제 운송장/배송 등록은 신청서에서 하더라도
  // “사용자가 무엇을 선택했는지”는 운영자가 즉시 확인할 수 있어야 한다.
  const shippingMethodValue =
    orderDetail.shippingInfo?.shippingMethod ?? (orderDetail.shippingInfo as any)?.deliveryMethod;
  const shippingMethodLabel = orderShippingMethodLabel(shippingMethodValue);
  const isVisitPickup = isVisitPickupOrder(orderDetail.shippingInfo);
  const hasShippingInfoRegistered = canEnterShippingPhase(orderDetail.shippingInfo).ok;
  const showDeliveryOnlyFields = shouldShowDeliveryOnlyFields(orderDetail.shippingInfo);
  const displayOrderStatusLabel = getOrderStatusLabelForDisplay(
    localStatus,
    orderDetail.shippingInfo,
  ).trim();
  const shouldShowTrackingSummarySkeleton = isTrackingLoading && !trackingData && !trackingError;
  const shouldShowTrackingStatusNotice = Boolean(
    trackingData &&
    trackingData.success &&
    trackingData.supported &&
    trackingData.displayStatus &&
    trackingData.displayStatus.trim() !== displayOrderStatusLabel,
  );

  // 페이지네이션 없이 가져온 모든 이력 합치기
  const allHistory: any[] = historyPages ? historyPages.flatMap((page: any) => page.history) : [];

  // 날짜/통화 포맷 함수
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

  const productSubtotal = orderDetail.items.reduce(
    (sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0),
    0,
  );
  const rawShippingFee = orderDetail.shippingFee ?? orderDetail.paymentInfo?.shippingFee;
  const rawServiceFee = orderDetail.serviceFee ?? orderDetail.paymentInfo?.serviceFee;
  const rawPointsUsed = orderDetail.pointsUsed ?? orderDetail.paymentInfo?.pointsUsed;
  const shippingFee = Number.isFinite(Number(rawShippingFee))
    ? Math.max(0, Number(rawShippingFee))
    : 0;
  const serviceFee = Number.isFinite(Number(rawServiceFee))
    ? Math.max(0, Number(rawServiceFee))
    : 0;
  const pointsUsed = Number.isFinite(Number(rawPointsUsed))
    ? Math.max(0, Number(rawPointsUsed))
    : 0;
  const calculatedPaymentTotal = productSubtotal + serviceFee + shippingFee - pointsUsed;
  const hasPaymentAmountMismatch = calculatedPaymentTotal !== Number(orderDetail.total);

  // 연결 문서(표시용) 구성: 신청서(복수) 우선, 없으면 레거시 단일 필드 사용
  // - 핵심: “연결/통합”을 운영자가 한눈에 파악하도록, 상세 화면에서도 공용 카드로 통일
  const linkedDocs: LinkedDocItem[] = (() => {
    const docs: LinkedDocItem[] = [];
    const apps = Array.isArray(orderDetail.stringingApplications)
      ? orderDetail.stringingApplications
      : [];

    if (apps.length > 0) {
      for (const app of apps) {
        if (!app?.id) continue;
        const parts: string[] = [];
        if (app.status)
          parts.push(`상태: ${getCommonApplicationStatusLabel(app.status) ?? app.status}`);
        if (app.createdAt) parts.push(formatDate(app.createdAt));
        parts.push(`라켓 ${app.racketCount ?? 0}개`);
        docs.push({
          kind: "stringing_application",
          id: app.id,
          href: `/admin/applications/stringing/${app.id}`,
          subtitle: parts.filter(Boolean).join(" · ") || undefined,
        });
      }
      return docs;
    }

    if (orderDetail.stringingApplicationId) {
      docs.push({
        kind: "stringing_application",
        id: orderDetail.stringingApplicationId,
        href: `/admin/applications/stringing/${orderDetail.stringingApplicationId}`,
      });
    }

    return docs;
  })();

  const linkedApplicationForGuide = latestLinkedApplication;
  const latestStringNames = Array.from(
    new Set(
      (latestLinkedApplication?.stringNames ?? [])
        .map((name) => String(name ?? "").trim())
        .filter(Boolean),
    ),
  );
  const latestStringSummary = latestStringNames.length > 0 ? latestStringNames.join(", ") : null;
  const latestApplicationLines = latestLinkedApplication?.lines ?? [];
  const latestRequirements = latestLinkedApplication?.requirements;
  const latestRacketCount =
    typeof latestLinkedApplication?.racketCount === "number"
      ? latestLinkedApplication.racketCount
      : null;
  const latestPackageInfo = latestLinkedApplication?.packageInfo ?? null;
  const latestPackageApplied = latestPackageInfo?.applied === true;
  const latestPackageTitle = String(latestPackageInfo?.passTitle ?? "").trim();
  const latestPackageSize =
    typeof latestPackageInfo?.packageSize === "number" ? latestPackageInfo.packageSize : null;
  const latestPackageUsedCount =
    typeof latestPackageInfo?.usedCount === "number" ? latestPackageInfo.usedCount : null;
  const latestPackageRemainingCount =
    typeof latestPackageInfo?.remainingCount === "number" ? latestPackageInfo.remainingCount : null;
  const orderGuide = inferNextActionForOperationGroup([
    {
      kind: "order",
      statusLabel: localStatus,
      shippingMethod: shippingMethodValue,
      paymentLabel: orderDetail.paymentStatus,
      related: linkedApplicationForGuide
        ? {
            kind: "stringing_application",
            id: linkedApplicationForGuide.id,
            href: `/admin/applications/stringing/${linkedApplicationForGuide.id}`,
          }
        : null,
      hasShippingInfo: hasShippingInfoRegistered,
      hasOutboundTracking: Boolean(orderDetail.shippingInfo?.invoice?.trackingNumber?.trim()),
    },
    ...(linkedApplicationForGuide
      ? [
          {
            kind: "stringing_application" as const,
            statusLabel: linkedApplicationForGuide.status,
            paymentLabel: null,
          },
        ]
      : []),
  ]);
  const adminPaymentState = getAdminOrderPaymentState({
    paymentStatus: orderDetail.paymentStatus,
    paymentMethod: orderDetail.paymentMethod,
    paymentProvider: orderDetail.paymentProvider,
    totalPrice: orderDetail.total,
  });

  const paymentMethodDisplayLabel =
    adminPaymentState.kind === "not_required"
      ? "결제 불필요"
      : getPaymentDisplaySummary({
          method: orderDetail.paymentMethod,
          provider: orderDetail.paymentProvider,
          easyPayProvider: orderDetail.paymentEasyPayProvider,
          cardDisplayName: orderDetail.paymentCardDisplayName,
          cardLabel: orderDetail.paymentCardLabel,
          cardCompany: orderDetail.paymentCardCompany,
          bank: orderDetail.paymentBank,
          depositor: orderDetail.shippingInfo?.depositor,
        }).adminLabel;

  const paymentStatusDisplayLabel = adminPaymentState.label;
  const canEditPaymentTotal =
    !new Set([
      "결제완료",
      "결제취소",
      "환불",
      "환불완료",
      "취소",
      "paid",
      "canceled",
      "cancelled",
      "refunded",
    ]).has(String(orderDetail.paymentStatus ?? "").trim()) &&
    !String(orderDetail.paymentTid ?? "").trim();
  const needsPaymentCheck = adminPaymentState.needsCheck;

  const paymentBadgeStatus =
    adminPaymentState.kind === "not_required" ? "결제완료" : orderDetail.paymentStatus;
  const needsShippingInfo =
    !isOrderFulfillmentClosed &&
    !isShippingManagedByApplication &&
    !isVisitPickup &&
    !hasShippingInfoRegistered;
  const needsCancelFinalization = needsOrderCancelFinalization({
    status: localStatus,
    paymentStatus: orderDetail.paymentStatus,
    paymentInfo: orderDetail.paymentInfo,
    paymentNiceSync: orderDetail.paymentNiceSync,
  });
  const lifecycle = orderDetail.paymentLifecycle;
  const showPaymentReview = lifecycle?.needsPaymentCheck ||
    (needsPaymentCheck && lifecycle?.paymentState !== "canceled" && lifecycle?.paymentState !== "refunded");
  const linkedWorkPending = latestLinkedApplication && !isCanceled &&
    (isOrderConfirmedStatus(localStatus) || isOrderDeliveredStatus(localStatus)) &&
    (!isStringingCompletedStatus(latestLinkedApplication.status) ||
      normalizeAdminCancelRequestStatus(latestLinkedApplication.cancelRequestStatus) === "requested");
  // Keep the common guide's wording, and route the operator to the control or information it refers to.
  const isDispatchPreparation = orderGuide.nextAction === "실제 발송 확인";
  const isVisitHandoff = orderGuide.nextAction === "방문 수령 완료 처리 필요";
  const needsOrderStatusControl = adminPaymentState.kind !== "not_required" && (isDispatchPreparation || isVisitHandoff);
  const isCancelProcessing =
    localStatus === "취소처리중" ||
    [localStatus, lifecycle?.cancelRequestStatus].some(
      (status) => getCommonOrderStatusLabel(status) === "취소처리중" ||
        status === "approved_pending_pg_cancel" ||
        status === "approved_pending_finalization",
    );
  const showCancelProgress = isCancelProcessing || cancelInfo?.status === "requested";
  const hasUnresolvedReversal = lifecycle?.refundStatus === "partial_cancel" ||
    (Boolean(lifecycle?.refundStatus) && !isOrderFulfillmentClosed);
  const hasCancellationReview = showCancelProgress || needsCancelFinalization || hasUnresolvedReversal;
  const showLinkedShippingAction =
    !readOnly && !isOrderFulfillmentClosed && linkedStringingDisplay.kind !== "canceled";
  const nextActionGuide: AdminNextActionGuide = isCancelRequested
    ? {
        tone: "urgent",
        title: "취소 요청 검토 필요",
        description: "취소 요청 카드에서 승인/거절 여부를 먼저 판단하세요.",
        actionLabel: "취소 요청 확인",
        actionHref: cancelInfo ? "#admin-order-cancel" : "#admin-order-cancel-controls",
      }
    : needsCancelFinalization
      ? {
          tone: "urgent",
          title: "PG 결제취소 감지",
          description:
            "결제는 취소되었지만 주문 상태가 아직 완료/진행 상태입니다. 재고/포인트/연결 교체서비스 후처리를 진행하세요.",
          actionLabel: "주문 취소 후처리",
          actionHref: "#admin-order-cancel-controls",
        }
      : isCancelProcessing
        ? {
            tone: "urgent",
            title: "PG 취소 진행 상태 확인",
            description: "결제 정보에서 PG 취소 결과를 확인하세요.",
            actionLabel: "결제 정보 확인",
            actionHref: "#admin-order-payment",
          }
      : linkedStringingDisplay.kind === "error" ||
          (linkedStringingDisplay.kind === "canceled" && !isOrderFulfillmentClosed)
        ? {
            tone: linkedStringingDisplay.kind === "error" ? "warning" : "info",
            title: linkedStringingDisplay.label,
            description: linkedStringingDisplay.description,
            actionLabel: linkedStringingDisplay.applicationId ? "연결 신청서 이력 보기" : undefined,
            actionHref: linkedStringingDisplay.applicationId ? `/admin/applications/stringing/${linkedStringingDisplay.applicationId}` : undefined,
          }
      : showPaymentReview || hasUnresolvedReversal || hasPaymentAmountMismatch
        ? {
            tone: "warning",
            title: hasUnresolvedReversal ? "결제 취소 후처리 확인 필요"
              : hasPaymentAmountMismatch ? "결제 금액 확인 필요"
              : lifecycle?.needsPaymentCheck || adminPaymentState.kind === "pg_pending" ? "결제 승인·반영 상태 확인 필요"
              : adminPaymentState.kind === "bank_pending" ? "입금 확인 필요" : adminPaymentState.actionLabel ?? "결제 상태 확인 필요",
            actionLabel: "결제 정보 확인",
            actionHref: "#admin-order-payment",
            description:
              adminPaymentState.kind === "bank_pending"
                ? needsStringingApplication
                  ? "입금 내역과 교체서비스 신청서 접수 여부를 함께 확인하세요."
                  : "고객 입금 내역을 확인한 뒤 결제 상태를 반영하세요."
                : adminPaymentState.kind === "pg_pending"
                  ? "PG 승인 결과를 확인한 뒤 주문 상태를 점검하세요."
                  : adminPaymentState.kind === "failed"
                    ? "결제 실패 사유와 재결제 필요 여부를 확인하세요."
                    : "결제 반영 여부를 확인한 뒤 다음 처리 단계를 진행하세요.",
          }
        : linkedWorkPending
          ? { tone: "warning", title: "연결 신청서 확인 필요", description: "주문과 교체 작업의 처리 상태를 대조해 주세요.",
              actionLabel: "신청서 보기", actionHref: `/admin/applications/stringing/${latestLinkedApplication.id}` }
        : isOrderFulfillmentClosed
          ? {
              tone: "success",
              title: "처리 종료",
              description: "결제 정보와 처리 이력에서 기존 기록을 확인할 수 있습니다.",
              actionLabel: "처리 이력 보기",
              actionHref: "#admin-order-history",
            }
          : isOrderDeliveredStatus(localStatus)
            ? {
                tone: "info",
                title: "구매확정·후속 요청 모니터링",
                description: "배송 또는 수령이 완료된 주문입니다.",
              }
            : needsStringingApplication
          ? {
              tone: "warning",
              title: "교체서비스 신청서 미접수",
              description:
                "주문에 교체서비스가 포함되어 있지만 활성 신청서가 없습니다. 고객에게 신청서 작성을 안내하세요.",
            }
          : needsShippingInfo
            ? {
                tone: "warning",
                title: "배송 정보 등록 필요",
                description: "결제 확인 후 운송장 또는 수령 방식을 등록하세요.",
                actionLabel: "배송 정보 확인",
                actionHref: "#admin-order-shipping",
              }
            : linkedDocs.length > 0 || Boolean(orderDetail.stringingApplicationId)
              ? {
                  tone: "info",
                  title: "주문에 포함된 교체서비스 확인",
                  description:
                    "신청 상세에서 입고·방문 접수, 작업 진행과 반송 여부를 확인하세요.",
                  actionLabel: "교체 작업 정보 보기",
                  actionHref: "#admin-order-linked",
                }
              : {
                  tone: "info",
                  title: adminPaymentState.kind === "not_required"
                    ? "배송·수령 상태 확인"
                    : orderGuide.nextAction,
                  description: needsOrderStatusControl
                    ? "주문 진행 상태 영역에서 현재 상태를 확인한 뒤 직접 변경할 수 있습니다."
                    : "배송·수령 정보에서 현재 준비 및 진행 상황을 확인하세요.",
                  actionLabel: needsOrderStatusControl ? "주문 진행 상태 보기" : "배송·수령 정보 보기",
                  actionHref: needsOrderStatusControl ? "#admin-order-status-controls" : "#admin-order-shipping",
                };
  const variantStockDeductionItems = Array.isArray(orderDetail.items)
    ? orderDetail.items.filter((item) => item?.stockDeduction?.mode === "variant")
    : [];
  const isVariantStockMode = variantStockDeductionItems.length > 0;
  const currentStatusText = String(localStatus ?? orderDetail.status ?? "");
  const normalizedStatusText = currentStatusText.toLowerCase();
  const isCanceledState =
    currentStatusText === "취소완료" ||
    currentStatusText === "취소승인" ||
    currentStatusText === "취소" ||
    normalizedStatusText === "cancelled" ||
    normalizedStatusText === "canceled";

  // 취소 성공 시 호출되는 콜백
  const handleCancelSuccess = async (reason: string, detail?: string) => {
    if (readOnly) return;
    // 옵티미스틱 업데이트: 클라이언트 화면에서 곧바로 상태를 '취소'로 바꿔줌
    setLocalStatus("취소");

    try {
      // SWR 캐시의 해당 키를 revalidate (서버에서 최신 정보 가져오기)
      await mutateOrder(); // `/api/orders/${orderId}` 다시 호출
      await mutateHistory(); // `/api/orders/${orderId}/history?…` 다시 호출
      showSuccessToast("주문이 취소되었습니다.");
    } catch (err) {
      console.error("[OrderDetailClient] cancel mutate error:", err);
      showErrorToast("취소 후 데이터 갱신 중 오류가 발생했습니다.");
      // 오류 시, 서버에서 받아온 원래 상태로 복원
      if (orderDetail.status !== "취소") {
        setLocalStatus(orderDetail.status);
      }
    }
  };

  // 🔹 (추가) "취소 요청 승인" 버튼 클릭 시
  const handleApproveCancelRequest = async () => {
    if (readOnly || !orderId) return;

    if (!isCancelableByPolicy) {
      showErrorToast(cancelPolicyMessage);
      return;
    }

    setIsProcessingCancelRequest(true);
    try {
      const existingReq: any = (orderDetail as any).cancelRequest ?? {};

      const payload = await adminMutator(`/api/orders/${orderId}/cancel-approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          // 고객이 요청할 때 저장된 reasonCode / reasonText 를 그대로 넘겨줌
          reasonCode: existingReq.reasonCode,
          reasonText: existingReq.reasonText,
          force: isForceCancelRequired ? true : undefined,
        }),
      });

      ensureAdminMutationSucceeded(payload);

      // 서버에서 주문/신청/패키지 복원 처리 후 최신 상태로 갱신
      await mutateOrder();
      await mutateHistory();
      setLocalStatus("취소");
      showSuccessToast("주문 취소 요청을 승인했습니다.");
    } catch (err: any) {
      console.error(err);
      showErrorToast(getCancelApproveErrorMessage(err));
    } finally {
      setIsProcessingCancelRequest(false);
    }
  };

  // 🔹 (추가) "취소 요청 거절" 버튼 클릭 시
  const handleRejectCancelRequest = async () => {
    if (readOnly || !orderId) return;

    setIsProcessingCancelRequest(true);
    try {
      const res = await fetch(`/api/orders/${orderId}/cancel-reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          adminMemo: rejectMemo.trim() || undefined,
        }),
      });

      if (!res.ok) {
        const msg = await res.text().catch(() => "");
        throw new Error(msg || "취소 거절 실패");
      }

      await mutateOrder();
      await mutateHistory();
      setRejectMemo("");
      setIsRejectDialogOpen(false);
      showSuccessToast("주문 취소 요청을 거절했습니다.");
    } catch (err: any) {
      console.error(err);
      showErrorToast(err?.message || "취소 거절 처리 중 오류가 발생했습니다.");
    } finally {
      setIsProcessingCancelRequest(false);
    }
  };

  const handleConfirmCancelRequestAction = () => {
    if (confirmAction === "approveCancel") {
      void handleApproveCancelRequest();
    }
    setConfirmAction(null);
  };

  const cancelRequestAny: any = (orderDetail as any).cancelRequest ?? {};
  const pgCancelBlocked = cancelRequestAny.pgCancelBlocked ?? null;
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
  const niceBlockedTid = String(pgCancelBlocked?.tid ?? orderDetail.paymentTid ?? "").trim();
  const niceBlockedTotalAmount = Number(orderDetail.total ?? 0);
  const niceBlockedCancelAmount = Number(
    pgCancelBlocked?.amount ?? paymentNiceSync?.cancelAmount ?? orderDetail.total ?? 0,
  );
  const niceBlockedResultCode = String(
    pgCancelBlocked?.resultCode ?? paymentNiceSync?.resultCode ?? "",
  ).trim();
  const niceBlockedResultMsg = String(
    pgCancelBlocked?.resultMsg ?? paymentNiceSync?.resultMsg ?? "",
  ).trim();

  const handleCopyNiceInquiryTemplate = () => {
    const message = `거래금액: ${niceBlockedTotalAmount.toLocaleString("ko-KR")}원
TID: ${niceBlockedTid || "-"}
취소요청 금액: ${niceBlockedCancelAmount.toLocaleString("ko-KR")}원

NICE 미정산금액 부족으로 자동취소가 실패했습니다.
입금 후 취소 절차 안내 부탁드립니다.`;

    void navigator.clipboard
      .writeText(message)
      .then(() => showSuccessToast("NICE 문의 양식이 복사되었습니다."))
      .catch(() => showErrorToast("문의 양식 복사에 실패했습니다."));
  };

  const isNicePayment = String(orderDetail.paymentProvider ?? "").trim().toLowerCase() === "nicepay";
  const showPaymentSync = !readOnly && !editingPayment && isNicePayment;
  const hasConfirmedNiceCancellation = isNicePayment && !hasCancellationReview && !showPaymentReview &&
    (lifecycle?.paymentState === "canceled" || lifecycle?.paymentState === "refunded") &&
    [paymentNicePgStatus, paymentInfoStatus].some((status) => status === "canceled" || status === "cancelled");

  const handleShippingUpdate = () => {
    if (readOnly) return;
    if (isCanceled) {
      showErrorToast("취소된 주문은 배송 정보를 수정할 수 없습니다.");
      return;
    }

    // 연결 주문(상품 구매 + 교체서비스 신청서)인 경우:
    // 배송정보/운송장은 신청서에서 단일 관리 → 신청서 배송등록 페이지로 이동
    if (isShippingManagedByApplication && linkedStringingAppId) {
      showSuccessToast(
        "이 주문은 교체서비스가 포함되어 있어 고객 발송 라켓과 반송 운송장은 교체 작업에서 관리합니다.",
      );
      router.push(`/admin/applications/stringing/${linkedStringingAppId}/shipping-update`);
      return;
    }

    router.push(`/admin/orders/${orderId}/shipping-update`);
  };

  const hasProgressException = isCanceled || hasCancellationReview || Boolean(lifecycle?.refundStatus);
  const paymentConfirmed = !showPaymentReview && (lifecycle
    ? lifecycle.paymentState === "paid"
    : adminPaymentState.kind === "paid");
  const paymentComplete = paymentConfirmed || (!showPaymentReview && adminPaymentState.kind === "not_required");
  const amountLabel = paymentConfirmed && !hasProgressException && !hasPaymentAmountMismatch
    ? "결제 금액" : "주문 총액";
  const fulfillmentComplete = isOrderDeliveredStatus(localStatus) || isOrderConfirmedStatus(localStatus);
  const nextActionHref = nextActionGuide.actionHref ??
    (fulfillmentComplete ? "#admin-order-history" : needsStringingApplication ? "#admin-order-linked" : "#admin-order-shipping");

  const handleSectionLink = (event: MouseEvent<HTMLAnchorElement>) => {
    const hash = event.currentTarget.getAttribute("href");
    if (!hash?.startsWith("#admin-order-") || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!document.getElementById(hash.slice(1))) return;
    event.preventDefault();
    if (hash !== window.location.hash) window.history.pushState(null, "", hash);
    setSectionNavigation({ hash, focus: true });
  };

  const showLinkedWorkflow = latestLinkedApplication &&
    (linkedStringingDisplay.kind === "active" || linkedStringingDisplay.kind === "pending") &&
    !hasProgressException && !hasNiceUnsettledAmountShortage;
  const stageBlockedReason = linkedStageBlockedReason ||
    (!orderDetail.linkedStageGuard || !latestLinkedApplication
      ? "연결 신청서의 대상이 확실하지 않습니다. 신청서 목록을 확인하세요."
      : normalizeAdminCancelRequestStatus(latestLinkedApplication.cancelRequestStatus) === "requested"
        ? "신청서의 취소 요청을 먼저 확인하세요."
        : null);
  const stageGuard = orderDetail.linkedStageGuard;
  const isShippingStatus = (status: string) =>
    status?.trim() === "배송중" || getCommonOrderStatusLabel(status) === "배송중";
  const shippingStatus = isShippingStatus(localStatus);
  const lastDispatch = orderDetail.history?.slice().reverse().find(
    (entry) => isShippingStatus(entry.status),
  ) ?? allHistory.find((entry) => isShippingStatus(entry.status));
  const carrierConfirmedDispatch = trackingData?.success && trackingData.supported &&
    ["배송중", "배송완료"].includes(trackingData.displayStatus);
  const autoDispatch = !isVisitPickup && shippingStatus && !carrierConfirmedDispatch && lastDispatch?.description ===
    "최초 배송정보 등록이 확인되어 주문 상태가 자동으로 배송중으로 전환되었습니다.";
  const isBankConfirmation = adminPaymentState.kind === "bank_pending" &&
    String(orderDetail.paymentMethod ?? "").replace(/\s+/g, "") === "무통장입금" &&
    !isNicePayment && (!lifecycle || lifecycle.paymentState === "transfer" || lifecycle.paymentState === "waiting");
  const generalSteps = isVisitPickup
    ? ["주문 접수", "결제 확인", "수령 대기", "수령 완료"]
    : ["주문 접수", "결제 확인", "발송 준비", "배송 중", "배송 완료"];
  const progressIndex = !paymentComplete || hasPaymentAmountMismatch ? 1
    : fulfillmentComplete ? generalSteps.length - 1 : !isVisitPickup && shippingStatus && !autoDispatch ? 3 : 2;
  const isGeneralPaymentReview = showPaymentReview || hasPaymentAmountMismatch || !paymentComplete;
  const shippingActionHref = `/admin/orders/${orderId}/shipping-update`;

  type GeneralAction = { title: string; description: string; label: string; href: string;
    status?: string; tone?: "urgent" | "warning"; register?: boolean };
  let generalAction: GeneralAction = {
    title: "배송·수령 정보 확인", description: "등록된 배송·수령 정보를 확인해 주세요.",
    label: "배송·수령 정보 보기", href: "#admin-order-shipping",
  };
  if (isCancelProcessing || needsCancelFinalization || hasUnresolvedReversal) {
    generalAction = { title: needsCancelFinalization ? "결제 취소 후처리 확인 필요" : "결제·취소 결과 확인", description: "PG 결과와 주문 후처리 상태를 확인해 주세요.",
      label: "결제·취소 정보 보기", href: needsCancelFinalization ? "#admin-order-cancel-controls" : "#admin-order-payment", tone: "urgent" };
  } else if (isCancelRequested) {
    generalAction = { title: "취소 요청 검토", description: "취소 사유와 환불 조건을 확인해 주세요.",
      label: "취소 요청 확인", href: cancelInfo ? "#admin-order-cancel" : "#admin-order-cancel-controls", tone: "urgent" };
  } else if (hasPaymentAmountMismatch || lifecycle?.needsPaymentCheck || (isOrderFulfillmentClosed && showPaymentReview)) {
    generalAction = { title: hasPaymentAmountMismatch ? "결제 금액 확인 필요" : "결제 승인·반영 상태 확인 필요",
      description: "저장된 결제 근거와 주문 금액을 대조해 주세요.",
      label: "결제 정보 확인", href: "#admin-order-payment", tone: "warning" };
  } else if (isOrderFulfillmentClosed) {
    generalAction = { title: "처리 종료", description: "완료된 주문의 처리 기록을 조회할 수 있습니다.",
      label: "처리 이력 보기", href: "#admin-order-history" };
  } else if (isBankConfirmation && !hasPaymentAmountMismatch) {
    generalAction = { title: "입금 확인 필요", description: "실제 입금 내역과 주문 금액을 대조해 주세요.",
      label: "입금 확인", href: "#admin-order-payment", status: "결제완료" };
  } else if (isGeneralPaymentReview) {
    generalAction = { title: adminPaymentState.kind === "pg_pending" ? "결제 승인·반영 상태 확인 필요" : "결제 근거 확인", description: "결제 승인과 주문 반영 근거를 대조해 주세요.",
      label: "결제 정보 확인", href: "#admin-order-payment", tone: "warning" };
  } else if (fulfillmentComplete) {
    generalAction = { title: "구매확정·후속 요청 모니터링", description: "배송 또는 수령이 완료된 주문입니다.",
      label: "처리 이력 보기", href: "#admin-order-history" };
  } else if (!hasShippingInfoRegistered) {
    const registration = isVisitPickup ? "방문 수령 정보 등록"
      : (shippingMethodLabel === "택배 배송" || !shippingMethodValue) && !orderDetail.shippingInfo?.invoice?.trackingNumber?.trim()
        ? "운송장 등록" : "배송 정보 등록";
    generalAction = { title: registration, description: isVisitPickup
      ? "예상 수령일을 등록한 뒤 실제 방문 수령을 확인해 주세요."
      : "택배 주문은 택배사와 운송장 번호를 등록해 주세요.",
      label: registration, href: "#admin-order-shipping", register: true };
  } else if (isVisitPickup) {
    generalAction = { title: "방문 수령 확인", description: "고객에게 상품을 실제로 인도한 뒤 완료를 처리해 주세요.",
      label: "수령 완료 처리", href: "#admin-order-shipping", status: "배송완료" };
  } else if (autoDispatch) {
    generalAction = { title: "실제 발송 여부 확인", description: "배송정보 등록으로 주문 상태가 자동 전환되었습니다. 택배사 인계 여부를 확인해 주세요.",
      label: "운송장·배송 정보 확인", href: "#admin-order-shipping" };
  } else if (shippingStatus) {
    generalAction = { title: "배송 진행 상태 확인", description: "고객에게 배송된 것을 확인한 뒤 완료를 처리해 주세요.",
      label: "배송 완료 처리", href: "#admin-order-shipping", status: "배송완료" };
  } else {
    generalAction = { title: "실제 발송 확인", description: "운송장이 등록되었습니다. 상품을 실제로 발송한 뒤 진행해 주세요.",
      label: "발송 처리", href: "#admin-order-shipping", status: "배송중" };
  }
  const generalReadLabel = generalAction.href === "#admin-order-payment" && generalAction.status
    ? "결제 정보 보기"
    : generalAction.href === "#admin-order-shipping" && (generalAction.status || generalAction.register)
      ? "배송·수령 정보 보기" : generalAction.label;
  const generalActionLink = (
    <Button asChild wrap="normal" className="w-full min-h-11 motion-reduce:transition-none motion-reduce:transform-none">
      <Link href={generalAction.register && !readOnly ? shippingActionHref : generalAction.href} onClick={handleSectionLink}>
        {readOnly || generalAction.status ? generalReadLabel : generalAction.label}
        <ChevronRight aria-hidden="true" />
      </Link>
    </Button>
  );
  const generalStatusBlocked = hasProgressException || hasPaymentAmountMismatch ||
    (isGeneralPaymentReview && !isBankConfirmation);
  const generalStatusProps = {
    orderId, currentStatus: localStatus, paymentStatus: orderDetail.paymentStatus,
    shippingInfo: orderDetail.shippingInfo, readOnly, blocked: generalStatusBlocked, mutationLock: orderStatusMutationLock,
    fulfillmentRevision: orderDetail.fulfillmentRevision,
  };

  const paymentBadge = lifecycle
    ? <PaymentLifecycleBadge view={lifecycle} />
    : <Badge variant={getPaymentStatusBadgeSpec(paymentBadgeStatus).variant}>{paymentStatusDisplayLabel}</Badge>;
  const linkedShippingRegistered = stageGuard?.shippingReady ?? hasShippingInfoRegistered;
  const linkedShippingEditable = showLinkedShippingAction && !fulfillmentComplete && !hasProgressException;
  const linkedShippingHref = linkedShippingEditable && linkedStringingAppId
    ? `/admin/applications/stringing/${linkedStringingAppId}/shipping-update` : null;
  const hasLinkedTargetBlock = showLinkedWorkflow && stageBlockedReason && !fulfillmentComplete &&
    !showPaymentReview && nextActionGuide.tone !== "urgent";
  const needsAmountReview = hasPaymentAmountMismatch && nextActionGuide.tone !== "urgent";
  const v3ActionHref = needsAmountReview ? "#admin-order-payment"
    : hasLinkedTargetBlock ? "#admin-order-linked" : nextActionHref;
  const v3ActionTitle = needsAmountReview ? "결제 금액 확인 필요"
    : hasLinkedTargetBlock ? "연결 신청서 확인 필요" : nextActionGuide.title;
  const v3ActionLabel = needsAmountReview ? "결제 정보 확인" : hasLinkedTargetBlock ? "교체 작업 사양 보기"
    : nextActionGuide.actionLabel ?? (fulfillmentComplete ? "처리 이력 보기"
      : needsStringingApplication ? "교체 작업 사양 보기" : "배송·수령 정보 보기");
  const v3ActionPanel = (
    <LinkedOrderWorkflowAction title={v3ActionTitle} recordOnly={v3ActionHref === "#admin-order-history"}
      tone={nextActionGuide.tone === "urgent" ? "urgent"
        : nextActionGuide.tone === "warning" || needsAmountReview || hasLinkedTargetBlock ? "warning" : undefined}
      description={
        <>
          <p>{needsAmountReview ? "저장된 결제 금액과 주문 금액 구성을 대조해 주세요."
            : hasLinkedTargetBlock ? stageBlockedReason
              : nextActionGuide.description}</p>
          {hasNiceUnsettledAmountShortage && (
            <p className={adminTypography.warning}>NICE 미정산금액 부족으로 자동 카드취소가 거절되었습니다.</p>
          )}
        </>
      }>
      <Button asChild wrap="normal" className="duration-200 motion-reduce:transform-none motion-reduce:transition-none">
        <Link href={v3ActionHref} onClick={handleSectionLink}>{v3ActionLabel} <ChevronRight aria-hidden="true" /></Link>
      </Button>
    </LinkedOrderWorkflowAction>
  );
  const paymentRows = [
    ["상품 금액", formatCurrency(productSubtotal)],
    ...((isLinkedStringingOrder && rawServiceFee != null) || serviceFee > 0 ? [["교체서비스", formatCurrency(serviceFee)]] : []),
    ...(rawShippingFee != null ? [["배송비", formatCurrency(shippingFee)]] : []),
    ...(pointsUsed > 0 ? [["포인트 사용", `-${formatCurrency(pointsUsed)}`]] : []),
  ];

  const linkedWork = (
    <Card id="admin-order-linked" className={cn(adminSurface.card, "min-w-0 [overflow-wrap:anywhere]")}>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className={adminTypography.sectionTitle}>교체 작업 사양</CardTitle>
            {latestLinkedApplication && (
              <Button asChild variant="outline" size="sm">
                <Link href={`/admin/applications/stringing/${latestLinkedApplication.id}`}>신청서 보기</Link>
              </Button>
            )}
          </div>
          {!latestLinkedApplication && (
            <CardDescription>{linkedStringingDisplay.description}</CardDescription>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {latestLinkedApplication && (
            <>
              {latestApplicationLines.length > 0 ? (
                <ul className="divide-y divide-border">
                  {latestApplicationLines.map((line, index) => {
                    const storedRacketLabel = line.racketLabel || line.racketType || `${index + 1}번째 라켓`;
                    const storedStringLabel = line.stringName || "스트링 미입력";
                    const hasGenericRacketLabel = /^(?:라켓|라켓명|라켓 종류|라켓 정보)$/u.test(storedRacketLabel.trim());
                    const needsRacketLabelReview = hasGenericRacketLabel ||
                      (Boolean(line.stringName) && storedRacketLabel.trim() === storedStringLabel.trim());
                    return (
                      <li key={line.id ?? index} className="space-y-2 py-4 first:pt-0">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <h3 className="text-lg font-semibold leading-tight tracking-tight sm:text-xl">{needsRacketLabelReview ? "라켓명 확인 필요" : storedRacketLabel}</h3>
                          {typeof line.mountingFee === "number" && (
                            <p className="font-semibold tabular-nums">장착비 {formatCurrency(line.mountingFee)}</p>
                          )}
                        </div>
                        <p className={adminTypography.body}>
                          {storedStringLabel}{line.gauge ? ` · ${formatGaugeLabel(line.gauge)}` : ""}
                          {line.colorLabel || line.color ? ` · ${line.colorLabel || line.color}` : ""}
                        </p>
                        <dl className="grid grid-cols-2 gap-2 py-2 sm:gap-3">
                          {[["메인", line.tensionMain], ["크로스", line.tensionCross]].map(([label, value]) => (
                            <div key={label} className="flex min-w-0 flex-wrap items-baseline justify-between gap-1 rounded-lg bg-muted/60 px-2.5 py-3 sm:px-4">
                              <dt className={adminTypography.caption}>{label}</dt>
                              <dd className={cn("ml-auto font-semibold tabular-nums", value ? "text-2xl leading-none tracking-tight sm:text-3xl" : "text-xs text-muted-foreground")}>{value || "미입력"}</dd>
                            </div>
                          ))}
                        </dl>
                        {line.note && <p className="whitespace-pre-wrap text-sm">라켓 요청사항 · {line.note}</p>}
                        {needsRacketLabelReview && (
                          <p className={adminTypography.warning}>저장된 라켓명이 구체적이지 않거나 스트링명과 동일합니다. 원본 신청서 확인이 필요합니다.</p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className={adminTypography.caption}>
                  {[latestStringSummary, latestLinkedApplication.tensionSummary].filter(Boolean).join(" · ") || "등록된 라켓 작업 사양이 없습니다."}
                </p>
              )}
              {latestRequirements && (
                <div className="rounded-lg bg-primary/5 px-4 py-3">
                  <p className="text-xs font-semibold text-primary">고객 요청사항</p>
                  <p className="whitespace-pre-wrap text-sm">{latestRequirements}</p>
                </div>
              )}
              <dl className="grid gap-x-4 gap-y-2 border-t border-border pt-3 text-sm sm:grid-cols-2">
                {[
                  ["작업 상태", getCommonApplicationStatusLabel(latestLinkedApplication.status) ?? latestLinkedApplication.status],
                  ["접수 방식", latestLinkedApplication.receptionLabel],
                  ["예약", latestLinkedApplication.reservationLabel],
                  ["라켓", latestRacketCount !== null ? `${latestRacketCount}자루` : null],
                  ["교체 비용", rawServiceFee != null ? formatCurrency(serviceFee) : null],
                  ["패키지", latestPackageApplied ? latestPackageTitle || "적용" : null],
                  ["패키지 사용 현황", latestPackageSize !== null && latestPackageUsedCount !== null && latestPackageRemainingCount !== null
                    ? `총 ${latestPackageSize}회 / 사용 ${latestPackageUsedCount}회 / 남은 ${latestPackageRemainingCount}회` : null],
                ].map(([label, value]) => value && (
                  <div key={label}>
                    <dt className={adminTypography.caption}>{label}</dt>
                    <dd className="font-medium">{value}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {linkedDocs.length > 0 && (
            <details className="group border-t border-border pt-2">
              <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                <ChevronDown aria-hidden="true" className="size-4 transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" />
                연결 문서와 전체 ID
              </summary>
              <ul className="mt-2 divide-y divide-border">
                {linkedDocs.map((doc) => (
                  <li key={doc.id} className="flex flex-wrap items-center gap-2 py-2">
                    <div className="min-w-0 flex-1 basis-40">
                      <p className="font-mono text-sm">{doc.id}</p>
                      {doc.subtitle && <p className={adminTypography.caption}>{doc.subtitle}</p>}
                    </div>
                    <Button type="button" variant="ghost" size="sm" onClick={() => {
                      void navigator.clipboard.writeText(doc.id)
                        .then(() => showSuccessToast("ID가 복사되었습니다."))
                        .catch(() => showErrorToast("ID를 복사하지 못했습니다."));
                    }}>복사</Button>
                    {doc.id !== latestLinkedApplication?.id && (
                      <Button asChild variant="outline" size="sm"><Link href={doc.href}>이력 보기</Link></Button>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </CardContent>
      </Card>
  );

  const orderItems = (
    <Card
      id="admin-order-items"
      className={adminSurface.card}
    >
      <CardHeader className="bg-muted/20 border-b border-border/60 pb-3">
        <CardTitle className="flex items-center">
          <ShoppingCart className="mr-2 h-5 w-5 text-foreground" />
          주문 상품
        </CardTitle>
      </CardHeader>
      <CardContent className="p-5">
        <div className="space-y-4">
          {orderDetail.items.map((item, idx) => (
            <div
              key={idx}
              className="flex flex-wrap items-start justify-between gap-3 border-b border-border py-3 last:border-b-0"
            >
              <div className="flex min-w-0 flex-1 basis-52 gap-3 [overflow-wrap:anywhere]">
                <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-border/60 bg-background">
                  {item.imageUrl ? (
                    <Image
                      src={item.imageUrl}
                      alt={item.name}
                      fill
                      sizes="64px"
                      className="object-cover"
                    />
                  ) : (
                    <div
                      className="flex h-full w-full items-center justify-center text-muted-foreground"
                      aria-label="상품 이미지 없음"
                    >
                      <Package className="h-6 w-6" aria-hidden="true" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h4 className="break-keep font-semibold text-foreground [overflow-wrap:anywhere]">
                    {item.name}
                  </h4>
                  <p className="text-ui-body-sm text-foreground/80">수량: {item.quantity}개</p>
                  {item.selectedStringName && (
                    <p className="text-ui-label text-foreground/70">
                      선택 스트링: {item.selectedStringName}
                    </p>
                  )}
                  {item.selectedGauge && (
                    <p className="text-ui-label text-foreground/70">
                      게이지(굵기): {formatGaugeLabel(item.selectedGauge)}
                    </p>
                  )}
                  {(item.selectedColorLabel || item.selectedColor) && (
                    <p className="flex items-center gap-2 text-ui-label text-foreground/70">
                      <span>색상:</span>
                      {item.selectedColorHex && (
                        <span
                          className="h-3 w-3 rounded-full border border-border"
                          style={{
                            backgroundColor: item.selectedColorHex,
                          }}
                          aria-hidden="true"
                        />
                      )}
                      <span>{item.selectedColorLabel || item.selectedColor}</span>
                    </p>
                  )}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <p className="font-semibold tabular-nums text-foreground">
                  단가: {formatCurrency(item.price)}
                </p>
                {typeof item.stringPrice === "number" && item.stringPrice > 0 && (
                  <p className="text-ui-body-sm tabular-nums text-foreground/80">
                    스트링 가격: {formatCurrency(item.stringPrice)}
                  </p>
                )}
                {typeof item.mountingFee === "number" && item.mountingFee > 0 && (
                  <p className="text-ui-body-sm tabular-nums text-foreground/80">
                    장착비: {formatCurrency(item.mountingFee)}
                  </p>
                )}
                <p className="text-ui-body-sm tabular-nums text-foreground/80">
                  상품 소계: {formatCurrency(item.price * item.quantity)}
                </p>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );

  const stockRecords = (
    <>
      {isVariantStockMode && isCanceledState && !orderDetail.stockRestore?.variantStockRestoredAt && (
          <p role="status" className={cn(adminTypography.warning, "rounded-lg border border-warning/30 bg-warning/5 px-4 py-3")}>
            취소 처리 데이터에서 조합 재고 복구 시각이 확인되지 않았습니다.
          </p>
        )}
        <details className={cn(adminSurface.card, "p-4")}>
          <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">재고 차감·복구 정보</summary>
        <div className={adminSurface.fieldPanel}>
          <div className="space-y-1.5 text-ui-label leading-relaxed text-muted-foreground">
            <p>
              <span className="font-medium text-foreground">재고 차감 방식:</span>{" "}
              {isVariantStockMode ? "색상×게이지(굵기) 조합 재고" : "기존 재고 방식"}
            </p>
            <p>
              {isVariantStockMode
                ? "선택한 색상과 게이지(굵기) 조합 기준으로 재고가 차감되었습니다."
                : "기존 색상/게이지(굵기) 재고 기준으로 처리된 주문입니다."}
            </p>
            {isVariantStockMode ? (
              <div className="space-y-1">
                {variantStockDeductionItems.map((item, index) => (
                  <p key={`${item.name}-${index}`}>
                    {item.name}: 색상 {stringColorLabel(item.stockDeduction?.colorValue) || "-"}{" "}
                    / 게이지(굵기) {formatGaugeLabel(item.stockDeduction?.gaugeValue) || "-"}
                  </p>
                ))}
              </div>
            ) : null}
            <p>
              <span className="font-medium text-foreground">조합 재고 복구:</span>{" "}
              {orderDetail.stockRestore?.variantStockRestoredAt
                ? "복구 완료"
                : "복구 정보 없음"}
            </p>
            {orderDetail.stockRestore?.variantStockRestoredAt ? (
              <p>
                {formatDateTime(orderDetail.stockRestore.variantStockRestoredAt)}
                {orderDetail.stockRestore.variantStockRestoreReason
                  ? ` · ${orderDetail.stockRestore.variantStockRestoreReason}`
                  : ""}
              </p>
            ) : null}
          </div>
        </div>
        </details>
    </>
  );

  const shippingSection = (
      <Card
        id="admin-order-shipping"
        className={cn("min-w-0 [overflow-wrap:anywhere]", adminSurface.card)}
      >
        <CardHeader className="bg-muted/20 border-b border-border/60 pb-3">
          <CardTitle className="flex items-center">
            <Truck className="mr-2 h-5 w-5 text-primary" />
            {isShippingManagedByApplication
              ? "고객 발송·반송 정보"
              : getOrderDeliveryInfoTitle(orderDetail.shippingInfo)}
          </CardTitle>
          {!readOnly && !isOrderFulfillmentClosed && !isShippingManagedByApplication &&
            (isLinkedStringingOrder || (!generalStatusBlocked && !generalAction.register)) && (
            <div className="flex justify-end">
              <Button
                type="button"
                onClick={handleShippingUpdate}
                className="w-auto max-w-full whitespace-normal bg-primary text-primary-foreground hover:bg-primary/90"
              >
                <Truck className="mr-2 h-4 w-4" />
                {isVisitPickup
                  ? isShippingManagedByApplication
                    ? "신청서 수령 정보 확인"
                    : hasShippingInfoRegistered
                      ? "방문 수령 정보 수정하기"
                      : "방문 수령 정보 등록하기"
                  : isShippingManagedByApplication
                    ? "고객 발송 라켓 확인"
                    : hasShippingInfoRegistered
                      ? "배송 정보 수정하기"
                      : "배송 정보 등록하기"}
              </Button>
            </div>
          )}

        </CardHeader>
        <CardContent className="p-5">
          {isShippingManagedByApplication && linkedStringingAppId ? (
            <div className="space-y-4">
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                {shouldShowLinkedSelfShipSummary && (
                  <div className="min-w-0 rounded-lg border border-border p-3">
                    <dt className={adminTypography.caption}>고객 발송 운송장</dt>
                    <dd className="mt-1 font-semibold">{latestLinkedApplication?.shippingInfo?.selfShip?.trackingNo ? "운송장 등록됨" : "미등록"}</dd>
                    {latestLinkedApplication?.shippingInfo?.selfShip?.trackingNo && (
                      <dd className="mt-1 text-muted-foreground">
                        {[latestLinkedApplication.shippingInfo.selfShip.courier,
                          latestLinkedApplication.shippingInfo.selfShip.trackingNo].filter(Boolean).join(" · ")}
                      </dd>
                    )}
                  </div>
                )}
                <div className="min-w-0 rounded-lg border border-border p-3">
                  <dt className={adminTypography.caption}>{isVisitPickup ? "방문 수령" : "매장 반송"}</dt>
                  <dd className="mt-1 font-semibold">{linkedShippingRegistered ? "정보 등록됨" : "미등록"} · {shippingMethodLabel}</dd>
                  {orderDetail.shippingInfo.estimatedDate && <dd className="mt-1 text-muted-foreground">{formatDate(orderDetail.shippingInfo.estimatedDate)}</dd>}
                  {!isVisitPickup && orderDetail.shippingInfo.invoice?.trackingNumber && (
                    <dd className="mt-1 text-muted-foreground">{getCourierDisplayName(orderDetail.shippingInfo.invoice.courier)} · {orderDetail.shippingInfo.invoice.trackingNumber}</dd>
                  )}
                </div>
              </dl>
              {latestLinkedApplication?.shippingInfo?.deliveryRequest &&
                latestLinkedApplication.shippingInfo.deliveryRequest !== orderDetail.shippingInfo.deliveryRequest && (
                <details className="border-t border-border pt-3">
                  <summary className="cursor-pointer text-sm font-medium text-muted-foreground">신청서 배송 요청사항</summary>
                  <p className="mt-2 whitespace-pre-wrap text-sm">{latestLinkedApplication.shippingInfo.deliveryRequest}</p>
                </details>
              )}
          {linkedShippingHref && (
                <div className="flex justify-end">
                  <Button asChild size="sm" variant="outline" wrap="normal">
                <Link href={linkedShippingHref}>
                      {isVisitPickup ? "방문 수령 정보" : "반송 정보"} {linkedShippingRegistered ? "수정" : "등록"}
                    </Link>
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center space-x-3 rounded-lg border border-border/60 bg-background p-3">
                <Truck className="h-4 w-4 text-muted-foreground" />
                <div>
                  <p className="text-ui-body-sm text-foreground/80">
                    {isVisitPickup ? "수령 방법" : "배송 방법"}
                  </p>
                  <p className="font-medium text-foreground">{shippingMethodLabel}</p>
                </div>
              </div>

              <div className="flex items-center space-x-3 rounded-lg border border-border/60 bg-background p-3">
                <Calendar className="h-4 w-4 text-muted-foreground" />
                <div>
                  <p className="text-ui-body-sm text-foreground/80">예상 수령일</p>
                  <p className="font-medium text-foreground">
                    {orderDetail.shippingInfo.estimatedDate
                      ? formatDate(orderDetail.shippingInfo.estimatedDate)
                      : "미등록"}
                  </p>
                </div>
              </div>

              {!showDeliveryOnlyFields && (
                <p className="text-ui-body-sm text-foreground/80">
                  방문 수령 주문은 준비 완료 안내 후 매장에서 수령 처리합니다.
                </p>
              )}

              {showDeliveryOnlyFields && orderDetail.shippingInfo.invoice?.trackingNumber && (
                <>
                  <div className="flex items-center space-x-3 rounded-lg border border-border/60 bg-background p-3">
                    <div>
                      <p className="text-ui-body-sm text-foreground/80">택배사</p>
                      <p className="font-medium text-foreground">
                        {getCourierDisplayName(orderDetail.shippingInfo.invoice.courier)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center space-x-3 rounded-lg border border-border/60 bg-background p-3">
                    <div>
                      <p className="text-ui-body-sm text-foreground/80">운송장 번호</p>
                      <p className="font-medium text-foreground">
                        {orderDetail.shippingInfo.invoice.trackingNumber}
                      </p>
                    </div>
                  </div>
                  {shouldShowTrackingSummarySkeleton && (
                    <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3 text-ui-body-sm dark:bg-card">
                      <Skeleton className="h-4 w-40" />
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-4 w-36" />
                      <Skeleton className="h-8 w-24" />
                    </div>
                  )}
                  {!isTrackingLoading && !trackingError && trackingData && (
                    <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3 text-ui-body-sm dark:bg-card">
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
                            <div className="space-y-0.5 rounded-md bg-background px-2.5 py-1.5 text-ui-label leading-relaxed text-muted-foreground">
                              <p>실시간 배송 상태는 택배사 기준이며,</p>
                              <p>주문 상태와 다를 수 있습니다.</p>
                            </div>
                          )}
                          {trackingData.progresses.length > 0 && (
                            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                              {trackingData.progresses.map((progress, idx) => (
                                <li key={`${progress.time ?? "na"}-${idx}`}>
                                  {(progress.statusText ?? "상태 업데이트") +
                                    (progress.locationName
                                      ? ` · ${progress.locationName}`
                                      : "") +
                                    (progress.time
                                      ? ` · ${formatDateTime(progress.time)}`
                                      : "")}
                                </li>
                              ))}
                            </ul>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              window.open(trackingData.linkUrl, "_blank", "noopener,noreferrer")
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
                    <p className="text-ui-body-sm text-destructive">
                      {getTrackingErrorMessage(trackingData, trackingError)}
                    </p>
                  )}
                </>
              )}
            </div>
          )}
        </CardContent>
        {!isLinkedStringingOrder && (
          <details id="admin-order-status-controls" open={isEditMode || undefined}
            className="border-t border-border px-5 py-3">
            <summary className="cursor-pointer text-sm font-medium text-muted-foreground">주문 진행 상태</summary>
            <div className="mt-3"><OrderStatusSelect {...generalStatusProps} /></div>
          </details>
        )}
    {/* 방문 수령 주문은 배송 요청사항 카드를 숨김 */}
    {showDeliveryOnlyFields && (isEditMode || editingRequest || orderDetail.shippingInfo.deliveryRequest) && (
      <section className="border-t border-border">
        {isLinkedStringingOrder && !isEditMode && !editingRequest ? (
          <details className="px-5 py-3">
            <summary className="cursor-pointer text-sm font-medium text-muted-foreground">배송 요청사항</summary>
            <p className="mt-2 whitespace-pre-wrap text-sm">{orderDetail.shippingInfo.deliveryRequest}</p>
          </details>
        ) : (
          <>
        <CardHeader className="bg-muted/20 border-b border-border/60 pb-3">
          <CardTitle className="flex items-center justify-between">
            <span>배송 요청사항</span>
            {isEditMode && <Edit3 className="h-4 w-4 text-muted-foreground" />}
          </CardTitle>
        </CardHeader>
        {editingRequest ? (
          <CardContent className="p-5">
            <RequestEditForm
              initialData={orderDetail.shippingInfo.deliveryRequest || ""}
              orderId={orderId}
              onSuccess={() => {
                mutateOrder();
                mutateHistory();
                setEditingRequest(false);
              }}
              onCancel={() => setEditingRequest(false)}
            />
          </CardContent>
        ) : (
          <>
            <CardContent className="p-5">
              {orderDetail.shippingInfo.deliveryRequest ? (
                <div className="bg-muted border border-border rounded-lg p-4">
                  <p className="text-foreground whitespace-pre-line [overflow-wrap:anywhere]">
                    {orderDetail.shippingInfo.deliveryRequest}
                  </p>
                </div>
              ) : (
                <AdminInlineEmpty>배송 요청사항 없음</AdminInlineEmpty>
              )}
            </CardContent>
            {isEditMode && (
              <CardFooter className="flex justify-center border-t border-border/60 bg-muted/20 py-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setEditingRequest(true)}
                  className="hover:bg-muted border-border"
                >
                  수정하기
                </Button>
              </CardFooter>
            )}
          </>
        )}
          </>
        )}
      </section>
    )}

      </Card>
  );

  const customerSection = (
    <Card
      id="admin-order-customer"
      className={cn("min-w-0 [overflow-wrap:anywhere]", adminSurface.card)}
    >
      <CardHeader className="bg-muted/20 border-b border-border/60 pb-3">
        <CardTitle className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <User className="h-5 w-5 text-foreground" />
            <span>고객 정보</span>
          </div>
          {isEditMode && <Edit3 className="h-4 w-4 text-muted-foreground" />}
        </CardTitle>
      </CardHeader>

      {editingCustomer ? (
        <CardContent className="p-5">
          <CustomerEditForm
            initialData={{
              name: orderDetail.customer.name,
              email: orderDetail.customer.email,
              phone: orderDetail.customer.phone,
              address: orderDetail.customer.address,
              addressDetail: orderDetail.customer.addressDetail ?? "",
              postalCode: orderDetail.customer.postalCode || "",
            }}
            orderId={orderDetail._id}
            resourcePath="/api/orders"
            onSuccess={(updated: any) => {
              mutateOrder(); // SWR 캐시 갱신
              mutateHistory();
              setEditingCustomer(false);
            }}
            onCancel={() => setEditingCustomer(false)}
          />
        </CardContent>
      ) : (
        <>
          <CardContent className="p-5">
            <div className="grid grid-cols-2 gap-3">
              {isLinkedStringingOrder ? (
                <dl className="col-span-2 divide-y divide-border text-sm">
                  {[
                    ["고객명", orderDetail.customer.name || "미등록"],
                    ["연락처", formatKoreanPhone(orderDetail.customer.phone) || "미등록"],
                    ["이메일", orderDetail.customer.email || "미등록"],
                  ].map(([label, value]) => (
                    <div key={label} className="flex items-baseline justify-between gap-3 py-2 first:pt-0">
                      <dt className="shrink-0 text-muted-foreground">{label}</dt>
                      <dd className="min-w-0 text-right font-medium [overflow-wrap:anywhere]">{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <>
              <AdminCompactField
                label="이름"
                value={orderDetail.customer.name}
                emptyValue="이름 미등록"
              />
              <AdminCompactField
                label="이메일"
                value={orderDetail.customer.email}
                emptyValue="이메일 미등록"
                valueClassName="break-all"
              />
              <AdminCompactField
                label="전화번호"
                value={formatKoreanPhone(orderDetail.customer.phone)}
                emptyValue="전화번호 미등록"
              />
                </>
              )}
              <details className="col-span-2 border-t border-border pt-3">
                <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">상세 주소</summary>
              <AdminCompactField
                label="주소"
                value={
                  orderDetail.customer.address ? (
                    <>
                      <span>{orderDetail.customer.address}</span>
                      {orderDetail.customer.addressDetail ? (
                        <span className="mt-1 block text-foreground/80">
                          {orderDetail.customer.addressDetail}
                        </span>
                      ) : null}
                      {orderDetail.customer.postalCode ? (
                        <span className="mt-1 block text-foreground/70">
                          우편번호: {orderDetail.customer.postalCode}
                        </span>
                      ) : null}
                      {isVisitPickup ? (
                        <span className="mt-2 block text-ui-label text-muted-foreground">
                          고객이 입력한 주소이며 방문 수령 배송지로 사용되지 않습니다.
                        </span>
                      ) : null}
                    </>
                  ) : null
                }
                emptyValue="주소 미등록"
                className="col-span-2"
              />
              </details>
            </div>
          </CardContent>

          {isEditMode && (
            <CardFooter className="flex justify-center border-t border-border/60 bg-muted/20 py-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEditingCustomer(true)}
                className="hover:bg-muted border-border"
              >
                수정하기
              </Button>
            </CardFooter>
          )}
        </>
      )}
    </Card>
  );

  const paymentSection = (
    <Card
      id="admin-order-payment"
      className={cn("min-w-0 [overflow-wrap:anywhere]", adminSurface.card)}
    >
      <CardHeader className="bg-muted/20 border-b border-border/60 pb-3">
        <CardTitle className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <CreditCard className="h-5 w-5 text-primary" />
            <span>결제 정보</span>
          </div>
          {isEditMode && <Edit3 className="h-4 w-4 text-muted-foreground" />}
        </CardTitle>
        {showPaymentSync && (
          <div className="flex justify-end">
            <Button variant="outline" size="sm" onClick={handleNiceSync} disabled={isSyncingNice}>
              {isSyncingNice ? "확인 중..." : "PG 상태 다시 확인"}
            </Button>
          </div>
        )}
      </CardHeader>

      {orderDetail.paymentLifecycle && (
        <details
          open={showPaymentReview || (!isLinkedStringingOrder && (hasPaymentAmountMismatch || hasCancellationReview)) || undefined}
          className="mx-5 mt-3 rounded-md border border-border"
        >
          <summary className="cursor-pointer rounded-md px-3 py-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
            결제 승인·업무 반영 근거
          </summary>
          <PaymentLifecycleSummary view={orderDetail.paymentLifecycle} admin />
        </details>
      )}
      {showPaymentReview && !orderDetail.paymentLifecycle?.needsPaymentCheck && (
        <p className={cn(adminTypography.body, "mx-5 mt-3")}>
          <Link href="/admin/payments/reconciliation" className="font-medium underline underline-offset-4">
            결제 대사 열기
          </Link>
        </p>
      )}

      {editingPayment ? (
        <CardContent className="p-5">
          <PaymentEditForm
            initialData={{ total: orderDetail.total }}
            orderId={orderId}
            onSuccess={() => {
              mutateOrder();
              mutateHistory();
              setEditingPayment(false);
            }}
            onCancel={() => setEditingPayment(false)}
          />
        </CardContent>
      ) : (
        <>
          <CardContent className="p-5">
            <div className="space-y-3">
              <AdminCompactField label="결제 방식" value={paymentMethodDisplayLabel} />

              <dl className="divide-y divide-border text-sm">
                {[
                  ...paymentRows,
                  [paymentConfirmed && !hasProgressException ? "최종 결제" : "주문 총액", formatCurrency(orderDetail.total)],
                  ...(isPgCancelCompleted && typeof paymentNiceSync?.cancelAmount === "number"
                    ? [["PG 취소 금액", formatCurrency(paymentNiceSync.cancelAmount)]]
                    : []),
                ].map(([label, value]) => (
                  <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className={cn(adminTypography.money, "ml-auto text-right")}>{value}</dd>
                  </div>
                ))}
              </dl>
              {hasPaymentAmountMismatch && (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-ui-label text-destructive">
                  금액 구성 합계 {formatCurrency(calculatedPaymentTotal)}와 저장된 최종 결제금액{" "}
                  {formatCurrency(orderDetail.total)}이 일치하지 않습니다.
                </div>
              )}

              <details open={showPaymentReview || (!isLinkedStringingOrder && (hasPaymentAmountMismatch || hasCancellationReview)) || undefined} className="group rounded-lg border border-border/60 bg-background/70 p-1">
                <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 rounded-md px-3 py-2 text-ui-body-sm font-medium text-foreground transition-colors hover:bg-muted/30 [&::-webkit-details-marker]:hidden">
                  입금/PG 상세 정보
                  <span className="text-ui-label font-medium text-muted-foreground group-open:hidden">
                    펼치기
                  </span>
                  <span className="hidden text-ui-label font-medium text-muted-foreground group-open:inline">
                    접기
                  </span>
                </summary>
                <div className="mt-1 border-t border-border/60 p-3 text-ui-body-sm">
                  <PaymentMethodDetail
                    method={orderDetail.paymentMethod || "결제 정보 확인 필요"}
                    paymentStatusLabel={paymentStatusDisplayLabel}
                    bankKey={orderDetail.paymentBank}
                    depositor={orderDetail.shippingInfo?.depositor}
                    paymentProvider={orderDetail.paymentProvider}
                    easyPayProvider={orderDetail.paymentEasyPayProvider}
                    paymentStatus={orderDetail.paymentStatus}
                    paymentTid={orderDetail.paymentTid}
                    paymentCardDisplayName={orderDetail.paymentCardDisplayName}
                    paymentCardCompany={orderDetail.paymentCardCompany}
                    paymentCardLabel={orderDetail.paymentCardLabel}
                    paymentNiceSync={orderDetail.paymentNiceSync}
                  />

                </div>
              </details>
            </div>
          </CardContent>
          {hasNiceUnsettledAmountShortage && (
            <Card className="border-warning/40 bg-warning/10">
              <CardHeader className="pb-3">
                <CardTitle className="text-base text-warning">
                  NICE 자동 카드취소 불가
                </CardTitle>
                <CardDescription className="text-muted-foreground">
                  가맹점 미정산금액이 취소금액보다 부족해 NICE 자동취소가 거절되었습니다. NICE
                  입금 후 취소 절차를 진행한 뒤, 강제취소 완료 후 이 화면에서 PG 상태를 다시
                  확인하세요.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 pt-0">
                <div className="grid grid-cols-2 gap-3">
                  <AdminCompactField label="TID" value={niceBlockedTid || "-"} />
                  <AdminCompactField
                    label="거래금액"
                    value={formatCurrency(niceBlockedTotalAmount)}
                  />
                  <AdminCompactField
                    label="취소요청금액"
                    value={formatCurrency(niceBlockedCancelAmount)}
                  />
                  <AdminCompactField
                    label="NICE 결과"
                    value={
                      niceBlockedResultCode || niceBlockedResultMsg
                        ? `${niceBlockedResultCode || "-"}${niceBlockedResultMsg ? ` / ${niceBlockedResultMsg}` : ""}`
                        : "-"
                    }
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={handleCopyNiceInquiryTemplate}>
                    <Copy className="mr-2 h-4 w-4" />
                    NICE 문의 양식 복사
                  </Button>
                  {!readOnly && !showPaymentSync && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleNiceSync}
                      disabled={isSyncingNice}
                    >
                      {isSyncingNice ? "확인 중..." : "PG 상태 다시 확인"}
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          )}
          {isEditMode && canEditPaymentTotal && (
            <CardFooter className="flex justify-center border-t border-border/60 bg-muted/20 py-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEditingPayment(true)}
                className="hover:bg-muted border-border"
              >
                수정하기
              </Button>
            </CardFooter>
          )}
        </>
      )}
    </Card>
  );

  const cancelSection = (
      <section className={adminSurface.card} aria-labelledby="admin-order-cancel-title">
        <h2 id="admin-order-cancel-title" className={cn(adminSurface.detailHeader, adminTypography.sectionTitle)}>취소·환불 관리</h2>
        <div className={adminSurface.detailContent}>
    {/* 취소 요청 상태 안내 (관리자용) */}
    {cancelInfo && (
      <div id="admin-order-cancel" className="min-w-0">
        <AdminCancelRequestCard
          className={cn(
            "border-solid",
            showCancelProgress
              ? "border-warning/30 bg-warning/5"
              : "border-border bg-card",
            !showCancelProgress && cancelInfo.status === "rejected" &&
              "[&>div>div:first-child>p:not(:first-child)]:text-muted-foreground [&>div>div:first-child>p>span]:border-border [&>div>div:first-child>p>span]:bg-muted [&>div>div:first-child>p>span]:text-foreground",
          )}
          badgeLabel={isCancelProcessing ? "취소 처리 중" : cancelInfo.badgeLabel}
          description={isCancelProcessing ? "결제 정보에서 PG 취소 진행 상태를 확인하세요." : cancelInfo.description}
          reasonSummary={cancelInfo.reasonSummary}
          tone={showCancelProgress ? "warning" : cancelInfo.tone}
          rightSlot={hasConfirmedNiceCancellation && !cancelInfo.refundAccount ? null : (
            <div className="rounded-md border border-border/60 bg-background px-3 py-2">
              <p className="text-ui-label font-medium text-muted-foreground">환불 계좌 정보</p>
              <dl className="mt-2 space-y-1 text-ui-label text-foreground/90">
                <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
                  <dt className="text-muted-foreground">환불 은행</dt>
                  <dd>{cancelInfo.refundAccount?.bankLabel || "미입력"}</dd>
                </div>
                <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
                  <dt className="text-muted-foreground">계좌번호</dt>
                  <dd className="font-mono">{cancelInfo.refundAccount?.account || "미입력"}</dd>
                </div>
                <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
                  <dt className="text-muted-foreground">예금주</dt>
                  <dd>{cancelInfo.refundAccount?.holder || "미입력"}</dd>
                </div>
              </dl>
            </div>
          )}
        />
        {!readOnly && isCancelRequested && localStatus !== "취소" && (
          <div className="mt-2 flex justify-end">
            <Button asChild variant="outline" size="sm">
              <Link href="#admin-order-cancel-controls">취소 승인·거절 영역으로 이동</Link>
            </Button>
          </div>
        )}
      </div>
    )}


          <details id="admin-order-cancel-controls"
            open={isCancelRequested || isCancelProcessing || needsCancelFinalization || undefined}>
            <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
              {readOnly ? "취소/환불 정책" : "취소·환불 작업"}
            </summary>
            {!isCanceled && <p className={cn(adminTypography.caption, "mt-2")}>{cancelPolicyMessage}</p>}
              <div
                className="flex min-h-[40px] flex-wrap items-center gap-2"
              >
                {readOnly ? (
                  <div className="rounded-md border border-border bg-muted px-3 py-2 text-ui-body-sm text-foreground/80">
                    현재 주문 상태와 취소 관련 정보를 조회합니다.
                  </div>
                ) : localStatus === "취소" ? (
                  <div className="rounded-md border border-border bg-muted px-3 py-2 text-ui-body-sm text-foreground/80">
                    취소된 주문입니다. 추가 액션이 불가능합니다.
                  </div>
                ) : isCancelRequested ? (
                  <>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => setConfirmAction("approveCancel")}
                      disabled={isProcessingCancelRequest || !isCancelableByPolicy}
                    >
                      취소 승인
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setIsRejectDialogOpen(true)}
                      disabled={isProcessingCancelRequest}
                    >
                      취소 거절
                    </Button>
                  </>
                ) : (
                  <AdminCancelOrderDialog
                    orderId={orderId!}
                    onCancelSuccess={handleCancelSuccess}
                    key={"cancel-" + allHistory.length}
                    disabled={!isCancelableByPolicy}
                    status={localStatus}
                    hasTrackingNumber={adminCancelHasTrackingNumber}
                    needsCancelFinalization={needsCancelFinalization}
                  />
                )}
              </div>

          </details>
          {!readOnly && <AdminConfirmDialog
            open={confirmAction === "approveCancel"}
            title="취소 요청을 승인할까요?"
            description={
              isForceCancelRequired
                ? "이 주문은 일반 사용자 취소가 불가능한 상태입니다. 관리자는 운영상 강제 취소할 수 있지만, 결제취소, 포인트 회수/복구, 재고 복구, 연결된 교체서비스 취소가 함께 처리될 수 있습니다. 실제 상품 회수 여부와 CS 상황을 확인한 뒤 진행하세요."
                : "고객의 주문 취소 요청을 승인합니다.\n결제 수단에 따라 PG 취소 또는 환불 처리가 함께 진행될 수 있습니다.\n처리 후 주문/결제 상태가 변경되므로 환불 계좌와 결제 상태를 먼저 확인해주세요."
            }
            severity="danger"
            confirmText="취소 승인"
            onOpenChange={(open) => {
              if (!open) {
                setConfirmAction(null);
              }
            }}
            onConfirm={handleConfirmCancelRequestAction}
            onCancel={() => setConfirmAction(null)}
            eventKey="admin-order-cancel-approve-confirm"
            eventMeta={{ orderId }}
          />}

          {!readOnly && <AlertDialog
            open={isRejectDialogOpen}
            onOpenChange={(open) => {
              setIsRejectDialogOpen(open);
              if (!open && !isProcessingCancelRequest) {
                setRejectMemo("");
              }
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>취소 요청을 거절할까요?</AlertDialogTitle>
                <AlertDialogDescription className="whitespace-pre-line">
                  고객의 주문 취소 요청을 거절합니다.
                  {"\n"}
                  주문은 기존 처리 흐름을 유지하며, 필요한 경우 거절 사유를 남겨 처리 이력으로
                  관리할 수 있습니다.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <div className="space-y-2">
                <Label htmlFor="cancel-reject-memo">
                  거절 사유 <span className="text-ui-label text-muted-foreground">(선택)</span>
                </Label>
                <Textarea
                  id="cancel-reject-memo"
                  placeholder="예) 이미 배송 준비가 완료되어 취소가 어렵습니다."
                  value={rejectMemo}
                  onChange={(event) => setRejectMemo(event.target.value)}
                  disabled={isProcessingCancelRequest}
                />
              </div>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={isProcessingCancelRequest}>취소</AlertDialogCancel>
                <AlertDialogAction
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  onClick={(event) => {
                    event.preventDefault();
                    if (isProcessingCancelRequest) return;
                    void handleRejectCancelRequest();
                  }}
                  disabled={isProcessingCancelRequest}
                >
                  취소 거절
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>}

        </div>
      </section>
  );

  const headerActions = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <PortfolioDemoDataBadge kind={orderDetail.portfolioDemoDataKind} />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          void navigator.clipboard.writeText(orderDetail._id)
            .then(() => showSuccessToast("주문 ID가 복사되었습니다."))
            .catch(() => showErrorToast("주문 ID를 복사하지 못했습니다."));
        }}
      >
        <Copy aria-hidden="true" /> 전체 ID 복사
      </Button>
      {!readOnly && (
        <Button type="button" variant="outline" size="sm" onClick={() => setIsEditMode(!isEditMode)}>
          <Pencil aria-hidden="true" /> {isEditMode ? "편집 취소" : "편집 모드"}
        </Button>
      )}
    </div>
  );

  return (
    <AdminPageShell variant="wide" className="space-y-4 [&_[id^=admin-order-]]:scroll-mt-24">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href="/admin/orders"><ArrowLeft aria-hidden="true" /> 주문 목록</Link>
      </Button>
      <header className={cn("grid items-start gap-x-3 gap-y-2 pb-2",
        isLinkedStringingOrder ? "grid-cols-[minmax(0,1fr)_minmax(0,auto)] gap-y-1"
          : "sm:grid-cols-[minmax(0,1fr)_minmax(0,auto)]")}>
          <div className="min-w-0">
            <h1 className="break-keep text-[22px] font-semibold leading-tight tracking-tight [overflow-wrap:anywhere] sm:text-3xl">
              주문 #{shortOrderId} · {orderDetail.customer.name || "고객명 미등록"}
            </h1>
            <p className={cn(adminTypography.caption, "mt-2 [overflow-wrap:anywhere]")}>
              {orderTypeLabel} · {shippingMethodLabel} · 주문일시 {formatDateTime(orderDetail.date)}
            </p>
          </div>
          <div className={cn("min-w-0 sm:text-right",
            isLinkedStringingOrder && "max-w-[9rem] text-right sm:max-w-none")}>
            <p className={adminTypography.caption}>{amountLabel}</p>
            <p className="font-semibold leading-tight tracking-tight tabular-nums [overflow-wrap:anywhere] text-xl sm:text-3xl">
              {formatCurrency(orderDetail.total)}
            </p>
          </div>
          <div className={cn("min-w-0 sm:col-span-2", isLinkedStringingOrder && "col-span-2")}>{headerActions}</div>
      </header>

      {showLinkedWorkflow ? (
          <LinkedFlowStageCard
            key={latestLinkedApplication.id}
            orderId={orderId}
            applicationId={latestLinkedApplication.id}
            revision={stageGuard?.revision ?? null}
            orderStatus={localStatus}
            applicationStatus={latestLinkedApplication.status}
            paymentStatus={orderDetail.paymentStatus}
            paymentVerified={stageGuard?.paymentVerified === true && !showPaymentReview && !hasPaymentAmountMismatch}
            canConfirmBankTransfer={stageGuard?.canConfirmBankTransfer === true && !hasPaymentAmountMismatch}
            paymentWaiting={stageGuard?.paymentWaiting === true}
            shippingReady={stageGuard?.shippingReady === true}
            shippingActionHref={linkedShippingHref}
            shippingInfo={orderDetail.shippingInfo}
            isVisitPickup={isVisitPickup}
            readOnly={readOnly}
            blockedReason={linkedWorkPending ? "연결 신청서 확인 필요" : stageBlockedReason}
            paymentBadge={paymentBadge}
            fallbackAction={v3ActionPanel}
            onSectionLink={handleSectionLink}
            onSaved={async (result) => {
              const updated = await mutateOrder();
              await mutateHistory();
              router.refresh();
              if (!updated || (result.order?.nextStatus && updated.status !== result.order.nextStatus) ||
                (result.application?.id && (updated.latestActiveLinkedApplication?.id !== result.application.id ||
                  updated.latestActiveLinkedApplication?.status !== result.application.nextStatus))) {
                throw new Error("저장 결과와 최신 조회 상태가 일치하지 않습니다.");
              }
            }}
          />
      ) : isLinkedStringingOrder ? (
        <div className={linkedOrderWorkflowGrid} aria-label="주문 진행과 다음 업무">
          <section className="min-w-0 space-y-4 p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className={adminTypography.sectionTitle}>주문 진행</h2>
              {paymentBadge}
            </div>
            <p className={cn(adminTypography.caption, "border-t border-border pt-3")}>
              현재 상태 <strong className="ml-1.5 text-sm text-foreground">{displayOrderStatusLabel}</strong>
            </p>
          </section>
          {v3ActionPanel}
        </div>
      ) : (
        <div className={linkedOrderWorkflowGrid} aria-label="주문 진행과 다음 업무">
          <section className="min-w-0 space-y-4 p-4 sm:p-6" aria-labelledby="admin-order-progress-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="admin-order-progress-heading" tabIndex={-1} className={adminTypography.sectionTitle}>주문 진행</h2>
              {paymentBadge}
            </div>
            {!hasProgressException && (
              <ol className={cn("relative isolate grid gap-y-2 pt-1 text-center text-xs",
                isVisitPickup ? "grid-cols-4" : "grid-cols-5")} aria-label="진행 단계">
                <li aria-hidden="true" className="absolute top-5 -z-10 h-0.5 bg-border"
                  style={{ insetInline: `${50 / generalSteps.length}%` }}>
                  <span className="block h-full bg-primary motion-safe:transition-[width] motion-safe:duration-300"
                    style={{ width: `${progressIndex / (generalSteps.length - 1) * 100}%` }} />
                </li>
                {generalSteps.map((label, index) => {
                  const current = index === progressIndex;
                  const done = index < progressIndex || (current && fulfillmentComplete && paymentComplete);
                  return (
                    <li key={label} aria-current={current && !done ? "step" : undefined} className="min-w-0 px-0.5">
                      <span aria-hidden="true" className={cn("mx-auto mb-2 grid size-8 place-items-center rounded-full border-2 bg-card font-semibold motion-safe:transition-colors",
                        done ? "border-primary bg-primary text-primary-foreground"
                          : current ? "border-primary text-primary ring-4 ring-primary/15" : "border-border text-muted-foreground")}>
                        {done ? <Check className="size-4" /> : index + 1}
                      </span>
                      <span className={cn("block break-keep [overflow-wrap:anywhere]", current ? "font-semibold text-primary" : "text-foreground")}>{label}</span>
                      <span className="mt-1 block text-muted-foreground">{done ? "완료" : current ? "현재" : "대기"}</span>
                    </li>
                  );
                })}
              </ol>
            )}
            <p className={cn(adminTypography.caption, "border-t border-border pt-3")} aria-live="polite">
              현재 상태 <strong key={localStatus} className="ml-1.5 text-sm text-foreground motion-safe:animate-in motion-safe:fade-in">
                {autoDispatch ? "운송장 등록 · 실제 발송 확인 필요" : displayOrderStatusLabel}
              </strong>
            </p>
          </section>
          <LinkedOrderWorkflowAction title={generalAction.title} recordOnly={generalAction.href === "#admin-order-history"} tone={generalAction.tone} description={
            <>
              <p>{generalAction.description}</p>
              {hasNiceUnsettledAmountShortage && (
                <p className={adminTypography.warning}>NICE 미정산금액 부족으로 자동 카드취소가 거절되었습니다.</p>
              )}
            </>
          }>
            {!readOnly && generalAction.status ? (
              <OrderStatusSelect {...generalStatusProps}
                primaryAction={{ status: generalAction.status, label: generalAction.label, fallback: generalActionLink }} />
            ) : generalActionLink}
          </LinkedOrderWorkflowAction>
        </div>
      )}

        <Tabs value={detailTab} onValueChange={(value) => setDetailTab(value as OrderDetailTab)} className="min-w-0 pt-1">
          <TabsList aria-label="주문 상세 정보" className="flex h-auto w-full justify-start gap-4 rounded-none border-b border-border bg-transparent p-0 sm:gap-6">
            {(Object.keys(orderTabLabels) as OrderDetailTab[]).map((tab) => (
              <TabsTrigger key={tab} value={tab} className={v3TabTrigger}>{orderTabLabels[tab]}</TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="work" forceMount className={v3TabContent}>
            <div className={v3ContentGrid}>
              <div className="grid min-w-0 gap-4">
                {isLinkedStringingOrder ? <>{linkedWork}{shippingSection}{orderItems}</> : <>{orderItems}{shippingSection}</>}
                {stockRecords}
              </div>
              <div className="grid min-w-0 gap-4">
                {customerSection}
                <Card className={adminSurface.card}>
                  <CardHeader className="pb-2">
                    <CardTitle className={adminTypography.sectionTitle}>결제 요약</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <dl className="divide-y divide-border text-sm">
                      {[["결제 상태", lifecycle ? paymentLifecycleLabel(lifecycle) : paymentStatusDisplayLabel], ["결제 방식", paymentMethodDisplayLabel], ...paymentRows].map(([label, value]) => (
                        <div key={label} className="flex items-baseline justify-between gap-3 py-2 first:pt-0">
                          <dt className="shrink-0 text-muted-foreground">{label}</dt>
                          <dd className="min-w-0 text-right font-medium tabular-nums [overflow-wrap:anywhere]">{value}</dd>
                        </div>
                      ))}
                      <div className="flex flex-wrap items-baseline justify-between gap-2 pt-3">
                        <dt className="text-muted-foreground">{amountLabel}</dt>
                        <dd className="ml-auto text-xl font-semibold tabular-nums">{formatCurrency(orderDetail.total)}</dd>
                      </div>
                    </dl>
                    {(showPaymentReview || hasPaymentAmountMismatch) && (
                      <p className={cn(adminTypography.warning, "rounded-md bg-warning/10 px-3 py-2")}>결제 승인 근거와 금액을 확인해 주세요.</p>
                    )}
                    <Button asChild variant="outline" wrap="normal" className="w-full motion-reduce:transition-none">
                      <Link href="#admin-order-payment" onClick={handleSectionLink}>결제·취소 상세 보기 <ChevronRight aria-hidden="true" /></Link>
                    </Button>
                  </CardContent>
                </Card>
              </div>
            </div>
          </TabsContent>
          <TabsContent value="payment" forceMount className={v3TabContent}>
            <div className={v3ContentGrid}>{paymentSection}{cancelSection}</div>
          </TabsContent>
          <TabsContent value="history" forceMount className={v3TabContent}>
            <div className={v3ContentGrid}>
              <Card id="admin-order-history" className={cn(adminSurface.card, "min-w-0")}>
                <CardHeader className="pb-2"><CardTitle className={adminTypography.sectionTitle}>처리 이력</CardTitle></CardHeader>
                <CardContent><OrderHistory orderId={orderId} shippingMethod={orderDetail.shippingInfo} embedded /></CardContent>
              </Card>
              <div id="admin-order-notes" className="min-w-0 [overflow-wrap:anywhere]">
                <AdminInternalNotesCard targetType="order" targetId={orderDetail._id} readOnly={readOnly} />
              </div>
            </div>
          </TabsContent>
        </Tabs>
    </AdminPageShell>
  );
}
