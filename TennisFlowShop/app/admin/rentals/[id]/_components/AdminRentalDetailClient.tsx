"use client";

import type { PaymentLifecycleView } from "@/lib/payments/payment-lifecycle-view";
import { PaymentLifecycleSummary } from "@/components/payments/PaymentLifecycleSummary";

import AdminRentalHistory from "@/app/admin/rentals/_components/AdminRentalHistory";
import {
  derivePaymentStatus,
  deriveShippingStatus,
  getRentalOverdueDays,
} from "@/app/features/rentals/utils/status";
import AdminCancelRequestCard from "@/components/admin/AdminCancelRequestCard";
import { AdminInfoGrid, AdminInfoItem } from "@/components/admin/AdminInfoGrid";
import AdminInternalNotesCard from "@/components/admin/AdminInternalNotesCard";
import { PortfolioDemoDataBadge } from "@/components/admin/PortfolioDemoDataBadge";
import AdminPageShell from "@/components/admin/AdminPageShell";
import { adminSurface, adminTypography } from "@/components/admin/admin-typography";
import AsyncState from "@/components/system/AsyncState";
import { AdminSemanticBadge as Badge } from "@/components/admin/AdminSemanticBadge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { runAdminActionWithToast } from "@/lib/admin/adminActionHelpers";
import { adminFetcher, adminMutator, ensureAdminMutationSucceeded } from "@/lib/admin/adminFetcher";
import { APPLICATION_STATUSES, type ApplicationStatus } from "@/lib/application-status";
import {
  badgeBase,
  badgeSizeSm,
  getApplicationStatusBadgeSpec,
  getPaymentStatusBadgeSpec,
  getRentalStatusBadgeSpec,
} from "@/lib/badge-style";
import { buildAdminCancelRequestView } from "@/lib/cancel-request/admin-cancel-request-view";
import { getRefundBankLabel } from "@/lib/cancel-request/refund-account";
import { racketBrandLabel, stringColorLabel } from "@/lib/constants";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import { formatGaugeLabel } from "@/lib/formatGaugeLabel";
import { hasRentalStringingService, isRentalStringingComplete } from "@/lib/rental-stringing-flow";
import { getCourierDisplayName } from "@/lib/shipping/courier-map";
import { shortenId } from "@/lib/shorten";
import {
  getCommonApplicationStatusLabel,
  getCommonRentalStatusLabel,
} from "@/lib/status-labels/base";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  ArrowLeft,
  Copy,
  Package,
  Truck,
  Wrench,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useRef, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import useSWR, { useSWRConfig } from "swr";

const won = (n: number) => (n || 0).toLocaleString("ko-KR") + "원";

const rentalStatusLabels: Record<string, string> = {
  pending: "대기중",
  paid: "인도 대기",
  out: "대여중",
  rented: "대여중",
  returned: "반납완료",
  overdue: "연체",
  canceled: "취소됨",
  cancelled: "취소됨",
};

const courierTrackUrl: Record<string, (no: string) => string> = {
  cj: (no) => `https://trace.cjlogistics.com/web/detail.jsp?slipno=${encodeURIComponent(no)}`,
  post: (no) =>
    `https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1=${encodeURIComponent(no)}`,
  logen: (no) => `https://www.ilogen.com/m/personal/trace/${encodeURIComponent(no)}`,
  hanjin: (no) =>
    `https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&wblnum=${encodeURIComponent(no)}`,
};

// 날짜 포맷 보조
const fmt = (v?: string | Date | null) => (v ? new Date(v).toLocaleString() : "-");

const rentalHistoryActionLabels: Record<string, string> = {
  paid: "결제 확인",
  out: "수령 확인 / 대여 시작",
  returned: "반납 완료",
  "cancel-request": "취소 요청",
  "cancel-approved": "취소 승인",
  "cancel-rejected": "취소 거절",
  "cancel-withdrawn": "취소 철회",
  "deposit-refund-completed": "보증금 환불 완료",
  "deposit-refund-cleared": "보증금 수동 환불 기록 정정",
};

function getRentalHistoryActorLabel(actor?: { role?: string; id?: string } | null) {
  if (!actor?.role) return "이력에 처리자 정보 없음";
  if (actor.role === "admin") return "관리자";
  if (actor.role === "user") return "고객";
  if (actor.role === "system") return "시스템";
  return actor.role;
}

const fetcher = (url: string) => authenticatedSWRFetcher<any>(url);

const AdminConfirmDialog = dynamic(() => import("@/components/admin/AdminConfirmDialog"), {
  loading: () => null,
});

type RentalPendingAction =
  | "approveCancel"
  | "rejectCancel"
  | "confirmPayment"
  | "out"
  | "return"
  | "refundMark"
  | "refundClear";
type RentalDetailTab = "work" | "payment" | "history";

const rentalSteps = ["결제 대기", "인도 대기", "대여 중", "반납 완료"];
const detailColumns = "grid min-w-0 items-start gap-4 admin-md:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]";
const tabPanel = "min-w-0 [overflow-wrap:anywhere] data-[state=inactive]:hidden motion-safe:data-[state=active]:animate-in motion-safe:fade-in-0 duration-150";
const tabTrigger = "min-h-11 grow-0 rounded-none border-b-2 border-transparent px-1.5 sm:px-3 data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-primary data-[state=active]:shadow-none";

export default function AdminRentalDetailClient({ readOnly = false }: { readOnly?: boolean }) {
  const params = useParams<{ id: string }>();
  const id = params?.id ?? "";
  const [tab, setTab] = useState<RentalDetailTab>("work");
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const workflowHeading = useRef<HTMLHeadingElement>(null);
  const actionLock = useRef(false);
  const openConfirmation = (action: RentalPendingAction) => {
    dialogTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPendingAction(action);
  };
  const [confirming, setConfirming] = useState(false);
  const [isSyncingNice, setIsSyncingNice] = useState(false);
  const [isUpdatingApplicationStatus, setIsUpdatingApplicationStatus] = useState(false);

  const { data, error, isLoading, mutate } = useSWR(
    id ? `/api/admin/rentals/${id}` : null,
    fetcher,
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );
  const isVisitPickup = data?.servicePickupMethod === "SHOP_VISIT";
  const { mutate: mutateRelated } = useSWRConfig();
  const refreshRental = async () => {
    await Promise.all([
      mutate(),
      mutateRelated((key) => typeof key === "string" && key.startsWith(`/api/admin/rentals/${id}/history?`)),
    ]);
  };

  const [busyAction, setBusyAction] = useState<RentalPendingAction | null>(null);
  const [pendingAction, setPendingAction] = useState<RentalPendingAction | null>(null);

  const isBusy = busyAction !== null;
  // 무통장 결제완료 처리: created → paid 전이
  const onConfirmPayment = async () => {
    if (confirming) return;
    setConfirming(true);
    try {
      const result = await runAdminActionWithToast({
        action: async () => {
          const json = await adminMutator<{ ok?: boolean; message?: string }>(
            `/api/admin/rentals/${id}/payment/confirm`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
            },
          );
          ensureAdminMutationSucceeded(json, "결제완료 처리 실패");
          return json;
        },
        successMessage: "결제완료로 상태 변경",
        fallbackErrorMessage: "결제완료 처리 실패",
      });
      if (result) await refreshRental();
    } finally {
      setConfirming(false);
    }
  };

  const onToggleRefund = async (mark: boolean) => {
    await runAdminActionWithToast({
      action: async () => {
        const json = await adminMutator<{ ok?: boolean; message?: string }>(
          `/api/admin/rentals/${id}/deposit/refund`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: mark ? "mark" : "clear" }),
          },
        );
        ensureAdminMutationSucceeded(json, "처리 실패");
        return json;
      },
      successMessage: mark
        ? data?.paymentProvider === "nicepay"
          ? "NICE 보증금 부분취소 완료"
          : "무통장 보증금 수동 환불 완료 기록 완료"
        : "무통장 보증금 수동 환불 기록 정정 완료",
      fallbackErrorMessage: "처리 실패",
    });
    await refreshRental();
  };

  const onOut = async () => {
    await runAdminActionWithToast({
      action: () => adminMutator(`/api/admin/rentals/${id}/out`, { method: "POST" }),
      successMessage: isVisitPickup ? "방문 수령 처리 완료" : "대여 시작 처리 완료",
      fallbackErrorMessage: "처리 실패",
    });
    await refreshRental();
  };

  const onReturn = async () => {
    const result = await runAdminActionWithToast({
      action: () => adminMutator(`/api/admin/rentals/${id}/return`, { method: "POST" }),
      successMessage: "반납 처리 완료",
      fallbackErrorMessage: "처리 실패",
    });
    if (result) await refreshRental();
  };

  const onUpdateApplicationStatus = async (nextStatus: ApplicationStatus) => {
    if (!nextStatus || isUpdatingApplicationStatus) return;
    setIsUpdatingApplicationStatus(true);
    try {
      await runAdminActionWithToast({
        action: async () => {
          const json = await adminMutator<{ ok?: boolean; message?: string }>(
            `/api/admin/linked-flows/rental-stringing/${id}/application-status`,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ status: nextStatus }),
            },
          );
          ensureAdminMutationSucceeded(json, "교체 작업 상태 변경 실패");
          return json;
        },
        successMessage: `교체 작업 상태를 ${nextStatus}(으)로 변경했습니다.`,
        fallbackErrorMessage: "교체 작업 상태 변경 실패",
      });
      await refreshRental();
    } finally {
      setIsUpdatingApplicationStatus(false);
    }
  };

  const onSyncNicePayment = async () => {
    if (!id || isSyncingNice) return;
    setIsSyncingNice(true);
    try {
      const json = await adminMutator<{ success?: boolean; error?: string }>(
        `/api/admin/payments/nice/rental/sync/${id}`,
        { method: "POST" },
      );
      if (!json?.success) {
        throw new Error(json?.error || "PG 상태 재동기화에 실패했습니다.");
      }
      await refreshRental();
      showSuccessToast("NicePay 상태 재동기화를 완료했습니다.");
    } catch (error: any) {
      showErrorToast(error?.message || "PG 상태 재동기화 중 오류가 발생했습니다.");
    } finally {
      setIsSyncingNice(false);
    }
  };

  // 대여 취소 요청 승인
  const onApproveCancel = async () => {
    const result = await runAdminActionWithToast({
      action: async () => {
        const json = await adminMutator<{
          ok?: boolean;
          detail?: string;
          message?: string;
        }>(`/api/admin/rentals/${id}/cancel-approve`, { method: "POST" });
        ensureAdminMutationSucceeded(json, "취소 요청 승인에 실패했습니다.");
        return json;
      },
      successMessage: "대여 취소 요청을 승인했습니다.",
      fallbackErrorMessage: "취소 요청 승인에 실패했습니다.",
    });
    if (result) await refreshRental();
  };

  // 대여 취소 요청 거절
  const onRejectCancel = async () => {
    const result = await runAdminActionWithToast({
      action: async () => {
        const json = await adminMutator<{
          ok?: boolean;
          detail?: string;
          message?: string;
        }>(`/api/admin/rentals/${id}/cancel-reject`, { method: "POST" });
        ensureAdminMutationSucceeded(json, "취소 요청 거절에 실패했습니다.");
        return json;
      },
      successMessage: "대여 취소 요청을 거절했습니다.",
      fallbackErrorMessage: "취소 요청 거절에 실패했습니다.",
    });
    if (result) await refreshRental();
  };

  const formatDate = (dateString: string | null | undefined) => {
    if (!dateString) return "날짜 없음";
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return "유효하지 않은 날짜";
    return new Intl.DateTimeFormat("ko-KR", {
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  };

  const fmtDateOnly = (v?: string | Date | null) =>
    v ? new Date(v).toLocaleDateString("ko-KR") : "-";

  const servicePickupMethod = (data?.servicePickupMethod ?? null) as
    "SELF_SEND" | "COURIER_VISIT" | "SHOP_VISIT" | null;
  const pickupMethodLabel =
    data?.pickupMethodLabel ??
    (isVisitPickup
      ? "방문 수령"
      : servicePickupMethod === "COURIER_VISIT"
        ? "자가 발송(택배)"
        : "택배 발송");

  const pendingDialogConfig =
    pendingAction === "approveCancel"
      ? {
          title: "대여 취소 요청을 승인할까요?",
          description:
            "고객의 대여 취소 요청을 승인합니다. 결제 수단에 따라 PG 취소 또는 환불 처리가 함께 진행될 수 있으며, 처리 후 상태가 변경됩니다. 보증금/환불 정보와 인도 상태, 결제 상태를 먼저 확인해주세요.",
          confirmText: "취소 승인",
          eventKey: "admin-rental-detail-cancel-approve-confirm",
          eventMeta: { rentalId: id, currentStatus: data?.status },
        }
      : pendingAction === "rejectCancel"
        ? {
            title: "대여 취소 요청을 거절할까요?",
            description:
              "고객의 대여 취소 요청을 거절합니다. 대여 주문은 기존 처리 흐름을 유지하며, 필요한 경우 거절 사유를 남겨 운영 이력으로 관리해주세요.",
            confirmText: "취소 거절",
            eventKey: "admin-rental-detail-cancel-reject-confirm",
            eventMeta: { rentalId: id, currentStatus: data?.status },
          }
        : pendingAction === "confirmPayment"
          ? {
              title: "결제 완료 처리할까요?",
              description:
                "무통장 대여 주문의 결제 상태를 결제완료(paid)로 변경합니다. 입금 여부를 확인한 뒤 진행해주세요.",
              confirmText: "결제 완료 처리",
              eventKey: "admin-rental-detail-payment-confirm",
              eventMeta: { rentalId: id, currentStatus: data?.status },
            }
          : pendingAction === "out"
            ? {
                title: isVisitPickup ? "방문 수령 처리할까요?" : "수령 확인 후 대여를 시작할까요?",
                description: isVisitPickup
                  ? "방문 수령 확인 시점부터 대여 기간과 반납 예정일이 계산됩니다."
                  : "고객 수령 확인 시점부터 대여 기간과 반납 예정일이 계산됩니다.",
                confirmText: isVisitPickup ? "방문 수령 처리" : "수령 확인 / 대여 시작",
                eventKey: "admin-rental-detail-out-confirm",
                eventMeta: { rentalId: id, currentStatus: data?.status },
              }
            : pendingAction === "return"
              ? {
                  title: "반납 처리할까요?",
                  description: "대여 상태가 반납완료(returned)로 변경됩니다.",
                  confirmText: "반납 처리",
                  eventKey: "admin-rental-detail-return-confirm",
                  eventMeta: { rentalId: id, currentStatus: data?.status },
                }
              : pendingAction === "refundMark"
                ? {
                    title:
                      data?.paymentProvider === "nicepay"
                        ? "NICE 보증금을 부분취소할까요?"
                        : "무통장 보증금 수동 환불 완료를 기록할까요?",
                    description:
                      data?.paymentProvider === "nicepay"
                        ? `NICE 결제에서 보증금 ${won(data?.amount?.deposit)}만 실제 부분취소합니다. 대여료와 교체 비용은 취소되지 않습니다.`
                        : "관리자가 실제 계좌 송금을 별도로 확인한 뒤 수동 환불 완료 기록을 남깁니다. 이 버튼은 계좌 송금을 실행하지 않습니다.",
                    confirmText:
                      data?.paymentProvider === "nicepay" ? "NICE 부분취소" : "수동 환불 완료 기록",
                    eventKey: "admin-rental-detail-refund-mark-confirm",
                    eventMeta: { rentalId: id, currentStatus: data?.status },
                  }
                : pendingAction === "refundClear"
                  ? {
                      title: "무통장 보증금 수동 환불 기록을 정정할까요?",
                      description:
                        "잘못 남긴 수동 환불 완료 기록을 정정합니다. 실제 계좌 환불 여부를 먼저 확인해주세요.",
                      confirmText: "수동 환불 기록 정정",
                      eventKey: "admin-rental-detail-refund-clear-confirm",
                      eventMeta: { rentalId: id, currentStatus: data?.status },
                    }
                  : null;

  const getPendingActionSeverity = (action: RentalPendingAction | null): "default" | "danger" => {
    switch (action) {
      case "approveCancel":
      case "refundMark":
      case "refundClear":
        return "danger";
      default:
        return "default";
    }
  };

  const handleConfirmPendingAction = async () => {
    if (readOnly || !pendingAction || actionLock.current || busy || !canExecute(pendingAction)) return;
    actionLock.current = true;

    const actionToRun = pendingAction;
    setPendingAction(null);
    setBusyAction(actionToRun);
    try {
      if (actionToRun === "approveCancel") {
        await onApproveCancel();
        return;
      }
      if (actionToRun === "rejectCancel") {
        await onRejectCancel();
        return;
      }
      if (actionToRun === "confirmPayment") {
        await onConfirmPayment();
        return;
      }
      if (actionToRun === "out") {
        await onOut();
        return;
      }
      if (actionToRun === "return") {
        await onReturn();
        return;
      }
      await onToggleRefund(actionToRun === "refundMark");
    } finally {
      actionLock.current = false;
      setBusyAction(null);
    }
  };

  if (!id) return <div className="p-4">유효하지 않은 ID</div>;
  if (error) {
    return (
      <AdminPageShell className="py-8">
        <AsyncState
          kind="error"
          tone="admin"
          variant="page-center"
          resourceName="대여 상세"
          onAction={() => {
            void mutate();
          }}
        />
      </AdminPageShell>
    );
  }
  if (!data) {
    if (isLoading) {
      return (
        <AdminPageShell className="space-y-6 py-8">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-9 w-48" />
            <div className="flex gap-2">
              <Skeleton className="h-9 w-24" />
              <Skeleton className="h-9 w-24" />
            </div>
          </div>
          <div className="grid gap-4 grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-24 rounded-xl" />
            ))}
          </div>
          <div className="grid gap-6 grid-cols-[1.3fr_1fr]">
            <Skeleton className="h-[420px] rounded-xl" />
            <Skeleton className="h-[420px] rounded-xl" />
          </div>
        </AdminPageShell>
      );
    }

    if (!isLoading) {
      return (
        <AdminPageShell className="py-8">
          <AsyncState
            kind="empty"
            tone="admin"
            variant="page-center"
            resourceName="대여 상세"
            title="대여 정보를 찾을 수 없습니다"
            description="대여 ID를 확인한 뒤 다시 시도해 주세요."
          />
        </AdminPageShell>
      );
    }
  }


  // 취소 요청 상태 정보
  const cancelInfo = buildAdminCancelRequestView(data?.cancelRequest, "rental");
  const cancelRefundAccount = data?.cancelRequest?.refundAccount
    ? {
        bankLabel: getRefundBankLabel(data.cancelRequest.refundAccount.bank),
        account: String(data.cancelRequest.refundAccount.account ?? "").trim(),
        holder: String(data.cancelRequest.refundAccount.holder ?? "").trim(),
      }
    : null;
  const hasCancelRefundAccount = Boolean(cancelRefundAccount);
  const hasLegacyRefundAccount = Boolean(data?.refundAccount);

  const linkedApplication = data?.linkedStringingApplication ?? null;
  const linkedApplicationStatus = String(
    linkedApplication?.status ?? data?.stringingApplicationStatus ?? "",
  ).trim();
  const hasLinkedApplication = hasRentalStringingService(data);
  const isStringingComplete = isRentalStringingComplete(linkedApplicationStatus);
  const normalizedStatus = String(data?.status ?? "")
    .trim()
    .toLowerCase();
  const isOut = normalizedStatus === "out" || normalizedStatus.includes("대여중");
  const isReturned = normalizedStatus === "returned" || normalizedStatus.includes("반납완료");
  const overdueDays = getRentalOverdueDays(normalizedStatus, data?.dueAt);
  const hasOutboundTracking = Boolean(
    String(data?.shipping?.outbound?.trackingNumber ?? "").trim(),
  );

  const paymentLabel =
    data?.paymentStatusLabel ?? (derivePaymentStatus(data) === "paid" ? "결제완료" : "결제대기");
  const paymentSource = data?.paymentStatusSource ?? "derived";
  const isNicePayment =
    String(data?.paymentProvider ?? "")
      .trim()
      .toLowerCase() === "nicepay";
  const stringingName = data?.stringing?.name ? String(data.stringing.name) : null;
  const stringPrice = Number(
    data?.amount?.stringPrice ?? (data?.stringing?.requested ? (data?.stringing?.price ?? 0) : 0),
  );
  const stringingFee = Number(
    data?.amount?.stringingFee ??
      (data?.stringing?.requested ? (data?.stringing?.mountingFee ?? 0) : 0),
  );
  const hasStringingSummary = Boolean(
    data?.stringing?.requested ||
    stringPrice > 0 ||
    stringingFee > 0 ||
    data?.stringingApplicationId,
  );
  const hasStringingIntakeSummary = Boolean(
    data?.stringingReceptionLabel ||
    data?.stringingRacketCount ||
    data?.stringingTensionSummary ||
    (Array.isArray(data?.stringingNames) && data.stringingNames.length > 0) ||
    data?.stringingReservationLabel,
  );

  const lifecycle = data.paymentLifecycle as PaymentLifecycleView | undefined;
  const hasCancelRequested = cancelInfo?.status === "requested";
  const cancelAllowsWork = !data.cancelRequest || data.cancelRequest.status === "rejected";
  const pgCancelPending = ["processing", "needs_reconciliation", "pg_canceled"].includes(
    data.cancelRequest?.pgCancelClaim?.status,
  ) || ["approved_pending_pg_cancel", "approved_pending_finalization"].includes(
    data.cancelRequest?.status,
  ) || ["cancel_processing", "cancelprocessing", "취소처리중"].includes(normalizedStatus);
  const isCanceledState = ["canceled", "cancelled", "취소"].includes(normalizedStatus);
  const isBankTransfer = data.paymentProvider === "manual_bank_transfer" ||
    ["bank_transfer", "무통장입금", "무통장 입금"].includes(lifecycle?.method ?? data.paymentMethod);
  const paymentVerified = lifecycle?.paymentState === "paid";
  const paymentWaiting = normalizedStatus === "pending" &&
    ["waiting", "transfer"].includes(lifecycle?.paymentState ?? "");
  const paymentException = !paymentVerified && !paymentWaiting;
  const canConfirmPayment = paymentWaiting && isBankTransfer && cancelAllowsWork && !pgCancelPending;
  const canHandoff = normalizedStatus === "paid" && paymentVerified && cancelAllowsWork &&
    !pgCancelPending && (!hasLinkedApplication || isStringingComplete);
  const canReturn = normalizedStatus === "out" && cancelAllowsWork && !pgCancelPending && paymentVerified;
  const refundComplete = isReturned && lifecycle?.rentalDepositRefundStatus === "completed" &&
    (!isNicePayment || (data.depositRefund?.provider === "nicepay" &&
      data.depositRefund?.tid && data.depositRefund.tid === data.paymentTid &&
      data.depositRefund.pgStatus === "partialcanceled"));
  const refundUncertain = isReturned && !refundComplete &&
    (lifecycle?.rentalDepositRefundStatus === "checking" || Boolean(data.depositRefundedAt));
  const canMarkRefund = normalizedStatus === "returned" && paymentVerified && cancelAllowsWork &&
    !pgCancelPending && !refundComplete && !refundUncertain && data.amount?.deposit > 0 &&
    (data.paymentProvider === "manual_bank_transfer" || (isNicePayment && Boolean(data.paymentTid)));
  const canClearRefund = normalizedStatus === "returned" && cancelAllowsWork && !pgCancelPending &&
    data.paymentProvider === "manual_bank_transfer" && Boolean(data.depositRefundedAt);
  const busy = isBusy || confirming || isSyncingNice || isUpdatingApplicationStatus;
  const canExecute = (action: RentalPendingAction) => ({
    confirmPayment: canConfirmPayment,
    out: canHandoff && (isVisitPickup || hasOutboundTracking),
    return: canReturn,
    refundMark: canMarkRefund,
    refundClear: canClearRefund,
    approveCancel: hasCancelRequested && !pgCancelPending && ["pending", "paid"].includes(normalizedStatus),
    rejectCancel: hasCancelRequested && !pgCancelPending && ["pending", "paid"].includes(normalizedStatus),
  })[action];
  const overdueLabel = overdueDays === null ? null : overdueDays === 0 ? "연체 · 1일 미만" : `연체 · ${overdueDays}일`;
  const refundLabel = refundComplete ? "환불 완료"
    : refundUncertain ? "환불 결과 확인 필요"
    : data.amount?.deposit <= 0 ? "보증금 없음"
    : isReturned ? "환불 대기" : "반납 후 확인";
  const shippingHref = `/admin/rentals/${id}/shipping-update`;
  const totalLabel = paymentVerified ? "총 결제 금액" : "주문 총액";
  const workflowException = isCanceledState || pgCancelPending || hasCancelRequested ||
    (paymentException && !refundUncertain);
  const stepIndex = workflowException ? -1 : isReturned ? 3 : isOut ? 2 : normalizedStatus === "paid" ? 1 : paymentWaiting ? 0 : -1;
  const pendingStatusChange: [string, string] | undefined = pendingAction === "confirmPayment" ? ["결제 대기", "인도 대기"]
    : pendingAction === "out" ? ["인도 대기", "대여 중"]
    : pendingAction === "return" ? ["대여 중", "반납 완료"]
    : pendingAction === "refundMark" ? [refundLabel, "환불 완료"]
    : pendingAction === "refundClear" ? [refundLabel, "환불 기록 정정"]
    : pendingAction === "approveCancel" ? ["취소 요청", "취소 승인"]
    : pendingAction === "rejectCancel" ? ["취소 요청", "취소 거절"] : undefined;

  type NextAction = {
    title: string;
    detail: string;
    label: string;
    action?: RentalPendingAction;
    target?: RentalDetailTab;
    section?: string;
    href?: string;
    warning?: boolean;
  };
  let nextAction: NextAction = {
    title: "처리 이력 조회", detail: "대여 상태와 최근 처리 내역을 확인하세요.",
    label: "처리 이력 보기", target: "history",
  };
  const settledRental = ((isCanceledState || isReturned) &&
    (lifecycle?.paymentState === "canceled" || lifecycle?.paymentState === "refunded")) ||
    (isReturned && paymentVerified && (refundComplete || data.amount?.deposit === 0));
  if (pgCancelPending) {
    nextAction = { title: "PG 취소 결과 확인", detail: "PG 취소와 내부 반영 결과를 확인하세요.",
      label: "결제·취소 결과 확인", target: "payment", section: "admin-rental-payment", warning: true };
  } else if (hasCancelRequested) {
    nextAction = { title: "취소 요청 확인", detail: "고객 요청과 환불 정보를 검토하세요.",
      label: "취소 요청 보기", target: "payment", section: "admin-rental-cancel", warning: true };
  } else if (refundUncertain || lifecycle?.rentalDepositRefundStatus === "checking") {
    nextAction = { title: "보증금 환불 결과 확인", detail: "저장된 처리 결과와 결제 대사 내역을 확인하세요.",
      label: "환불 결과 확인", target: "payment", section: "admin-rental-deposit", warning: true };
  } else if (settledRental && (isCanceledState || !hasLinkedApplication || isStringingComplete)) {
    nextAction = { ...nextAction, title: "처리 종료", detail: "대여와 보증금 처리 기록을 조회할 수 있습니다." };
  } else if (isCanceledState || paymentException || (!isBankTransfer && paymentWaiting)) {
    nextAction = { title: lifecycle?.paymentState === "partial_cancel" ? "부분취소 결과 확인 필요" : "결제 승인·반영 상태 확인 필요", detail: "결제 승인과 업무 반영 근거를 확인하세요.",
      label: "결제 정보 보기", target: "payment", section: "admin-rental-payment", warning: true };
  } else if (canConfirmPayment) {
    nextAction = { title: "입금 확인 필요", detail: "입금 내역을 대조한 뒤 결제를 확정하세요.",
      label: "입금 확인", action: "confirmPayment" };
  } else if ((normalizedStatus === "paid" || isReturned) && hasLinkedApplication && !isStringingComplete) {
    nextAction = { title: "연결 교체 작업 확인", detail: "스트링 교체가 완료되면 라켓을 인도할 수 있습니다.",
      label: "연결 교체 작업 보기", target: "work", section: "admin-rental-linked", warning: true };
  } else if (canHandoff) {
    nextAction = !isVisitPickup && !hasOutboundTracking
      ? { title: "인도 운송장 등록", detail: "택배사와 운송장번호를 등록하세요.", label: "운송장 등록", href: shippingHref }
      : { title: "대여 인도 대기",
          detail: "실제 인도를 확인한 시점부터 대여 기간을 계산합니다.",
          label: isVisitPickup ? "방문 인도 확인 및 시작" : "수령 확인 및 대여 시작", action: "out" };
  } else if (canReturn) {
    nextAction = { title: overdueLabel ? "연체 · 반납 확인 필요" : "반납 확인 필요",
      detail: "라켓을 실제로 돌려받고 상태를 확인한 뒤 처리하세요.",
      label: "반납 처리", action: "return", warning: Boolean(overdueLabel) };
  } else if (canMarkRefund) {
    nextAction = { title: isNicePayment ? "보증금 부분취소" : "보증금 수동 환불",
      detail: isNicePayment ? "반납이 완료된 대여의 보증금만 부분취소합니다." : "실제 계좌 송금 완료를 확인한 뒤 기록하세요.",
      label: isNicePayment ? "NICE 보증금 부분취소" : "수동 환불 완료 기록", action: "refundMark" };
  } else if (isReturned && !refundComplete && data.amount?.deposit > 0) {
    nextAction = { title: "보증금 처리 조건 확인", detail: "결제 수단과 환불 근거를 확인하세요.",
      label: "보증금 정보 보기", target: "payment", section: "admin-rental-deposit", warning: true };
  }
  if (readOnly && (nextAction.action || nextAction.href)) {
    const payment = nextAction.action === "confirmPayment" || nextAction.action === "refundMark";
    nextAction = { title: nextAction.title, detail: nextAction.detail, warning: nextAction.warning,
      label: payment ? "결제·보증금 정보 보기" : "인도·반납 정보 보기", target: payment ? "payment" : "work",
      section: payment ? nextAction.action === "refundMark" ? "admin-rental-deposit" : "admin-rental-payment" : "admin-rental-shipping" };
  }

  const showTab = (target: RentalDetailTab, section?: string) => {
    setTab(target);
    requestAnimationFrame(() => {
      const destination = document.getElementById(section ?? `admin-rental-${target}-panel`);
      destination?.focus();
      destination?.scrollIntoView({ block: "nearest" });
    });
  };

  const latestProcessingHistory = data?.latestHistory ?? null;

  const latestProcessingAction = latestProcessingHistory?.action
    ? (rentalHistoryActionLabels[String(latestProcessingHistory.action)] ??
      String(latestProcessingHistory.action))
    : null;
  const latestProcessingActor = latestProcessingHistory?.actor?.role
    ? getRentalHistoryActorLabel(latestProcessingHistory.actor)
    : null;
  const latestProcessingDate = latestProcessingHistory?.at ? fmt(latestProcessingHistory.at) : null;
  const hasLatestProcessingSummary = Boolean(
    latestProcessingAction ||
    latestProcessingActor ||
    latestProcessingDate ||
    latestProcessingHistory?.from ||
    latestProcessingHistory?.to,
  );
  const effectiveStockDeduction = data?.stockDeduction ?? data?.stringing?.stockDeduction ?? null;
  const effectiveStockRestore = data?.stockRestore ?? data?.stringing?.stockRestore ?? null;
  const isVariantStockMode = effectiveStockDeduction?.mode === "variant";
  const currentApplicationStatusIndex = APPLICATION_STATUSES.indexOf(
    linkedApplicationStatus as ApplicationStatus,
  );
  const nextApplicationStatus =
    currentApplicationStatusIndex >= 0
      ? (APPLICATION_STATUSES[currentApplicationStatusIndex + 1] ?? null)
      : null;
  const applicationStatusBadge = getApplicationStatusBadgeSpec(linkedApplicationStatus);
  const linkedApplicationStatusLabel =
    getCommonApplicationStatusLabel(linkedApplicationStatus) ?? linkedApplicationStatus;
  const formatRentalHistoryStatus = (status?: string | null) =>
    status ? (getCommonRentalStatusLabel(status) ?? status) : "-";
  const canUpdateLinkedApplication = data.status === "paid" && paymentVerified && cancelAllowsWork && !pgCancelPending;
  const linkedApplicationLines = Array.isArray(linkedApplication?.lines)
    ? linkedApplication.lines
    : [];
  const linkedApplicationNotes = Array.from(
    new Set(
      linkedApplicationLines.map((line: any) => String(line?.note ?? "").trim()).filter(Boolean),
    ),
  );
  const linkedApplicationStrings = Array.from(
    new Set(
      linkedApplicationLines
        .map((line: any) => String(line?.stringName ?? "").trim())
        .filter(Boolean),
    ),
  );
  const linkedApplicationPaymentIncluded =
    String(linkedApplication?.paymentSource ?? "") === `rental:${id}`;

  return (
    <AdminPageShell variant="wide" className="py-8">
      {isLoading ? (
        <div className="mb-4 w-full rounded-lg border border-border bg-muted/20 px-4 py-2 text-sm text-foreground/80">
          최신 상태를 확인하고 있습니다...
        </div>
      ) : null}
      <div className="mx-auto max-w-[1520px] space-y-5 [overflow-wrap:anywhere]">
        <Button variant="ghost" size="sm" asChild>
          <Link href="/admin/rentals"><ArrowLeft className="mr-2 size-4" />대여 목록</Link>
        </Button>
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">대여 {shortenId(String(data.id))}</h1>
              <PortfolioDemoDataBadge kind={data.portfolioDemoDataKind} />
              <Button type="button" variant="ghost" size="sm" onClick={async () => {
                try {
                  await navigator.clipboard.writeText(String(data.id));
                  showSuccessToast("대여 ID가 복사되었습니다");
                } catch {
                  showErrorToast("대여 ID 복사에 실패했습니다");
                }
              }}><Copy className="mr-1.5 size-4" />ID 복사</Button>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {data.user?.name || data.user?.email || "고객 정보 없음"} · 접수 {formatDate(data.createdAt)} · {pickupMethodLabel}
            </p>
          </div>
          <div className="min-w-0 sm:text-right">
            <p className="text-xs text-muted-foreground">{totalLabel}</p>
            <p className="text-2xl font-bold tabular-nums">{won(data.amount?.total)}</p>
          </div>
        </header>

        <div className={cn(detailColumns, "items-stretch gap-0 overflow-hidden rounded-xl border bg-card shadow-sm")}>
          <section className="min-w-0 space-y-5 p-4 sm:p-6" aria-labelledby="rental-workflow-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 ref={workflowHeading} tabIndex={-1} id="rental-workflow-heading" className="text-base font-semibold">대여 진행 단계</h2>
              <Badge key={normalizedStatus} className="motion-safe:animate-in motion-safe:fade-in-0 duration-200" variant={overdueLabel || workflowException ? "warning" : getRentalStatusBadgeSpec(data.status).variant}>
                {pgCancelPending ? "PG 취소 확인 필요" : hasCancelRequested ? "취소 요청" : overdueLabel ||
                  (workflowException && !isCanceledState ? paymentLabel : rentalStatusLabels[data.status] || data.status)}
              </Badge>
            </div>
            <ol className="relative isolate grid grid-cols-4 gap-y-2 text-center text-xs sm:text-sm">
              <li aria-hidden="true" className="absolute left-[12.5%] right-[12.5%] top-4 -z-10 h-0.5 bg-border">
                <div className="h-full bg-primary motion-safe:transition-[width] motion-safe:duration-300"
                  style={{ width: `${Math.max(0, stepIndex) / 3 * 100}%` }} />
              </li>
              {rentalSteps.map((label, index) => {
                const done = stepIndex > index || (stepIndex === 3 && index === 3);
                const current = stepIndex === index;
                return (
                  <li key={label} aria-current={current ? "step" : undefined} className={cn("min-w-0 px-1",
                    done || current ? "font-semibold text-foreground" : "text-muted-foreground")}>
                    <span aria-hidden="true" className={cn("mx-auto mb-2 grid size-8 place-items-center rounded-full border-2 bg-card motion-safe:transition-colors",
                      done && "border-primary bg-primary text-primary-foreground",
                      current && "border-primary ring-4 ring-primary/15")}>{done ? "✓" : index + 1}</span>
                    <span className={cn(current && "text-primary")}>{label}</span>
                    <span className="mt-1 block text-xs font-normal text-muted-foreground">
                      {stepIndex < 0 ? "—" : done ? "완료" : current ? "현재" : "예정"}
                    </span>
                  </li>
                );
              })}
            </ol>
            <div className="flex flex-wrap justify-between gap-2 border-t pt-3 text-sm">
              <span className="text-muted-foreground">보증금</span>
              <span className="font-semibold">{refundLabel}</span>
            </div>
          </section>

          <section className={cn("flex min-w-0 flex-col justify-between gap-4 border-t p-4 sm:p-6 admin-md:border-l admin-md:border-t-0",
            nextAction.warning ? "bg-warning/10" : "bg-primary/5")} aria-labelledby="rental-next-action">
            <div>
              <p className={cn("text-xs font-semibold", nextAction.warning ? "text-foreground" : "text-primary")}>{nextAction.target === "history" ? "처리 기록" : "지금 할 일"}</p>
              <h2 id="rental-next-action" className="mt-1 text-xl font-bold tracking-tight">{nextAction.title}</h2>
              <p className="mt-2 text-sm text-muted-foreground">{nextAction.detail}</p>
            </div>
            {nextAction.href ? (
              <Button asChild className="h-auto min-h-11 w-full whitespace-normal motion-safe:active:translate-y-px">
                <Link href={nextAction.href}>{nextAction.label}</Link>
              </Button>
            ) : (
              <Button className="h-auto min-h-11 w-full whitespace-normal motion-safe:active:translate-y-px"
                disabled={busy && Boolean(nextAction.action)}
                onClick={() => {
                  if (nextAction.action) openConfirmation(nextAction.action);
                  else if (nextAction.target) showTab(nextAction.target, nextAction.section);
                }}>{busy && nextAction.action ? "처리 중…" : nextAction.label}</Button>
            )}
          </section>
        </div>
        <Tabs value={tab} onValueChange={(value) => setTab(value as RentalDetailTab)}>
          <TabsList aria-label="대여 상세 정보" className="flex h-auto w-full justify-start gap-2 overflow-x-auto rounded-none border-b bg-transparent p-0">
            <TabsTrigger className={tabTrigger} value="work">업무 처리</TabsTrigger>
            <TabsTrigger className={tabTrigger} value="payment">결제·보증금·취소</TabsTrigger>
            <TabsTrigger className={tabTrigger} value="history">처리 이력·메모</TabsTrigger>
          </TabsList>
          <TabsContent forceMount value="work" className={tabPanel}>
            <div className={detailColumns}>
              <div className="min-w-0 space-y-4">
                <Card className="border border-border/60 shadow-none bg-card overflow-hidden">
                  <CardHeader className="border-b border-border/60 bg-muted/20 pb-3">
                    <CardTitle className="flex items-center space-x-2">
                      <Package className="h-5 w-5 text-primary" />
                      <span>대여 라켓</span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="p-6">
                    <AdminInfoGrid className="grid-cols-1 sm:grid-cols-2">
                      <div className="col-span-full flex h-40 items-center justify-center overflow-hidden rounded-lg border border-border/60 bg-muted/20">
                        {data.racketImageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={data.racketImageUrl} alt={`${racketBrandLabel(data.brand)} ${data.model}`} className="h-full w-full object-contain" />
                        ) : (
                          <span className="text-sm text-muted-foreground">등록된 라켓 이미지가 없습니다.</span>
                        )}
                      </div>
                      <AdminInfoItem label="브랜드" value={racketBrandLabel(data.brand)} />
                      <AdminInfoItem label="모델" value={data.model} />
                      <AdminInfoItem label="대여 기간" value={`${data.days}일`} />
                    </AdminInfoGrid>
                    <dl className="mt-4 grid gap-2 sm:grid-cols-2">
                      <div className="rounded-lg bg-muted/40 p-3">
                        <dt className="text-xs text-muted-foreground">실제 대여 시작일</dt>
                        <dd className="font-semibold">{data.outAt ? formatDate(data.outAt) : "대여 시작 전"}</dd>
                      </div>
                      <div className="rounded-lg bg-muted/40 p-3">
                        <dt className="text-xs text-muted-foreground">반납 예정일</dt>
                        <dd className="font-semibold">{data.dueAt ? formatDate(data.dueAt) : "수령 확인 후 계산"}</dd>
                        {overdueLabel && <dd className="text-sm text-warning">{overdueLabel}</dd>}
                      </div>
                    </dl>
                  </CardContent>
                </Card>

                <div id="admin-rental-linked" tabIndex={-1} className="space-y-4">
                  {hasLinkedApplication && !hasStringingSummary && !linkedApplication && (
                    <Card>
                      <CardHeader><CardTitle>연계 스트링 교체</CardTitle></CardHeader>
                      <CardContent className="text-sm text-muted-foreground">
                        {linkedApplicationStatusLabel || "연결된 신청 상세를 확인할 수 없습니다."}
                      </CardContent>
                    </Card>
                  )}
                  {hasStringingSummary && !linkedApplication && (
                    <Card className="border border-border/60 shadow-none bg-muted/20">
                      <CardHeader className="pb-3">
                        <CardTitle className="text-base">스트링/교체서비스 요약</CardTitle>
                        <CardDescription>
                          스트링 선택 정보와 교체서비스 신청 진행 상태를 한 번에 확인합니다.
                        </CardDescription>
                      </CardHeader>
                      <CardContent className="grid gap-2 text-sm">
                        <p className="text-muted-foreground">
                          스트링:{" "}
                          <span className="font-medium text-foreground">
                            {stringingName ?? "선택됨(이름 미기록)"}
                          </span>
                        </p>
                        <p className="text-muted-foreground">
                          요금:{" "}
                          <span className="font-medium text-foreground">
                            {stringPrice > 0 ? won(stringPrice) : "0원"}
                          </span>
                        </p>
                        <p className="text-muted-foreground">
                          교체비:{" "}
                          <span className="font-medium text-foreground">
                            {stringingFee > 0 ? won(stringingFee) : "0원"}
                          </span>
                        </p>
                        {data?.stringingApplicationId && (
                          <p className="text-muted-foreground">
                            교체서비스 상태:{" "}
                            <span className="font-medium text-foreground">
                              {getCommonApplicationStatusLabel(data?.stringingApplicationStatus) ??
                                data?.stringingApplicationStatus ??
                                "상태 확인 필요"}
                            </span>
                          </p>
                        )}
                        {hasStringingIntakeSummary && (
                          <>
                            {data?.stringingReceptionLabel && (
                              <p className="text-muted-foreground">
                                접수 방식:{" "}
                                <span className="font-medium text-foreground">
                                  {data.stringingReceptionLabel}
                                </span>
                              </p>
                            )}
                            {typeof data?.stringingRacketCount === "number" &&
                              data.stringingRacketCount > 0 && (
                                <p className="text-muted-foreground">
                                  라인 수:{" "}
                                  <span className="font-medium text-foreground">
                                    {data.stringingRacketCount}개
                                  </span>
                                </p>
                              )}
                            {Array.isArray(data?.stringingNames) && data.stringingNames.length > 0 && (
                              <p className="text-muted-foreground">
                                스트링 선택:{" "}
                                <span className="font-medium text-foreground">
                                  {data.stringingNames.join(", ")}
                                </span>
                              </p>
                            )}
                            {data?.stringingTensionSummary && (
                              <p className="text-muted-foreground">
                                텐션:{" "}
                                <span className="font-medium text-foreground">
                                  {data.stringingTensionSummary}
                                </span>
                              </p>
                            )}
                            {data?.stringingReservationLabel && (
                              <p className="text-muted-foreground">
                                방문 예약:{" "}
                                <span className="font-medium text-foreground">
                                  {data.stringingReservationLabel}
                                </span>
                              </p>
                            )}
                          </>
                        )}
                        {data?.stringingApplicationId && (
                          <div className="pt-2">
                            <Button asChild size="sm" className="h-8">
                              <Link
                                href={`/admin/applications/stringing/${encodeURIComponent(String(data.stringingApplicationId))}`}
                              >
                                교체 작업 상세 보기
                              </Link>
                            </Button>
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  )}

                  {linkedApplication && (
                    <Card id="admin-rental-linked-docs" className={cn(adminSurface.card, "overflow-hidden")}>
                      <CardHeader className="border-b border-border/50 bg-muted/10 pb-3">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <CardTitle className="text-base">대여에 포함된 교체 작업</CardTitle>
                            <CardDescription className="mt-1 max-w-3xl leading-relaxed">
                              대여에 포함된 교체 작업 상태만 확인합니다.
                            </CardDescription>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Badge variant="outline" className={cn(badgeBase, badgeSizeSm)}>
                              대여 결제에 포함됨
                            </Badge>
                            <Badge
                              variant={applicationStatusBadge.variant}
                              className={cn(badgeBase, badgeSizeSm)}
                            >
                              {linkedApplicationStatusLabel || "상태 확인 필요"}
                            </Badge>
                          </div>
                        </div>
                      </CardHeader>
                      <CardContent className="space-y-3 pt-4">
                        <div className="grid gap-x-5 gap-y-2 text-ui-body-sm sm:grid-cols-3">
                          <p className="text-muted-foreground">
                            교체 작업 ID:{" "}
                            <span className="font-medium text-foreground">
                              {shortenId(String(linkedApplication.id))}
                            </span>
                          </p>
                          <p className="text-muted-foreground">
                            장착 스트링:{" "}
                            <span className="font-medium text-foreground">
                              {linkedApplicationStrings.join(", ") ||
                                (Array.isArray(data?.stringingNames) ? data.stringingNames.join(", ") : "") ||
                                stringingName ||
                                (stringPrice > 0 || stringingFee > 0 ? "관리자 확인 필요" : "정보 없음")}
                            </span>
                          </p>
                          <p className="text-muted-foreground">
                            게이지/색상:{" "}
                            <span className="font-medium text-foreground">
                              {[linkedApplication.selectedGauge, linkedApplication.selectedColor]
                                .filter(Boolean)
                                .join(" / ") || "정보 없음"}
                            </span>
                          </p>
                          <p className="text-muted-foreground">
                            텐션:{" "}
                            <span className="font-medium text-foreground">
                              {data?.stringingTensionSummary ?? "정보 없음"}
                            </span>
                          </p>
                          <p className="text-muted-foreground col-span-2">
                            요청사항:{" "}
                            <span className="font-medium text-foreground">
                              {[linkedApplication.requirements, ...linkedApplicationNotes]
                                .filter(Boolean)
                                .join(" / ") || "요청사항 없음"}
                            </span>
                          </p>
                          <p className="text-muted-foreground col-span-3">
                            결제 문맥:{" "}
                            <span className="font-medium text-foreground">
                              {linkedApplicationPaymentIncluded
                                ? "대여 결제에 포함됨"
                                : linkedApplication.paymentSource || "연결 정보 확인 필요"}
                            </span>
                          </p>
                        </div>

                        <details className="rounded-lg border border-border/60 bg-muted/10 px-3 py-2 text-ui-label text-muted-foreground">
                          <summary className="cursor-pointer font-semibold text-foreground">
                            상태 안내 보기
                          </summary>
                          <div className="mt-2 space-y-1">
                            <p>대여 결제 상태: 대여 주문의 결제 확인 여부</p>
                            <p>교체 작업 상태: 스트링 장착 작업 진행 여부</p>
                            <p>인도/반납: 작업 완료 이후 진행하는 대여 운영 단계</p>
                          </div>
                        </details>

                        {data.status === "pending" ? (
                          <p className="rounded-md border border-warning/25 bg-warning/[0.04] px-3 py-2 text-sm text-foreground">
                            결제 확인 후 대여에 포함된 교체 작업 상태를 변경하세요.
                          </p>
                        ) : data.status === "paid" && linkedApplicationStatus === "검토 중" ? (
                          <p className="rounded-md border border-info/25 bg-info/[0.04] px-3 py-2 text-sm text-foreground">
                            결제가 확인되었습니다. 대여에 포함된 교체 작업 접수가 필요합니다.
                          </p>
                        ) : data.status === "paid" && linkedApplicationStatus === "작업 중" ? (
                          <p className="rounded-md border border-warning/25 bg-warning/[0.04] px-3 py-2 text-sm text-foreground">
                            현재 교체 작업 중입니다. 교체완료 후 대여 라켓 인도 또는 대여 시작을 진행하세요.
                          </p>
                        ) : data.status === "paid" && linkedApplicationStatus === "교체완료" ? (
                          <p className="rounded-md border border-info/25 bg-info/[0.04] px-3 py-2 text-sm text-foreground">
                            장착 작업이 완료되었습니다. 인도 정보 등록 또는 대여 시작 단계를 진행할 수
                            있습니다.
                          </p>
                        ) : (isOut || isReturned) && linkedApplicationStatus !== "교체완료" ? (
                          <p className="rounded-md border border-warning/25 bg-warning/[0.04] px-3 py-2 text-sm text-foreground">
                            상태 순서 확인 필요: 교체 작업이 완료되지 않았는데 대여가 인도 또는 반납 단계로
                            진행되었습니다. 교체 작업 상태와 처리 이력을 확인하세요.
                          </p>
                        ) : null}

                        <div
                          className={cn(
                            adminSurface.fieldPanel,
                            "flex flex-wrap gap-3 items-end justify-between",
                          )}
                        >
                          <div className="space-y-2">
                            <p className={adminTypography.panelTitle}>교체 작업 진행 단계</p>
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant="outline" className="w-fit">
                                현재: {linkedApplicationStatusLabel || "상태 확인 필요"}
                              </Badge>
                              <Badge variant="outline" className="w-fit">
                                다음: {nextApplicationStatus ?? "다음 단계 없음"}
                              </Badge>
                            </div>
                            <p className={adminTypography.meta}>
                              대여 결제에 포함된 하위 교체 작업만 다음 운영 단계로 변경합니다.
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2 flex-wrap">
                            <Button asChild size="sm" variant="outline">
                              <Link
                                href={`/admin/applications/stringing/${encodeURIComponent(String(linkedApplication.id))}`}
                              >
                                교체 작업 상세 보기
                              </Link>
                            </Button>
                            {!readOnly ? <Button
                              size="sm"
                              disabled={
                                !canUpdateLinkedApplication ||
                                busy ||
                                isUpdatingApplicationStatus ||
                                !nextApplicationStatus
                              }
                              onClick={() =>
                                nextApplicationStatus && onUpdateApplicationStatus(nextApplicationStatus)
                              }
                            >
                              {isUpdatingApplicationStatus
                                ? "처리 중…"
                                : nextApplicationStatus
                                  ? `${nextApplicationStatus} 처리`
                                  : "다음 단계 없음"}
                            </Button> : null}
                          </div>
                        </div>
                        <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
                          <p>
                            이 작업은 대여에 포함된 교체 작업 상태만 변경합니다. 대여 결제, 인도 운송장 등록,
                            대여 시작, 반납 처리는 기존 대여 액션에서 별도로 진행하세요.
                          </p>
                          <p>접수완료: 결제 확인 후 작업 접수 상태로 표시합니다.</p>
                          <p>작업 중: 실제 스트링 장착 작업이 시작된 상태입니다.</p>
                          <p>교체완료: 장착 작업이 완료되어 인도 또는 수령 준비가 가능한 상태입니다.</p>
                          {!canUpdateLinkedApplication && (
                            <p className="font-medium text-foreground">
                              {isReturned
                                ? "반납 완료된 대여에서는 교체 작업 상태를 변경할 수 없습니다."
                                : isOut
                                  ? "대여 시작 후에는 교체 작업 상태를 읽기 전용으로 확인합니다."
                                  : "결제완료 상태에서 교체 작업 상태를 변경할 수 있습니다."}
                            </p>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  )}
                </div>
                <Card
                  id="admin-rental-shipping"
                  className="border border-border/60 shadow-none bg-card overflow-hidden"
                >
                  <CardHeader className="border-b border-border/60 bg-muted/20 pb-3">
                    <CardTitle className="flex items-center gap-2">
                      <Truck className="h-5 w-5" />
                      인도·반납 정보
                    </CardTitle>
                    <div className="ml-auto">
                      {isVisitPickup ? (
                        <span className="inline-flex px-2 py-0.5 rounded bg-primary/10 text-primary text-xs dark:bg-primary/20">
                          방문 수령
                        </span>
                      ) : (
                        {
                          none: (
                            <span className="inline-flex px-2 py-0.5 rounded bg-muted text-foreground text-xs">
                              운송장 없음
                            </span>
                          ),
                          "outbound-set": (
                            <span className="inline-flex px-2 py-0.5 rounded bg-muted text-foreground text-xs">
                              인도 운송장
                            </span>
                          ),
                          "return-set": (
                            <span className="inline-flex px-2 py-0.5 rounded bg-muted text-foreground text-xs">
                              반납 운송장
                            </span>
                          ),
                          "both-set": (
                            <span className="inline-flex px-2 py-0.5 rounded bg-primary/10 text-primary text-xs dark:bg-primary/20">
                              왕복 운송장
                            </span>
                          ),
                        }[deriveShippingStatus(data)]
                      )}
                    </div>
                  </CardHeader>
                  <CardContent className="p-5">
                    {!isVisitPickup &&
                    deriveShippingStatus(data) === "none" &&
                    !data?.shipping?.outbound?.trackingNumber &&
                    !data?.shipping?.return?.trackingNumber ? (
                      <p className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-3 py-2 text-sm text-muted-foreground">
                        배송 정보 미등록 · 운송장이 생기면 배송 업데이트에서 등록하세요.
                      </p>
                    ) : (
                      <div className="grid gap-4 sm:grid-cols-2">
                        {/* 인도 */}
                        <div className="rounded-lg border border-border/60 bg-background/80 p-4">
                          <p className="text-sm font-medium text-muted-foreground mb-2">인도</p>
                          {isVisitPickup ? (
                            <div className="space-y-1 text-sm">
                              <div>
                                수령 방법: <b>{pickupMethodLabel}</b>
                              </div>
                              <div>
                                방문 수령 처리일: <b>{data.outAt ? fmtDateOnly(data.outAt) : "-"}</b>
                              </div>
                            </div>
                          ) : data?.shipping?.outbound?.trackingNumber ? (
                            <div className="space-y-1 text-sm">
                              <div>
                                택배사:{" "}
                                <b>
                                  {data.shipping.outbound.courier
                                    ? getCourierDisplayName(data.shipping.outbound.courier)
                                    : "-"}
                                </b>
                              </div>
                              <div>
                                운송장번호:
                                <a
                                  className="underline underline-offset-2"
                                  href={
                                    courierTrackUrl[data.shipping.outbound.courier]?.(
                                      data.shipping.outbound.trackingNumber,
                                    ) ?? "#"
                                  }
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {data.shipping.outbound.trackingNumber}
                                </a>
                              </div>
                              <div>
                                운송장 발송일: <b>{fmtDateOnly(data.shipping.outbound.shippedAt)}</b>
                              </div>
                            </div>
                          ) : (
                            <div className="text-muted-foreground">미등록</div>
                          )}
                        </div>
                        {/* 반납 */}
                        <div className="rounded-lg border border-border/60 bg-background/80 p-4">
                          <p className="text-sm font-medium text-muted-foreground mb-2">반납</p>
                          {data?.shipping?.return?.trackingNumber ? (
                            <div className="space-y-1 text-sm">
                              <div>
                                택배사:{" "}
                                <b>
                                  {data.shipping.return.courier
                                    ? getCourierDisplayName(data.shipping.return.courier)
                                    : "-"}
                                </b>
                              </div>
                              <div>
                                운송장번호:
                                <a
                                  className="underline underline-offset-2"
                                  href={
                                    courierTrackUrl[data.shipping.return.courier]?.(
                                      data.shipping.return.trackingNumber,
                                    ) ?? "#"
                                  }
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {data.shipping.return.trackingNumber}
                                </a>
                              </div>
                              <div>
                                발송일: <b>{fmtDateOnly(data.shipping.return.shippedAt)}</b>
                              </div>
                            </div>
                          ) : (
                            <div className="text-muted-foreground">미등록</div>
                          )}
                        </div>
                      </div>
                    )}
                    <dl className="mt-4 grid gap-3 border-t pt-3 text-sm sm:grid-cols-2">
                      <div><dt className="text-muted-foreground">고객 수령 확인</dt><dd>{data.outAt ? formatDate(data.outAt) : "확인 전"}</dd></div>
                      <div><dt className="text-muted-foreground">실제 반납</dt><dd>{data.returnedAt ? formatDate(data.returnedAt) : "기록 없음"}</dd></div>
                    </dl>
                    {!readOnly && canHandoff && !isVisitPickup && hasOutboundTracking && (
                      <Button asChild variant="outline" size="sm" className="mt-4">
                        <Link href={shippingHref}>인도 운송장 수정</Link>
                      </Button>
                    )}
                  </CardContent>
                </Card>


              </div>
              <div className="min-w-0 space-y-4">
                <Card>
                  <CardHeader><CardTitle>보증금</CardTitle></CardHeader>
                  <CardContent className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 p-3">
                      <strong className="text-lg">{won(data.amount?.deposit)}</strong>
                      <Badge variant={refundUncertain ? "warning" : refundComplete ? "success" : "outline"}>{refundLabel}</Badge>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => showTab("payment", "admin-rental-deposit")}>보증금 상세 보기</Button>
                  </CardContent>
                </Card>
                <Card id="admin-rental-customer" className={cn(adminSurface.card, "overflow-hidden")}>
                  <CardHeader className="border-b border-border/60 bg-muted/20 pb-3">
                    <CardTitle className={adminTypography.sectionTitle}>고객 정보</CardTitle>
                    <CardDescription>연락과 본인 확인에 필요한 정보를 먼저 확인합니다.</CardDescription>
                  </CardHeader>
                  <CardContent className="p-6">
                    <AdminInfoGrid className="grid-cols-1">
                      <AdminInfoItem label="이름" value={data.user?.name || "-"} />
                      <AdminInfoItem label="이메일" value={data.user?.email || "-"} />
                      <AdminInfoItem label="연락처" value={data.user?.phone || "-"} />
                    </AdminInfoGrid>
                  </CardContent>
                </Card>

              </div>
            </div>
          </TabsContent>
          <TabsContent forceMount value="payment" className={tabPanel}>
            <div className={detailColumns}>
              <div className="min-w-0 space-y-4">
                <Card id="admin-rental-payment" tabIndex={-1}>
                  <CardHeader>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle>결제 정보</CardTitle>
                      <Badge variant={getPaymentStatusBadgeSpec(paymentLabel).variant}>{paymentLabel}</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <dl className="divide-y">
                      {[
                        ["결제수단", isNicePayment ? data.paymentCardDisplayName || "NICEPAY 카드" : isBankTransfer ? "무통장입금" : lifecycle?.method || "-"],
                        ["대여료", won(data.amount?.fee)],
                        ["보증금", won(data.amount?.deposit)],
                        ["배송비", "별도 금액 정보 없음"],
                        ...(stringPrice > 0 ? [["스트링 상품", won(stringPrice)]] : []),
                        ...(stringingFee > 0 ? [["교체 서비스비", won(stringingFee)]] : []),
                        [totalLabel, won(data.amount?.total)],
                      ].map(([label, value]) => (
                        <div key={label} className="flex justify-between gap-3 py-2.5">
                          <dt className="text-sm text-muted-foreground">{label}</dt>
                          <dd className="min-w-0 text-right font-semibold tabular-nums">{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <details className="border-t pt-3" open={workflowException || refundUncertain || (!isBankTransfer && paymentWaiting) || undefined}>
                      <summary className="cursor-pointer text-sm font-semibold">결제 승인·업무 반영 근거</summary>
                      <div className="mt-3 space-y-3">
                        {lifecycle && <PaymentLifecycleSummary view={lifecycle} admin />}
                        {paymentSource === "derived" && <p className="text-xs text-muted-foreground">결제 표시값은 대여 상태에서 파생되었습니다.</p>}
                        <div className="flex flex-wrap gap-2">
                          {!readOnly && isNicePayment && data.paymentTid && (
                            <Button variant="outline" size="sm" disabled={busy} onClick={onSyncNicePayment}>
                              {isSyncingNice ? "PG 상태 확인 중…" : "PG 상태 다시 확인"}
                            </Button>
                          )}
                          {!lifecycle?.needsPaymentCheck && <Button asChild variant="outline" size="sm"><Link href="/admin/payments/reconciliation">결제 대사 열기</Link></Button>}
                        </div>
                      </div>
                    </details>
                  </CardContent>
                </Card>
                <Card id="admin-rental-deposit" tabIndex={-1}>
                  <CardHeader><CardTitle>보증금 처리</CardTitle></CardHeader>
                  <CardContent className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 p-3">
                      <strong className="text-lg">{won(data.amount?.deposit)}</strong>
                      <Badge variant={refundUncertain ? "warning" : refundComplete ? "success" : "outline"}>{refundLabel}</Badge>
                    </div>
                    {refundComplete && <p className="text-sm">{formatDate(data.depositRefundedAt)}</p>}
                    {refundUncertain && (
                      <p className="text-sm text-warning">{data.depositRefund?.status === "processing"
                        ? "환불 처리 중입니다. 결제 대사에서 저장 상태를 확인하세요."
                        : "결제 대사에서 환불 결과를 확인하세요."}</p>
                    )}
                    {!readOnly && canClearRefund && (
                      <Button variant="outline" size="sm" disabled={busy} onClick={() => openConfirmation("refundClear")}>수동 환불 기록 정정</Button>
                    )}
                  </CardContent>
                </Card>
              </div>
              <div className="min-w-0 space-y-4">
                {/* 취소 요청 상태 안내 (관리자용) */}
                {cancelInfo && (
                  <div id="admin-rental-cancel" tabIndex={-1}>
                    <AdminCancelRequestCard
                      className={cn("mt-0", hasCancelRequested && "border-warning/50 bg-warning/5")}
                      badgeLabel={cancelInfo.badgeLabel}
                      description={cancelInfo.description}
                      reasonSummary={cancelInfo.reasonSummary}
                      tone={cancelInfo.tone}
                    >
                      {/* 요청 상태일 때만 승인/거절 버튼 노출 */}
                      {!readOnly && hasCancelRequested && !pgCancelPending && (normalizedStatus === "pending" || normalizedStatus === "paid") && (
                        <div className="mt-3 flex flex-wrap gap-2 items-center">
                          <Button
                            size="sm"
                            className="bg-primary hover:bg-primary/90 text-primary-foreground"
                            disabled={busy}
                            onClick={() => {
                              if (busy) return;
                              openConfirmation("approveCancel");
                            }}
                          >
                            {busyAction === "approveCancel" ? "승인 처리중…" : "요청 승인"}
                          </Button>

                          <Button
                            size="sm"
                            variant="outline"
                            className="border-border text-primary hover:bg-muted"
                            disabled={busy}
                            onClick={() => {
                              if (busy) return;
                              openConfirmation("rejectCancel");
                            }}
                          >
                            {busyAction === "rejectCancel" ? "거절 처리중…" : "요청 거절"}
                          </Button>
                        </div>
                      )}
                    </AdminCancelRequestCard>
                  </div>
                )}


                {!cancelInfo && <Card><CardHeader><CardTitle>취소·환불</CardTitle></CardHeader><CardContent className="text-sm text-muted-foreground">등록된 취소 요청이 없습니다.</CardContent></Card>}
                {(hasCancelRefundAccount || hasLegacyRefundAccount) && (
                  <div className="space-y-3">
                    <p className="text-sm font-medium text-muted-foreground">보증금 환급 정보</p>
                    {hasCancelRefundAccount && (
                      <div className="rounded-lg border border-primary/30 bg-primary/5 p-4">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="text-sm font-semibold text-foreground">
                              취소 요청 시 제출한 환불 계좌
                            </p>
                            <p className="mt-1 text-xs text-foreground/75">
                              취소 요청 시 고객이 제출한 환불 계좌입니다. 환불 처리 전 이 계좌를
                              우선 검토하세요.
                            </p>
                          </div>
                          <Badge variant="outline" className="border-primary/40 text-primary">
                            우선 검토
                          </Badge>
                        </div>
                        <dl className="mt-3 space-y-1 text-sm text-foreground">
                          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
                            <dt className="text-muted-foreground">환급 은행</dt>
                            <dd>{cancelRefundAccount?.bankLabel || "미입력"}</dd>
                          </div>
                          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
                            <dt className="text-muted-foreground">계좌번호</dt>
                            <dd className="font-mono">
                              {cancelRefundAccount?.account || "미입력"}
                            </dd>
                          </div>
                          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
                            <dt className="text-muted-foreground">예금주</dt>
                            <dd>{cancelRefundAccount?.holder || "미입력"}</dd>
                          </div>
                        </dl>
                        {cancelRefundAccount?.account && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="mt-3"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(cancelRefundAccount.account);
                                showSuccessToast("취소 요청 환불 계좌번호를 복사했습니다");
                              } catch {
                                showErrorToast("계좌번호 복사에 실패했습니다");
                              }
                            }}
                          >
                            <Copy className="mr-2 h-4 w-4" />
                            계좌번호 복사
                          </Button>
                        )}
                      </div>
                    )}

                    {hasLegacyRefundAccount && (
                      <div
                        className={cn(
                          "rounded-lg border p-4",
                          hasCancelRefundAccount
                            ? "border-border/60 bg-muted/20"
                            : "border-border bg-muted/20 dark:bg-card",
                        )}
                      >
                        <p className="text-sm font-medium text-foreground">보증금 환불 계좌</p>
                        <p className="mt-1 text-xs text-foreground/75">
                          기존에 등록된 보증금 환불 계좌입니다. 취소 요청 계좌가 없을 때 참고용으로
                          확인하세요.
                        </p>
                        <dl className="mt-3 space-y-1 text-sm text-foreground">
                          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
                            <dt className="text-muted-foreground">환급 은행</dt>
                            <dd>{getRefundBankLabel(data.refundAccount.bank) || "미입력"}</dd>
                          </div>
                          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
                            <dt className="text-muted-foreground">예금주</dt>
                            <dd>{data.refundAccount.holderMasked || "미입력"}</dd>
                          </div>
                          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
                            <dt className="text-muted-foreground">계좌번호</dt>
                            <dd className="font-mono">
                              {data.refundAccount.accountMasked || "미입력"}
                            </dd>
                          </div>
                        </dl>
                        <Button
                          variant="outline"
                          size="sm"
                          className="mt-3"
                          onClick={async () => {
                            try {
                              const j = await adminFetcher<{
                                bank?: string;
                                holder?: string;
                                account?: string;
                              }>(`/api/admin/rentals/${id}/refund-account`, {
                                cache: "no-store",
                              });
                              const text = `[${j.bank}] ${j.holder} / ${j.account}`;
                              await navigator.clipboard.writeText(text);
                              showSuccessToast("보증금 환불 계좌 정보를 복사했습니다");
                            } catch {
                              showErrorToast("네트워크 오류");
                            }
                          }}
                        >
                          전체 계좌 보기/복사
                        </Button>
                      </div>
                    )}
                  </div>
                )}

              </div>
            </div>
          </TabsContent>
          <TabsContent forceMount value="history" className={tabPanel}>
            <div id="admin-rental-history-panel" tabIndex={-1} className={detailColumns}>
              <div className="min-w-0 space-y-4">
                {hasLatestProcessingSummary && (
                  <Card><CardHeader><CardTitle>최근 처리</CardTitle></CardHeader>
                    <CardContent className="space-y-1 text-sm">
                      {isVariantStockMode && (
                        <p>조합 재고 · {stringColorLabel(effectiveStockDeduction?.colorValue) || "-"} / {formatGaugeLabel(effectiveStockDeduction?.gaugeValue) || "-"}</p>
                      )}
                      <p>{[latestProcessingAction, latestProcessingActor, latestProcessingDate].filter(Boolean).join(" · ")}</p>
                      {(latestProcessingHistory?.from || latestProcessingHistory?.to) && (
                        <p>{formatRentalHistoryStatus(latestProcessingHistory?.from)} → {formatRentalHistoryStatus(latestProcessingHistory?.to)}</p>
                      )}
                    </CardContent>
                  </Card>
                )}
                <AdminRentalHistory id={id} servicePickupMethod={servicePickupMethod} />
              </div>
              <AdminInternalNotesCard targetType="rental" targetId={data.id} readOnly={readOnly} />
            </div>
          </TabsContent>
        </Tabs>
        {!readOnly && pendingDialogConfig && (
          <AdminConfirmDialog
            open={pendingAction !== null}
            onOpenChange={(open) => {
              if (!open) setPendingAction(null);
            }}
            onCancel={() => setPendingAction(null)}
            onConfirm={handleConfirmPendingAction}
            severity={getPendingActionSeverity(pendingAction)}
            title={pendingDialogConfig.title}
            description={pendingDialogConfig.description}
            confirmText={pendingDialogConfig.confirmText}
            cancelText="취소"
            confirmDisabled={busy || !pendingAction || !canExecute(pendingAction)}
            statusChange={pendingStatusChange}
            restoreFocus={() => {
              const trigger = dialogTrigger.current;
              if (trigger?.isConnected && !trigger.matches(":disabled")) trigger.focus();
              else workflowHeading.current?.focus();
            }}
            eventKey={pendingDialogConfig.eventKey}
            eventMeta={pendingDialogConfig.eventMeta}
          />
        )}

      </div>
    </AdminPageShell>
  );
}
