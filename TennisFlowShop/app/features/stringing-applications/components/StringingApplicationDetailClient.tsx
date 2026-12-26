"use client";

import { paymentLifecycleLabel } from "@/lib/payments/payment-lifecycle-presentation";
import { PaymentLifecycleSummary } from "@/components/payments/PaymentLifecycleSummary";
import type { PaymentLifecycleView } from "@/lib/payments/payment-lifecycle-view";
import { PaymentDeadline } from "@/components/payments/PaymentDeadline";

import ApplicationNiceCheckoutButton from "@/app/services/apply/_components/ApplicationNiceCheckoutButton";
import { stringingCheckoutCheckReason, stringingCheckoutLabel } from "@/app/services/apply/_components/stringing-payment-copy";
import type { StringingNiceCheckoutView } from "@/lib/payments/nice/stringing-checkout-view";

import ApplicationStatusBadge from "@/app/features/stringing-applications/components/ApplicationStatusBadge";
import { ApplicationStatusSelect } from "@/app/features/stringing-applications/components/ApplicationStatusSelect";
import CustomerEditForm from "@/app/features/stringing-applications/components/CustomerEditForm";
import PaymentEditForm from "@/app/features/stringing-applications/components/PaymentEditForm";
import PaymentMethodDetail from "@/app/features/stringing-applications/components/PaymentMethodDetail";
import RequirementsEditForm from "@/app/features/stringing-applications/components/RequirementsEditForm";
import StringInfoEditForm from "@/app/features/stringing-applications/components/StringInfoEditForm";
import StringingApplicationHistory from "@/app/features/stringing-applications/components/StringingApplicationHistory";
import StringingApplicationDetailSkeleton from "@/app/features/stringing-applications/components/StringingApplicationDetailSkeleton";
import { normalizeCollection } from "@/app/features/stringing-applications/lib/collection";
import {
  collectionMethodLabel,
  getStringingAddressReadLabels,
  orderShippingMethodLabel,
} from "@/app/features/stringing-applications/lib/fulfillment-labels";
import { mypageDetailLayout } from "@/app/mypage/_components/mypage-detail-style";
import MypageDetailHero from "@/app/mypage/_components/MypageDetailHero";
import MypageInfoField from "@/app/mypage/_components/MypageInfoField";
import {
  getCustomerApplicationStatusLabel,
  getCustomerOrderStatusLabel,
  getCustomerRentalStatusLabel,
  getCustomerTransactionPaymentStatusLabel,
} from "@/app/mypage/_lib/flow-display";
import { useStringingStore } from "@/app/store/stringingStore";
import { adminSurface, adminTypography } from "@/components/admin/admin-typography";
import AdminCancelRequestCard from "@/components/admin/AdminCancelRequestCard";
import AdminCompactField from "@/components/admin/AdminCompactField";
import AdminConfirmDialog from "@/components/admin/AdminConfirmDialog";
import AdminDetailSectionNav from "@/components/admin/AdminDetailSectionNav";
import AdminInlineEmpty from "@/components/admin/AdminInlineEmpty";
import AdminInternalNotesCard from "@/components/admin/AdminInternalNotesCard";
import AdminNextActionPanel from "@/components/admin/AdminNextActionPanel";
import AdminPageHeader from "@/components/admin/AdminPageHeader";
import { PortfolioDemoDataBadge } from "@/components/admin/PortfolioDemoDataBadge";
import AdminPageShell from "@/components/admin/AdminPageShell";
import LinkedDocsCard, { LinkedDocItem } from "@/components/admin/LinkedDocsCard";
import SiteContainer from "@/components/layout/SiteContainer";
import ServiceReviewCTA from "@/components/reviews/ServiceReviewCTA";
import AsyncState from "@/components/system/AsyncState";
import { SemanticBadge as Badge } from "@/components/badges/SemanticBadge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  badgeBase,
  badgeSizeSm,
  badgeToneClass,
  getApplicationStatusBadgeSpec,
  getPaymentStatusBadgeSpec,
  getShippingMethodBadge,
  getWorkflowMetaBadgeSpec,
} from "@/lib/badge-style";
import {
  buildAdminCancelRequestView,
  normalizeAdminCancelRequestStatus,
} from "@/lib/cancel-request/admin-cancel-request-view";
import { readCancelRequestError } from "@/lib/cancel-request/refund-account-client";
import { bankLabelMap, stringColorLabel } from "@/lib/constants";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import { AdminFetchError, adminMutator } from "@/lib/admin/adminFetcher";
import { formatGaugeLabel } from "@/lib/formatGaugeLabel";
import { normalizeOrderShippingMethod } from "@/lib/order-shipping";
import { adminShippingConflictMessage, getAdminStringingShipping, isAdminStringingShippingClosed } from "@/app/features/stringing-applications/lib/admin-shipping";
import { getStringingPaymentMethodDisplayLabel } from "@/lib/payments/stringing-payment-method-display";
import { getCourierDisplayName } from "@/lib/shipping/courier-map";
import { inferNextActionForOperationItem } from "@/lib/admin/next-action-guidance";
import { isStringingCompletedStatus } from "@/lib/status/flow-status";
import { getCommonApplicationStatusLabel, getCommonOrderStatusLabel, getCommonPaymentStatusLabel } from "@/lib/status-labels/base";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  Calendar,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  CreditCard,
  Edit3,
  ShoppingCart,
  Target,
  Ticket,
  Truck,
  User,
  XCircle,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import useSWR from "swr";

const CancelStringingDialog = dynamic(
  () => import("@/app/mypage/applications/_components/CancelStringingDialog"),
  { loading: () => null },
);

interface Props {
  id: string;
  backUrl?: string /** 뒤로 가기 링크(관리자 기본: '/admin/orders') */;
  isAdmin?: boolean /** 관리자 여부(기본: true) */;
  userEditableStatuses?: string[] /** 일반 사용자가 편집 가능한 상태 */;
  readOnly?: boolean /** Portfolio Demo 관리자 조회 전용 여부 */;
}

function getNiceLookupStatusLabel(status?: string | null): string {
  switch (status) {
    case "ready":
      return "결제대기";
    case "paid":
    case "canceled":
    case "partialcanceled":
    case "failed":
      return getCommonPaymentStatusLabel(status) ?? "확인 필요";
    default:
      return "확인 필요";
  }
}

function getNiceSyncFailure(error: unknown): { title: string; description: string } {
  if (error instanceof AdminFetchError) {
    const payload = error.payload;
    const code = payload && typeof payload === "object" && "code" in payload ? payload.code : undefined;
    switch (code) {
      case "PAYMENT_CHECK_REQUIRED":
        return {
          title: "PG 결제 확인 필요",
          description: "PG 결제 결과를 확인하지 못했습니다. NICEPAY 관리자에서 거래 내역을 확인해 주세요. 결제 확인이 필요한 신청은 승인 여부가 확인되기 전까지 작업을 진행하지 마세요.",
        };
      case "LINKED_APPLICATION_PAYMENT_SYNC_FORBIDDEN":
        return { title: "조회 경로 확인 필요", description: "연결된 주문 또는 대여 상세에서 PG 상태를 확인해 주세요." };
      case "NICE_CONFIG_MISSING":
        return { title: "PG 요청 실패", description: "NICEPAY 연동 설정을 확인해 주세요." };
      case "PORTFOLIO_DEMO_READ_ONLY":
        return { title: "조회 전용 화면", description: "이 화면에서는 PG 상태를 다시 확인할 수 없습니다." };
      case "INVALID_APPLICATION_ID":
      case "APPLICATION_NOT_FOUND":
        return { title: "신청서 확인 필요", description: "신청 목록에서 대상 신청서를 다시 확인해 주세요." };
    }
    if (error.status === 401) {
      return { title: "관리자 로그인 필요", description: "관리자 계정으로 다시 로그인해 주세요." };
    }
    if (code === "FORBIDDEN") {
      return { title: "관리자 권한 확인 필요", description: "현재 계정의 관리자 권한과 로그인 상태를 확인해 주세요." };
    }
    if (error.status === 403) {
      return { title: "요청 권한 또는 보안 검증 오류", description: "관리자 권한을 확인하고 페이지를 새로고침한 뒤 다시 시도해 주세요." };
    }
  }
  if (error instanceof TypeError) {
    return { title: "PG 요청 전송 결과 확인 불가", description: "네트워크 연결을 확인한 뒤 신청서 상태를 다시 확인해 주세요." };
  }
  return { title: "PG 요청 실패", description: "신청서의 최신 상태를 확인한 뒤 다시 시도해 주세요." };
}

function AdminStringingNiceSync({ applicationId, mutate }: { applicationId: string; mutate: () => Promise<unknown> }) {
  const requestRef = useRef<AbortController | null>(null);
  const [isSyncingNice, setIsSyncingNice] = useState(false);
  const [result, setResult] = useState<{ title: string; description: string } | null>(null);

  useEffect(() => () => requestRef.current?.abort(), []);

  const handleNiceSync = async () => {
    if (requestRef.current) return;
    const request = new AbortController();
    requestRef.current = request;
    setIsSyncingNice(true);
    setResult(null);
    try {
      const json = await adminMutator<{ success?: boolean; code?: string; pgStatus?: string | null }>(
        `/api/applications/stringing/${encodeURIComponent(applicationId)}/payment-sync`,
        { method: "POST", signal: request.signal },
      );
      if (request.signal.aborted) return;
      if (!json?.success) throw new AdminFetchError("PG 요청 실패", 200, json);
      if (json.code === "PAYMENT_LOOKUP_ONLY") {
        setResult({
          title: `PG 거래 조회 완료 · ${getNiceLookupStatusLabel(json.pgStatus)}`,
          description: "조회 전용 결과입니다. 신청서 승인 반영과 환불 후처리는 실행하지 않았습니다.",
        });
        return;
      }
      const refreshed = await mutate().then(() => true, () => false);
      if (request.signal.aborted) return;
      setResult({
        title: "결제 상태 동기화 완료",
        description: refreshed
          ? "신청서에 표시된 결제 정보를 확인해 주세요."
          : "신청서 정보 갱신에 실패했습니다. 페이지를 새로고침해 반영된 결제 정보를 확인해 주세요.",
      });
    } catch (error) {
      if (!request.signal.aborted) setResult(getNiceSyncFailure(error));
    } finally {
      requestRef.current = null;
      if (!request.signal.aborted) setIsSyncingNice(false);
    }
  };

  return (
    <div className="mt-3 space-y-2">
      <Button type="button" variant="outline" size="sm" onClick={handleNiceSync} disabled={isSyncingNice}>
        {isSyncingNice ? "PG 상태 확인 중..." : "PG 상태 다시 확인"}
      </Button>
      <div role="status">
        {result && (
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-ui-body-sm">
            <p className="font-medium">{result.title}</p>
            <p className="text-muted-foreground">{result.description}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function StringingDetailShell({ isAdmin, children }: { isAdmin: boolean; children: ReactNode }) {
  if (isAdmin) {
    return (
      <AdminPageShell variant="wide" className="space-y-4">
        {children}
      </AdminPageShell>
    );
  }

  return (
    <div>
      <SiteContainer
        variant="wide"
        className={`${mypageDetailLayout.contentContainer} max-w-none px-0 bp-sm:px-0 bp-md:px-0`}
      >
        {children}
      </SiteContainer>
    </div>
  );
}

interface ApplicationDetail {
  collectionMethod?: string | null;
  portfolioDemoDataKind?: import("@/types/portfolio-demo").PortfolioDemoDataKind | null;
  id: string;
  userConfirmedAt?: string | null;
  orderId?: string;
  rentalId?: string;
  orderCancelStatus?: string;
  orderStatus?: string | null;
  orderPaymentStatus?: string | null;
  customer: {
    name: string;
    email: string;
    phone: string;
    address: string;
    addressDetail: string;
    postalCode: string;
  };
  requestedAt: string;
  submittedAt?: string;
  status: string;
  paymentStatus?: string | null;
  nicePaymentCheckAvailable?: boolean;
  niceCheckout?: StringingNiceCheckoutView | null;
  paymentLifecycle?: PaymentLifecycleView;
  workPaymentCheckRequired?: boolean;
  niceStringingPaymentLabel?: string | null;
  paymentSource?: string | null;
  linkedPayment?: {
    source: "order" | "rental" | "application" | "package" | null;
    status: string | null;
    method: string | null;
    provider?: string | null;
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
  } | null;
  totalPrice: number | null;
  linkedOrderSummary?: {
    id: string;
    source: "order";
    status: string | null;
    paymentStatus: string | null;
    paymentStatusLabel: string;
    paymentMethod: string | null;
    paymentProvider: string | null;
    totalAmount: number | null;
  } | null;
  linkedRentalSummary?: {
    id: string;
    source: "rental";
    status: string | null;
    paymentStatus: string | null;
    paymentStatusLabel: string;
    paymentMethod: string | null;
    paymentProvider: string | null;
    totalAmount: number | null;
  } | null;
  primaryLinkedSource?: "order" | "rental" | null;
  history?: { status: string; date: string; description: string }[];
  cancelRequest?: {
    status: "요청" | "승인" | "거절";
    reasonCode?: string;
    reasonText?: string;
    requestedAt?: string;
    approvedAt?: string;
    rejectedAt?: string;
    rejectedReason?: string;
    refundAccount?: {
      bank: string;
      account: string;
      holder: string;
    };
  } | null;
  updatedAt?: string;
  items: Array<{
    id: string;
    name: string;
    price: number | null;
    priceSnapshotStatus?: "confirmed" | "needs_review";
    quantity: number;
  }>;
  linkedOrderItems?: Array<{
    id: string;
    productName: string;
    quantity: number;
    price?: number | null;
    regularPrice?: number | null;
    salePrice?: number | null;
    discountAmount?: number | null;
    discountRate?: number | null;
    priceSnapshotStatus?: "confirmed" | "needs_review";
    stringPrice?: number | null;
    stringingFee?: number | null;
    selectedGauge?: string | null;
    selectedColor?: string | null;
    selectedColorLabel?: string | null;
    stringName?: string | null;
    racketName?: string | null;
  }>;
  stringDetails: {
    preferredDate: string;
    preferredTime: string;
    stringTypes: string[];
    customStringName?: string;
    racketType: string;
    requirements?: string;
  };
  visitSlotCount?: number | null;
  visitDurationMinutes?: number | null;
  lines?: Array<{
    id?: string;
    racketType?: string;
    racketLabel?: string;
    stringName?: string;
    tensionMain?: string;
    tensionCross?: string;
    mountingFee?: number;
    note?: string;
  }>;
  shippingInfo?: {
    name: string;
    phone: string;
    email?: string;
    address: string;
    addressDetail?: string;
    postalCode: string;
    depositor?: string;
    bank?: string;
    deliveryRequest?: string;
    shippingMethod?: string;
    deliveryMethod?: string;
    collectionMethod?: string;
    estimatedDate?: string;
    invoice?: {
      courier: string;
      trackingNumber: string;
      shippedAt?: string;
    };
    selfShip?: {
      courier?: string;
      trackingNo?: string;
      shippedAt?: string;
      note?: string;
    };
  } | null;
  purchasedStrings: {
    id: string;
    name: string;
    mountingFee: number;
  }[];
  orderStrings: {
    id: string;
    name: string;
    mountingFee: number;
  }[];
  meta?: {
    selectedGauge?: string | null;
    selectedColor?: string | null;
    selectedColorLabel?: string | null;
    selectedColorHex?: string | null;
    selectedColorImage?: string | null;
  };
  stockDeduction?: {
    mode?: string;
    colorValue?: string | null;
    gaugeValue?: string | null;
  } | null;
  stockRestore?: {
    variantStockRestoredAt?: string | null;
    variantStockRestoreReason?: string | null;
  } | null;

  packageInfo?: {
    applied: boolean;
    useCount: number;
    passId?: string | null;
    passTitle?: string | null;
    packageSize?: number | null;
    usedCount?: number | null;
    remainingCount?: number | null;
    redeemedAt?: string | null;
    expiresAt?: string | null;
  };
  // service_pass_consumptions 기반 패키지 차감 이력
  packageConsumptions?: Array<{
    id: string;
    passId: string;
    usedAt: string;
    count: number;
    reverted?: boolean;
  }>;

  // 고객 발송 라켓/운송장 필요 여부 (서버에서 내려줌)
  inboundRequired?: boolean;
  needsInboundTracking?: boolean;
  orderHasRacket?: boolean;
}
type AdminNextActionTone = "urgent" | "warning" | "info" | "success";
type AdminNextActionGuide = {
  tone: AdminNextActionTone;
  title: string;
  description: string;
  actionLabel?: string;
  actionHref?: string;
};

// 스트링 교체 서비스용 운송장 조회 URL 헬퍼
// 코드 + 운송장번호 → 조회 URL
// 코드/라벨 모두 대응하는 운송장 조회 URL 헬퍼
const buildTrackingUrl = (courier?: string | null, trackingNumber?: string | null) => {
  if (!trackingNumber) return null;
  const no = trackingNumber.trim();
  if (!no) return null;

  const c = (courier ?? "").toLowerCase();

  // CJ 대한통운 (코드: cj / 라벨: CJ대한통운)
  if (c.includes("cj") || c.includes("cj대한통운")) {
    return `https://trace.cjlogistics.com/web/detail.jsp?slipno=${encodeURIComponent(no)}`;
  }

  // 우체국택배 (코드: post)
  if (c.includes("우체국") || c === "post") {
    return `https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1=${encodeURIComponent(no)}`;
  }

  // 한진택배 (코드: hanjin)
  if (c.includes("한진") || c === "hanjin") {
    return `https://www.hanjin.co.kr/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&wblnum=${encodeURIComponent(no)}`;
  }

  // 로젠택배 (코드: logen)
  if (c.includes("로젠") || c === "logen") {
    return `https://www.ilogen.com/web/personal/trace/${encodeURIComponent(no)}`;
  }

  // 그 외(롯데/경동/기타)는 일단 기본값: CJ 페이지로 통일
  return `https://trace.cjlogistics.com/web/detail.jsp?slipno=${encodeURIComponent(no)}`;
};

// 코드 → 한글 라벨
const getCourierLabel = (courier?: string | null) => {
  const normalized = courier?.trim();
  return normalized ? getCourierDisplayName(normalized) : "택배사 미입력";
};

// 시간(시/분)을 2자리 문자열로 포맷
const pad2 = (n: number) => String(n).padStart(2, "0");

const toShortApplicationId = (value?: string | null) => {
  const normalized = String(value ?? "").trim();
  if (!normalized) return "-";
  return normalized.slice(-6).toUpperCase();
};

/**
 * 방문 예약 일시를 "YYYY-MM-DD HH:mm ~ HH:mm (n슬롯 / 총 m분)" 형태로 포맷.
 *
 * - preferredDate / preferredTime 이 비어 있으면 간단한 문구만 반환
 * - durationMinutes 가 없으면 "YYYY-MM-DD HH:mm"까지만,
 * - slotCount 가 있으면 "(n슬롯 / 총 m분)" 꼬리를 붙여줌.
 */
const formatVisitTimeRange = (
  preferredDate?: string,
  preferredTime?: string,
  durationMinutes?: number | null,
  slotCount?: number | null,
): string => {
  if (!preferredDate || !preferredTime) {
    return "예약 일시 미입력";
  }

  // HH:mm 파싱
  const [hh, mm] = preferredTime.split(":");
  const h = Number(hh);
  const m = Number(mm);

  // 시간이 이상하거나 duration이 없으면 그냥 "날짜 + 시작시간"만
  if (!Number.isFinite(h) || !Number.isFinite(m) || !durationMinutes || durationMinutes <= 0) {
    return `${preferredDate} ${preferredTime}`;
  }

  const startTotal = h * 60 + m;
  const endTotal = startTotal + durationMinutes;

  // 단순하게 24시간 기준으로 mod 처리 (자정 넘는 극단 케이스도 안전하게 표시)
  const endH = Math.floor(endTotal / 60) % 24;
  const endM = endTotal % 60;
  const endTimeStr = `${pad2(endH)}:${pad2(endM)}`;

  const baseRange = `${preferredDate} ${preferredTime} ~ ${endTimeStr}`;

  if (slotCount && slotCount > 0) {
    return `${baseRange} (${slotCount}슬롯 / 총 ${durationMinutes}분)`;
  }
  return `${baseRange} (총 ${durationMinutes}분)`;
};

export default function StringingApplicationDetailClient({
  id,
  backUrl = "/admin/orders",
  isAdmin = true,
  userEditableStatuses = ["검토 중", "접수완료"],
  readOnly = false,
}: Props) {
  const router = useRouter();

  const historyMutateRef = useRef<(() => Promise<any>) | undefined>(undefined);
  // 전역 편집 모드 토글
  const [isEditMode, setIsEditMode] = useState(false);
  // 고객 정보 카드 편집 토글
  const [editingCustomer, setEditingCustomer] = useState(false);
  // 결제정보 편집 토글
  const [editingPayment, setEditingPayment] = useState(false);
  // 신청 스트링 정보 모달 상태
  const [isStringModalOpen, setIsStringModalOpen] = useState(false);
  // 요청사항 편집 모드
  const [editingRequirements, setEditingRequirements] = useState(false);

  const [isPending, startTransition] = useTransition();

  // 취소 요청 모달 상태
  const [isCancelDialogOpen, setIsCancelDialogOpen] = useState(false);

  // 관리자: 취소 요청 거절 모달 상태
  const [isApproveCancelDialogOpen, setIsApproveCancelDialogOpen] = useState(false);
  const [isRejectDialogOpen, setIsRejectDialogOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [isRejectSubmitting, setIsRejectSubmitting] = useState(false);
  const [isAdminCancelDialogOpen, setIsAdminCancelDialogOpen] = useState(false);
  const [adminCancelReason, setAdminCancelReason] = useState("");
  const [isAdminCancelSubmitting, setIsAdminCancelSubmitting] = useState(false);

  // 취소 요청 철회 로딩 상태
  const [isWithdrawingCancel, setIsWithdrawingCancel] = useState(false);

  // 교체 확정 전용 로딩 상태
  const [isConfirmSubmitting, setIsConfirmSubmitting] = useState(false);
  const [isLineDetailsExpanded, setIsLineDetailsExpanded] = useState(isAdmin);

  // 1) 버튼에서 모달 여는 함수
  const handleOpenCancelDialog = () => {
    if (isCancelled || isCancelRequested) return;
    setIsCancelDialogOpen(true);
  };

  // 2) 모달에서 "취소 요청하기" 눌렀을 때 실제 요청
  const handleConfirmCancelRequest = (params: {
    reasonCode: string;
    reasonText?: string;
    refundAccount?: {
      bank: string;
      account: string;
      holder: string;
    };
  }) => {
    const { reasonCode, reasonText, refundAccount } = params;

    startTransition(async () => {
      try {
        const res = await fetch(`/api/applications/stringing/${applicationId}/cancel-request`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reasonCode,
            reasonText,
            ...(refundAccount ? { refundAccount } : {}),
          }),
          credentials: "include",
        });

        if (!res.ok) {
          const parsed = await readCancelRequestError(res, "취소 요청 실패");
          console.error("cancel-request failed", res.status, parsed);
          throw new Error(parsed.message || "취소 요청 실패");
        }

        showSuccessToast("취소 요청을 접수했습니다.");
        await mutate();
        if (historyMutateRef.current) {
          await historyMutateRef.current();
        }
        setIsCancelDialogOpen(false);
      } catch (err) {
        console.error(err);
        showErrorToast(
          err instanceof Error ? err.message : "취소 요청 처리 중 오류가 발생했습니다.",
        );
      }
    });
  };

  // 사용자: 이미 넣어둔 취소 요청을 철회
  const handleWithdrawCancelRequest = async () => {
    if (!data?.id) return;

    if (!window.confirm("이미 제출한 취소 요청을 철회하시겠습니까?")) {
      return;
    }

    try {
      setIsWithdrawingCancel(true);

      const res = await fetch(`/api/applications/${data.id}/cancel-request-withdraw`, {
        method: "POST",
        credentials: "include",
      });

      if (!res.ok) {
        const msg = await res.text().catch(() => "");
        console.error("cancel-request-withdraw failed", res.status, msg);
        throw new Error("취소 요청 철회 실패");
      }

      showSuccessToast("취소 요청을 철회했습니다.");

      // 상세 + 이력 모두 갱신
      await mutate();
      if (historyMutateRef.current) {
        await historyMutateRef.current();
      }
    } catch (err) {
      console.error(err);
      showErrorToast("취소 요청 처리 중 오류가 발생했습니다.");
    } finally {
      setIsWithdrawingCancel(false);
    }
  };

  // 관리자: 취소 요청 승인
  const handleAdminApproveCancel = () => {
    startTransition(async () => {
      try {
        const res = await fetch(`/api/applications/stringing/${applicationId}/cancel-approve`, {
          method: "POST",
          credentials: "include",
        });

        if (!res.ok) {
          const parsed = await res.json().catch(() => null);
          const message =
            parsed && typeof parsed.message === "string"
              ? parsed.message
              : parsed && typeof parsed.error === "string"
                ? parsed.error
                : "취소 승인에 실패했습니다.";

          console.error("cancel-approve failed", res.status, parsed);
          throw new Error(message);
        }

        showSuccessToast("취소 요청을 승인했습니다.");
        await mutate();
        if (historyMutateRef.current) {
          await historyMutateRef.current();
        }
      } catch (err) {
        console.error(err);
        showErrorToast(err instanceof Error ? err.message : "취소 승인 중 오류가 발생했습니다.");
      }
    });
  };

  // 관리자: 취소 요청 거절 버튼 클릭
  const handleAdminRejectCancel = () => {
    if (!isCancelRequested || isCancelled) return;

    // 이전에 입력한 내용 초기화
    setRejectReason("");
    setIsRejectDialogOpen(true);
  };

  // 모달 안에서 "거절 확정" 버튼 클릭 시 실제 API 호출
  const handleConfirmRejectCancel = () => {
    const reason = rejectReason.trim();

    startTransition(async () => {
      try {
        setIsRejectSubmitting(true);

        const res = await fetch(`/api/applications/stringing/${applicationId}/cancel-reject`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason }),
          credentials: "include",
        });

        if (!res.ok) {
          const msg = await res.text().catch(() => "");
          console.error("cancel-reject failed", res.status, msg);
          throw new Error("취소 거절 실패");
        }

        showSuccessToast("취소 요청을 거절했습니다.");
        await mutate();
        if (historyMutateRef.current) {
          await historyMutateRef.current();
        }

        // 모달 닫기 + 입력값 초기화
        setIsRejectDialogOpen(false);
        setRejectReason("");
      } catch (err) {
        console.error(err);
        showErrorToast("취소 거절 중 오류가 발생했습니다.");
      } finally {
        setIsRejectSubmitting(false);
      }
    });
  };

  const handleConfirmAdminCancel = () => {
    const reason = adminCancelReason.trim();
    if (!reason) {
      showErrorToast("관리자 취소 사유를 입력해주세요.");
      return;
    }

    startTransition(async () => {
      try {
        setIsAdminCancelSubmitting(true);

        const res = await fetch(`/api/applications/stringing/${applicationId}/admin-cancel`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason }),
          credentials: "include",
        });

        if (!res.ok) {
          const parsed = await res.json().catch(() => null);
          const message =
            parsed && typeof parsed.message === "string"
              ? parsed.message
              : parsed && typeof parsed.error === "string"
                ? parsed.error
                : "신청 직접 취소에 실패했습니다.";
          console.error("admin-cancel failed", res.status, parsed);
          throw new Error(message);
        }

        showSuccessToast("신청을 직접 취소했습니다.");
        await mutate();
        if (historyMutateRef.current) {
          await historyMutateRef.current();
        }
        router.refresh();
        setIsAdminCancelDialogOpen(false);
        setAdminCancelReason("");
      } catch (err) {
        console.error(err);
        showErrorToast(
          err instanceof Error ? err.message : "신청 직접 취소 중 오류가 발생했습니다.",
        );
      } finally {
        setIsAdminCancelSubmitting(false);
      }
    });
  };

  const handleConfirmExchange = async () => {
    if (!canConfirmExchange || isConfirmSubmitting) return;

    if (!window.confirm("교체 작업을 확정하시겠습니까?\n확정 후에는 되돌릴 수 없습니다.")) return;

    try {
      setIsConfirmSubmitting(true);

      const res = await fetch(`/api/applications/stringing/${applicationId}/confirm`, {
        method: "POST",
        credentials: "include",
      });

      if (!res.ok) {
        const msg = await res.text().catch(() => "");
        console.error("confirm failed", res.status, msg);
        throw new Error("confirm failed");
      }

      showSuccessToast("교체 확정이 완료되었습니다.");
      await mutate();
      await historyMutateRef.current?.();
    } catch (e) {
      console.error(e);
      showErrorToast("교체 확정 중 오류가 발생했습니다.");
    } finally {
      setIsConfirmSubmitting(false);
    }
  };

  // // 기존 store 아이디
  // const storeId = useStringingStore((state) => state.selectedApplicationId);
  // // 새로고침 대비 fallback: prop 으로 내려준 id 를 쓰거나, storeId 사용
  // const applicationId = storeId ?? id;

  const applicationId = id;

  // store가 비어 있을 땐 id 로 채워두면 이후 내비게이션 시에도 동일하게 동작
  useEffect(() => {
    useStringingStore.setState({ selectedApplicationId: id });
  }, [id]);
  const { data, error, isLoading, mutate } = useSWR<ApplicationDetail>(
    applicationId ? `${isAdmin ? "/api/admin" : "/api"}/applications/stringing/${applicationId}` : null,
    authenticatedSWRFetcher,
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );

  useEffect(() => {
    const lineCount = Array.isArray(data?.lines) ? data.lines.length : 0;
    setIsLineDetailsExpanded(isAdmin ? lineCount <= 3 : false);
  }, [applicationId, data?.lines, isAdmin]);

  const renderInitialLoading = () => {
    if (!isAdmin) return <StringingApplicationDetailSkeleton />;

    return (
      <main className="w-full">
        <AdminPageShell variant="wide">
          <div className="w-full">
              <div className="mb-8 rounded-2xl border border-border/60 bg-card p-5 shadow-sm shadow-foreground/[0.02]">
                <div className="space-y-3">
                  <Skeleton className="h-8 w-52" />
                  <Skeleton className="h-4 w-72 max-w-full" />
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Skeleton className="h-9 w-40" />
                    <Skeleton className="h-9 w-32" />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-12 gap-4">
                <Card
                  className={cn(
                    "overflow-hidden border-0 bg-card shadow-lg shadow-foreground/[0.03] ring-1 ring-border/50",
                    isAdmin && "col-span-8",
                  )}
                >
                  <CardHeader className="space-y-2 border-b border-border/70 bg-secondary/30 p-5">
                    <Skeleton className="h-6 w-48" />
                    <Skeleton className="h-4 w-72 max-w-full" />
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-4 w-[90%]" />
                    <Skeleton className="h-4 w-[75%]" />
                  </CardContent>
                </Card>

                <Card
                  className={cn(
                    "overflow-hidden border-0 bg-card shadow-lg shadow-foreground/[0.03] ring-1 ring-border/50",
                    isAdmin && "col-span-4",
                  )}
                >
                  <CardHeader className="space-y-2 border-b border-border/70 bg-secondary/30 p-5">
                    <Skeleton className="h-6 w-40" />
                    <Skeleton className="h-4 w-56 max-w-full" />
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-4 w-[85%]" />
                    <Skeleton className="h-4 w-[70%]" />
                  </CardContent>
                </Card>
              </div>
          </div>
        </AdminPageShell>
      </main>
    );
  };

  if (error)
    return (
      <AsyncState
        kind="error"
        tone={isAdmin ? "admin" : "user"}
        variant="page-center"
        resourceName="신청서 상세"
        onAction={() => {
          void mutate();
        }}
      />
    );
  if (!data) {
    if (isLoading) {
      return renderInitialLoading();
    }

    return (
      <AsyncState
        kind="empty"
        tone={isAdmin ? "admin" : "user"}
        variant="page-center"
        resourceName="신청서 상세"
        title="신청서 정보를 찾을 수 없습니다"
        description="신청서 ID를 확인한 뒤 다시 시도해 주세요."
      />
    );
  }

  // 관리자이거나(isAdmin), 또는 상태가 userEditableStatuses에 포함될 때를 판단
  const primaryLinkedSource = data.primaryLinkedSource ?? null;
  const linkedOrderSummary = data.linkedOrderSummary ?? null;
  const linkedRentalSummary = data.linkedRentalSummary ?? null;
  const hasOrderLink = Boolean(linkedOrderSummary || data.orderId);
  const hasRentalLink = Boolean(linkedRentalSummary || data.rentalId);
  const hasAnyLinkedReference = hasOrderLink || hasRentalLink;
  const isOrderLinkedApplication = primaryLinkedSource === "order";
  const isRentalLinkedApplication = primaryLinkedSource === "rental";
  const isAmbiguousLinkedApplication =
    primaryLinkedSource === null && hasOrderLink && hasRentalLink;
  const isResolvedOrderLinkedApplication =
    primaryLinkedSource === "order" && Boolean(linkedOrderSummary);
  const isResolvedRentalLinkedApplication =
    primaryLinkedSource === "rental" && Boolean(linkedRentalSummary);
  const isMissingPrimaryLinkedDocument =
    (primaryLinkedSource === "order" && !linkedOrderSummary) ||
    (primaryLinkedSource === "rental" && !linkedRentalSummary);
  const isUnresolvedLinkedApplication =
    isMissingPrimaryLinkedDocument || (primaryLinkedSource === null && hasAnyLinkedReference);
  const isStandaloneApplication = primaryLinkedSource === null && !hasAnyLinkedReference;
  const isLinkedApplication = hasAnyLinkedReference || primaryLinkedSource !== null;
  const isEditableAllowed =
    !readOnly &&
    !isRentalLinkedApplication &&
    (isAdmin || (!isUnresolvedLinkedApplication && userEditableStatuses.includes(data.status)));

  // 요약 표시용 파생 값
  const stringTypeCount = data.stringDetails?.stringTypes?.length ?? 0;

  // 패키지 차감 총 회수 (이력 카드 상단에 표시 용도)
  const totalPackageConsumed =
    data.packageConsumptions?.reduce((sum, c) => sum + (c.count ?? 1), 0) ?? 0;

  // 라켓 자루 수 추정: 현재 racketType 에 '라켓1, 라켓2' 형태라면 split 로 계산
  const racketCount =
    Array.isArray(data.lines) && data.lines.length > 0
      ? data.lines.length
      : data.stringDetails?.racketType
        ? data.stringDetails.racketType.split(",").filter((s) => s.trim().length > 0).length
        : 1;

  // 총 장착비 (백엔드 totalPrice 신뢰)
  const totalPrice =
    typeof data.totalPrice === "number" && Number.isFinite(data.totalPrice)
      ? data.totalPrice
      : null;
  const lineCount = Array.isArray(data.lines) ? data.lines.length : 0;
  const selectedGauge = String(data.meta?.selectedGauge ?? "").trim();
  const selectedColorLabel = String(
    data.meta?.selectedColorLabel ?? data.meta?.selectedColor ?? "",
  ).trim();
  const selectedColorHex = String(data.meta?.selectedColorHex ?? "").trim();

  const groupedItemSummary = new Map<
    string,
    {
      id: string;
      name: string;
      price: number | null;
      priceSnapshotStatus?: "confirmed" | "needs_review";
      quantity: number;
    }
  >();
  for (const item of data.items ?? []) {
    const key = `${item.id}::${item.name}::${item.price}`;
    const prev = groupedItemSummary.get(key);
    if (prev) {
      prev.quantity += item.quantity;
    } else {
      groupedItemSummary.set(key, {
        id: item.id,
        name: item.name,
        price: item.price,
        priceSnapshotStatus: item.priceSnapshotStatus,
        quantity: item.quantity,
      });
    }
  }
  const itemSummary = Array.from(groupedItemSummary.values()).map((it) => ({
    ...it,
    subtotal: typeof it.price === "number" ? it.price * it.quantity : null,
  }));
  const linkedOrderItems = Array.isArray(data.linkedOrderItems) ? data.linkedOrderItems : [];

  const lineSummaryLines = Array.isArray(data.lines) ? data.lines : [];
  const lineSummaryStringKinds = new Set(
    lineSummaryLines.map((line) => String(line.stringName ?? "").trim()).filter(Boolean),
  );
  const lineSummary = {
    racketCount: lineSummaryLines.length,
    stringTypeCount: lineSummaryStringKinds.size,
    tensionFilledCount: lineSummaryLines.filter(
      (line) =>
        String(line.tensionMain ?? "").trim().length > 0 ||
        String(line.tensionCross ?? "").trim().length > 0,
    ).length,
    notedCount: lineSummaryLines.filter((line) => String(line.note ?? "").trim().length > 0).length,
  };

  const isCancelled = data.status === "취소";
  const paymentSourceRaw = String(data.paymentSource ?? "").trim();
  const linkedRentalId =
    data.rentalId ??
    (paymentSourceRaw.startsWith("rental:") ? paymentSourceRaw.slice("rental:".length) : null);
  const linkedAdminHref = data.orderId
    ? `/admin/orders/${data.orderId}`
    : linkedRentalId
      ? `/admin/rentals/${encodeURIComponent(String(linkedRentalId))}`
      : null;
  const linkedStageCtaLabel = isCancelled
    ? "연결 문서와 취소 이력 보기"
    : data.orderId
    ? readOnly
      ? "주문 진행 단계 보기"
      : "주문에서 진행 단계 변경"
    : "대여에서 진행 단계 확인";
  const applicationContext = isAmbiguousLinkedApplication
    ? {
        label: "주문·대여 연결 작업",
        title: "주문과 대여에 연결된 교체 작업",
        description:
          "이 신청서는 주문과 대여 양쪽에 연결되어 있습니다. 연결 문서에서 결제와 진행 상태를 각각 확인해 주세요.",
        payment: "연결 결제 source 확인 필요",
      }
    : isResolvedOrderLinkedApplication
      ? {
          label: "주문 연결 하위 작업",
          title: "주문에 포함된 교체 작업",
          description:
            "이 작업은 주문 상세와 연결되어 있습니다. 결제는 주문에서 처리되며, 진행 단계는 주문 상세의 연결 진행 단계와 함께 확인하세요.",
          payment: "결제는 주문 결제에 포함됨",
        }
      : isResolvedRentalLinkedApplication
        ? {
            label: "대여 연결 하위 작업",
            title: "대여에 포함된 교체 작업",
            description:
              "이 작업은 대여 상세와 연결되어 있습니다. 대여 흐름 안에서 입고·작업·인도 상태를 함께 확인하세요.",
            payment: "결제는 대여 결제에 포함됨",
          }
        : isUnresolvedLinkedApplication
          ? {
              label: "연결 거래 확인 중",
              title: "연결된 교체 작업",
              description:
                primaryLinkedSource === "order"
                  ? "연결된 주문 정보를 불러오지 못했습니다. 연결 문서와 결제 상태를 확인하고 있습니다."
                  : primaryLinkedSource === "rental"
                    ? "연결된 대여 정보를 불러오지 못했습니다. 연결 문서와 결제 상태를 확인하고 있습니다."
                    : "연결된 주문 또는 대여 정보를 확인하고 있습니다.",
              payment: "연결 결제 확인 필요",
            }
          : {
              label: "단독 교체서비스 신청서",
              title: "교체서비스 신청서",
              description: readOnly
                ? "접수·작업·완성 라켓 배송/수령 상태를 이 화면에서 조회합니다."
                : "이 신청서 자체가 대표 업무입니다. 접수·작업·완성 라켓 배송/수령을 이 화면에서 처리합니다.",
              payment: "결제는 이 신청서에서 처리합니다.",
            };
  const effectiveStockDeduction =
    data.stockDeduction ??
    (data as any).stringing?.stockDeduction ??
    (data as any).selectedString?.stockDeduction ??
    (data as any).stringProduct?.stockDeduction ??
    null;
  const effectiveStockRestore = data.stockRestore ?? (data as any).stringing?.stockRestore ?? null;
  const isVariantStockMode = effectiveStockDeduction?.mode === "variant";
  const linkedPayment = data.linkedPayment ?? null;
  const packageApplied = Boolean(data.packageInfo?.applied);
  const packageUsedCount = packageApplied ? Math.max(0, data.packageInfo?.useCount ?? 1) : 0;
  const packageRemainingCount = data.packageInfo?.remainingCount ?? null;
  const toFinitePriceOrNull = (value: unknown): number | null => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  const resolveLinkedOrderItemPriceDisplay = (item: {
    price?: number | null;
    salePrice?: number | null;
    regularPrice?: number | null;
  }) => {
    const displayUnitPrice = toFinitePriceOrNull(item.salePrice) ?? toFinitePriceOrNull(item.price);

    const regularPrice = toFinitePriceOrNull(item.regularPrice);
    const hasDiscount =
      displayUnitPrice !== null && regularPrice !== null && regularPrice > displayUnitPrice;

    return {
      displayUnitPrice,
      regularPrice: hasDiscount ? regularPrice : null,
      hasDiscount,
      discountRate:
        hasDiscount && displayUnitPrice !== null && regularPrice
          ? Math.round(((regularPrice - displayUnitPrice) / regularPrice) * 100)
          : null,
    };
  };

  const applicationPaymentStatus = data.paymentStatus ?? linkedPayment?.status ?? null;
  const applicationPaymentMethod = linkedPayment?.method ?? null;
  const applicationPaymentProvider = linkedPayment?.provider ?? null;
  const paymentContextLabel = packageApplied
    ? "패키지 사용"
    : isResolvedOrderLinkedApplication
      ? "주문 결제에 포함"
      : isResolvedRentalLinkedApplication
        ? "대여 결제에 포함"
        : isAmbiguousLinkedApplication
          ? "주문·대여 연결 결제 확인 필요"
          : isUnresolvedLinkedApplication
            ? "연결 결제 확인 필요"
            : "단독 신청서 결제";
  const legacyPaymentStatusLabel = packageApplied
    ? "결제 불필요"
    : isResolvedOrderLinkedApplication && linkedOrderSummary
      ? getCustomerTransactionPaymentStatusLabel({
          paymentStatus: linkedOrderSummary.paymentStatus,
          paymentMethod: linkedOrderSummary.paymentMethod,
          paymentProvider: linkedOrderSummary.paymentProvider,
          totalPrice: linkedOrderSummary.totalAmount,
        })
      : isResolvedRentalLinkedApplication && linkedRentalSummary
        ? getCustomerTransactionPaymentStatusLabel({
            paymentStatus: linkedRentalSummary.paymentStatus,
            paymentMethod: linkedRentalSummary.paymentMethod,
            paymentProvider: linkedRentalSummary.paymentProvider,
            totalPrice: linkedRentalSummary.totalAmount,
          })
        : isUnresolvedLinkedApplication
          ? "결제 상태 확인 중"
          : (!isAdmin ? stringingCheckoutLabel(data.niceCheckout?.state) : null) ?? data.niceStringingPaymentLabel ?? getCustomerTransactionPaymentStatusLabel({
              paymentStatus: applicationPaymentStatus,
              paymentMethod: applicationPaymentMethod,
              paymentProvider: applicationPaymentProvider,
              totalPrice,
            });
  const paymentStatusLabel = data.paymentLifecycle
    ? paymentLifecycleLabel(data.paymentLifecycle)
    : legacyPaymentStatusLabel;
  const serviceAmount = totalPrice;
  const transactionPaymentAmount = packageApplied
    ? null
    : isResolvedOrderLinkedApplication && linkedOrderSummary
      ? linkedOrderSummary.totalAmount
      : isResolvedRentalLinkedApplication && linkedRentalSummary
        ? linkedRentalSummary.totalAmount
        : isUnresolvedLinkedApplication
          ? null
          : totalPrice;
  const transactionPaymentAmountTitle = packageApplied
    ? "이번 결제"
    : isResolvedOrderLinkedApplication
      ? "주문 총 결제금액"
      : isResolvedRentalLinkedApplication
        ? "대여 총 결제금액"
        : isUnresolvedLinkedApplication
          ? "연결 거래 결제금액"
          : "최종 결제금액";
  const transactionPaymentAmountLabel = packageApplied
    ? "패키지 사용"
    : isAmbiguousLinkedApplication
      ? "연결 결제 확인 필요"
      : isUnresolvedLinkedApplication
        ? "연결 결제 확인 중"
        : transactionPaymentAmount === null
          ? "금액 확인 중"
          : `${transactionPaymentAmount.toLocaleString()}원`;
  const paymentStatus = legacyPaymentStatusLabel;
  const linkedPaymentContextLabel = paymentContextLabel;
  const applicationStatusLabel = getCustomerApplicationStatusLabel(data.status);
  const applicationStatusBadgeSpec = getCustomerStringingStatusBadgeSpec(data.status);
  const paymentStatusBadgeSpec = getPaymentStatusBadgeSpec(paymentStatusLabel);
  const linkedOrderStatusLabel = linkedOrderSummary
    ? getCustomerOrderStatusLabel(linkedOrderSummary.status)
    : null;
  const linkedRentalStatusLabel = linkedRentalSummary
    ? getCustomerRentalStatusLabel(linkedRentalSummary.status)
    : null;
  const hasOrderLinkedPayment =
    primaryLinkedSource === "order" && linkedPayment?.source === "order";
  const hasRentalLinkedPayment =
    primaryLinkedSource === "rental" && linkedPayment?.source === "rental";
  const isLinkedPayment = hasOrderLinkedPayment || hasRentalLinkedPayment;
  const useStandaloneBankFallback = !isLinkedPayment && !packageApplied;

  const normalizedPaymentProvider = String(linkedPayment?.provider ?? "")
    .trim()
    .toLowerCase();
  const canSyncStandaloneNicePayment =
    isAdmin &&
    !readOnly &&
    !isLinkedPayment &&
    normalizedPaymentProvider === "nicepay" &&
    (Boolean(String(linkedPayment?.tid ?? "").trim()) || data.nicePaymentCheckAvailable === true);
  const needsCancelRefundAccount =
    !packageApplied && paymentStatus === "결제완료" && normalizedPaymentProvider !== "nicepay";
  const noCancelRefundAccountMessage = packageApplied
    ? "패키지 사용 신청은 환불계좌 입력 없이 취소 요청할 수 있습니다. 승인 시 사용 회차 복원 기준으로 처리됩니다."
    : normalizedPaymentProvider === "nicepay"
      ? "카드 결제 취소는 환불계좌 없이 요청할 수 있습니다. 관리자 승인 후 결제사 취소 또는 주문 취소 흐름에 따라 처리됩니다."
      : "이 신청은 환불계좌 입력 없이 취소 요청할 수 있습니다.";

  // 취소 요청 상태 (한글/영문 모두 허용)
  const rawCancelStatus = normalizeAdminCancelRequestStatus(
    (data.cancelRequest?.status ?? null) as string | null,
  );

  const isCancelRequested = rawCancelStatus === "requested";
  // 확정 여부 필드가 서버에서 내려온다는 전제
  const isUserConfirmed = Boolean((data as any).userConfirmedAt);
  const completedLikeStatuses = ["교체완료", `${"반"}송완료`, "완료", "DONE", "취소"];
  const isCustomerCancelableStatus =
    (userEditableStatuses ?? []).includes(data.status) &&
    !completedLikeStatuses.includes(data.status);
  const canShowUserCancelAction =
    !isAdmin && !isRentalLinkedApplication && !isUnresolvedLinkedApplication && !isCancelled;
  const canUserRequestCancel =
    canShowUserCancelAction && !isCancelRequested && !isUserConfirmed && isCustomerCancelableStatus;
  const canUserWithdrawCancelRequest = canShowUserCancelAction && isCancelRequested;

  // 확정 버튼 노출/활성 조건 (ApplicationsClient 규칙에 맞게 "상태 기반"으로 단순화)
  const confirmableStatuses = [`${"반"}송완료`, "교체완료", "완료"];
  const canConfirmExchange =
    !isAdmin &&
    !isLinkedApplication &&
    !isCancelled &&
    !isCancelRequested &&
    !isUserConfirmed &&
    !data.workPaymentCheckRequired &&
    confirmableStatuses.includes(data.status);
  const showConfirmExchangeButton = !isLinkedApplication && (canConfirmExchange || isUserConfirmed);
  // 라켓 종류 요약 문자열 (라인 기반 집계 우선)
  const racketTypeCountMap = new Map<string, number>();
  for (const line of Array.isArray(data.lines) ? data.lines : []) {
    const racketName = String(line.racketType ?? line.racketLabel ?? "").trim();
    if (!racketName) continue;
    racketTypeCountMap.set(racketName, (racketTypeCountMap.get(racketName) ?? 0) + 1);
  }
  const racketTypeSummaryFromLines = Array.from(racketTypeCountMap.entries())
    .map(([name, count]) => `${name} ${count}자루`)
    .join(", ");
  const racketTypeSummary =
    racketTypeSummaryFromLines ||
    (data.stringDetails?.racketType && data.stringDetails.racketType.trim().length > 0
      ? data.stringDetails.racketType.trim()
      : "입력된 라켓 정보 없음");

  // 주문 취소 요청 여부
  const hasOrderCancelRequested =
    data.orderCancelStatus === "requested" || data.orderCancelStatus === "요청";

  const canAdminDirectCancel =
    isAdmin &&
    !readOnly &&
    !isCancelled &&
    !isLinkedApplication &&
    !hasOrderCancelRequested &&
    !isCancelRequested &&
    ["검토 중", "접수완료"].includes(data.status);

  const backQuery = new URLSearchParams(backUrl.split("?")[1] ?? "");
  const ordersScope = backQuery.get("scope");
  const flowQuery = new URLSearchParams();
  flowQuery.set("from", "orders");
  if (ordersScope) {
    flowQuery.set("scope", ordersScope);
  }

  // 연결 문서(표시 전용)
  const linkedDocs: LinkedDocItem[] = [];
  if (data.orderId) {
    linkedDocs.push({
      kind: "order",
      id: String(data.orderId),
      href: isAdmin
        ? `/admin/orders/${data.orderId}`
        : `/mypage?tab=orders&flowType=order&flowId=${data.orderId}&${flowQuery.toString()}&focus=stringing`,
      subtitle: "연결된 주문",
    });
  }
  if (linkedRentalId) {
    const rid = String(linkedRentalId);
    linkedDocs.push({
      kind: "rental",
      id: rid,
      href: isAdmin
        ? `/admin/rentals/${encodeURIComponent(rid)}`
        : `/mypage?tab=orders&flowType=rental&flowId=${encodeURIComponent(rid)}&${flowQuery.toString()}&focus=stringing`,
      subtitle: "연결된 대여",
    });
  }

  const linkedDocsDescription =
    linkedDocs.length === 0
      ? undefined
      : linkedDocs.length === 2
        ? "이 신청은 주문 및 대여와 연결되어 있습니다. 연결 문서의 결제·배송·취소 흐름을 함께 확인하세요."
        : data.orderId
          ? "이 신청은 주문에서 생성되었습니다. 주문 상세에서 결제·배송·최종 취소 흐름을 함께 확인하세요."
          : "이 신청은 대여에서 생성되었습니다. 대여 상세에서 결제·배송·취소 흐름을 함께 확인하세요.";

  const paymentMethodForDisplay = packageApplied
    ? linkedPayment?.method
    : isResolvedOrderLinkedApplication && linkedOrderSummary
      ? (linkedOrderSummary.paymentMethod ?? linkedPayment?.method ?? null)
      : isResolvedRentalLinkedApplication && linkedRentalSummary
        ? (linkedRentalSummary.paymentMethod ?? linkedPayment?.method ?? null)
        : isUnresolvedLinkedApplication
          ? null
          : applicationPaymentMethod;
  const standaloneBankKey = linkedPayment?.bank ?? data.shippingInfo?.bank ?? "kakao";
  const standaloneBankInfo = bankLabelMap[standaloneBankKey] ?? bankLabelMap.kakao;
  const standaloneDepositor = String(
    linkedPayment?.depositor ?? data.shippingInfo?.depositor ?? "",
  ).trim();
  const shouldShowCustomerBankAccount =
    !isAdmin &&
    !packageApplied &&
    isStandaloneApplication &&
    !isUnresolvedLinkedApplication &&
    totalPrice !== null &&
    totalPrice > 0 &&
    isBankTransferMethod(paymentMethodForDisplay) &&
    legacyPaymentStatusLabel === "입금 확인 대기";

  // 관리자용 취소 요청 정보 (주문 상세와 동일 패턴)
  const cancelInfo = buildAdminCancelRequestView(data.cancelRequest, "application");
  // 자가발송/운송장 등록 여부 계산
  // 고객 발송 라켓 기준은 collectionMethod만 사용
  const collectionMethodRaw = data.shippingInfo?.collectionMethod ?? null;
  const cm = normalizeCollection(collectionMethodRaw ?? "self_ship");
  const isSelfShip = cm === "self_ship";
  const isVisit = cm === "visit";
  const customerAddressReadLabels = getStringingAddressReadLabels(cm);
  const customerAddressLabel = customerAddressReadLabels.primaryLabel;
  const customerAddressValue = isVisit
    ? customerAddressReadLabels.primaryValue
    : data.customer?.address?.trim() || "정보 없음";
  const customerAddressSubLabel = customerAddressReadLabels.secondaryLabel;
  const customerAddressSubValue = isVisit
    ? customerAddressReadLabels.secondaryValue
    : data.customer?.postalCode?.trim() || null;

  // 서버에서 내려준 값 우선 사용 (라켓 구매/대여 연결이면 false로 내려옴)
  const inboundRequired = data.inboundRequired ?? true;
  const needsInboundTracking =
    !isLinkedApplication && (data.needsInboundTracking ?? (inboundRequired && isSelfShip));

  // 작업 완료 후 완성 라켓 배송/인도 방식은 shippingMethod로 별도 유지
  const shippingMethod = data.shippingInfo?.shippingMethod;

  // 관리자 상세에서 “수령/배송(매장 → 고객 반환)”을 한눈에 보기 위한 배지
  const shippingMethodBadge = getShippingMethodBadge(data as any);

  // 연결 주문에서 선택된 “수령방식(방문/택배/퀵)” 배지
  // - handleGetStringingApplication에서 linkedOrderPickupMethod를 내려주므로,
  // 신청서 상세에서도 같은 수령방식을 표시할 수 있다.
  const linkedOrderPickupMethod = (data as any)?.linkedOrderPickupMethod as
    | "visit"
    | "delivery"
    | "quick"
    | null
    | undefined;
  const linkedOrderPickupBadge = linkedOrderPickupMethod
    ? getShippingMethodBadge({
        shippingInfo: { shippingMethod: linkedOrderPickupMethod },
      } as any)
    : null;

  // 방문 예약인 경우에만 의미 있는 희망 일시 라벨
  const visitTimeLabel = isVisit
    ? formatVisitTimeRange(
        data.stringDetails.preferredDate,
        data.stringDetails.preferredTime,
        data.visitDurationMinutes ?? null,
        data.visitSlotCount ?? null,
      )
    : "예약 불필요";

  const selfShip = data.shippingInfo?.selfShip;
  const hasTracking = Boolean(selfShip?.trackingNo);
  const inboundTrackingHref = `/services/applications/${data.id}/shipping?${new URLSearchParams({
    return: `/mypage?tab=orders&flowType=application&flowId=${data.id}&${flowQuery.toString()}`,
  }).toString()}`;
  const invoice = data.shippingInfo?.invoice;
  const isCourierShipping = normalizeOrderShippingMethod(shippingMethod) === "courier";

  const hasStoreShippingInfo =
    Boolean(shippingMethod) || Boolean(invoice?.trackingNumber) || Boolean(invoice?.shippedAt);

  const adminWorkStatus = getCommonApplicationStatusLabel(data.status) ?? data.status;
  const isAdminApplicationClosed = isAdminStringingShippingClosed(data);
  const adminPaymentReview = Boolean(data.workPaymentCheckRequired || data.paymentLifecycle?.needsPaymentCheck);
  const isAdminCancelProcessing = [data.status, data.paymentLifecycle?.cancelRequestStatus].some(
    (status) => status === "취소처리중" || getCommonOrderStatusLabel(status) === "취소처리중" ||
      status === "approved_pending_finalization",
  );
  const needsAdminCancelReview = isCancelRequested || isAdminCancelProcessing;
  const adminPaymentStatusLabel = packageApplied && (!data.paymentLifecycle || data.paymentLifecycle.paymentState === "package_applied")
    ? isAdminCancelProcessing
      ? "취소 처리 중"
      : adminPaymentReview
        ? "결제 결과 확인 필요"
        : "패키지 이용"
    : paymentStatusLabel;
  const {
    rawMethod: adminShippingMethod,
    method: adminFulfillmentMethod,
    isRegistered: hasRegisteredAdminShipping,
    hasConflict: hasAdminShippingConflict,
    actionLabel: adminShippingActionLabel,
  } = getAdminStringingShipping({ ...data, linkedOrderPickupMethod });
  const canShowAdminShippingAction =
    !readOnly && !isLinkedApplication && !isAdminApplicationClosed && !hasAdminShippingConflict;
  const nextActionGuide: AdminNextActionGuide = (() => {
    if (isAdminCancelProcessing) {
      return {
        tone: "urgent",
        title: "PG 취소 진행·후처리 확인",
        description: "기존 결제 및 취소 처리 근거를 확인하세요.",
        actionLabel: "결제 정보 보기",
        actionHref: "#admin-stringing-payment",
      };
    }
    if (isCancelRequested) {
      return {
        tone: "urgent",
        title: "취소 요청 검토 필요",
        description: "취소 사유와 환불 계좌를 확인한 뒤 기존 처리 절차를 따르세요.",
        actionLabel: cancelInfo ? "취소 요청 보기" : "취소·환불 영역 보기",
        actionHref: cancelInfo ? "#admin-stringing-cancel-request" : "#admin-stringing-cancel",
      };
    }
    if (adminPaymentReview) {
      return {
        tone: "warning",
        title: data.workPaymentCheckRequired ? "카드 결제 승인 확인 필요" : "결제 결과 확인 필요",
        description: "결제 승인과 업무 반영 근거를 먼저 확인하세요.",
        actionLabel: "결제 근거 보기",
        actionHref: "#admin-stringing-payment",
      };
    }
    if (isAdminApplicationClosed) {
      return {
        tone: "info",
        title: "신청 처리 종료",
        description: "기존 작업 기록과 연결 문서를 확인할 수 있습니다.",
        actionLabel: "처리 이력 보기",
        actionHref: "#admin-stringing-history",
      };
    }
    if (isLinkedApplication) {
      return {
        tone: isUnresolvedLinkedApplication || isAmbiguousLinkedApplication ? "warning" : "info",
        title: applicationContext.title,
        description: applicationContext.description,
        actionLabel: linkedAdminHref && !isUnresolvedLinkedApplication ? linkedStageCtaLabel : "결제 문맥 확인",
        actionHref: linkedAdminHref && !isUnresolvedLinkedApplication ? linkedAdminHref : "#admin-stringing-payment",
      };
    }
    if (data.paymentLifecycle?.paymentState === "waiting" || data.paymentLifecycle?.paymentState === "transfer" ||
        ["결제대기", "입금대기"].includes(paymentStatus.replace(/\s/g, ""))) {
      return {
        tone: "warning",
        title: "결제·입금 확인",
        description: "결제 내역을 확인한 뒤 접수 정보를 검토하세요.",
        actionLabel: "결제 정보 보기",
        actionHref: "#admin-stringing-payment",
      };
    }
    if (isStringingCompletedStatus(data.status) || data.status === "완료") {
      return {
        tone: "info",
        title: isCourierShipping && !invoice?.trackingNumber ? "완성 라켓 반송 준비 확인" : "완성 라켓 배송·수령 확인",
        description: "완성 라켓의 배송 방식과 반송·수령 기록을 확인하세요.",
        actionLabel: "배송·수령 정보 보기",
        actionHref: "#admin-stringing-shipping",
      };
    }
    if (adminWorkStatus === "작업 중") {
      return {
        tone: "info",
        title: inferNextActionForOperationItem({
          kind: "stringing_application",
          statusLabel: adminWorkStatus,
          paymentLabel: paymentStatus,
        }).nextAction,
        description: "라켓별 작업 사양과 완료 여부를 확인하세요.",
        actionLabel: "작업 상태 보기",
        actionHref: "#admin-stringing-status",
      };
    }
    return {
      tone: "info",
      title: adminWorkStatus === "작업 대기" ? "교체 대기 상태 확인"
        : isVisit ? "매장 방문 접수 확인"
          : inboundRequired ? "라켓 입고 및 신청 확인" : "신청 내용 확인",
      description: isVisit
        ? "희망 방문 일시와 실제 접수 여부를 확인하세요."
        : inboundRequired
          ? "발송 운송장과 매장 입고 여부를 확인하세요."
          : "라켓별 작업 사양과 요청사항을 확인하세요.",
      actionLabel: inboundRequired && !isVisit ? "라켓 발송 정보 보기" : "작업 정보 보기",
      actionHref: inboundRequired && !isVisit ? "#admin-stringing-shipping" : "#admin-stringing-spec",
    };
  })();
  const recommendedActions = [
    {
      label: isLinkedApplication ? "결제 문맥 확인" : "결제 정보 확인",
      href: "#admin-stringing-payment",
      show: true,
    },
    {
      label: "물류 정보 확인",
      href: "#admin-stringing-shipping",
      show: !isLinkedApplication,
    },
    {
      label: "취소 요청 확인",
      href: "#admin-stringing-cancel-request",
      show: isCancelRequested && Boolean(cancelInfo),
    },
    { label: "처리 이력 보기", href: "#admin-stringing-history", show: true },
  ].filter((action) => action.show);

  const latestProcessingHistory = Array.isArray(data.history)
    ? ([...data.history].sort((a, b) => {
        const aTime = new Date(a.date).getTime();
        const bTime = new Date(b.date).getTime();
        return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
      })[0] ?? null)
    : null;
  const latestProcessingHistoryStatusLabel =
    getCommonApplicationStatusLabel(latestProcessingHistory?.status) ??
    latestProcessingHistory?.status ??
    "기록 없음";

  const latestProcessingDate = latestProcessingHistory?.date
    ? new Date(latestProcessingHistory.date).toLocaleString("ko-KR")
    : "-";

  // 일반 사용자도 편집 가능 상태일 때만 노출하고, 완료/취소 등엔 비활성화
  const canEditSelfShip =
    !readOnly &&
    (isAdmin || (userEditableStatuses ?? []).includes(data.status)) &&
    !completedLikeStatuses.includes(data.status);
  const shouldShowReturnMethod = !(data.orderId && data.orderHasRacket === true);
  const needsCustomerCardPaymentCheck = !isAdmin && data.workPaymentCheckRequired === true;
  const userNextTodo =
    !needsCustomerCardPaymentCheck && !isAdmin && !isLinkedApplication && showConfirmExchangeButton && canConfirmExchange
      ? {
          label: "교체가 완료되면 이용 확정을 진행해 주세요.",
          ctaLabel: "이용 확정",
          onCtaClick: handleConfirmExchange,
        }
      : !needsCustomerCardPaymentCheck && !isAdmin && needsInboundTracking && !hasTracking
        ? {
            label: "라켓을 보내셨다면 운송장을 등록해 주세요.",
            ctaLabel: "운송장 등록",
            ctaHref: inboundTrackingHref,
          }
        : !needsCustomerCardPaymentCheck && !isAdmin && needsInboundTracking && hasTracking
          ? {
              label: "매장 입고 확인을 기다리고 있습니다.",
              description: "등록한 라켓 발송 운송장 기준으로 매장 도착 확인을 기다려주세요.",
            }
          : null;

  const summaryCardClass = isAdmin
    ? "flex min-h-[108px] flex-col items-start justify-between gap-2 rounded-xl bg-muted/15 p-4"
    : "flex min-h-[108px] flex-col items-start justify-between gap-2 rounded-xl border border-border/60 bg-muted/15 p-3 bp-sm:p-4";
  const summaryBadgeClass = cn(badgeBase, badgeSizeSm, "inline-flex w-fit self-start");
  const inboundStatusLabel = !inboundRequired
    ? "별도 발송 불필요"
    : isVisit
      ? "방문 접수 예정"
      : hasTracking
        ? "운송장 등록 완료"
        : "운송장 등록 필요";
  const customerStatusLabel = getCustomerApplicationStatusLabel(data.status);
  const userNextActionLabel =
    userNextTodo?.label ??
    (isCancelled
      ? "취소 완료"
      : isCancelRequested
        ? "취소 요청 확인 대기"
        : needsCustomerCardPaymentCheck
          ? "카드 결제 상태 확인"
          : customerStatusLabel.includes("작업")
            ? "스트링 작업 진행 상황 확인"
            : customerStatusLabel.includes("완료")
              ? "완성 라켓 배송/수령 확인"
              : "매장 확인 대기");
  const showUserCancelStatusBanner = !isAdmin && isCancelRequested;

  const detailGridClass = isAdmin ? "grid grid-cols-12 gap-4 lg:items-start" : "w-full space-y-5";
  const detailColumnClass = isAdmin ? "contents" : "space-y-5";
  const detailCardClass = isAdmin
    ? cn(adminSurface.card, "min-w-0 [overflow-wrap:anywhere]")
    : cn("overflow-hidden rounded-2xl border", mypageDetailLayout.transactionCard);
  const detailCardHeaderClass = isAdmin
    ? "border-b border-border px-4 py-3"
    : cn("px-4 py-4 bp-sm:px-5", mypageDetailLayout.transactionCardHeader);
  const detailCardTitleClass = !isAdmin
    ? "text-ui-card-title font-medium text-foreground"
    : undefined;
  const detailIconClass = !isAdmin ? "text-brand-highlight-ink" : "text-primary";
  return (
    <main className="w-full">
      {!isAdmin && (
        <MypageDetailHero
          variant="transaction"
          headingLevel="h1"
          eyebrow={applicationContext.label}
          title="교체서비스 신청 상세"
          description="현재 상태와 다음 행동을 먼저 확인하고, 상세 정보는 필요한 섹션에서 확인하세요."
          icon={<Target className="h-6 w-6 text-brand-highlight-ink" aria-hidden="true" />}
          status={undefined}
          statusTitle={
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={applicationStatusBadgeSpec.variant}
                aria-label={`교체서비스 진행 상태: ${applicationStatusLabel}`}
              >
                {applicationStatusLabel}
              </Badge>
              {needsCustomerCardPaymentCheck && (
                <Badge variant={paymentStatusBadgeSpec.variant}>{paymentStatusLabel}</Badge>
              )}
            </div>
          }
          identifier={`신청번호: #${toShortApplicationId(data.id)}`}
          actions={
            <>
              {data.niceCheckout?.paymentDeadline && !readOnly ? <PaymentDeadline key={data.niceCheckout.paymentDeadline.expiresAt} {...data.niceCheckout.paymentDeadline} /> : null}
              {!readOnly && !data.paymentLifecycle?.needsPaymentCheck && (data.niceCheckout?.state === "available" || data.niceCheckout?.state === "visit_required") && data.niceCheckout.amount !== null && (
                <ApplicationNiceCheckoutButton key={data.id} applicationId={data.id}
                  payableAmount={data.niceCheckout.amount} readyAttemptId={data.niceCheckout.readyAttemptId}
                  visit={data.niceCheckout.visit} visitChangeRequired={data.niceCheckout.state === "visit_required"} onVisitChanged={() => void mutate()} />
              )}
              <Button
                asChild
                variant="outline"
                size="sm"
                className={cn("min-h-11 w-full whitespace-normal break-keep border-border bg-background hover:bg-muted/30 bp-sm:w-auto", isAdmin && "!w-auto")}
              >
                <Link href={backUrl}>
                  <span className={cn("bp-sm:hidden", isAdmin && "!hidden")}>목록</span>
                  <span className={cn("hidden bp-sm:inline", isAdmin && "!inline")}>신청 목록으로 돌아가기</span>
                </Link>
              </Button>

              <Button
                variant="outline"
                size="sm"
                disabled={!isEditableAllowed}
                className={cn(
                  "min-h-11 w-full whitespace-nowrap bp-sm:w-auto",
                  !isEditMode && "border-border bg-background hover:bg-muted/30",
                )}
                onClick={() => {
                  if (!isEditableAllowed) return;
                  setIsEditMode((m) => !m);
                  setEditingCustomer(false);
                }}
              >
                {isEditMode ? "수정 취소" : "신청 수정"}
              </Button>

            </>
          }
          nextActionTitle={userNextActionLabel}
          nextActionDescription={needsCustomerCardPaymentCheck && !isCancelled && !isCancelRequested
            ? "결제 확인 후 방문 또는 라켓 발송 안내를 확인해주세요."
            : userNextTodo?.description}
          nextActionSlot={
            userNextTodo?.ctaLabel ? (
              <Button
                asChild={Boolean(userNextTodo.ctaHref)}
                onClick={userNextTodo.onCtaClick}
                disabled={isConfirmSubmitting}
                variant="highlight"
                className={cn("min-h-11 w-full shrink-0 whitespace-normal break-keep bp-sm:w-auto", isAdmin && "!w-auto")}
              >
                {userNextTodo.ctaHref ? (
                  <Link href={userNextTodo.ctaHref}>{userNextTodo.ctaLabel}</Link>
                ) : (
                  userNextTodo.ctaLabel
                )}
              </Button>
            ) : null
          }
          summary={
            <>
              <MypageInfoField
                label="신청일"
                value={new Date(data.requestedAt).toLocaleDateString("ko-KR")}
              />
              <MypageInfoField
                label="서비스 금액"
                value={
                  serviceAmount === null
                    ? "금액 확인 중"
                    : `${serviceAmount.toLocaleString()}원`
                }
              />
            </>
          }
        />
      )}
      {!isAdmin && (data.niceCheckout?.state === "check_required" || data.niceCheckout?.state === "checking") && (
        <section className="my-4 space-y-2 rounded-xl border border-warning/40 bg-warning/10 p-4 text-ui-body-sm">
          <h2 className="font-semibold">{stringingCheckoutLabel(data.niceCheckout.state)}</h2>
          <p>{stringingCheckoutCheckReason(data.niceCheckout)}</p>
          <p>다시 결제하지 말고 신청번호를 고객센터에 알려주세요.</p>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/support">고객센터 문의</Link>
          </Button>
        </section>
      )}
      {!isAdmin && data.paymentLifecycle ? <PaymentLifecycleSummary view={data.paymentLifecycle} admin={isAdmin} /> : null}
      <StringingDetailShell isAdmin={isAdmin}>
        {isLoading ? (
          <div
            className={cn(
              "w-full px-4 py-2 text-ui-body-sm text-foreground/80",
              isAdmin
                ? "border-l-2 border-primary/30 bg-primary/5"
                : "mx-auto max-w-[1500px] border-l-2 border-border bg-muted/20 text-foreground",
            )}
          >
            최신 상태를 확인하고 있습니다...
          </div>
        ) : null}
        <div className={cn("w-full", !isAdmin && "mx-auto")}>
            {/* 관리자 헤더 */}
            {isAdmin && (
              <>
                <AdminPageHeader
                  variant="compact"
                  title={`신청 #${toShortApplicationId(data.id)} · ${data.customer?.name || "신청자 미등록"}`}
                  description={`${new Date(data.requestedAt).toLocaleDateString()} · ${applicationContext.label}`}
                  actions={
                    <TooltipProvider>
                      <div className="flex w-auto flex-wrap items-center justify-end gap-1.5">
                        <PortfolioDemoDataBadge kind={data.portfolioDemoDataKind} />
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 gap-1 px-2 text-ui-label"
                          aria-label="전체 신청 ID 복사"
                          onClick={() => {
                            void navigator.clipboard
                              .writeText(data.id)
                              .then(() => showSuccessToast("신청 ID가 복사되었습니다."))
                              .catch(() => {});
                          }}
                        >
                          <Copy className="h-3.5 w-3.5" />
                          복사
                        </Button>
                      <Button
                        asChild
                        variant="outline"
                        size="sm"
                        className="mr-1 h-9 w-auto overflow-hidden whitespace-nowrap border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <Link href={backUrl}>
                          <span>신청 목록으로 돌아가기</span>
                        </Link>
                      </Button>

                      {(!isAdminApplicationClosed || isEditMode) && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            className={cn(
                              "inline-block w-full",
                              isAdmin ? "w-auto" : "bp-sm:w-auto",
                            )}
                          >
                            <Button
                              type="button"
                              variant={isEditMode ? "destructive" : "outline"}
                              size="sm"
                              disabled={!isEditableAllowed}
                              className={cn(
                                "w-auto",
                                !isEditableAllowed && "cursor-not-allowed opacity-50",
                                !isEditMode && "border-border bg-card hover:bg-muted",
                              )}
                              onClick={() => {
                                if (!isEditableAllowed) return;
                                setIsEditMode((m) => !m);
                                setEditingCustomer(false);
                              }}
                            >
                              {isEditMode ? "편집 취소" : "편집 모드"}
                            </Button>
                          </span>
                        </TooltipTrigger>
                        {!isEditableAllowed && (
                          <TooltipContent>
                            {readOnly
                              ? "Portfolio Demo에서는 편집할 수 없습니다."
                              : "현재 상태에서는 편집할 수 없습니다."}
                          </TooltipContent>
                        )}
                      </Tooltip>
                      )}
                      </div>
                    </TooltipProvider>
                  }
                />

                <p className={cn(adminTypography.caption, "mb-3 [overflow-wrap:anywhere]")}>
                  전체 신청 ID {data.id}{readOnly ? " · Portfolio Demo 조회 전용" : ""}
                </p>
                <dl className={cn(adminSurface.card, "mb-4 grid gap-x-6 gap-y-3 px-4 py-3 sm:grid-cols-2 xl:grid-cols-4")}>
                  <div>
                    <dt className={adminTypography.caption}>교체 작업 상태</dt>
                    <dd className={adminTypography.bodyStrong}>{adminWorkStatus}</dd>
                    {linkedOrderStatusLabel && <dd className={adminTypography.caption}>주문 · {linkedOrderStatusLabel}</dd>}
                    {linkedRentalStatusLabel && <dd className={adminTypography.caption}>대여 · {linkedRentalStatusLabel}</dd>}
                  </div>
                  <div>
                    <dt className={adminTypography.caption}>결제 상태</dt>
                    <dd><Badge tone={getPaymentStatusBadgeSpec(adminPaymentStatusLabel).tone} wrap="normal">{adminPaymentStatusLabel}</Badge></dd>
                    <dd className={adminTypography.caption}>{linkedPaymentContextLabel}</dd>
                    {adminPaymentReview && (
                      <dd><Link href="#admin-stringing-payment" className="text-sm underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring">결제 근거 보기</Link></dd>
                    )}
                  </div>
                  <div>
                    <dt className={adminTypography.caption}>라켓 접수</dt>
                    <dd className={adminTypography.bodyStrong}>{!inboundRequired ? "별도 접수 불필요" : collectionMethodLabel(collectionMethodRaw)}</dd>
                    {isVisit && <dd className={adminTypography.caption}>{visitTimeLabel}</dd>}
                    {!isAdminApplicationClosed && inboundRequired && !isVisit && hasTracking && (
                      <dd className={adminTypography.caption}>고객 발송 운송장 등록됨</dd>
                    )}
                  </div>
                  <div>
                    <dt className={adminTypography.caption}>총 작업 수 · 완성 라켓 수령</dt>
                    <dd className={adminTypography.bodyStrong}>{racketCount}자루</dd>
                    <dd className={adminTypography.caption}>
                      {isLinkedApplication ? "부모 문서에서 배송·인도 확인" : shippingMethodBadge.label}
                    </dd>
                  </div>
                </dl>

                <AdminDetailSectionNav
                  className="mb-4"
                  items={[
                    { href: "#admin-stringing-spec", label: "작업 정보" },
                    { href: "#admin-stringing-status", label: "작업 상태" },
                    { href: "#admin-stringing-cancel", label: "취소·환불" },
                    ...(cancelInfo
                      ? [{ href: "#admin-stringing-cancel-request", label: "취소 요청" }]
                      : []),
                    ...(linkedDocs.length > 0
                      ? [{ href: "#admin-stringing-linked-docs", label: "연결 문서" }]
                      : []),
                    { href: "#admin-stringing-payment", label: "결제정보" },
                    ...(!isLinkedApplication ? [{ href: "#admin-stringing-shipping", label: "수령/배송" }] : []),
                    { href: "#admin-stringing-request", label: "요청사항" },
                    { href: "#admin-stringing-history", label: "이력" },
                  ]}
                />

                <AdminNextActionPanel
                  tone={nextActionGuide.tone}
                  stage={adminWorkStatus}
                  nextActionTitle={nextActionGuide.title}
                  nextActionDescription={nextActionGuide.description}
                  primaryAction={
                    nextActionGuide.actionHref && nextActionGuide.actionLabel ? (
                      <Button asChild size="sm">
                        <Link href={nextActionGuide.actionHref}>{nextActionGuide.actionLabel}</Link>
                      </Button>
                    ) : null
                  }
                  secondaryActions={recommendedActions.filter((action) => action.href !== nextActionGuide.actionHref).slice(0, 2).map((action) => (
                    <Button
                      key={`${action.href}-${action.label}`}
                      asChild
                      size="sm"
                      variant="outline"
                      className="bg-transparent"
                    >
                      <a href={action.href}>{action.label}</a>
                    </Button>
                  ))}
                />

                {/* 신청 요약 정보 */}
                {!isAdmin && (
                  <div
                    className={cn(
                      "grid grid-cols-1 gap-3 bp-sm:grid-cols-2",
                      isAdmin
                        ? "md:grid-cols-3 xl:grid-cols-6"
                        : "bp-xl:grid-cols-5 bp-sm:gap-4 bp-lg:gap-5",
                    )}
                  >
                    <div
                      className={
                        isAdmin ? summaryCardClass : "rounded-xl bg-muted/15 p-3 bp-sm:p-4"
                      }
                    >
                      <div className="mb-2 flex items-center space-x-2">
                        {isAdmin && <Calendar className="h-4 w-4 text-muted-foreground" />}
                        <span
                          className={cn(
                            "text-ui-body-sm font-medium",
                            isAdmin ? "text-muted-foreground" : "text-foreground",
                          )}
                        >
                          신청일시
                        </span>
                      </div>
                      <p className={cn("text-ui-body font-semibold tabular-nums text-foreground bp-sm:text-ui-card-title-lg", isAdmin && "!text-ui-card-title-lg")}>
                        {new Date(data.requestedAt).toLocaleDateString()}
                      </p>
                    </div>

                    <div
                      className={
                        isAdmin ? summaryCardClass : "rounded-xl bg-muted/15 p-3 bp-sm:p-4"
                      }
                    >
                      <div className="mb-2 flex items-center space-x-2">
                        {isAdmin && <CreditCard className="h-4 w-4 text-muted-foreground" />}
                        <span
                          className={cn(
                            "text-ui-body-sm font-medium",
                            isAdmin ? "text-muted-foreground" : "text-foreground",
                          )}
                        >
                          총 비용
                        </span>
                      </div>
                      <p className={cn("whitespace-nowrap text-ui-body font-semibold tabular-nums text-foreground bp-sm:text-ui-card-title-lg", isAdmin && "!text-ui-card-title-lg")}>
                        {totalPrice === null ? "금액 확인 중" : `${totalPrice.toLocaleString()}원`}
                      </p>
                    </div>

                    <div
                      className={
                        isAdmin ? summaryCardClass : "rounded-xl bg-muted/15 p-3 bp-sm:p-4"
                      }
                    >
                      <div className="mb-2 flex items-center space-x-2">
                        {isAdmin && <Target className="h-4 w-4 text-muted-foreground" />}
                        <span
                          className={cn(
                            "text-ui-body-sm font-medium",
                            isAdmin ? "text-muted-foreground" : "text-foreground",
                          )}
                        >
                          {isAdmin ? "현재 상태" : "신청 유형"}
                        </span>
                      </div>
                      {isAdmin ? (
                        <ApplicationStatusBadge status={data.status} />
                      ) : (
                        <p className={cn("line-clamp-2 break-keep text-ui-body font-semibold leading-snug text-foreground bp-sm:text-ui-card-title-lg", isAdmin && "!text-ui-card-title-lg")}>
                          {applicationContext.label}
                        </p>
                      )}
                    </div>

                    <div
                      className={
                        isAdmin ? summaryCardClass : "rounded-xl bg-muted/15 p-3 bp-sm:p-4"
                      }
                    >
                      <div className="mb-2 flex items-center space-x-2">
                        {isAdmin && <User className="h-4 w-4 text-muted-foreground" />}
                        <span
                          className={cn(
                            "text-ui-body-sm font-medium",
                            isAdmin ? "text-muted-foreground" : "text-foreground",
                          )}
                        >
                          {isAdmin ? "결제 문맥" : "총 작업 수"}
                        </span>
                      </div>
                      {isAdmin ? (
                        (() => {
                          const pay = getWorkflowMetaBadgeSpec("application_linked");
                          return (
                            <Badge variant={pay.variant} className={summaryBadgeClass}>
                              {linkedPaymentContextLabel}
                            </Badge>
                          );
                        })()
                      ) : (
                        <p className={cn("break-words text-ui-body font-semibold tabular-nums text-foreground bp-sm:text-ui-card-title-lg", isAdmin && "!text-ui-card-title-lg")}>
                          라켓 {racketCount}자루 · 스트링 {stringTypeCount}종
                        </p>
                      )}
                    </div>

                    {!isAdmin && (
                      <div className={cn("rounded-xl bg-muted/15 p-3 bp-sm:p-4", isAdmin && "!p-4")}>
                        <div className="mb-2 flex items-center space-x-2">
                          <span className="text-ui-body-sm font-medium text-foreground">
                            라켓 발송 상태
                          </span>
                        </div>
                        <p className={cn("line-clamp-2 break-keep text-ui-body font-semibold leading-snug text-foreground bp-sm:text-ui-card-title-lg", isAdmin && "!text-ui-card-title-lg")}>
                          {!inboundRequired
                            ? "별도 발송 불필요"
                            : isVisit
                              ? "방문 접수 예정"
                              : hasTracking
                                ? "운송장 등록 완료"
                                : "운송장 등록 필요"}
                        </p>
                      </div>
                    )}

                    {isAdmin && (
                      <div className={summaryCardClass}>
                        <div className="mb-2 flex items-center space-x-2">
                          <Calendar className="h-4 w-4 text-muted-foreground" />
                          <span className="text-ui-body-sm font-medium text-muted-foreground">
                            희망 일시
                          </span>
                        </div>
                        <p className={cn("break-words text-ui-body font-semibold tabular-nums text-foreground bp-sm:text-ui-card-title-lg", isAdmin && "!text-ui-card-title-lg")}>
                          {visitTimeLabel}
                        </p>
                      </div>
                    )}
                    {isAdmin && (
                      <div className={summaryCardClass}>
                        <div className="flex items-center space-x-2">
                          <Truck className="h-4 w-4 text-muted-foreground" />
                          <span className="text-ui-body-sm font-medium text-muted-foreground">
                            입고 / 반환
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <Badge variant="neutral" className={summaryBadgeClass}>
                            {inboundRequired
                              ? collectionMethodLabel(collectionMethodRaw)
                              : "별도 발송 불필요"}
                          </Badge>
                          {shouldShowReturnMethod && (
                            <Badge className={cn(summaryBadgeClass, shippingMethodBadge.color)}>
                              반환 {shippingMethodBadge.label}
                            </Badge>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div
                  className={cn(
                    isAdmin
                      ? "mt-4 flex flex-wrap items-center gap-3 text-ui-body-sm text-foreground"
                      : "mt-4 space-y-2",
                  )}
                >
                  {isAdmin && (
                    <>
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <Target className="h-4 w-4 text-muted-foreground" />
                        <span className="font-medium">라켓 종류</span>
                        <span className="min-w-0 line-clamp-2 break-keep text-ui-body-sm text-foreground">
                          {racketTypeSummary}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Ticket className="h-4 w-4 text-muted-foreground" />
                        <span className="font-medium">신청 요약</span>
                        <Badge variant="neutral" className={cn(badgeBase, badgeSizeSm)}>
                          스트링 {stringTypeCount}종
                        </Badge>
                        <Badge variant="neutral" className={cn(badgeBase, badgeSizeSm)}>
                          라켓 {racketCount}자루
                        </Badge>
                      </div>
                    </>
                  )}
                  {data.orderId && (
                    <div className="flex min-w-0 flex-wrap items-center gap-2 text-ui-body-sm text-foreground">
                      {isAdmin && <Truck className="h-4 w-4 text-muted-foreground" />}
                      <span className="shrink-0 break-keep font-medium">주문 수령 방식</span>
                      <Badge
                        className={`${badgeBase} ${badgeSizeSm} whitespace-nowrap ${linkedOrderPickupBadge?.color ?? badgeToneClass("danger")}`}
                      >
                        {linkedOrderPickupBadge?.label ?? "선택 없음"}
                      </Badge>
                    </div>
                  )}

                  {shouldShowReturnMethod && (
                    <div className="flex min-w-0 flex-wrap items-center gap-2 text-ui-body-sm text-foreground">
                      {isAdmin && <Truck className="h-4 w-4 text-muted-foreground" />}
                      <span className="shrink-0 break-keep font-medium">
                        {isAdmin ? "완성 라켓 배송 방식" : "완성 라켓 배송/수령 방식"}
                      </span>
                      <Badge
                        className={`${badgeBase} ${badgeSizeSm} whitespace-nowrap ${shippingMethodBadge.color}`}
                      >
                        {shippingMethodBadge.label}
                      </Badge>
                      {shippingMethodBadge.label === "선택 없음" && (
                        <span className="text-ui-label text-foreground/75">
                          {isAdmin
                            ? "완성 라켓 배송 방식이 아직 선택되지 않았습니다."
                            : "완성 라켓 배송/수령 방식이 아직 선택되지 않았습니다."}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* 취소 요청 상태 안내 (관리자용) */}
                {isAdmin && cancelInfo && (
                  <div id="admin-stringing-cancel-request" className="scroll-mt-6">
                    <AdminCancelRequestCard
                      badgeLabel={isAdminCancelProcessing ? "취소 처리 중" : cancelInfo.badgeLabel}
                      description={isAdminCancelProcessing ? "결제 정보에서 PG 처리 상태를 확인하세요." : cancelInfo.description}
                      reasonSummary={cancelInfo.reasonSummary}
                      tone={needsAdminCancelReview ? "warning" : cancelInfo.tone}
                      className={cn(
                        "border-solid",
                        needsAdminCancelReview ? "border-warning/30 bg-warning/5" : "border-border bg-card",
                        !needsAdminCancelReview && cancelInfo.status === "rejected" &&
                          "[&>div>div:first-child>p:not(:first-child)]:text-muted-foreground [&>div>div:first-child>p>span]:border-border [&>div>div:first-child>p>span]:bg-muted [&>div>div:first-child>p>span]:text-foreground",
                      )}
                      rightSlot={
                        <div className="rounded-md border border-border/60 bg-background px-3 py-2">
                          <p className="text-ui-label font-medium text-muted-foreground">
                            환불 계좌 정보
                          </p>
                          {needsCancelRefundAccount || cancelInfo.refundAccount ? (
                            <dl className="mt-2 space-y-1 text-ui-label text-foreground">
                              <div className={cn("grid gap-1 sm:grid-cols-[72px_minmax(0,1fr)] sm:gap-2", isAdmin && "!grid-cols-[72px_minmax(0,1fr)] !gap-2")}>
                                <dt className="break-keep text-muted-foreground">환불 은행</dt>
                                <dd>{cancelInfo.refundAccount?.bankLabel || "미입력"}</dd>
                              </div>
                              <div className={cn("grid gap-1 sm:grid-cols-[72px_minmax(0,1fr)] sm:gap-2", isAdmin && "!grid-cols-[72px_minmax(0,1fr)] !gap-2")}>
                                <dt className="break-keep text-muted-foreground">계좌번호</dt>
                                <dd className="break-words font-mono">
                                  {cancelInfo.refundAccount?.account || "미입력"}
                                </dd>
                              </div>
                              <div className={cn("grid gap-1 sm:grid-cols-[72px_minmax(0,1fr)] sm:gap-2", isAdmin && "!grid-cols-[72px_minmax(0,1fr)] !gap-2")}>
                                <dt className="break-keep text-muted-foreground">예금주</dt>
                                <dd>{cancelInfo.refundAccount?.holder || "미입력"}</dd>
                              </div>
                            </dl>
                          ) : (
                            <p className="mt-2 text-ui-label text-muted-foreground">
                              이 취소 요청은 환불계좌 입력 대상이 아닙니다. 카드
                              결제/패키지/결제대기 건은 별도 계좌 정보 없이 처리됩니다.
                            </p>
                          )}
                        </div>
                      }
                    />
                    {!readOnly && isCancelRequested && !isCancelled && !hasOrderCancelRequested && !isLinkedApplication && (
                      <div className="mt-2 flex justify-end">
                        <Button asChild size="sm" variant="outline">
                          <Link href="#admin-stringing-cancel">취소 승인·거절 영역으로 이동</Link>
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {showUserCancelStatusBanner && (
              <div className="mb-4 flex flex-col gap-3 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-ui-body-sm text-foreground bp-sm:flex-row bp-sm:items-center bp-sm:justify-between">
                <div className="min-w-0">
                  <p className="font-medium">취소 요청을 확인 중입니다.</p>
                  <p className="mt-1 break-keep text-ui-label text-muted-foreground">
                    관리자가 취소 요청을 검토하고 있습니다.
                  </p>
                </div>

                {canUserWithdrawCancelRequest ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleWithdrawCancelRequest}
                    disabled={isWithdrawingCancel}
                    className="min-h-11 w-full shrink-0 whitespace-normal break-keep bp-sm:w-auto"
                  >
                    {isWithdrawingCancel ? "철회 중..." : "취소 요청 철회"}
                  </Button>
                ) : null}
              </div>
            )}

            <div className={detailGridClass}>
              <div className={cn(detailColumnClass, !isAdmin && "bp-lg:order-1")}>
                {/* 스트링 정보 */}
                <Card
                  id="admin-stringing-spec"
                  className={cn(
                    detailCardClass,
                    isAdmin && "col-span-12",
                    !isAdmin && "order-1",
                  )}
                >
                  <CardHeader
                    className={cn(
                      detailCardHeaderClass,
                      isAdmin
                        ? "flex flex-row items-center gap-2"
                        : "flex flex-row items-center gap-2",
                    )}
                  >
                    <ShoppingCart
                      className={cn(
                        isAdmin ? "h-5 w-5 text-foreground" : "h-5 w-5",
                        !isAdmin && detailIconClass,
                      )}
                    />
                    <CardTitle
                      className={cn(
                        "text-ui-card-title font-medium",
                        detailCardTitleClass,
                      )}
                    >
                      {isAdmin ? "라켓·스트링 작업 정보" : "신청 서비스"}
                    </CardTitle>
                  </CardHeader>

                  <div
                    className={cn(
                      "mx-4 mb-3 mt-3 px-3 py-3 bp-sm:mx-6 bp-sm:mt-4 bp-sm:px-4",
                      isAdmin
                        ? "border-y border-border/70 bg-muted/30 dark:bg-background"
                        : "rounded-xl border border-border/60 bg-muted/15",
                    )}
                  >
                    <div className={cn("flex flex-col gap-3 bp-lg:flex-row bp-lg:items-center bp-lg:justify-between", isAdmin && "!flex-row !items-center !justify-between")}>
                      <div className="flex flex-wrap gap-2">
                        <Badge
                          variant="neutral"
                          className={cn("px-3 py-1 text-ui-label bp-sm:text-ui-body-sm font-medium", isAdmin && "!text-ui-body-sm")}
                        >
                          스트링 {stringTypeCount}종
                        </Badge>
                        <Badge
                          variant="neutral"
                          className={cn("px-3 py-1 text-ui-label bp-sm:text-ui-body-sm font-medium", isAdmin && "!text-ui-body-sm")}
                        >
                          라켓 {racketCount}자루
                        </Badge>
                      </div>

                      {isAdmin && (
                        <div className={cn("text-ui-label sm:text-ui-body-sm font-semibold text-primary", isAdmin && "!text-ui-body-sm")}>
                          총 장착비{" "}
                          {totalPrice === null
                            ? "금액 확인 중"
                            : `${totalPrice.toLocaleString()}원`}
                        </div>
                      )}
                    </div>
                  </div>

                  <CardContent className={cn("px-4 pb-4 bp-lg:px-6 bp-lg:pb-6", isAdmin && "!px-6 !pb-6")}>
                    <div className={cn("space-y-4", !isAdmin && "space-y-5 bp-lg:space-y-6")}>
                      {isAdmin && (
                        <section className={cn("flex flex-col gap-2 border-b border-dashed border-border pb-4 bp-sm:flex-row bp-sm:items-start bp-sm:justify-between", isAdmin && "!flex-row !items-start !justify-between")}>
                          <div className="flex items-center gap-2 text-foreground">
                            <Calendar className="w-5 h-5" />
                            <span className="font-medium">희망 일시</span>
                          </div>
                          <div className={cn("break-keep text-ui-body-sm text-foreground bp-sm:text-right", isAdmin && "!text-right")}>
                            {visitTimeLabel}
                          </div>
                        </section>
                      )}

                      {(selectedGauge || selectedColorLabel) && (
                        <section className="space-y-2 border-b border-dashed border-border pb-4">
                          <div className="flex items-center gap-2 text-foreground">
                            <Target className="w-5 h-5" />
                            <span className="font-medium">옵션 정보</span>
                          </div>
                          <div className="space-y-1.5 text-ui-body-sm text-foreground/80">
                            {selectedGauge && <p>게이지(굵기): {selectedGauge}</p>}
                            {selectedColorLabel && (
                              <p className="flex items-center gap-2">
                                <span>색상:</span>
                                {selectedColorHex && (
                                  <span
                                    className="h-3 w-3 rounded-full border border-border bg-muted"
                                    aria-hidden="true"
                                    title={selectedColorHex}
                                  />
                                )}
                                <span>{selectedColorLabel}</span>
                              </p>
                            )}
                          </div>
                        </section>
                      )}
                      {isAdmin && data.orderId && linkedOrderItems.length > 0 && (
                        <section className="space-y-3 border-b border-dashed border-border pb-4">
                          <div className="flex items-center gap-2 text-foreground">
                            <ShoppingCart className="w-5 h-5" />
                            <span className="font-medium">연결 주문 상품</span>
                          </div>
                          <div className="space-y-2">
                            {linkedOrderItems.map((item, index) => {
                              const colorLabel = item.selectedColorLabel || item.selectedColor;
                              return (
                                <div
                                  key={`${item.id}-${index}`}
                                  className="border-t border-border/70 py-3 text-ui-body-sm first:border-t-0"
                                >
                                  <div className={cn("flex flex-col gap-1 bp-sm:flex-row bp-sm:items-start bp-sm:justify-between", isAdmin && "!flex-row !items-start !justify-between")}>
                                    <div className="min-w-0">
                                      <p className="break-keep font-medium text-foreground">
                                        {item.productName}
                                      </p>
                                      {item.stringName && (
                                        <p className="text-ui-label text-foreground/75">
                                          선택 스트링: {item.stringName}
                                        </p>
                                      )}
                                    </div>
                                    <span className="shrink-0 text-ui-label text-foreground/70">
                                      수량 {item.quantity}개
                                    </span>
                                  </div>
                                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-ui-label text-foreground/75">
                                    {item.selectedGauge && (
                                      <span>게이지(굵기): {item.selectedGauge}</span>
                                    )}
                                    {colorLabel && <span>색상: {colorLabel}</span>}

                                    {(() => {
                                      const priceDisplay = resolveLinkedOrderItemPriceDisplay(item);

                                      if (item.priceSnapshotStatus === "needs_review") {
                                        return <span>가격 스냅샷 확인 필요</span>;
                                      }

                                      if (priceDisplay.displayUnitPrice === null) return null;

                                      return (
                                        <>
                                          <span>
                                            판매가: {priceDisplay.displayUnitPrice.toLocaleString()}
                                            원
                                          </span>

                                          {priceDisplay.hasDiscount &&
                                            priceDisplay.regularPrice !== null && (
                                              <span className="text-muted-foreground">
                                                정가:{" "}
                                                <span className="line-through">
                                                  {priceDisplay.regularPrice.toLocaleString()}원
                                                </span>
                                                {priceDisplay.discountRate !== null
                                                  ? ` · ${priceDisplay.discountRate}% 할인`
                                                  : ""}
                                              </span>
                                            )}
                                        </>
                                      );
                                    })()}
                                    {typeof item.stringPrice === "number" && (
                                      <span>
                                        스트링 가격: {item.stringPrice.toLocaleString()}원
                                      </span>
                                    )}
                                    {typeof item.stringingFee === "number" && (
                                      <span>장착비: {item.stringingFee.toLocaleString()}원</span>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </section>
                      )}
                      {isAdmin && (
                        <section className="space-y-2 border-b border-dashed border-border pb-4">
                          <div className="flex items-center gap-2 text-foreground">
                            <Target className="w-5 h-5" />
                            <span className="font-medium">재고 운영 정보</span>
                          </div>
                          <div className="space-y-1.5 text-ui-body-sm text-foreground/80">
                            <p>
                              <span className="font-medium text-foreground">재고 차감 방식:</span>{" "}
                              {isVariantStockMode
                                ? "색상×게이지(굵기) 조합 재고"
                                : "기존 재고 방식"}
                            </p>
                            <p>
                              {isVariantStockMode
                                ? `선택한 색상과 게이지(굵기) 조합 기준으로 재고가 차감되었습니다. (색상 ${stringColorLabel(effectiveStockDeduction?.colorValue) || "-"} / 게이지(굵기) ${formatGaugeLabel(effectiveStockDeduction?.gaugeValue) || "-"})`
                                : "기존 색상/게이지(굵기) 재고 기준으로 처리된 신청서입니다."}
                            </p>
                            <p>
                              <span className="font-medium text-foreground">조합 재고 복구:</span>{" "}
                              {effectiveStockRestore?.variantStockRestoredAt
                                ? "복구 완료"
                                : "복구 정보 없음"}
                            </p>
                            {effectiveStockRestore?.variantStockRestoredAt ? (
                              <p>
                                {new Date(
                                  effectiveStockRestore.variantStockRestoredAt,
                                ).toLocaleString()}
                                {effectiveStockRestore.variantStockRestoreReason
                                  ? ` · ${effectiveStockRestore.variantStockRestoreReason}`
                                  : ""}
                              </p>
                            ) : isVariantStockMode && isCancelled ? (
                              <p className="text-muted-foreground">
                                취소 처리 데이터에서 조합 재고 복구 시각이 확인되지 않았습니다.
                              </p>
                            ) : null}
                          </div>
                        </section>
                      )}

                      {/* 섹션 2: 라켓·스트링별 작업 정보 */}
                      {Array.isArray(data.lines) && data.lines.length > 0 && (
                        <section className="space-y-3">
                          <div className="flex items-center gap-2 text-foreground">
                            <Target className="w-5 h-5" />
                            <span className="font-medium">
                              {isAdmin ? "라켓·스트링별 작업 정보" : "스트링/텐션 요약"}
                            </span>
                          </div>
                          <div
                            className={cn(
                              "space-y-3 px-3 py-3",
                              isAdmin
                                ? "rounded-md bg-muted/20"
                                : "rounded-xl border border-border/60 bg-card",
                            )}
                          >
                            <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-ui-label leading-relaxed text-foreground/75">
                              <p>라켓 {lineSummary.racketCount}자루</p>
                              <p>스트링 {lineSummary.stringTypeCount}종</p>
                              {isAdmin && <p>텐션 입력 {lineSummary.tensionFilledCount}자루</p>}
                              {(isAdmin || lineSummary.notedCount > 0) && (
                                <p>메모 {lineSummary.notedCount}자루</p>
                              )}
                            </div>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className={cn("min-h-11 w-full bp-sm:w-auto", isAdmin && "!w-auto", isAdmin && lineCount <= 3 && "hidden")}
                              aria-expanded={isAdmin ? isLineDetailsExpanded : undefined}
                              onClick={() => setIsLineDetailsExpanded((prev) => !prev)}
                            >
                              {isLineDetailsExpanded
                                ? isAdmin
                                  ? "작업 상세 접기"
                                  : "라켓별 상세 접기"
                                : isAdmin
                                  ? `작업 상세 ${lineCount}건 보기`
                                  : "라켓별 상세 보기"}
                            </Button>
                          </div>

                          {(isAdmin || isLineDetailsExpanded) && (
                            <div className="space-y-3">
                              {(isAdmin && !isLineDetailsExpanded ? data.lines.slice(0, 3) : data.lines).map((line, index) => (
                                <div
                                  key={line.id ?? index}
                                  className={cn(
                                    "min-w-0 py-3 first:pt-0 last:pb-0 bp-sm:py-3.5",
                                    isAdmin
                                      ? "border-t border-border/70 first:border-t-0"
                                      : "border-t border-border/50 first:border-t-0",
                                  )}
                                >
                                  {/* 라켓 이름 + 순번 */}
                                  <div className={cn("mb-2 flex flex-col gap-2 bp-sm:flex-row bp-sm:items-center bp-sm:justify-between", isAdmin && "!flex-row !items-center !justify-between")}>
                                    <p className="min-w-0 break-words font-medium text-foreground">
                                      라켓 {index + 1}
                                      {line.racketType ? ` · ${line.racketType}` : ""}
                                    </p>
                                    {(line.tensionMain || line.tensionCross) && (
                                      <Badge
                                        variant={isAdmin ? "neutral" : "info"}
                                        className="whitespace-normal break-keep px-2 py-1 text-left text-ui-label"
                                      >
                                        텐션 {line.tensionMain ? `${line.tensionMain}LB` : "-"} /{" "}
                                        {line.tensionCross ? `${line.tensionCross}LB` : "-"}
                                      </Badge>
                                    )}
                                  </div>

                                  {/* 스트링 이름 */}
                                  {line.stringName && (
                                    <p className="min-w-0 break-words text-ui-label leading-relaxed text-foreground">
                                      스트링: <span className="font-medium">{line.stringName}</span>
                                    </p>
                                  )}

                                  {isAdmin && typeof line.mountingFee === "number" && (
                                    <p className={cn(adminTypography.caption, "tabular-nums")}>
                                      장착비 {line.mountingFee.toLocaleString("ko-KR")}원
                                    </p>
                                  )}

                                  {/* 라켓별 메모 */}
                                  {line.note && (
                                    <p className="mt-2 break-words text-ui-label leading-relaxed text-foreground/75">
                                      메모: {line.note}
                                    </p>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </section>
                      )}

                      {/* 섹션 3: 장착 상품 정보 (스트링 상품 리스트) */}
                      {isAdmin && itemSummary.length > 0 && (
                        <section className="space-y-2">
                          <div className="flex items-center gap-2 text-foreground">
                            <ShoppingCart className="w-5 h-5" />
                            <span className="break-keep font-medium">장착 상품 정보</span>
                          </div>

                          <div className={cn("hidden overflow-hidden rounded-xl ring-1 ring-ring bg-card dark:ring-ring dark:bg-background bp-lg:block", isAdmin && "!block")}>
                            {/* 헤더 행 */}
                            <div className="grid grid-cols-[minmax(0,1.6fr)_80px_100px_110px] px-4 py-2 text-ui-label font-semibold text-muted-foreground bg-muted dark:bg-card">
                              <span>상품명</span>
                              <span className="text-center">총 수량</span>
                              <span className="text-right">단가</span>
                              <span className="text-right">소계</span>
                            </div>

                            {/* 데이터 행 */}
                            {itemSummary.map((item) => (
                              <div
                                key={`${item.id}-${item.name}-${item.price}`}
                                className="grid grid-cols-[minmax(0,1.6fr)_80px_100px_110px] px-4 py-2 text-ui-body-sm border-t border-border/70"
                              >
                                <div className="pr-2">
                                  <p className="line-clamp-2 break-keep font-medium text-foreground">
                                    {item.name}
                                  </p>
                                </div>
                                <div className="text-center text-ui-label text-foreground/75">
                                  x {item.quantity}개
                                </div>
                                <div className="text-right text-foreground">
                                  {typeof item.price === "number"
                                    ? `${item.price.toLocaleString()}원`
                                    : "가격 스냅샷 확인 필요"}
                                </div>
                                <div className="text-right font-medium text-foreground">
                                  {typeof item.subtotal === "number"
                                    ? `${item.subtotal.toLocaleString()}원`
                                    : "확인 필요"}
                                </div>
                              </div>
                            ))}
                          </div>

                          <div className={cn("space-y-3 bp-lg:hidden", isAdmin && "!hidden")}>
                            {itemSummary.map((item) => (
                              <div
                                key={`${item.id}-${item.name}-${item.price}-mobile`}
                                className="min-w-0 border-t border-border/70 py-3 text-ui-body-sm first:border-t-0"
                              >
                                <div className="space-y-1">
                                  <p className="break-keep text-ui-label font-medium text-muted-foreground">
                                    장착 상품
                                  </p>
                                  <p className="min-w-0 break-keep font-medium leading-relaxed text-foreground">
                                    {item.name}
                                  </p>
                                </div>
                                <div className="mt-3 space-y-1.5 border-l-2 border-border bg-muted/20 px-3 py-2 text-ui-body-sm text-foreground/80">
                                  <p className="break-keep">
                                    <span className="text-muted-foreground">수량:</span>{" "}
                                    <span className="font-medium text-foreground">
                                      {item.quantity}개
                                    </span>
                                  </p>
                                  <p className="break-keep">
                                    <span className="text-muted-foreground">단가:</span>{" "}
                                    <span className="font-medium text-foreground">
                                      {typeof item.price === "number"
                                        ? `${item.price.toLocaleString()}원`
                                        : "가격 스냅샷 확인 필요"}
                                    </span>
                                  </p>
                                  <p className="break-keep">
                                    <span className="text-muted-foreground">소계:</span>{" "}
                                    <span className="font-semibold text-primary">
                                      {typeof item.subtotal === "number"
                                        ? `${item.subtotal.toLocaleString()}원`
                                        : "확인 필요"}
                                    </span>
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        </section>
                      )}

                      {!isAdmin && isLineDetailsExpanded && (
                        <section className="space-y-2 border-t border-dashed border-border pt-4">
                          <div className="flex items-center gap-2 text-foreground">
                            <Edit3 className="h-5 w-5" />
                            <span className="font-medium">요청 메모</span>
                          </div>
                          {data.stringDetails.requirements?.trim() ? (
                            <p className="whitespace-pre-wrap break-words rounded-xl bg-muted/15 p-3 text-ui-body-sm leading-relaxed text-foreground">
                              {data.stringDetails.requirements}
                            </p>
                          ) : (
                            <p className="rounded-xl bg-muted/15 p-3 text-ui-body-sm text-muted-foreground">
                              추가 요청 메모가 없습니다.
                            </p>
                          )}
                        </section>
                      )}

                      {/* 섹션 4: 라켓 종류 요약 */}
                      {(isAdmin || isLineDetailsExpanded) && (
                        <section className={cn("flex flex-col gap-2 border-t border-dashed border-border pt-4 bp-sm:flex-row bp-sm:items-start bp-sm:justify-between", isAdmin && "!flex-row !items-start !justify-between")}>
                          <div className="flex items-center gap-2 text-foreground">
                            <Target className="w-5 h-5" />
                            <span className="font-medium">라켓 종류</span>
                          </div>
                          <div className={cn("w-full break-keep text-ui-body-sm text-foreground bp-sm:max-w-xs bp-sm:text-right", isAdmin && "!max-w-xs !text-right")}>
                            {racketTypeSummary}
                          </div>
                        </section>
                      )}
                    </div>
                  </CardContent>

                  {/* 수정 버튼 */}
                  {isEditMode && (
                    <CardFooter className="flex justify-center pt-2 bg-muted/20">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setIsStringModalOpen(true)}
                        className={cn("min-h-11 w-full border-border hover:bg-muted bp-sm:w-auto", isAdmin && "!w-auto")}
                      >
                        희망 날짜·시간 수정
                      </Button>
                    </CardFooter>
                  )}

                  <Dialog open={isStringModalOpen} onOpenChange={setIsStringModalOpen}>
                    <DialogTrigger asChild></DialogTrigger>
                    <DialogContent className="max-w-lg">
                      <DialogTitle className="text-ui-section-title font-semibold mb-4">
                        희망 날짜·시간 수정
                      </DialogTitle>
                      {isAdmin && (
                        <p className="mb-4 text-sm text-muted-foreground">
                          결제 및 재고 정합성 보호를 위해 스트링·라켓 구성 변경은 이 화면에서 지원하지 않습니다.
                        </p>
                      )}
                      <StringInfoEditForm
                        tone={isAdmin ? "admin" : "user"}
                        id={data.id}
                        initial={{
                          desiredDateTime:
                            data.stringDetails.preferredDate && data.stringDetails.preferredTime
                              ? `${data.stringDetails.preferredDate}T${data.stringDetails.preferredTime}`
                              : "",
                          stringTypes: data.stringDetails.stringTypes,
                          customStringName: data.stringDetails.customStringName,
                          racketType: data.stringDetails.racketType,
                        }}
                        stringOptions={data.purchasedStrings}
                        onDone={() => setIsStringModalOpen(false)}
                        mutateData={mutate}
                        mutateHistory={() => historyMutateRef.current?.()}
                        /** 구성·금액 변경은 서버 정책에 따라 제공하지 않는다. */
                        fields={["desiredDateTime"]}
                      />
                      <DialogClose asChild>
                        <Button
                          variant="outline"
                          className={cn("mt-4 min-h-11 w-full bg-transparent bp-sm:w-auto", isAdmin && "!w-auto")}
                        >
                          닫기
                        </Button>
                      </DialogClose>
                    </DialogContent>
                  </Dialog>
                </Card>

            {isAdmin && linkedDocs.length > 0 && (
                  <div id="admin-stringing-linked-docs" className="col-span-12 scroll-mt-6">
                    <LinkedDocsCard
                      title={data.orderId ? "부모 주문으로 이동" : "부모 대여로 이동"}
                      docs={linkedDocs}
                      description="결제·취소·대표 진행은 부모 문서에서 확인하세요."
                    />
                  </div>
                )}

                {/* 상태 카드 */}
            {isAdmin && (
              <Card id="admin-stringing-cancel" className={cn(detailCardClass, "col-span-12")}>
                {isAdmin && (
                  <CardHeader className={detailCardHeaderClass}>
                    <div className="flex items-center justify-between gap-3">
                      <CardTitle>작업 상태 및 취소·환불</CardTitle>
                    </div>
                    <CardDescription>
                      {isAdminApplicationClosed
                        ? "종료된 신청의 작업 상태와 취소·환불 기록을 조회합니다."
                        : readOnly
                        ? isLinkedApplication
                          ? "연결된 주문·대여의 진행 단계와 현재 작업 상태를 확인합니다."
                          : "접수·작업·완성 라켓 배송/수령 상태를 조회합니다."
                        : isLinkedApplication
                          ? "연결된 주문·대여의 진행 단계에서 상태를 함께 변경하세요. 이 화면에서는 현재 작업 상태를 확인합니다."
                          : "단독 신청서는 접수·작업·완성 라켓 배송/수령 상태를 이 화면에서 직접 관리합니다."}
                    </CardDescription>
                  </CardHeader>
                )}
                <CardContent className={cn(isAdmin ? "p-4 lg:p-5" : "p-4 bp-sm:p-5")}>
                  {isAdmin && (
                    <div className={cn("grid gap-3 lg:grid-cols-[minmax(0,1fr)_300px]")}>
                      <div id="admin-stringing-status" className="rounded-lg border border-border p-4">
                        <div className="space-y-3">
                          <div>
                            <p className="text-ui-body-sm font-semibold text-foreground">
                              교체 작업 상태
                            </p>
                            <p className="mt-1 text-ui-label text-foreground/75">
                              {isAdminApplicationClosed || readOnly
                                ? "접수·작업·완성 라켓 배송/수령의 현재 단계를 조회합니다."
                                : isLinkedApplication
                                  ? "연결 작업의 현재 단계를 확인합니다. 상태 변경은 부모 상세의 연결 진행 단계에서 처리하세요."
                                  : "이 신청서의 접수·작업·완성 라켓 배송/수령 단계를 확인하고 필요한 경우 상태를 변경합니다."}
                            </p>
                          </div>

                          <div className="max-w-[280px]">
                            {readOnly || isAdminApplicationClosed ? (
                              <div className="rounded-md border border-border bg-muted px-3 py-2 text-ui-body-sm text-muted-foreground">
                                {applicationStatusLabel} · 조회 전용
                              </div>
                            ) : (
                              <ApplicationStatusSelect
                                applicationId={data.id}
                                currentStatus={data.status}
                                onUpdated={async () => {
                                  await mutate();
                                  if (historyMutateRef.current) {
                                    await historyMutateRef.current();
                                  }
                                }}
                                disabled={isCancelled || isLinkedApplication}
                                workPaymentCheckRequired={data.workPaymentCheckRequired}
                              />
                            )}
                          </div>

                          {isLinkedApplication && linkedAdminHref && (
                            <div className="border-l-2 border-primary/30 bg-primary/5 px-3 py-2 text-ui-label text-foreground/80">
                              <p>
                                {isAdminApplicationClosed
                                  ? "부모 문서에서 기존 진행 기록을 확인할 수 있습니다."
                                  : linkedRentalId
                                  ? "이 작업은 대여에 포함되어 있습니다. 대여 상세의 연결 진행 단계에서 상태를 함께 변경하세요."
                                  : "이 작업은 주문에 포함되어 있습니다. 주문 상세의 연결 진행 단계에서 상태를 함께 변경하세요."}
                              </p>
                              <Button asChild size="sm" variant="outline" className="mt-2">
                                <Link href={linkedAdminHref}>{isAdminApplicationClosed ? "연결 문서 이력 보기" : linkedStageCtaLabel}</Link>
                              </Button>
                            </div>
                          )}

                          <div className="text-ui-label text-foreground/75 space-y-1">
                            {isAdminApplicationClosed ? (
                              <p>종료된 신청입니다. 기존 처리 기록을 확인할 수 있습니다.</p>
                            ) : isCancelRequested ? (
                              <p>취소 요청 처리 중입니다. 승인 또는 거절 후 이력에 반영됩니다.</p>
                            ) : (
                              <>
                                <p>
                                  {new Date(data.requestedAt).toLocaleDateString()}에 접수된
                                  신청입니다.
                                </p>
                                <p>
                                  {isOrderLinkedApplication
                                    ? "이 교체서비스는 연결된 주문의 구매 확정과 함께 처리됩니다."
                                    : isRentalLinkedApplication
                                      ? "이 교체서비스는 연결된 대여의 수령 확인과 함께 처리됩니다."
                                      : "단독 교체서비스는 이 화면에서 확정할 수 있습니다."}
                                </p>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className={cn("rounded-xl bg-muted/15 p-3 bp-sm:p-4", isAdmin && "!p-4")}>
                        <div className="space-y-3">
                          <div>
                            <p className="text-ui-body-sm font-semibold text-foreground">
                              취소·환불
                            </p>
                            <p className="mt-1 text-ui-label text-foreground/75">
                              고객 취소 요청 승인/거절을 처리합니다. 처리 후 신청 상태와 연결
                              주문·패키지 이력이 변경될 수 있으니 처리 전 확인해주세요.
                            </p>
                          </div>

                          <div className="flex min-h-[40px] flex-wrap items-center gap-2">
                            {readOnly ? (
                              <div className="rounded-xl bg-muted/15 px-3 py-2 text-ui-body-sm text-foreground/80">
                                Portfolio Demo 조회 전용 · 취소/환불 처리를 실행할 수 없습니다.
                              </div>
                            ) : isCancelled ? (
                              <div className="rounded-xl bg-muted/15 px-3 py-2 text-ui-body-sm text-foreground/80">
                                취소된 신청서입니다. 추가 액션이 불가능합니다.
                              </div>
                            ) : isCancelRequested &&
                              !hasOrderCancelRequested &&
                              !isLinkedApplication ? (
                              <>
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => setIsApproveCancelDialogOpen(true)}
                                  disabled={isPending}
                                >
                                  <XCircle className="mr-1 h-4 w-4" />
                                  취소 승인
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={handleAdminRejectCancel}
                                  disabled={isPending}
                                >
                                  취소 거절
                                </Button>
                              </>
                            ) : canAdminDirectCancel ? (
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => setIsAdminCancelDialogOpen(true)}
                                disabled={isPending}
                              >
                                <XCircle className="mr-1 h-4 w-4" />
                                신청 직접 취소
                              </Button>
                            ) : (
                              <div className="rounded-xl bg-muted/15 px-3 py-2 text-ui-body-sm text-foreground/80">
                                {isLinkedApplication
                                  ? "연결 신청서의 취소/환불은 연결된 주문/대여 상세에서 처리해야 합니다."
                                  : hasOrderCancelRequested
                                    ? "연결 주문에 취소 요청이 있어 주문 상세에서 최종 처리해야 합니다."
                                    : "현재 진행 가능한 관리자 취소 액션이 없습니다."}
                              </div>
                            )}
                          </div>

                          {hasOrderCancelRequested && !isCancelled && (
                            <p className="text-ui-label text-destructive">
                              이 신청이 연결된 주문에 이미 취소 요청이 걸려 있습니다. 최종 취소
                              승인/거절은 주문 상세 화면에서 처리해 주세요.
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

                {!isAdmin && (
                  <Card className={cn(detailCardClass, "order-2")}>
                    <CardHeader className={detailCardHeaderClass}>
                      <CardTitle
                        className={cn(
                          "flex items-center gap-2 text-ui-card-title font-medium",
                          detailCardTitleClass,
                        )}
                      >
                        <Truck className={cn("h-5 w-5", detailIconClass)} />
                        접수·수령 정보
                      </CardTitle>
                      <CardDescription>라켓 접수와 작업 완료 후 수령 정보를 확인하세요.</CardDescription>
                    </CardHeader>
                    <CardContent className={cn("grid gap-4 p-4 bp-sm:p-5 bp-xl:grid-cols-2", isAdmin && "!p-5")}>
                      <div className={cn("min-w-0 rounded-xl border border-border/60 px-3 py-3 leading-relaxed bp-sm:px-4", isAdmin && "!px-4")}>
                        <p className="text-ui-body-sm font-semibold text-foreground">라켓 접수</p>
                        <div className="mt-3 space-y-2 text-ui-body-sm text-foreground/80">
                          <p>
                            접수 방식:{" "}
                            <span className="font-medium text-foreground">
                              {inboundRequired
                                ? collectionMethodLabel(collectionMethodRaw)
                                : "별도 발송 불필요"}
                            </span>
                          </p>
                          {isVisit && (
                            <p>
                              {needsCustomerCardPaymentCheck ? "방문 희망 일시" : "방문 예약"}:{" "}
                              <span className="font-medium text-foreground">{visitTimeLabel}</span>
                            </p>
                          )}
                          {isSelfShip &&
                            inboundRequired &&
                            (hasTracking ? (
                              <p>
                                운송장:{" "}
                                <a
                                  href={
                                    buildTrackingUrl(selfShip?.courier, selfShip?.trackingNo) ?? "#"
                                  }
                                  target="_blank"
                                  rel="noreferrer"
                                  className="break-all underline underline-offset-2"
                                >
                                  {selfShip?.trackingNo}
                                </a>
                              </p>
                            ) : (
                              <p>{needsCustomerCardPaymentCheck ? "운송장 미등록" : "운송장: 등록 필요"}</p>
                            ))}
                        </div>
                        {!needsCustomerCardPaymentCheck && needsInboundTracking && (
                          <Button
                            asChild
                            size="sm"
                            variant="outline"
                            className={cn("mt-3 min-h-11 w-full bp-sm:w-auto", isAdmin && "!w-auto")}
                          >
                            <Link href={inboundTrackingHref}>
                              {hasTracking ? "운송장 수정" : "운송장 등록"}
                            </Link>
                          </Button>
                        )}
                      </div>

                      <div className={cn("min-w-0 rounded-xl border border-border/60 px-3 py-3 leading-relaxed bp-sm:px-4", isAdmin && "!px-4")}>
                        <p className="text-ui-body-sm font-semibold text-foreground">
                          완성 라켓 수령
                        </p>
                        <p className="mt-1 text-ui-label text-foreground/75">
                          {shouldShowReturnMethod
                            ? shippingMethodBadge.label === "선택 없음"
                              ? "확인 중"
                              : shippingMethodBadge.label
                            : "연결 주문 기준"}
                        </p>
                        <div className="mt-3 space-y-2 text-ui-body-sm text-foreground/80">
                          <p>
                            수령 방식:{" "}
                            <span className="font-medium text-foreground">
                              {shouldShowReturnMethod
                                ? shippingMethodBadge.label === "선택 없음"
                                  ? "확인 중"
                                  : shippingMethodBadge.label
                                : "연결 주문 기준"}
                            </span>
                          </p>
                          {isCourierShipping && invoice?.trackingNumber ? (
                            <p>
                              완성 라켓 배송 운송장:{" "}
                              <a
                                href={
                                  buildTrackingUrl(invoice.courier, invoice.trackingNumber) ??
                                  undefined
                                }
                                target="_blank"
                                rel="noreferrer"
                                className="break-all underline underline-offset-2"
                              >
                                {invoice.trackingNumber}
                              </a>
                            </p>
                          ) : hasStoreShippingInfo ? (
                            <p>
                              예정일:{" "}
                              {data.shippingInfo?.estimatedDate
                                ? new Date(data.shippingInfo.estimatedDate).toLocaleDateString(
                                    "ko-KR",
                                  )
                                : "-"}
                            </p>
                          ) : (
                            <p className="text-muted-foreground">배송 정보: 준비 중</p>
                          )}
                          {data.shippingInfo?.deliveryRequest && (
                            <p>배송 요청사항: {data.shippingInfo.deliveryRequest}</p>
                          )}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                )}

                {!isAdmin && linkedDocs.length > 0 && (
                  <LinkedDocsCard
                    variant="transaction"
                    docs={linkedDocs}
                    description={linkedDocsDescription}
                  />
                )}

                {/* 요청사항 카드 */}
                {isAdmin && (
                  <Card
                    id="admin-stringing-request"
                    className={cn(
                      detailCardClass,
                      isAdmin && "col-span-12",
                      !isAdmin && "order-5",
                    )}
                  >
                    <CardHeader className={detailCardHeaderClass}>
                      <CardTitle
                        className={cn("flex items-center justify-between", detailCardTitleClass)}
                      >
                        <span>요청사항</span>
                        {isEditMode && <Edit3 className="h-4 w-4 text-muted-foreground" />}
                      </CardTitle>
                    </CardHeader>
                    <details className={cn("group bp-md:block", isAdmin && "!block")}>
                      <summary className={cn("mx-3 my-2 flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-3 py-2 text-ui-body-sm font-semibold text-foreground shadow-sm ring-1 ring-border/50 transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring bp-md:hidden [&::-webkit-details-marker]:hidden", isAdmin && "!hidden")}>
                        <span>요청사항</span>
                        <ChevronDown
                          className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
                          aria-hidden="true"
                        />
                      </summary>
                      <CardContent className={cn("hidden p-4 bp-sm:p-5 group-open:block bp-md:block", isAdmin && "!p-5 !block")}>
                        {editingRequirements ? (
                          <RequirementsEditForm
                            tone={isAdmin ? "admin" : "user"}
                            initial={data.stringDetails.requirements ?? ""}
                            resourcePath="/api/applications/stringing"
                            entityId={data.id}
                            onSuccess={() => {
                              mutate();
                              historyMutateRef.current?.();
                              setEditingRequirements(false);
                            }}
                            onCancel={() => setEditingRequirements(false)}
                          />
                        ) : data.stringDetails.requirements?.trim() ? (
                          <div className={cn("rounded-xl bg-muted/15 p-3 bp-sm:p-4", isAdmin && "!p-4")}>
                            <p className="whitespace-pre-wrap break-words leading-relaxed text-foreground">
                              {data.stringDetails.requirements}
                            </p>
                          </div>
                        ) : (
                          <AdminInlineEmpty>요청사항 없음</AdminInlineEmpty>
                        )}
                      </CardContent>
                    </details>
                    {!editingRequirements && isEditMode && (
                      <CardFooter className="flex justify-center bg-muted/20">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setEditingRequirements(true)}
                          className={cn("min-h-11 w-full border-border hover:bg-warning/10 bp-sm:w-auto dark:hover:bg-warning/15", isAdmin && "!w-auto")}
                        >
                          요청사항 수정
                        </Button>
                      </CardFooter>
                    )}
                  </Card>
                )}
              </div>

              <div className={detailColumnClass}>
                {/* 결제 정보 */}
                <Card
                  id="admin-stringing-payment"
                  className={cn(detailCardClass, isAdmin && "col-span-12 lg:col-span-6", !isAdmin && "order-3")}
                >
                  <CardHeader
                    className={cn(
                      detailCardHeaderClass,
                      "flex flex-row items-center justify-between space-y-0",
                      !isAdmin && "pb-2",
                    )}
                  >
                    <CardTitle
                      className={cn(
                        "text-ui-card-title font-medium flex items-center gap-2",
                        detailCardTitleClass,
                      )}
                    >
                      <CreditCard className={cn("h-5 w-5", detailIconClass)} />{" "}
                      결제 정보
                    </CardTitle>
                    <div className="flex items-center space-x-2">
                      {!isAdmin && (() => {
                        const pay = getPaymentStatusBadgeSpec(paymentStatusLabel);
                        return (
                          <Badge
                            variant={pay.variant}
                            className={cn(badgeBase, badgeSizeSm)}
                            aria-label={`결제 상태: ${paymentStatusLabel}`}
                          >
                            {paymentStatusLabel}
                          </Badge>
                        );
                      })()}
                      {isEditMode && <Edit3 className="h-4 w-4 text-muted-foreground" />}
                    </div>
                  </CardHeader>

                  <CardContent className={cn("p-4 bp-sm:p-5", isAdmin && "!p-5")}>
                    {isAdmin && data.paymentLifecycle && (
                      <details open={adminPaymentReview || undefined} className="mb-3 rounded-md border border-border">
                        <summary className="cursor-pointer rounded-sm px-3 py-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
                          결제 승인·업무 반영 근거
                        </summary>
                        <PaymentLifecycleSummary view={data.paymentLifecycle} admin />
                      </details>
                    )}
                    {editingPayment ? (
                      <PaymentEditForm
                        tone={isAdmin ? "admin" : "user"}
                        initialData={{
                          depositor: data.shippingInfo?.depositor || "",
                        }}
                        resourcePath="/api/applications/stringing"
                        entityId={data.id}
                        onSuccess={() => {
                          mutate(); // 상세 데이터 갱신
                          historyMutateRef.current?.(); // 처리 이력 컴포넌트 갱신
                          setEditingPayment(false); // 폼 닫기
                        }}
                        onCancel={() => setEditingPayment(false)}
                      />
                    ) : (
                      <div className="space-y-3">
                        {isAdmin ? (
                          <div className="grid grid-cols-2 gap-3 bp-xl:grid-cols-3">
                            <AdminCompactField
                              label={
                                isResolvedOrderLinkedApplication
                                  ? "교체서비스 금액 (주문 포함)"
                                  : "총 결제 금액"
                              }
                              className="rounded-xl bg-primary/5 p-4 ring-1 ring-primary/10"
                              value={`${totalPrice === null ? "금액 확인 중" : `${totalPrice.toLocaleString()}원`}`}
                              valueClassName={
                                isAdmin
                                  ? "font-semibold text-primary"
                                  : "font-semibold text-brand-highlight-ink"
                              }
                            />
                            <AdminCompactField
                              label="결제 상태"
                              value={(() => {
                                const pay = getPaymentStatusBadgeSpec(paymentStatusLabel);
                                return (
                                  <Badge
                                    variant={pay.variant}
                                    className={cn(badgeBase, badgeSizeSm)}
                                  >
                                    {paymentStatusLabel}
                                  </Badge>
                                );
                              })()}
                            />
                            <AdminCompactField
                              label="결제 방식"
                              value={
                                isResolvedOrderLinkedApplication && !paymentMethodForDisplay
                                  ? "부모 주문에서 확인"
                                  : getStringingPaymentMethodDisplayLabel(
                                      paymentMethodForDisplay,
                                      packageApplied,
                                    )
                              }
                            />
                          </div>
                        ) : (
                          <div className="space-y-3">
                            <div className="space-y-1 text-ui-body-sm text-foreground/80">
                              <p>
                                <span className="font-medium text-foreground">결제 문맥:</span>{" "}
                                <Badge
                                  variant={getWorkflowMetaBadgeSpec("application_linked").variant}
                                  className={cn(badgeBase, badgeSizeSm)}
                                >
                                  {paymentContextLabel}
                                </Badge>
                              </p>
                              <p>
                                <span className="font-medium text-foreground">결제수단:</span>{" "}
                                {getStringingPaymentMethodDisplayLabel(
                                  paymentMethodForDisplay,
                                  packageApplied,
                                )}
                              </p>
                            </div>
                            {shouldShowCustomerBankAccount && standaloneBankInfo && (
                              <div className="rounded-xl border border-border/70 bg-muted/20 px-3 py-2 text-ui-body-sm text-foreground/85">
                                <p className="font-semibold text-foreground">입금 계좌</p>
                                <p className="mt-1">
                                  {standaloneBankInfo.label} {standaloneBankInfo.account}
                                </p>
                                <p className="text-muted-foreground">
                                  예금주: {standaloneBankInfo.holder}
                                </p>
                                {standaloneDepositor && (
                                  <p className="text-muted-foreground">
                                    입금자명: {standaloneDepositor}
                                  </p>
                                )}
                              </div>
                            )}
                            <div className="space-y-1 text-ui-body-sm text-foreground/80">
                              <p>
                                서비스 금액{" "}
                                {serviceAmount === null
                                  ? "금액 확인 중"
                                  : `${serviceAmount.toLocaleString()}원`}
                              </p>
                              {packageApplied && <p>패키지 {packageUsedCount}회 사용</p>}
                            </div>
                            <div className={mypageDetailLayout.transactionTotalRow}>
                              <span className="text-ui-body-sm font-medium">
                                {transactionPaymentAmountTitle}
                              </span>
                              <strong className="text-ui-section-title tabular-nums">
                                {transactionPaymentAmountLabel}
                              </strong>
                            </div>
                          </div>
                        )}
                        {isAdmin && (
                          <details open={adminPaymentReview || undefined} className="group border-t border-border/60 py-1">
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
                                method={paymentMethodForDisplay}
                                bankKey={
                                  useStandaloneBankFallback
                                    ? (linkedPayment?.bank ?? data.shippingInfo?.bank ?? undefined)
                                    : (linkedPayment?.bank ?? undefined)
                                }
                                depositor={
                                  useStandaloneBankFallback
                                    ? (linkedPayment?.depositor ??
                                      data.shippingInfo?.depositor ??
                                      undefined)
                                    : (linkedPayment?.depositor ?? undefined)
                                }
                                isPackageApplied={packageApplied}
                                paymentProvider={linkedPayment?.provider}
                                easyPayProvider={linkedPayment?.easyPayProvider}
                                paymentStatus={paymentStatus}
                                lifecycleStatusLabel={data.paymentLifecycle ? paymentStatusLabel : undefined}
                                paymentTid={linkedPayment?.tid}
                                paymentCardDisplayName={linkedPayment?.cardDisplayName}
                                paymentCardCompany={linkedPayment?.cardCompany}
                                paymentCardLabel={linkedPayment?.cardLabel}
                                approvedAt={linkedPayment?.approvedAt ?? null}
                                paymentNiceSync={linkedPayment?.niceSync ?? null}
                                niceOrderId={linkedPayment?.rawSummary?.orderId ?? null}
                                showAdminPgDetails={isAdmin}
                              />
                              {canSyncStandaloneNicePayment && (
                                <AdminStringingNiceSync key={data.id} applicationId={data.id} mutate={mutate} />
                              )}
                              {isLinkedApplication && (
                                <p className="mt-2 border-l-2 border-primary/30 bg-primary/5 px-3 py-2 text-ui-body-sm leading-relaxed text-foreground/80">
                                  {isOrderLinkedApplication
                                    ? "주문 결제에 포함됨: 이 교체 작업의 결제는 연결 주문에서 처리합니다."
                                    : "대여 결제에 포함됨: 이 교체 작업의 결제는 연결 대여에서 처리합니다."}
                                </p>
                              )}
                            </div>
                          </details>
                        )}
                        {/* 패키지 사용 요약 */}
                        {isAdmin && data.packageInfo && (
                          <div
                            className={
                              data.packageInfo.applied
                                ? "border-l-2 border-primary/30 bg-primary/5 px-3 py-3 dark:bg-muted"
                                : "border-l-2 border-border bg-muted/20 px-3 py-3 dark:bg-background"
                            }
                          >
                            <div className="flex items-start gap-2">
                              <div className="mt-0.5 shrink-0">
                                <Ticket className="h-4 w-4 text-foreground" />
                              </div>
                              <div className="min-w-0 flex-1 text-ui-label leading-relaxed">
                                <div className={cn("mb-1 flex min-w-0 flex-col items-start gap-1.5 bp-sm:flex-row bp-sm:items-center bp-sm:gap-2", isAdmin && "!flex-row !items-center !gap-2")}>
                                  <span className="break-keep whitespace-normal font-semibold text-foreground">
                                    패키지 사용
                                  </span>
                                  <Badge
                                    variant="outline"
                                    className={cn(
                                      "whitespace-normal break-keep text-left leading-relaxed",
                                      data.packageInfo.applied
                                        ? "border-border text-foreground"
                                        : "border-border text-muted-foreground",
                                    )}
                                  >
                                    {data.packageInfo.applied
                                      ? "이번 신청에 패키지 적용"
                                      : "이번 신청에는 패키지 미사용"}
                                  </Badge>
                                </div>

                                {/* 본문 설명 */}
                                {data.packageInfo.applied ? (
                                  <p className="break-keep text-foreground">
                                    이번 신청에서 패키지{" "}
                                    <span className="font-semibold">
                                      {data.packageInfo.useCount}회
                                    </span>
                                    가 차감되었습니다.
                                  </p>
                                ) : (
                                  <p className="break-words text-muted-foreground">
                                    이 신청은 패키지 기준으로는{" "}
                                    <span className="font-semibold">
                                      {data.packageInfo.useCount}회
                                    </span>
                                    에 해당하지만, 실제로 패키지는 사용되지 않았습니다.
                                  </p>
                                )}

                                {/* 패스 정보가 있는 경우에만 상세 숫자 표시 */}
                                {data.packageInfo.passId && (
                                  <div className="mt-2 flex flex-wrap gap-2 text-ui-body-sm text-foreground/75 [&>span]:break-keep">
                                    {data.packageInfo.passTitle && (
                                      <span className="font-medium">
                                        {data.packageInfo.passTitle}
                                      </span>
                                    )}
                                    {typeof data.packageInfo.packageSize === "number" && (
                                      <span>총 {data.packageInfo.packageSize}회</span>
                                    )}
                                    {typeof data.packageInfo.usedCount === "number" && (
                                      <span>사용 {data.packageInfo.usedCount}회</span>
                                    )}
                                    {typeof data.packageInfo.remainingCount === "number" && (
                                      <span>잔여 {data.packageInfo.remainingCount}회</span>
                                    )}
                                    {data.packageInfo.expiresAt && (
                                      <span>
                                        만료일{" "}
                                        {new Date(data.packageInfo.expiresAt).toLocaleDateString(
                                          "ko-KR",
                                        )}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        )}

                        {/* 패키지 사용 카드 아래에 차감 이력 표시 */}
                        {isAdmin &&
                          data.packageConsumptions &&
                          data.packageConsumptions.length > 0 && (
                            <div className="mt-3 border-t border-dashed border-border bg-muted/20 px-3 py-2 text-ui-label text-foreground/60 dark:bg-muted/30">
                              <div className={cn("mb-1 flex flex-col gap-1 bp-sm:flex-row bp-sm:items-center bp-sm:justify-between", isAdmin && "!flex-row !items-center !justify-between")}>
                                <div className="flex items-center gap-1 break-keep">
                                  <Clock className="h-3.5 w-3.5 text-foreground" />
                                  <span className="font-semibold">패키지 차감 이력</span>
                                </div>
                                <span className="text-ui-body-sm text-foreground/75">
                                  총 {totalPackageConsumed}회
                                </span>
                              </div>
                              <ul className="space-y-1.5">
                                {data.packageConsumptions.map((c) => (
                                  <li
                                    key={c.id}
                                    className={cn("flex flex-col gap-0.5 bp-sm:flex-row bp-sm:items-center bp-sm:justify-between", isAdmin && "!flex-row !items-center !justify-between")}
                                  >
                                    <span className="text-ui-body-sm text-foreground/75">
                                      {new Date(c.usedAt).toLocaleString("ko-KR", {
                                        dateStyle: "short",
                                        timeStyle: "short",
                                      })}
                                    </span>
                                    <span className="text-ui-label font-medium text-primary">
                                      {c.count ?? 1}회 사용
                                      {c.reverted && (
                                        <span className="ml-1 text-ui-label text-destructive">
                                          (복원됨)
                                        </span>
                                      )}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                      </div>
                    )}
                  </CardContent>

                  {!editingPayment && isEditMode && (
                    <CardFooter className="flex justify-center bg-muted/20">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setEditingPayment(true)}
                        className={cn("min-h-11 w-full border-border hover:bg-muted bp-sm:w-auto", isAdmin && "!w-auto")}
                      >
                        결제 정보 수정
                      </Button>
                    </CardFooter>
                  )}
                </Card>

                {!isAdmin && packageApplied && (
                  <Card className={cn(detailCardClass, "order-2")}>
                    <CardHeader className={detailCardHeaderClass}>
                      <CardTitle
                        className={cn(
                          "flex items-center gap-2 text-ui-card-title font-medium",
                          detailCardTitleClass,
                        )}
                      >
                        <Ticket className={cn("h-5 w-5", detailIconClass)} />
                        패키지 사용 내역
                      </CardTitle>
                      <CardDescription>이번 이용에 패키지 이용권이 사용되었습니다.</CardDescription>
                    </CardHeader>
                    <CardContent className={cn("space-y-3 p-4 bp-sm:p-5", isAdmin && "!p-5")}>
                      <div className="rounded-xl border border-border/60 bg-muted/15 p-3 text-ui-body-sm text-foreground/80">
                        <p className="font-semibold text-foreground">
                          사용 {packageUsedCount}회
                          {typeof packageRemainingCount === "number"
                            ? ` · 남은 ${packageRemainingCount}회`
                            : ""}
                        </p>
                        <p className="mt-1">
                          {packageRemainingCount === 0
                            ? "이번 이용으로 패키지를 모두 사용했습니다."
                            : `이번 이용에 패키지 ${packageUsedCount}회가 차감되었습니다.`}
                        </p>
                      </div>
                      <Button asChild variant="outline" size="sm" className={cn("min-h-11 w-full bp-sm:w-auto", isAdmin && "!w-auto")}>
                        <Link href="/mypage?tab=passes">패키지 관리로 이동</Link>
                      </Button>
                    </CardContent>
                  </Card>
                )}

                {/* 고객 정보 */}
                {isAdmin && (
                  <Card className={cn(detailCardClass, "col-span-12 lg:col-span-6")}>
                    <CardHeader className={detailCardHeaderClass}>
                      <CardTitle
                        className={cn("flex items-center justify-between", detailCardTitleClass)}
                      >
                        <div className="flex items-center space-x-2">
                          <User className={cn("h-5 w-5", detailIconClass)} />
                          <span>고객 정보</span>
                        </div>
                        {isEditMode && <Edit3 className="h-4 w-4 text-muted-foreground" />}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className={cn("p-4 bp-sm:p-5", isAdmin && "!p-5")}>
                      {editingCustomer ? (
                        <CustomerEditForm
                          tone={isAdmin ? "admin" : "user"}
                          initialData={{
                            name: data.customer.name ?? "이름 미입력",
                            email: data.customer.email ?? "이메일 미입력",
                            phone: data.customer?.phone ?? "전화번호 미입력",
                            address: data.customer?.address ?? "주소 미입력",
                            addressDetail: data.customer?.addressDetail ?? "상세 주소 미입력",
                            postalCode: data.customer?.postalCode ?? "우편번호 미입력",
                          }}
                          resourcePath="/api/applications/stringing"
                          entityId={data.id}
                          onSuccess={() => {
                            mutate(); // 상세 데이터 갱신
                            historyMutateRef.current?.(); // 이력 갱신
                            setEditingCustomer(false); // 폼 닫기
                          }}
                          onCancel={() => setEditingCustomer(false)}
                        />
                      ) : (
                        <div className={cn("grid grid-cols-1 gap-3 bp-md:grid-cols-2", isAdmin && "!grid-cols-2")}>
                          <AdminCompactField
                            label="이름"
                            value={data.customer.name}
                            emptyValue="이름 미등록"
                          />
                          <AdminCompactField
                            label="이메일"
                            value={data.customer.email}
                            emptyValue="이메일 미등록"
                            valueClassName="break-all"
                          />
                          <AdminCompactField
                            label="전화번호"
                            value={data.customer?.phone}
                            emptyValue="전화번호 미등록"
                          />
                          <AdminCompactField
                            label={customerAddressLabel}
                            value={
                              customerAddressValue && customerAddressValue !== "정보 없음" ? (
                                <>
                                  <span>{customerAddressValue}</span>
                                  {!isVisit && data.customer?.addressDetail ? (
                                    <span className="mt-1 block text-foreground/80">
                                      {data.customer.addressDetail}
                                    </span>
                                  ) : null}
                                  {customerAddressSubValue ? (
                                    <span className="mt-1 block text-foreground/70">
                                      {customerAddressSubLabel}: {customerAddressSubValue}
                                    </span>
                                  ) : null}
                                </>
                              ) : null
                            }
                            emptyValue="주소 미등록"
                            className={cn("bp-md:col-span-2", isAdmin && "!col-span-2")}
                          />
                        </div>
                      )}
                    </CardContent>

                    {!editingCustomer && isEditMode && (
                      <CardFooter className="pt-2 flex justify-center bg-muted/20">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setEditingCustomer(true)}
                          className={cn("min-h-11 w-full border-border hover:bg-muted bp-sm:w-auto", isAdmin && "!w-auto")}
                        >
                          고객 정보 수정
                        </Button>
                      </CardFooter>
                    )}
                  </Card>
                )}
              </div>
            </div>
            {!isAdmin && !userNextTodo?.ctaLabel && (
              <div className="flex justify-end">
                <ServiceReviewCTA
                  applicationId={data.id}
                  status={data.status}
                  userConfirmedAt={data.userConfirmedAt ?? null}
                  className="min-h-11 w-full whitespace-normal break-keep bp-sm:w-auto"
                />
              </div>
            )}

            {!isAdmin && canUserRequestCancel && (
              <section className={mypageDetailLayout.managementSection}>
                <div className="min-w-0">
                  <h3 className="text-ui-card-title font-medium text-foreground">서비스 관리</h3>
                  <p className="mt-1 break-keep text-ui-body-sm text-muted-foreground">
                    교체서비스 신청 취소가 필요한 경우 취소 요청을 접수할 수 있습니다.
                  </p>
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={handleOpenCancelDialog}
                  disabled={isPending}
                  className="mt-4 min-h-11 w-full shrink-0 whitespace-normal break-keep bp-sm:mt-0 bp-sm:w-auto"
                >
                  취소 요청
                </Button>
              </section>
            )}

            {/* 관리자 전용 운송장 정보 카드 */}
            <div className={cn("mt-6 space-y-4 bp-sm:mt-8 bp-sm:space-y-6", isAdmin && "!mt-8 !space-y-6")}>
              {isAdmin && !isLinkedApplication && (
                <Card id="admin-stringing-shipping" className={cn(detailCardClass, "mb-8")}>
                  <CardHeader
                    className={cn(detailCardHeaderClass, "flex flex-row flex-wrap items-center gap-2")}
                  >
                    <Truck className="h-5 w-5 text-foreground" />
                    <CardTitle className="text-ui-card-title font-medium">
                      라켓 발송·완성 라켓 배송 정보
                    </CardTitle>
                    {canShowAdminShippingAction && (
                      <div className="ml-auto">
                        <Button
                          asChild
                          variant="outline"
                          size="sm"
                          className="h-9 w-auto whitespace-nowrap border-border bg-card hover:bg-muted"
                        >
                          <Link href={`/admin/applications/stringing/${data.id}/shipping-update`}>
                            <Truck className="mr-1 h-4 w-4" />
                            {adminShippingActionLabel}
                          </Link>
                        </Button>
                      </div>
                    )}
                  </CardHeader>

                  <CardContent className="grid gap-4 p-4 lg:grid-cols-2">
                    {/* 자가 발송(사용자 → 매장) */}
                    <div className={cn("border-l-2 border-border bg-background/60 px-3 py-3 bp-sm:px-4", isAdmin && "!px-4")}>
                      <p className="text-ui-body-sm font-semibold text-foreground">
                        고객 발송 라켓
                      </p>
                      <p className="mt-1 text-ui-label text-foreground/75">
                        라켓 발송 운송장과 라켓 입고 확인에 필요한 정보를 확인합니다.
                      </p>
                      {data.shippingInfo?.selfShip?.trackingNo ? (
                        <div className="mt-2 space-y-1 text-ui-body-sm text-foreground">
                          <p>택배사: {getCourierLabel(data.shippingInfo.selfShip.courier)}</p>
                          <p>
                            운송장:
                            <a
                              href={
                                buildTrackingUrl(
                                  data.shippingInfo.selfShip.courier,
                                  data.shippingInfo.selfShip.trackingNo,
                                ) ?? "#"
                              }
                              target="_blank"
                              rel="noreferrer"
                              className="underline underline-offset-2"
                            >
                              {data.shippingInfo.selfShip.trackingNo}
                            </a>
                          </p>
                          <p>
                            발송일:{" "}
                            {data.shippingInfo.selfShip.shippedAt
                              ? new Date(data.shippingInfo.selfShip.shippedAt).toLocaleDateString(
                                  "ko-KR",
                                )
                              : "-"}
                          </p>
                        </div>
                      ) : (
                        <AdminInlineEmpty className="mt-2">
                          {isVisit ? "매장 방문 접수" : !inboundRequired ? "별도 발송 불필요" : isAdminApplicationClosed ? "등록된 발송 기록 없음" : "라켓 발송 운송장 미등록"}
                        </AdminInlineEmpty>
                      )}
                    </div>

                    {/* 매장 발송(매장 → 사용자) */}
                    <div className={cn("border-l-2 border-border bg-background/60 px-3 py-3 bp-sm:px-4", isAdmin && "!px-4")}>
                      <p className="text-ui-body-sm font-semibold text-foreground">
                        완성 라켓 배송·수령 정보
                      </p>
                      {hasAdminShippingConflict && (
                        <p className="mt-2 text-sm text-warning">{adminShippingConflictMessage}</p>
                      )}
                      {hasRegisteredAdminShipping || invoice?.shippedAt ? (
                        <div className="mt-2 space-y-1 text-ui-body-sm text-foreground">
                          {(adminFulfillmentMethod === "courier" || hasAdminShippingConflict) && invoice?.trackingNumber ? (
                            <>
                              <p>택배사: {getCourierLabel(invoice.courier)}</p>
                              <p>
                                운송장:
                                <a
                                  href={
                                    buildTrackingUrl(invoice.courier, invoice.trackingNumber) ??
                                    undefined
                                  }
                                  target="_blank"
                                  rel="noreferrer"
                                  className="underline underline-offset-2"
                                >
                                  {invoice.trackingNumber}
                                </a>
                              </p>
                              <p>
                                발송일:{" "}
                                {invoice.shippedAt
                                  ? new Date(invoice.shippedAt).toLocaleDateString("ko-KR")
                                  : "-"}
                              </p>
                            </>
                          ) : (
                            <>
                              <p>
                                배송 방식:{" "}
                                {adminShippingMethod
                                  ? orderShippingMethodLabel(adminShippingMethod)
                                  : "미입력"}
                              </p>
                              <p>
                                예정일:{" "}
                                {data.shippingInfo?.estimatedDate
                                  ? new Date(data.shippingInfo.estimatedDate).toLocaleDateString(
                                      "ko-KR",
                                    )
                                  : "-"}
                              </p>
                              <p className="text-ui-label text-foreground/75">
                                {isAdminApplicationClosed || hasAdminShippingConflict
                                  ? null
                                  : adminFulfillmentMethod === "visit"
                                    ? data.shippingInfo?.estimatedDate ? null : "방문 수령 예정일 미등록"
                                    : adminFulfillmentMethod === "courier"
                                      ? "완성 라켓 운송장 미등록"
                                      : adminFulfillmentMethod === "quick"
                                        ? null
                                        : "완성 라켓 배송 방식 확인이 필요합니다."}
                              </p>
                            </>
                          )}
                        </div>
                      ) : (
                        <AdminInlineEmpty className="mt-2">
                          {isAdminApplicationClosed
                            ? "등록된 배송·수령 기록 없음"
                            : adminFulfillmentMethod === "visit"
                              ? "방문 수령 정보 미등록"
                              : "완성 라켓 배송·수령 정보 미등록"}
                        </AdminInlineEmpty>
                      )}
                    </div>
                  </CardContent>
                </Card>
              )}

              {isAdmin && applicationId && (
                <div className="mt-6">
                  <AdminInternalNotesCard
                    targetType="stringingApplication"
                    targetId={applicationId}
                    readOnly={readOnly}
                  />
                </div>
              )}
              {/* 처리 이력 */}
              {isAdmin && applicationId && (
                <div id="admin-stringing-history" className="mt-6">
                    <div>
                      <span className="font-medium text-foreground">최근 처리 이력:</span>{" "}
                      {latestProcessingHistoryStatusLabel} · {latestProcessingDate}
                      {latestProcessingHistory?.description ? (
                        <span className="ml-2 text-muted-foreground">
                          {latestProcessingHistory.description}
                        </span>
                      ) : null}
                    </div>
                  <StringingApplicationHistory
                    applicationId={applicationId}
                    isAdmin={isAdmin}
                    onHistoryMutate={(mutateFn) => {
                      historyMutateRef.current = mutateFn;
                    }}
                  />
                </div>
              )}
            </div>
        </div>
      </StringingDetailShell>

      {isAdmin && !readOnly && (
        <AdminConfirmDialog
          open={isApproveCancelDialogOpen}
          title="취소 요청을 승인할까요?"
          description={
            "고객의 교체서비스 신청 취소 요청을 승인합니다.\n연결된 주문·패키지 사용 이력·결제 상태에 영향을 줄 수 있으므로 연결 문서와 결제 상태를 먼저 확인해주세요.\n처리 후 신청 상태가 변경되며, 관련 처리 이력에 남습니다."
          }
          severity="danger"
          confirmText="취소 승인"
          onOpenChange={setIsApproveCancelDialogOpen}
          onConfirm={() => {
            void handleAdminApproveCancel();
          }}
          onCancel={() => setIsApproveCancelDialogOpen(false)}
          eventKey="admin-stringing-cancel-approve-confirm"
          eventMeta={{ applicationId: data?.id ?? applicationId }}
        />
      )}

      {/* 관리자: 취소 요청 거절 모달 */}
      {isAdmin && !readOnly && (
        <Dialog
          open={isRejectDialogOpen}
          onOpenChange={(open) => {
            setIsRejectDialogOpen(open);
            if (!open) {
              setRejectReason("");
            }
          }}
        >
          <DialogContent className="max-w-md">
            <DialogTitle className="text-ui-card-title font-medium">
              취소 요청을 거절할까요?
            </DialogTitle>
            <p className="mt-2 text-ui-body-sm text-foreground/80">
              고객의 교체서비스 신청 취소 요청을 거절합니다. 신청은 기존 처리 흐름을 유지하며,
              필요한 경우 거절 사유를 남겨 처리 이력으로 관리할 수 있습니다.
            </p>

            <div className="mt-4 space-y-2">
              <label className="block text-ui-body-sm font-medium text-foreground">
                거절 사유 (선택 입력)
              </label>
              <textarea
                className="mt-1 w-full min-h-[90px] rounded-md border border-input bg-background px-3 py-2 text-ui-body-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                placeholder="예: 이미 작업이 진행되어 취소가 불가능한 상태입니다."
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
              />
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setIsRejectDialogOpen(false)}
                disabled={isRejectSubmitting}
              >
                닫기
              </Button>
              <Button
                variant="destructive"
                onClick={handleConfirmRejectCancel}
                disabled={isRejectSubmitting}
              >
                {isRejectSubmitting ? "처리 중..." : "거절 확정"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* 관리자: 신청 직접 취소 모달 */}
      {isAdmin && !readOnly && (
        <Dialog
          open={isAdminCancelDialogOpen}
          onOpenChange={(open) => {
            setIsAdminCancelDialogOpen(open);
            if (!open) {
              setAdminCancelReason("");
            }
          }}
        >
          <DialogContent className="max-w-md">
            <DialogTitle className="text-ui-card-title font-medium">
              신청을 직접 취소할까요?
            </DialogTitle>
            <p className="mt-2 text-ui-body-sm text-foreground/80">
              고객 취소 요청 없이 관리자가 단독 교체서비스 신청을 취소합니다. 취소 후 신청 상태는
              취소로 변경되며 처리 이력에 사유가 남습니다.
            </p>
            <p className="mt-2 text-ui-body-sm text-foreground/80">
              카드/NICEPAY 결제완료 건은 취소 처리 시 결제사 취소가 함께 진행됩니다. 결제사 취소에
              실패하면 신청 상태는 변경되지 않습니다.
            </p>
            <p className="mt-1 text-ui-body-sm text-foreground/80">
              무통장 결제완료 건은 관리자 확인 후 결제취소 상태로 전환됩니다.
            </p>
            {packageApplied && (
              <p className="mt-1 text-ui-body-sm text-foreground/80">
                패키지 사용 신청은 취소 처리 시 사용 회차 복원 기준으로 처리됩니다.
              </p>
            )}

            <div className="mt-4 space-y-2">
              <label className="block text-ui-body-sm font-medium text-foreground">
                취소 사유 <span className="text-destructive">*</span>
              </label>
              <textarea
                className="mt-1 w-full min-h-[100px] rounded-md border border-input bg-background px-3 py-2 text-ui-body-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                placeholder="예: 고객과 유선 확인 후 신청 취소 처리"
                value={adminCancelReason}
                onChange={(e) => setAdminCancelReason(e.target.value)}
              />
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setIsAdminCancelDialogOpen(false)}
                disabled={isAdminCancelSubmitting}
              >
                닫기
              </Button>
              <Button
                variant="destructive"
                onClick={handleConfirmAdminCancel}
                disabled={isAdminCancelSubmitting || adminCancelReason.trim().length === 0}
              >
                {isAdminCancelSubmitting ? "처리 중..." : "신청 직접 취소"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      <CancelStringingDialog
        open={isCancelDialogOpen}
        onOpenChange={setIsCancelDialogOpen}
        onConfirm={handleConfirmCancelRequest}
        isSubmitting={isPending}
        needsRefundAccount={needsCancelRefundAccount}
        noRefundAccountMessage={noCancelRefundAccountMessage}
      />
    </main>
  );
}

const getCustomerStringingStatusBadgeSpec = (status?: string | null) => {
  const raw = String(status ?? "").trim();
  const normalized = raw.toLowerCase();

  if (raw === "승인" || normalized === "approved") {
    return getApplicationStatusBadgeSpec("작업 대기");
  }

  if (raw === "거절" || normalized === "rejected") {
    return getApplicationStatusBadgeSpec("취소");
  }

  if (raw.includes("환불") || normalized === "refunded" || normalized === "refund_completed") {
    return getApplicationStatusBadgeSpec("취소");
  }

  if (raw === "검토중") {
    return getApplicationStatusBadgeSpec("검토 중");
  }

  if (raw === "작업중") {
    return getApplicationStatusBadgeSpec("작업 중");
  }

  if (raw === "작업완료") {
    return getApplicationStatusBadgeSpec("교체완료");
  }

  return getApplicationStatusBadgeSpec(raw);
};

const isBankTransferMethod = (method?: string | null) => {
  const normalized = String(method ?? "")
    .trim()
    .toLowerCase();
  return (
    normalized.includes("무통장") ||
    normalized.includes("bank") ||
    normalized.includes("deposit") ||
    normalized === "virtual_account"
  );
};

const isWaitingPaymentStatus = (status?: string | null) => {
  const normalized = String(status ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");
  return ["결제대기", "입금확인대기", "waiting", "pending", "ready", "unpaid"].some((keyword) =>
    normalized.includes(keyword),
  );
};
