"use client";

import { PaymentLifecycleBadge } from "@/components/payments/PaymentLifecycleSummary";

import CustomerTypeFilter from "@/app/features/orders/components/order-filters/CustomerTypeFilter";
import { OrderStatusFilter } from "@/app/features/orders/components/order-filters/OrderStatusFilter";
import { OrderTypeFilter } from "@/app/features/orders/components/order-filters/OrderTypeFilter";
import { PaymentStatusFilter } from "@/app/features/orders/components/order-filters/PaymentStatusFilter";
import { ShippingStatusFilter } from "@/app/features/orders/components/order-filters/ShippingStatusFilter";
import { getAdminStringingShipping } from "@/app/features/stringing-applications/lib/admin-shipping";
import { useOrderStore } from "@/app/store/orderStore";
import { useStringingStore } from "@/app/store/stringingStore";
import { adminSurface, adminTypography } from "@/components/admin/admin-typography";
import { adminDataTable } from "@/components/admin/AdminDataTable";
import {
  AdminListBody,
  AdminListCell,
  AdminListColumnHeader,
  AdminListRow,
  AdminListTable,
  AdminMoneyBlock,
  AdminRowActions,
} from "@/components/admin/AdminListTable";
import AdminPageHeader from "@/components/admin/AdminPageHeader";
import { PortfolioDemoDataBadge } from "@/components/admin/PortfolioDemoDataBadge";
import AdminPageShell from "@/components/admin/AdminPageShell";
import AdminReferencePopover from "@/components/admin/AdminReferencePopover";
import AdminRowActionMenu from "@/components/admin/AdminRowActionMenu";
import { AdminSemanticBadge as Badge } from "@/components/admin/AdminSemanticBadge";
import AsyncState from "@/components/system/AsyncState";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { getAdminOrderPaymentState } from "@/lib/admin/order-payment-display";
import { inferNextActionForOperationItem } from "@/lib/admin/next-action-guidance";
import { labelOrderStatus } from "@/lib/admin/status-labels";
import { getShippingMethodBadge, getTrackingBadge } from "@/lib/badge-style";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import { swrTransientRetryConfig } from "@/lib/fetchers/swrRetryPolicy";
import {
  canConfirmOrderByStatus,
  getOrderFulfillmentMethod,
  getOrderStatusLabelForDisplay,
  hasAnyRegisteredFulfillmentField,
  isVisitPickupOrder,
} from "@/lib/order-shipping";
import { isCancelFinalizedOrderStatus, needsOrderCancelFinalization } from "@/lib/orders/cancel-finalization";
import { getPaymentDisplaySummary } from "@/lib/payments/payment-display";
import { shortenId } from "@/lib/shorten";
import {
  isOrderTerminalStatus,
  isStringingCanceledStatus,
  isStringingCompletedStatus,
} from "@/lib/status/flow-status";
import {
  getCommonApplicationStatusLabel,
  getCommonOrderStatusLabel,
  getCommonPaymentStatusLabel,
} from "@/lib/status-labels/base";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import type { ApiResponse, OrderWithType } from "@/lib/types/order";
import { cn } from "@/lib/utils";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CreditCard,
  Search,
  Truck,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import useSWR, { useSWRConfig } from "swr";

const ORDER_LIST_COLUMNS =
  "grid-cols-[minmax(158px,1fr)_minmax(152px,1.1fr)_minmax(120px,0.7fr)_minmax(184px,1.3fr)_minmax(112px,0.6fr)_56px]";

type OrdersPreset = "stringing" | "payment-completed" | "delivery-completed" | "cancelRequests" | null;
type CancelFilter = "all" | "requested" | "approved" | "rejected";

const ORDERS_HREF = "/admin/orders";
const QUICK_VIEW_STYLE = "border-primary/25 bg-primary/10 text-primary hover:bg-primary/15";

export default function OrdersClient({ preset, readOnly }: { preset: OrdersPreset; readOnly: boolean }) {
  const router = useRouter();
  const isStringing = preset === "stringing";
  const initialType = isStringing ? "서비스"
    : preset === "payment-completed" || preset === "delivery-completed" ? "상품" : "all";
  const initialStatus = preset === "delivery-completed" ? "배송완료" : "all";
  const initialPayment = preset === "payment-completed" ? "결제완료" : "all";
  const initialCancel = preset === "cancelRequests" ? "requested" : "all";
  const scopeTitle = isStringing ? "스트링 교체" : "주문 관리";
  const { mutate: mutateGlobal } = useSWRConfig();

  // 현재 페이지 번호 상태
  const [page, setPage] = useState(1);

  // 검색어 상태
  const [searchTerm, setSearchTerm] = useState("");

  // 필터 상태들
  const [statusFilter, setStatusFilter] = useState(initialStatus);
  const [typeFilter, setTypeFilter] = useState(initialType);
  const [paymentFilter, setPaymentFilter] = useState(initialPayment);
  const [shippingFilter, setShippingFilter] = useState("all");
  const [customerTypeFilter, setCustomerTypeFilter] = useState("all");
  const [cancelFilter, setCancelFilter] = useState<CancelFilter>(initialCancel);

  // 고급 검색 토글 상태
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [syncingNiceOrderId, setSyncingNiceOrderId] = useState<string | null>(null);

  // 정렬 상태 (서버 정렬 기준)
  const [sortBy, setSortBy] = useState<"date" | "total">("date");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");

  const serverSort = useMemo(() => {
    const prefix = sortDirection === "desc" ? "-" : "";
    return `${prefix}${sortBy}`;
  }, [sortBy, sortDirection]);

  // 날짜 필터 상태
  const [selectedDate, setSelectedDate] = useState<Date | undefined>(undefined);

  // 한 페이지에 보여줄 항목 수
  const limit = 10;

  /**
   * 서버로 "검색/필터/날짜"까지 같이 전달하기 위한 쿼리스트링
   * - 서버가 아직 이 파라미터를 무시하더라도(미구현) 안전함
   * - 다음 단계에서 /api/orders가 이 값을 받아 "필터 → 페이징"으로 처리하면
   *   '현재 페이지 10개만 필터링' 문제가 구조적으로 해결됨
   */
  const qs = useMemo(() => {
    const sp = new URLSearchParams();
    sp.set("page", String(page));
    sp.set("limit", String(limit));

    if (searchTerm.trim()) sp.set("q", searchTerm.trim());
    if (statusFilter !== "all") sp.set("status", statusFilter);
    if (typeFilter !== "all") sp.set("type", typeFilter);
    if (paymentFilter !== "all") sp.set("payment", paymentFilter);
    if (shippingFilter !== "all") sp.set("shipping", shippingFilter);
    if (customerTypeFilter !== "all") sp.set("customerType", customerTypeFilter);
    if (cancelFilter !== "all") sp.set("cancel", cancelFilter);
    sp.set("sort", serverSort);

    // 날짜는 KST 기준 YYYY-MM-DD로 보내는 게 안전함(UTC toISOString 오차 방지)
    if (selectedDate) {
      const kstDay = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(selectedDate); // e.g. "2025-12-31"
      sp.set("date", kstDay);
    }

    return sp.toString();
  }, [
    page,
    limit,
    searchTerm,
    statusFilter,
    typeFilter,
    paymentFilter,
    shippingFilter,
    customerTypeFilter,
    cancelFilter,
    selectedDate,
    serverSort,
  ]);

  /**
   * 필터/검색/날짜가 바뀌면 1페이지부터 다시 조회
   * - 안 하면, 기존에 page가 3~5 같은 상태에서 조건이 바뀌어
   *   "비어 보이는 페이지"가 나올 수 있음
   */
  useEffect(() => {
    setPage(1);
  }, [
    searchTerm,
    statusFilter,
    typeFilter,
    paymentFilter,
    shippingFilter,
    customerTypeFilter,
    cancelFilter,
    selectedDate,
    sortBy,
    sortDirection,
  ]);

  // SWR 훅: page/limit + 검색/필터/날짜까지 쿼리로 포함
  const { data, error, isLoading, mutate } = useSWR<ApiResponse>(
    `/api/orders?${qs}`,
    authenticatedSWRFetcher,
    {
      ...swrTransientRetryConfig,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );
  // 데이터 준비: data.items, data.total
  const orders = data?.items ?? []; // 현재 페이지 항목 배열
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / limit));

  // 제한형 페이지 네이션
  function getPaginationItems(page: number, totalPages: number, delta = 2): (number | string)[] {
    // 한 페이지만 있으면 그냥 1만 반환
    if (totalPages <= 1) return [1];

    const items: (number | string)[] = [1];
    const left = Math.max(2, page - delta);
    const right = Math.min(totalPages - 1, page + delta);

    if (left > 2) items.push("dots-left");
    for (let i = left; i <= right; i++) items.push(i);
    if (right < totalPages - 1) items.push("dots-right");

    items.push(totalPages);
    return items;
  }

  function getProductServiceSummary(order: OrderWithType, linkedApplication: OrderWithType["linkedStringingApplication"]) {
    const itemNames = Array.isArray(order.items)
      ? order.items
          .map((item: any) => String(item?.name ?? item?.productName ?? item?.title ?? "").trim())
          .filter(Boolean)
      : [];
    const firstItem = order.items?.[0];
    const isProductOrder = order.__type === "order" && Boolean(firstItem?.name);
    const primary =
      order.__type === "stringing_application"
        ? order.stringSummary || "교체서비스 신청"
        : itemNames[0] || order.type || "주문 상품";
    const details = [
      isProductOrder && firstItem && firstItem.quantity > 0 ? `${firstItem.quantity}개` : null,
      isProductOrder && firstItem?.selectedGauge ? `게이지 ${firstItem.selectedGauge}` : null,
      isProductOrder ? firstItem?.selectedColorLabel ?? firstItem?.selectedColor : null,
      linkedApplication?.stringSummary && linkedApplication.stringSummary !== primary
        ? `장착 스트링: ${linkedApplication.stringSummary}`
        : null,
      (order as any)?.racketSummary ? `라켓: ${(order as any).racketSummary}` : null,
      (order as any)?.packageTitle ? `패키지: ${(order as any).packageTitle}` : null,
      itemNames.length > 1 ? `외 ${itemNames.length - 1}개` : null,
    ].filter(Boolean);
    return { primary, details, itemNames };
  }

  // 연결 신청서는 "최신 수정/생성 시각" 기준으로 1건을 선택해 요약에 사용
  function getLatestStringingApplicationInGroup(group: OrderWithType[]) {
    const apps = group.filter((o) => o.__type === "stringing_application") as Array<
      OrderWithType & { updatedAt?: string; createdAt?: string }
    >;
    if (apps.length === 0) return null;

    const getStamp = (app: { updatedAt?: string; createdAt?: string }, idx: number) => {
      const raw = app.updatedAt ?? app.createdAt;
      const ts = raw ? new Date(raw).getTime() : Number.NaN;
      return Number.isFinite(ts) ? ts : -idx;
    };

    return apps
      .map((app, idx) => ({ app, ts: getStamp(app, idx), idx }))
      .sort((a, b) => (b.ts !== a.ts ? b.ts - a.ts : a.idx - b.idx))[0]?.app;
  }

  // 날짜 포맷터
  const formatDate = (dateString: string) =>
    new Intl.DateTimeFormat("ko-KR", {
      year: "2-digit",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(dateString));

  // 금액 포맷터
  const formatCurrency = (amount: number) =>
    new Intl.NumberFormat("ko-KR", {
      style: "currency",
      currency: "KRW",
    }).format(amount);

  function resetFilters(view: "preset" | "payment" | "shipping" | "product" = "preset") {
    setPage(1);
    setSearchTerm("");
    setStatusFilter(view === "preset" ? initialStatus : "all");
    setTypeFilter(view === "preset" ? initialType : view === "product" ? "상품" : isStringing ? "서비스" : "all");
    setPaymentFilter(view === "preset" ? initialPayment : view === "payment" ? "결제대기" : "all");
    setShippingFilter(view === "shipping" ? "미등록" : "all");
    setCustomerTypeFilter("all");
    setCancelFilter(view === "preset" ? initialCancel : "all");
    setSelectedDate(undefined);
    setSortBy("date");
    setSortDirection("desc");
  }

  const hasQuickViewModifiers = Boolean(searchTerm.trim() || selectedDate || customerTypeFilter !== "all");
  const quickViews = [
    { key: "all", label: "전체", href: isStringing ? null : ORDERS_HREF, selected: typeFilter === (isStringing ? "서비스" : "all") &&
      statusFilter === "all" && paymentFilter === "all" && shippingFilter === "all" && cancelFilter === "all" },
    { key: "payment", label: "결제대기", selected: typeFilter === "all" &&
      statusFilter === "all" && paymentFilter === "결제대기" && shippingFilter === "all" && cancelFilter === "all" },
    { key: "cancel", label: "취소 요청", href: `${ORDERS_HREF}?preset=cancelRequests`, selected: typeFilter === "all" &&
      statusFilter === "all" && paymentFilter === "all" && shippingFilter === "all" && cancelFilter === "requested" },
    { key: "shipping", label: isStringing ? "택배 운송장 미등록" : "배송 확인 · 택배 미등록", selected: typeFilter === (isStringing ? "서비스" : "all") &&
      statusFilter === "all" && paymentFilter === "all" && shippingFilter === "미등록" && cancelFilter === "all" },
    { key: "payment-completed", label: "상품 결제완료", href: `${ORDERS_HREF}?preset=payment-completed`, selected: typeFilter === "상품" &&
      statusFilter === "all" && paymentFilter === "결제완료" && shippingFilter === "all" && cancelFilter === "all" },
    { key: "delivery-completed", label: "상품 배송·수령완료", href: `${ORDERS_HREF}?preset=delivery-completed`, selected: typeFilter === "상품" &&
      statusFilter === "배송완료" && paymentFilter === "all" && shippingFilter === "all" && cancelFilter === "all" },
    { key: "product", label: "상품 주문", selected: typeFilter === "상품" &&
      statusFilter === "all" && paymentFilter === "all" && shippingFilter === "all" && cancelFilter === "all" },
    { key: "service", label: "스트링 교체", href: `${ORDERS_HREF}?preset=stringing`, selected: typeFilter === "서비스" &&
      statusFilter === "all" && paymentFilter === "all" && shippingFilter === "all" && cancelFilter === "all" },
  ] as const;
  const visibleQuickViews = isStringing ? quickViews.filter(({ key }) => key === "all" || key === "shipping") : quickViews;
  const activeQuickView = hasQuickViewModifiers ? undefined : visibleQuickViews.find(({ selected }) => selected);
  const presetLabel = preset === "payment-completed" ? "상품 결제완료"
    : preset === "delivery-completed" ? "상품 배송·수령완료"
    : preset === "cancelRequests" ? "취소 요청" : isStringing ? "스트링 교체" : null;

  const appliedFilterLabels = [
    searchTerm.trim() ? `검색어 “${searchTerm.trim()}”` : null,
    statusFilter !== "all" ? `상태 ${statusFilter}` : null,
    typeFilter === "상품" ? "상품 주문 · 교체 연계 주문 포함"
      : typeFilter === "서비스" ? "교체서비스 · 연결 주문 포함"
      : typeFilter !== "all" ? typeFilter : null,
    paymentFilter !== "all" ? `결제 ${paymentFilter}` : null,
    shippingFilter !== "all" ? `운송장 ${shippingFilter}` : null,
    customerTypeFilter === "member" ? "회원" : customerTypeFilter === "guest" ? "비회원" : null,
    cancelFilter === "requested" ? "취소 요청"
      : cancelFilter === "approved" ? "취소 승인"
      : cancelFilter === "rejected" ? "취소 거절" : null,
    selectedDate ? `접수일 ${selectedDate.toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" })}` : null,
  ].filter(Boolean);

  // 정렬 헤더 클릭 핸들러
  const handleSort = (key: "date" | "total") => {
    if (sortBy === key) {
      setSortDirection((dir) => (dir === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(key);
      setSortDirection("asc");
    }
  };

  // 배송정보 업데이트 네비게이션
  const handleShippingUpdate = async (orderId: string) => {
    try {
      const res = await fetch(`/api/orders/${orderId}`, {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) {
        showErrorToast("주문 정보를 불러올 수 없습니다.");
        return;
      }
      const order = await res.json();
      if (["취소", "결제취소"].includes(order.status)) {
        showErrorToast("취소된 주문은 배송 정보를 등록할 수 없습니다.");
        return;
      }

      // "상품 상품 구매 + 교체서비스 신청서"가 연결된 케이스면
      // 운송장/배송정보는 "신청서"에서만 관리하도록 강제한다.
      // - 따라서 신청서 배송등록 페이지로 자동 이동
      const appIdFromList =
        Array.isArray(order.stringingApplications) && order.stringingApplications.length > 0
          ? order.stringingApplications
              .filter((a: any) => a?.id)
              .sort(
                (a: any, b: any) =>
                  new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime(),
              )[0]?.id
          : null;
      const appId = appIdFromList ?? order.stringingApplicationId ?? null;

      if (order.isStringServiceApplied && appId) {
        showSuccessToast(
          "이 주문은 교체서비스 신청서와 연결되어 있어 배송 정보는 신청서에서 관리합니다.",
        );
        router.push(`/admin/applications/stringing/${appId}/shipping-update`);
        return;
      }

      router.push(`/admin/orders/${orderId}/shipping-update`);
    } catch {
      showErrorToast("오류가 발생했습니다. 다시 시도해주세요.");
    }
  };

  function canSyncNicePayment(order: OrderWithType) {
    if (order.__type !== "order") return false;
    const provider = String(
      order.paymentInfo?.provider ?? order.paymentProvider ?? "",
    ).toLowerCase();
    const tid = String(order.paymentInfo?.tid ?? order.paymentTid ?? "").trim();
    const status = String(order.status ?? "").toLowerCase();
    return (
      provider === "nicepay" &&
      Boolean(tid) &&
      !status.includes("취소") &&
      !status.includes("환불") &&
      status !== "canceled" &&
      status !== "cancelled" &&
      status !== "refunded"
    );
  }

  async function handleNicePaymentSync(orderId: string) {
    if (readOnly || syncingNiceOrderId) return;
    setSyncingNiceOrderId(orderId);
    try {
      const res = await fetch(`/api/payments/nice/sync/${orderId}`, { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.success === false) {
        throw new Error(json?.error || "PG 상태 확인에 실패했습니다.");
      }
      await mutate();
      await mutateGlobal(
        (key) => typeof key === "string" && key.startsWith("/api/admin/operations"),
      );
      showSuccessToast("PG 결제 상태를 확인했습니다.");
    } catch (error: any) {
      showErrorToast(`PG 상태 확인 실패: ${error?.message || "알 수 없는 오류"}`);
    } finally {
      setSyncingNiceOrderId(null);
    }
  }

  // 스트링 상품 주문과 그에 연결된 교체 서비스 신청을 "묶음"으로 그룹화하는 함수
  function groupLinkedOrders(orders: OrderWithType[]) {
    // @param orders 주문 목록 (OrderWithType[])
    // @returns OrderWithType[][] 형태로 반환되며,
    //  - 일반 주문만 있는 경우 → [[order]]
    //  - 연결된 상품 + 서비스 신청이 있으면 → [[productOrder, stringingApplication]]
    const visited = new Set(); // 중복 방지를 위한 방문 체크용 Set
    const groups: OrderWithType[][] = []; // 반환할 그룹 배열 (이중 배열)

    for (const order of orders) {
      // 이미 방문한 주문이면 skip
      if (visited.has(order.id)) continue;

      // 📌 스트링 교체 서비스 신청이면 (stringing_application)
      if (order.__type === "stringing_application" && order.linkedOrderId) {
        // 연결된 상품 주문 찾기
        const linked = orders.find((o) => o.id === order.linkedOrderId);

        if (linked) {
          //  연결된 상품 주문과 함께 묶음으로 그룹에 추가
          groups.push([linked, order]);

          // 둘 다 visited 처리
          visited.add(order.id);
          visited.add(linked.id);
        } else {
          //  연결된 상품 주문 못 찾으면 단독으로 묶음 처리
          groups.push([order]);
          visited.add(order.id);
        }
      }

      //  일반 주문인데 아무 교체 서비스도 연결되지 않은 경우
      else if (!orders.some((o) => o.linkedOrderId === order.id)) {
        groups.push([order]);
        visited.add(order.id);
      }

      // else 생략: 이미 연결된 상품 주문은 위에서 처리되기 때문에 따로 처리 안함
    }

    return groups;
  }

  return (
    <AdminPageShell variant="wide">
      <AdminPageHeader
        title={scopeTitle}
        description={isStringing ? "단독 교체 신청과 교체서비스가 연결된 주문을 확인합니다." : "상품 주문과 교체서비스 신청을 확인합니다."}
        actions={<Button asChild variant="outline"><Link href="/admin/operations">운영 업무 보기</Link></Button>}
      />

      <nav aria-label={`${scopeTitle} 빠른 보기`} className="my-4 flex flex-wrap items-center gap-2">
        {visibleQuickViews.map((view) => {
          const active = activeQuickView?.key === view.key;
          const href = "href" in view ? view.href : undefined;
          return href ? (
            <Button key={view.key} asChild size="sm" variant="outline" className={active ? QUICK_VIEW_STYLE : undefined}>
              <Link href={href} aria-current={active ? "true" : undefined}
                onNavigate={() => {
                  if (href === (preset ? `${ORDERS_HREF}?preset=${preset}` : ORDERS_HREF)) resetFilters();
                }}>
                {view.label}
              </Link>
            </Button>
          ) : (
            <Button key={view.key} type="button" size="sm" variant="outline"
              className={active ? QUICK_VIEW_STYLE : undefined} aria-pressed={active}
              onClick={() => resetFilters(view.key === "payment" || view.key === "shipping" || view.key === "product" ? view.key : "preset")}>
              {view.label}
            </Button>
          );
        })}
      </nav>

      <section className={cn(adminSurface.card, "min-w-0")} aria-label={`${scopeTitle} 검색과 결과`}>
        <div className="space-y-3 border-b border-border p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 grow basis-64">
              <Search className="absolute left-3 top-3 size-4 text-muted-foreground" aria-hidden="true" />
              <Input type="search" aria-label="주문·교체 신청 통합 검색"
                placeholder="문서 ID, 고객명, 이메일 검색" className="w-full pl-9 pr-10"
                value={searchTerm} onChange={(event) => setSearchTerm(event.target.value)} />
              {searchTerm && (
                <Button type="button" variant="ghost" size="icon" className="absolute right-0 top-0"
                  onClick={() => setSearchTerm("")} aria-label="검색어 지우기">
                  <X className="size-4" aria-hidden="true" />
                </Button>
              )}
            </div>
            <div className="w-full sm:w-40">
              <PaymentStatusFilter value={paymentFilter} onChange={setPaymentFilter} />
            </div>
            <Button type="button" variant="outline" aria-expanded={showAdvanced} aria-controls="orders-advanced-filters"
              onClick={() => setShowAdvanced((current) => !current)}>
              {showAdvanced ? "상세 필터 닫기" : "상세 필터"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => resetFilters()}>초기화</Button>
          </div>
          <p className={cn(adminTypography.caption, "[overflow-wrap:anywhere]")} aria-live="polite">
            {presetLabel ? `시작 보기 ${presetLabel} · ` : ""}
            {appliedFilterLabels.length ? appliedFilterLabels.join(" · ") : "전체 거래"}
          </p>
          <div id="orders-advanced-filters" hidden={!showAdvanced}>
            <div className="grid w-full grid-cols-1 gap-2 border-t border-border pt-3 md:grid-cols-2 xl:grid-cols-4">
              <CustomerTypeFilter value={customerTypeFilter} onChange={setCustomerTypeFilter} />
              <OrderStatusFilter value={statusFilter} onChange={setStatusFilter} />
              <ShippingStatusFilter value={shippingFilter} onChange={setShippingFilter} />
              {!isStringing && <OrderTypeFilter value={typeFilter} onChange={setTypeFilter} />}
              <Select
                value={cancelFilter}
                onValueChange={(value: CancelFilter) => setCancelFilter(value)}
              >
                <SelectTrigger className="h-9" aria-label="취소 상태 필터">
                  <SelectValue placeholder="취소 상태" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">취소 상태 전체</SelectItem>
                  <SelectItem value="requested">취소 요청</SelectItem>
                  <SelectItem value="approved">취소 승인</SelectItem>
                  <SelectItem value="rejected">취소 거절</SelectItem>
                </SelectContent>
              </Select>
              <Input
                type="date"
                aria-label="주문 날짜 필터"
                className="h-9"
                value={
                  selectedDate
                    ? new Intl.DateTimeFormat("en-CA", {
                        timeZone: "Asia/Seoul",
                        year: "numeric",
                        month: "2-digit",
                        day: "2-digit",
                      }).format(selectedDate)
                    : ""
                }
                onChange={(event) =>
                  setSelectedDate(
                    event.target.value
                      ? new Date(`${event.target.value}T00:00:00+09:00`)
                      : undefined,
                  )
                }
              />
              <div className="flex min-w-0 gap-2">
                <Select
                  value={sortBy}
                  onValueChange={(value) => setSortBy(value as "date" | "total")}
                >
                  <SelectTrigger className="h-9 min-w-0 flex-1" aria-label="주문 정렬 기준">
                    <SelectValue placeholder="정렬 기준" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="date">주문일</SelectItem>
                    <SelectItem value="total">거래 금액</SelectItem>
                  </SelectContent>
                </Select>
                <Select
                  value={sortDirection}
                  onValueChange={(value) => setSortDirection(value as "asc" | "desc")}
                >
                  <SelectTrigger className="h-9 min-w-0 flex-1" aria-label="주문 정렬 방향">
                    <SelectValue placeholder="정렬 방향" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="desc">내림차순</SelectItem>
                    <SelectItem value="asc">오름차순</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        </div>

      {/* 주문 목록 */}
      <AdminListTable
        className="rounded-t-none border-0"
        title={isStringing ? "교체서비스 목록" : "주문 목록"}
        viewLabel={activeQuickView?.label ?? "맞춤 필터"}
        resultLabel={error ? "조회 실패" : data ? `총 ${data.total.toLocaleString("ko-KR")}건` : isLoading ? "조회 중" : "미조회"}
        columnsClassName={ORDER_LIST_COLUMNS}
        ariaLabel={`${scopeTitle} 목록`}
      >
        <AdminListColumnHeader columnsClassName={ORDER_LIST_COLUMNS}>
          <div
            role="columnheader"
            aria-sort={
              sortBy === "date" ? (sortDirection === "asc" ? "ascending" : "descending") : "none"
            }
            className="min-w-0 px-3 py-2.5"
          >
            <button
              type="button"
              aria-label="접수일 정렬"
              onClick={() => handleSort("date")}
              className={cn(
                "inline-flex min-h-8 items-center gap-1 rounded-sm text-left transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                sortBy === "date" && "text-primary",
              )}
            >
              거래 · 고객
              {sortBy === "date" ? (
                sortDirection === "asc" ? (
                  <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                )
              ) : (
                <ArrowUpDown
                  className="h-3.5 w-3.5 text-muted-foreground opacity-50"
                  aria-hidden="true"
                />
              )}
            </button>
          </div>
          <div role="columnheader" className="min-w-0 px-3 py-2.5">
            상품 · 라켓
          </div>
          <div role="columnheader" className="min-w-0 px-3 py-2.5">
            결제
          </div>
          <div role="columnheader" className="min-w-0 px-3 py-2.5">
            상태 · 다음 작업
          </div>
          <div
            role="columnheader"
            aria-sort={
              sortBy === "total" ? (sortDirection === "asc" ? "ascending" : "descending") : "none"
            }
            className="min-w-0 px-2 py-2.5 text-right"
          >
            <button
              type="button"
              aria-label="거래 금액 정렬"
              onClick={() => handleSort("total")}
              className={cn(
                "ml-auto inline-flex min-h-8 items-center justify-end gap-1 rounded-sm text-right transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                sortBy === "total" && "text-primary",
              )}
            >
              거래 금액
              {sortBy === "total" ? (
                sortDirection === "asc" ? (
                  <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                )
              ) : (
                <ArrowUpDown
                  className="h-3.5 w-3.5 text-muted-foreground opacity-50"
                  aria-hidden="true"
                />
              )}
            </button>
          </div>
          <div role="columnheader" className="min-w-0 px-2 py-2.5 text-right">
            작업
          </div>
        </AdminListColumnHeader>

        <AdminListBody>
          {error ? (
            <AdminListRow columnsClassName={ORDER_LIST_COLUMNS} ariaLabel="주문 목록 오류">
              <AdminListCell className="col-span-6 py-6">
                <AsyncState
                  kind="error"
                  tone="admin"
                  variant="inline"
                  resourceName="주문 데이터"
                  onAction={() => {
                    void mutate();
                  }}
                />
              </AdminListCell>
            </AdminListRow>
          ) : isLoading ? (
            Array.from({ length: 4 }).map((_, rowIndex) => (
              <AdminListRow
                key={`orders-list-skeleton-${rowIndex}`}
                columnsClassName={ORDER_LIST_COLUMNS}
                ariaLabel="주문 불러오는 중"
              >
                {Array.from({ length: 6 }).map((__, cellIndex) => (
                  <AdminListCell key={`orders-list-skeleton-${rowIndex}-${cellIndex}`}>
                    <Skeleton className="h-6 w-full" />
                  </AdminListCell>
                ))}
              </AdminListRow>
            ))
          ) : !data ? (
            <AdminListRow columnsClassName={ORDER_LIST_COLUMNS}>
              <AdminListCell className="col-span-6 py-6 text-center">목록 미조회</AdminListCell>
            </AdminListRow>
          ) : data.items.length === 0 ? (
            <AdminListRow columnsClassName={ORDER_LIST_COLUMNS} ariaLabel="주문 목록 비어 있음">
              <AdminListCell className="col-span-6 py-6">
                <AsyncState kind="empty" tone="admin" variant="inline" resourceName="주문 데이터" />
              </AdminListCell>
            </AdminListRow>
          ) : (
            groupLinkedOrders(orders).map((group) => {
              const hasStringingAppInGroup = group.some(
                (o) => o.__type === "stringing_application",
              );
              const anchorOrder = group.find((o) => o.__type === "order") ?? null;

              return group.map((order) => {
                const linkedApplication =
                  getLatestStringingApplicationInGroup(group) ??
                  order.linkedStringingApplication ??
                  null;
                const isLinkedProductOrder =
                  order.__type === "order" &&
                  (hasStringingAppInGroup || order.hasStringingApplication === true);
                const expectsStringingApplication =
                  order.__type === "order" && order.shippingInfo?.withStringService === true;
                const needsStringingApplication =
                  expectsStringingApplication && !isLinkedProductOrder;
                const paymentState = getAdminOrderPaymentState({
                  paymentStatus: getCommonPaymentStatusLabel(order.paymentStatus) ?? order.paymentStatus,
                  paymentMethod: order.paymentMethod,
                  paymentProvider: order.paymentProvider,
                  totalPrice: order.total,
                });
                const isIntegratedApp =
                  order.__type === "stringing_application" &&
                  !!order.linkedOrderId &&
                  !!anchorOrder;
                const hasCancelRequest =
                  order.cancelStatus === "requested" ||
                  linkedApplication?.cancelStatus === "requested";
                const actionMethodSource =
                  order.__type === "stringing_application"
                    ? ((order as any)?.shippingInfo?.shippingMethod ??
                      (order as any)?.collectionMethod)
                    : (order as any)?.shippingInfo;
                const shippingActionLabel = isVisitPickupOrder(actionMethodSource)
                  ? "수령 정보 등록"
                  : "배송 정보 등록";
                const productSummary = getProductServiceSummary(
                  order,
                  order.__type === "order" ? linkedApplication ?? undefined : undefined,
                );
                const detailHref =
                  order.__type === "stringing_application"
                    ? `/admin/applications/stringing/${order.id}`
                    : `/admin/orders/${order.id}`;
                const linkedDocumentId =
                  order.__type === "stringing_application"
                    ? order.linkedOrderId
                    : linkedApplication?.id;
                const methodSource =
                  order.__type === "stringing_application" &&
                  anchorOrder &&
                  (order as any).linkedOrderId
                    ? (anchorOrder as any)
                    : (order as any);
                const shippingMethod = getShippingMethodBadge(methodSource);
                const trackingLabel = isLinkedProductOrder
                  ? "신청서에서 관리"
                  : getTrackingBadge(order).label;
                const linkedStatusLabel = linkedApplication?.status
                  ? (getCommonApplicationStatusLabel(linkedApplication.status) ??
                    linkedApplication.status)
                  : null;
                const needsCancelFinalization =
                  order.__type === "order" && needsOrderCancelFinalization(order);
                const isApplication = order.__type === "stringing_application";
                const statusLabel = isApplication
                  ? getCommonApplicationStatusLabel(order.status) ?? order.status
                  : getOrderStatusLabelForDisplay(order.status, order.shippingInfo);
                const paymentLabel = order.niceStringingPaymentLabel ?? paymentState.label;
                const paymentVariant =
                  paymentState.kind === "paid"
                    ? "success"
                    : paymentState.kind === "bank_pending" ||
                        paymentState.kind === "pg_pending" ||
                        paymentState.kind === "pending"
                      ? "warning"
                      : paymentState.kind === "canceled" ||
                          paymentState.kind === "refunded" ||
                          paymentState.kind === "failed"
                        ? "danger"
                        : paymentState.kind === "other"
                          ? "info"
                          : "neutral";
                const paymentMethod = order.paymentMethod || order.paymentProvider
                  ? getPaymentDisplaySummary({
                      method: order.paymentMethod,
                      provider: order.paymentProvider,
                    }).adminLabel
                  : null;
                const customerName = order.customer.name
                  .replace(/\s*\(비회원\)\s*$/, "")
                  .replace(/\s*\(탈퇴한 회원\)\s*$/, "");

                const rowFlowLabel = isApplication
                  ? order.linkedOrderId ? "주문 연결 신청서" : "단독 교체서비스 신청"
                  : isStringingCanceledStatus(linkedApplication?.status)
                    ? "교체서비스 취소 이력"
                    : isLinkedProductOrder
                      ? "교체서비스 포함"
                      : expectsStringingApplication ? "교체서비스 신청 확인" : "상품 주문";
                const linkedDocumentHref = linkedDocumentId
                  ? isApplication
                    ? `/admin/orders/${linkedDocumentId}`
                    : `/admin/applications/stringing/${linkedDocumentId}`
                  : undefined;
                const cancelProcessing = [order, linkedApplication].some((item) => {
                  const status = item?.status;
                  return status === "취소처리중" || getCommonOrderStatusLabel(status) === "취소처리중";
                }) || [order.paymentLifecycle?.cancelRequestStatus, order.paymentLifecycle?.businessStatus]
                  .some((status) => status === "approved_pending_finalization" ||
                    status === "취소처리중" || getCommonOrderStatusLabel(status) === "취소처리중");
                const urgentAction = needsCancelFinalization
                  ? "결제 취소 후처리 확인 필요"
                  : cancelProcessing
                    ? "PG 취소 진행 상태 확인"
                    : hasCancelRequest
                      ? "취소 요청 확인"
                      : null;
                const reversal = order.paymentLifecycle?.refundStatus;
                const isTerminal = (isApplication
                  ? isStringingCanceledStatus(statusLabel) || statusLabel === "반송완료"
                  : isOrderTerminalStatus(order.status) || isCancelFinalizedOrderStatus(order.status)) ||
                  order.cancelStatus === "approved" ||
                  reversal === "canceled" || reversal === "refunded" ||
                  (!order.paymentLifecycle && (paymentState.kind === "canceled" || paymentState.kind === "refunded"));
                const lifecyclePaymentState = order.paymentLifecycle?.paymentState;
                const requiresPaymentCheck = order.paymentLifecycle
                  ? order.paymentLifecycle.needsPaymentCheck ||
                    ["waiting", "transfer", "failed", "interrupted", "expired", "abandoned"].includes(
                      order.paymentLifecycle.paymentState,
                    )
                  : paymentState.needsCheck;

                const orderStatus = labelOrderStatus(order.paymentLifecycle?.businessStatus ?? order.status);
                const isOrderFulfillmentComplete = !isApplication &&
                  canConfirmOrderByStatus(orderStatus, order.shippingInfo);
                const isShippingComplete = isOrderFulfillmentComplete ||
                  (isLinkedProductOrder && linkedStatusLabel === "반송완료");
                const paymentConfirmed = order.paymentLifecycle
                  ? lifecyclePaymentState === "paid" || lifecyclePaymentState === "package_applied"
                  : paymentState.kind === "paid" || paymentState.kind === "not_required";
                const applicationStatus = isApplication ? statusLabel : linkedStatusLabel;
                const isStringingWorkComplete = isStringingCompletedStatus(applicationStatus) || applicationStatus === "완료";

                // 신청서의 매장 발송 정보(invoice)만 보고, 고객 자가 발송 운송장으로 반송 등록 여부를 추정하지 않는다.
                const returnApplication = isApplication ? order : linkedApplication;
                let missingTrackingAction: string | null = null;
                if (paymentConfirmed && !requiresPaymentCheck && !urgentAction && !isTerminal && !isShippingComplete) {
                  if ((isApplication || isLinkedProductOrder) && returnApplication && isStringingWorkComplete &&
                    (isApplication || orderStatus !== "배송중")) {
                    const stringingShipping = getAdminStringingShipping({
                      ...returnApplication,
                      linkedOrderPickupMethod: getOrderFulfillmentMethod(
                        (isApplication ? anchorOrder : order)?.shippingInfo,
                      ),
                    });
                    if (stringingShipping.method === "courier" && !stringingShipping.isVisitPickup &&
                      !returnApplication.shippingInfo?.invoice?.trackingNumber?.trim()) {
                      missingTrackingAction = "반송 운송장 등록 필요";
                    }
                  } else if (!isApplication && !isLinkedProductOrder && !needsStringingApplication &&
                    orderStatus === "배송준비중" && trackingLabel === "미등록") {
                    missingTrackingAction = "배송 운송장 등록 필요";
                  }
                }

                let nextAction: string;
                if (urgentAction) {
                  nextAction = urgentAction;
                } else if (reversal === "partial_cancel" || lifecyclePaymentState === "partial_cancel") {
                  nextAction = "부분취소 결과 확인 필요";
                } else if (requiresPaymentCheck && (lifecyclePaymentState === "checking" || paymentState.kind === "pg_pending")) {
                  nextAction = "결제 승인·반영 상태 확인 필요";
                } else if (requiresPaymentCheck) {
                  nextAction = lifecyclePaymentState === "transfer"
                    ? "입금 확인 필요"
                    : lifecyclePaymentState === "failed"
                      ? "결제 실패 확인"
                      : paymentState.actionLabel ?? "결제 상태 확인 필요";
                } else if (isTerminal) {
                  nextAction = isLinkedProductOrder && !isStringingWorkComplete && linkedStatusLabel !== "반송완료" &&
                    reversal !== "canceled" && reversal !== "refunded" && !isCancelFinalizedOrderStatus(order.status)
                    ? "연결 신청서 확인 필요" : "처리 종료";
                } else if (isOrderFulfillmentComplete && !needsStringingApplication &&
                  (!isLinkedProductOrder || isStringingWorkComplete || linkedStatusLabel === "반송완료")) {
                  nextAction = "구매확정·후속 요청 모니터링";
                } else if (needsStringingApplication) {
                  nextAction = "교체 신청서 접수 여부 확인";
                } else if (missingTrackingAction) {
                  nextAction = missingTrackingAction;
                } else if (isApplication || isLinkedProductOrder) {
                  if (linkedStatusLabel === "반송완료") {
                    nextAction = "반송 완료 기록 조회";
                  } else if (isStringingWorkComplete) {
                    nextAction = "반송·수령 준비";
                  } else if (applicationStatus === "작업 중") {
                    nextAction = "교체 작업 진행 중";
                  } else if (applicationStatus === "접수완료" || applicationStatus === "작업 대기") {
                    nextAction = "교체 작업 대기";
                  } else {
                    // 목록 응답의 운송장 정보로는 실제 입고나 방문 접수를 확정할 수 없다.
                    nextAction = "신청 상세에서 입고·방문 접수 및 작업 상태 확인";
                  }
                } else if (paymentState.kind === "not_required") {
                  nextAction = "배송·수령 상태 확인";
                } else {
                  nextAction = inferNextActionForOperationItem({
                    kind: "order",
                    statusLabel: order.status,
                    statusDisplayLabel: statusLabel,
                    paymentLabel: paymentState.label,
                    hasShippingInfo: hasAnyRegisteredFulfillmentField(order.shippingInfo),
                    shippingMethod: order.shippingInfo?.shippingMethod,
                  }).nextAction;
                }

                const canUpdateShipping = !readOnly && !isTerminal && !isShippingComplete &&
                  !cancelProcessing && !needsCancelFinalization;
                const showPaymentSync = !readOnly && !isTerminal && canSyncNicePayment(order);
                const showRowActions = canUpdateShipping || showPaymentSync || Boolean(linkedDocumentHref);

                return (
                  <AdminListRow
                    key={order.id}
                    columnsClassName={ORDER_LIST_COLUMNS}
                    ariaLabel={`${order.customer.name} ${isApplication ? "교체 신청" : "주문"} ${shortenId(order.id)}`}
                  >
                    <AdminListCell>
                      <Link
                        href={detailHref}
                        onClick={() => {
                          if (isApplication) {
                            useStringingStore.getState().setSelectedApplicationId(order.id);
                          } else {
                            useOrderStore.getState().setSelectedOrderId(order.id);
                          }
                        }}
                        className={cn(
                          adminTypography.tablePrimary,
                          "block rounded-sm font-semibold underline decoration-border underline-offset-4 [overflow-wrap:anywhere] hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        )}
                      >
                        {customerName || "고객명 미등록"}
                      </Link>
                      <div className="mt-0.5 flex flex-wrap gap-x-2 gap-y-1 text-ui-label text-muted-foreground">
                        <span>{rowFlowLabel}</span>
                        <span className="font-mono">#{shortenId(order.id)}</span>
                        <span className="tabular-nums">{formatDate(order.date)}</span>
                        <PortfolioDemoDataBadge kind={order.portfolioDemoDataKind} />
                      </div>
                      <AdminReferencePopover
                        title="주문·신청 참조 정보"
                        trigger={
                          <button type="button" className={adminDataTable.referenceTrigger}>
                            연락처·참조 보기
                          </button>
                        }
                        items={[
                          { label: "문서 ID", value: order.id, copyValue: order.id },
                          { label: "전화번호", value: order.customer.phone, copyValue: order.customer.phone || undefined },
                          { label: "이메일", value: order.customer.email, copyValue: order.customer.email || undefined },
                          { label: "연결 문서", value: linkedDocumentId, href: linkedDocumentHref, copyValue: linkedDocumentId ?? undefined },
                          { label: "수령 방식", value: shippingMethod.label },
                          { label: "배송 정보", value: trackingLabel },
                          { label: "결제수단", value: paymentMethod },
                          { label: "상품 목록", value: productSummary.itemNames.length > 1 ? productSummary.itemNames.join(" · ") : null },
                        ]}
                      />
                    </AdminListCell>

                    <AdminListCell>
                      <p className={cn(adminTypography.tablePrimary, "break-keep [overflow-wrap:anywhere]")}>
                        {productSummary.primary}
                      </p>
                      {productSummary.details.length > 0 && (
                        <p className={cn(adminTypography.tableSecondary, "mt-0.5 [overflow-wrap:anywhere]")}>
                          {productSummary.details.join(" · ")}
                        </p>
                      )}
                    </AdminListCell>

                    <AdminListCell className="[overflow-wrap:anywhere] [&>span]:whitespace-normal">
                      {order.paymentLifecycle && !isIntegratedApp ? (
                        <PaymentLifecycleBadge view={order.paymentLifecycle} />
                      ) : (
                        <Badge variant={paymentVariant} wrap="normal">{paymentLabel}</Badge>
                      )}
                      {order.paymentLifecycle?.needsPaymentCheck && !isApplication && (
                        <Link
                          href="/admin/payments/reconciliation"
                          className={cn(adminTypography.caption, "mt-1 block w-fit rounded-sm underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring")}
                        >
                          결제 대사
                        </Link>
                      )}
                    </AdminListCell>

                    <AdminListCell>
                      <p className={cn(adminTypography.tablePrimary, "[overflow-wrap:anywhere]")}>
                        {statusLabel}
                      </p>
                      {!isApplication && isLinkedProductOrder && linkedStatusLabel && (
                        <p className={adminTypography.tableSecondary}>교체 상태 · {linkedStatusLabel}</p>
                      )}
                      {nextAction !== statusLabel && nextAction !== linkedStatusLabel && (
                        <p className={cn(
                          adminTypography.tableSecondary,
                          "[overflow-wrap:anywhere]",
                          urgentAction ? adminDataTable.dangerText : missingTrackingAction && adminDataTable.attentionText,
                        )}>
                          {nextAction}
                        </p>
                      )}
                    </AdminListCell>

                    <AdminListCell align="end">
                      <AdminMoneyBlock
                        className="[overflow-wrap:anywhere]"
                        amount={
                          order.totalPriceSnapshotStatus === "needs_review" || !Number.isFinite(order.total)
                            ? "금액 스냅샷 확인 필요"
                            : formatCurrency(order.total)
                        }
                      />
                    </AdminListCell>

                    <AdminListCell align="end" className="px-2">
                      {showRowActions && (
                        <AdminRowActions>
                          <AdminRowActionMenu ariaLabel={`${customerName || shortenId(order.id)} 거래 작업 메뉴 열기`}>
                            {linkedDocumentHref && (
                              <DropdownMenuItem asChild>
                                <Link href={linkedDocumentHref}>{isApplication ? "연결 주문 보기" : "연결 교체 신청 보기"}</Link>
                              </DropdownMenuItem>
                            )}
                            {showPaymentSync ? (
                              <DropdownMenuItem
                                className="whitespace-nowrap"
                                title="NICEPAY의 현재 결제 상태를 다시 조회합니다."
                                disabled={syncingNiceOrderId === order.id}
                                onClick={() => {
                                  void handleNicePaymentSync(order.id);
                                }}
                              >
                                <CreditCard className="mr-2 h-4 w-4" />
                                {syncingNiceOrderId === order.id ? "확인 중..." : "PG 상태 확인"}
                              </DropdownMenuItem>
                            ) : null}
                            {canUpdateShipping && (
                              <DropdownMenuItem
                                className="whitespace-nowrap"
                                onClick={() => {
                                  if (order.__type === "stringing_application") {
                                    router.push(
                                      `/admin/applications/stringing/${order.id}/shipping-update`,
                                    );
                                    return;
                                  }
                                  handleShippingUpdate(order.id);
                                }}
                              >
                                <Truck className="mr-2 h-4 w-4" /> {shippingActionLabel}
                              </DropdownMenuItem>
                            )}
                          </AdminRowActionMenu>
                        </AdminRowActions>
                      )}
                    </AdminListCell>
                  </AdminListRow>
                );
              });
            })
          )}
        </AdminListBody>

        {totalPages > 1 ? (
          <div role="rowgroup" className="border-t border-border">
            <div role="row">
              <div
                role="cell"
                aria-colspan={6}
                className="flex flex-wrap items-center justify-center gap-1 px-4 py-3"
              >
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                >
                  이전
                </Button>

                {getPaginationItems(page, totalPages).map((it, idx) =>
                  typeof it === "number" ? (
                    <Button
                      key={`page-${it}`}
                      size="sm"
                      variant={it === page ? "default" : "outline"}
                      aria-current={it === page ? "page" : undefined}
                      onClick={() => setPage(it)}
                    >
                      {it}
                    </Button>
                  ) : (
                    <span key={`dots-${idx}`} className="px-2 text-muted-foreground">
                      …
                    </span>
                  ),
                )}

                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                >
                  다음
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </AdminListTable>
      </section>
    </AdminPageShell>
  );
}
