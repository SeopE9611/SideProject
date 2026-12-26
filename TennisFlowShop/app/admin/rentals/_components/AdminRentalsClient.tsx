"use client";

import { paymentLifecycleLabel } from "@/lib/payments/payment-lifecycle-presentation";

import { adminDataTable } from "@/components/admin/AdminDataTable";
import AdminFilterBar from "@/components/admin/AdminFilterBar";
import {
  AdminListBody,
  AdminListCell,
  AdminListColumnHeader,
  AdminListPrimary,
  AdminListRow,
  AdminListTable,
  AdminMoneyBlock,
  AdminRowActions,
} from "@/components/admin/AdminListTable";
import AdminPageShell from "@/components/admin/AdminPageShell";
import AdminReferencePopover from "@/components/admin/AdminReferencePopover";
import AdminRowActionMenu from "@/components/admin/AdminRowActionMenu";
import { AdminSemanticBadge as Badge } from "@/components/admin/AdminSemanticBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  badgeBase,
  badgeSizeSm,
  getPaymentStatusBadgeSpec,
} from "@/lib/badge-style";
import { shortenId } from "@/lib/shorten";
import { showErrorToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { ArrowDown, ArrowUp, ArrowUpDown, Eye, Package, Search } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { getRentalOverdueDays } from "@/app/features/rentals/utils/status";
import { adminTypography } from "@/components/admin/admin-typography";
import AdminPageHeader from "@/components/admin/AdminPageHeader";
import { PortfolioDemoDataBadge } from "@/components/admin/PortfolioDemoDataBadge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { runAdminActionWithToast } from "@/lib/admin/adminActionHelpers";
import {
  adminMutator,
  getAdminErrorMessage,
} from "@/lib/admin/adminFetcher";
import { racketBrandLabel } from "@/lib/constants";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import { swrTransientRetryConfig } from "@/lib/fetchers/swrRetryPolicy";
import {
  getCommonApplicationStatusLabel,
  getCommonRentalStatusLabel,
} from "@/lib/status-labels/base";
import { adminRentalQuickViews } from "@/types/admin/rentals";
import type {
  AdminRentalQuickView,
  AdminRentalListItemDto,
  AdminRentalPaymentFilter,
  AdminRentalShippingFilter,
  AdminRentalsListResponseDto,
} from "@/types/admin/rentals";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

type RentalRow = AdminRentalListItemDto & {
  id: string;
  createdAt: string;
  outAt: string | null;
  dueAt: string | null;
  depositRefundedAt: string | null;
};

const RENTAL_LIST_COLUMNS =
  "grid-cols-[minmax(155px,1fr)_minmax(175px,1.15fr)_minmax(130px,0.8fr)_minmax(190px,1.2fr)_minmax(155px,0.9fr)_52px]";

const quickViewLabels: Record<AdminRentalQuickView, string> = {
  all: "전체",
  payment: "결제 확인",
  handover: "인도 대기",
  out: "대여 중",
  overdue: "연체",
  deposit: "보증금 환불 확인",
  cancel: "취소 요청",
};

const PAY_FILTERS: AdminRentalPaymentFilter[] = ["all", "unpaid", "paid"];
const SHIP_FILTERS: AdminRentalShippingFilter[] = [
  "all",
  "none",
  "outbound-set",
  "return-set",
  "both-set",
];

function toIsoOrNull(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function mapApiToViewModel(response: AdminRentalsListResponseDto): {
  items: RentalRow[];
  total: number;
} {
  return {
    total: response.total,
    items: response.items.map((item) => ({
      ...item,
      id: item.id ?? "",
      createdAt: toIsoOrNull(item.createdAt) ?? new Date(0).toISOString(),
      outAt: toIsoOrNull(item.outAt),
      dueAt: toIsoOrNull(item.dueAt),
      depositRefundedAt: toIsoOrNull(item.depositRefundedAt),
    })),
  };
}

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

function getRentalStatusDisplayLabel(status?: string | null): string {
  const normalized = String(status ?? "").trim();
  return getCommonRentalStatusLabel(normalized) ?? rentalStatusLabels[normalized] ?? normalized;
}

function getStringingApplicationStatusDisplayLabel(status?: string | null): string {
  const normalized = String(status ?? "").trim();
  return getCommonApplicationStatusLabel(normalized) ?? normalized;
}

const paymentFilterLabels: Record<AdminRentalPaymentFilter, string> = {
  all: "결제 전체",
  unpaid: "결제대기",
  paid: "결제완료",
};

const shippingFilterLabels: Record<AdminRentalShippingFilter, string> = {
  all: "운송장 전체",
  none: "운송장 없음 / 방문 수령",
  "outbound-set": "인도 운송장 등록",
  "return-set": "반납 운송장 등록",
  "both-set": "왕복 운송장 등록",
};

const AdminConfirmDialog = dynamic(() => import("@/components/admin/AdminConfirmDialog"), {
  loading: () => null,
});

export default function AdminRentalsClient({ readOnly = false }: { readOnly?: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const pathname = usePathname();

  const [busyId, setBusyId] = useState<string | null>(null);
  const returnInFlight = useRef(false);
  const [pendingReturnId, setPendingReturnId] = useState<string | null>(null);
  const requestedView = searchParams.get("view");
  const [quickView, setQuickView] = useState<AdminRentalQuickView>(
    adminRentalQuickViews.find((view) => view === requestedView) ?? "all",
  );
  const [status, setStatus] = useState<string>("");
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");
  const [searchTerm, setSearchTerm] = useState("");

  const initialPay = searchParams.get("pay");
  const [payFilter, setPayFilter] = useState<AdminRentalPaymentFilter>(
    initialPay && PAY_FILTERS.includes(initialPay as AdminRentalPaymentFilter)
      ? (initialPay as AdminRentalPaymentFilter)
      : "all",
  );
  const initialShip = searchParams.get("ship");
  const [shipFilter, setShipFilter] = useState<AdminRentalShippingFilter>(
    initialShip && SHIP_FILTERS.includes(initialShip as AdminRentalShippingFilter)
      ? (initialShip as AdminRentalShippingFilter)
      : "all",
  );
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState<"date" | "total">("date");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const pageSize = 20;
  // 쿼리 → 상태 1회 동기화(직접 새로고침 대비)
  /** URL 쿼리스트링을 읽어 현재 화면의 필터 상태로 반영 */
  function applyURLParamsToFilterState() {
    const get = (k: string) => searchParams.get(k) ?? "";

    // 검색/상태/결제/배송
    const queryText = get("q");
    const statusParam = get("status");
    const payParam = get("pay");
    const shipParam = get("ship");

    // 기간/페이지/정렬
    const fromParam = get("from");
    const toParam = get("to");
    const pageParam = Number(searchParams.get("page") ?? 1);
    const sortParam = searchParams.get("sort") ?? "";

    if (queryText) setSearchTerm(queryText);
    if (statusParam) setStatus(statusParam);
    if (payParam && PAY_FILTERS.includes(payParam as AdminRentalPaymentFilter))
      setPayFilter(payParam as AdminRentalPaymentFilter);
    if (shipParam && SHIP_FILTERS.includes(shipParam as AdminRentalShippingFilter))
      setShipFilter(shipParam as AdminRentalShippingFilter);
    if (fromParam) setFrom(fromParam);
    if (toParam) setTo(toParam);
    if (!Number.isNaN(pageParam) && pageParam > 0) setPage(pageParam);
    if (sortParam === "createdAt") {
      setSortBy("date");
      setSortDirection("asc");
    } else if (sortParam === "-createdAt") {
      setSortBy("date");
      setSortDirection("desc");
    } else if (sortParam === "total") {
      setSortBy("total");
      setSortDirection("asc");
    } else if (sortParam === "-total") {
      setSortBy("total");
      setSortDirection("desc");
    }
  }

  useEffect(() => {
    applyURLParamsToFilterState();
  }, []);

  const qs = new URLSearchParams();
  if (quickView !== "all") qs.set("view", quickView);
  if (payFilter !== "all") qs.set("pay", payFilter);
  if (shipFilter !== "all") qs.set("ship", shipFilter);
  if (status) qs.set("status", status);

  if (searchTerm.trim()) qs.set("q", searchTerm.trim());
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  const sort =
    sortBy === "date"
      ? sortDirection === "asc"
        ? "createdAt"
        : "-createdAt"
      : sortDirection === "asc"
        ? "total"
        : "-total";
  qs.set("sort", sort);
  function formatYMD(d: Date) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  function setPreset(range: "today" | "7d" | "30d" | "thisMonth") {
    setPage(1);
    const now = new Date();
    let f = new Date();
    let t = new Date();
    if (range === "today") {
      // f=t=오늘
    } else if (range === "7d") {
      f.setDate(now.getDate() - 6); // 오늘 포함 7일
    } else if (range === "30d") {
      f.setDate(now.getDate() - 29);
    } else if (range === "thisMonth") {
      f = new Date(now.getFullYear(), now.getMonth(), 1);
      t = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    }
    setFrom(formatYMD(f));
    setTo(formatYMD(t));
  }

  qs.set("page", String(page));
  qs.set("pageSize", String(pageSize));
  const key = `/api/admin/rentals?${qs.toString()}`;

  /** 현재 필터 상태를 URL 쿼리스트링에 기록(히스토리 오염 방지를 위해 replace 사용) */
  function updateURLFromFilterState() {
    const url = new URL(window.location.href);

    const setParam = (key: string, value?: string | number | null) => {
      if (value === undefined || value === null || value === "" || value === "all") {
        url.searchParams.delete(key);
      } else {
        url.searchParams.set(key, String(value));
      }
    };

    setParam("view", quickView);
    setParam("q", searchTerm);
    setParam("status", status);
    setParam("pay", payFilter);
    setParam("ship", shipFilter);
    setParam("from", from);
    setParam("to", to);
    setParam("page", page === 1 ? undefined : page);
    setParam("sort", sort);

    router.replace(
      url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : ""),
    );
  }

  /** 화면의 필터 상태를 기본값으로 되돌리고, URL 쿼리도 함께 제거 */
  function resetAllFiltersAndURL() {
    setSearchTerm("");
    setStatus("");
    setFrom("");
    setTo("");
    setQuickView("all");
    setPayFilter("all");
    setShipFilter("all");
    setPage(1);
    setSortBy("date");
    setSortDirection("desc");
    router.replace(pathname); // 쿼리 전부 제거
  }

  // 상태 변경 시 URL 동기화 (200ms 디바운스)
  useEffect(() => {
    const timer = setTimeout(updateURLFromFilterState, 200);
    return () => clearTimeout(timer);
  }, [searchTerm, status, payFilter, shipFilter, quickView, from, to, page, sortBy, sortDirection]);

  const {
    data: apiData,
    isLoading,
    mutate,
    error,
  } = useSWR<AdminRentalsListResponseDto>(key, authenticatedSWRFetcher, {
    ...swrTransientRetryConfig,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
  });
  // 3차 보완: API 응답 미확정(undefined)과 실제 빈 목록을 분리한다.
  const hasResolvedData = !!apiData;
  const hasDataError = !!error;
  const data = useMemo(() => (apiData ? mapApiToViewModel(apiData) : null), [apiData]);
  const commonErrorMessage = error ? getAdminErrorMessage(error) : null;

  useEffect(() => {
    if (commonErrorMessage) showErrorToast(commonErrorMessage);
  }, [commonErrorMessage]);

  const rentals = data?.items ?? [];

  const hasActiveFilters =
    quickView !== "all" ||
    Boolean(searchTerm.trim()) ||
    Boolean(status) ||
    payFilter !== "all" ||
    shipFilter !== "all" ||
    Boolean(from) ||
    Boolean(to);

  const activeFilterLabels = [
    searchTerm.trim() ? `검색어: ${searchTerm.trim()}` : null,
    status ? `대여 상태: ${getRentalStatusDisplayLabel(status)}` : null,
    payFilter !== "all" ? `결제 상태: ${paymentFilterLabels[payFilter]}` : null,
    shipFilter !== "all" ? `배송 상태: ${shippingFilterLabels[shipFilter]}` : null,
    from ? `시작일: ${from}` : null,
    to ? `종료일: ${to}` : null,
  ].filter((label): label is string => Boolean(label));

  const currentViewLabel = quickView !== "all" ? quickViewLabels[quickView]
    : hasActiveFilters ? "사용자 지정 조건" : "전체 대여";

  function applyQuickView(view: AdminRentalQuickView) {
    setQuickView(view);
    setPage(1);
  }

  const shouldShowActualEmpty =
    hasResolvedData && !hasDataError && !hasActiveFilters && (data?.items.length ?? 0) === 0;

  const shouldShowSearchEmpty =
    hasResolvedData && !hasDataError && hasActiveFilters && (data?.items.length ?? 0) === 0;

  const onReturn = async (id: string) => {
    if (readOnly || returnInFlight.current) return;
    returnInFlight.current = true;
    setBusyId(id);

    try {
      const result = await runAdminActionWithToast({
        action: () =>
          adminMutator(`/api/admin/rentals/${encodeURIComponent(id)}/return`, { method: "POST" }),
        successMessage: "반납 처리 완료",
        fallbackErrorMessage: "반납 처리 실패",
      });
      if (result) await mutate();
    } finally {
      returnInFlight.current = false;
      setBusyId(null);
    }
  };

  const handleSort = (key: "date" | "total") => {
    setPage(1);
    if (sortBy === key) {
      setSortDirection((dir) => (dir === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(key);
      setSortDirection("asc");
    }
  };

  const formatDate = (dateString: string) =>
    new Intl.DateTimeFormat("ko-KR", {
      year: "2-digit",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(dateString));

  function getPaginationItems(page: number, totalPages: number, delta = 2): (number | string)[] {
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

  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : null;
  return (
    <AdminPageShell variant="wide" className="py-6">
      <AdminPageHeader variant="compact" title="대여 관리" description="결제 확인, 인도, 반납 및 보증금 환불 상태를 확인합니다." />

      <AdminFilterBar
        className="mb-4"
        quickFilters={
          <>
            <span className={cn("mr-1", adminTypography.panelTitleCompact)}>빠른 보기</span>
            {adminRentalQuickViews.map((view) => (
              <Button
                key={view}
                type="button"
                size="sm"
                variant={quickView === view ? "default" : "outline"}
                aria-pressed={quickView === view}
                onClick={() => applyQuickView(view)}
              >
                {quickViewLabels[view]}
              </Button>
            ))}
          </>
        }
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9"
            onClick={resetAllFiltersAndURL}
          >
            필터 초기화
          </Button>
        }
        activeFilters={
          <>
            {activeFilterLabels.map((label) => (
              <span
                key={label}
                className="rounded-full border border-border/70 bg-muted/40 px-2.5 py-1"
              >
                {label}
              </span>
            ))}
          </>
        }
      >
        <div className="space-y-3">
          <div className="relative min-w-0">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                type="search"
                value={searchTerm}
                onChange={(e) => {
                  setPage(1);
                  setSearchTerm(e.target.value);
                }}
                placeholder="대여 ID, 고객명, 이메일, 브랜드, 모델 검색..."
                className="h-9 w-full min-w-0 pl-8"
                aria-label="대여 통합 검색"
              />
          </div>
          <details open={Boolean(status || from || to || payFilter !== "all" || shipFilter !== "all") || undefined}>
            <summary className="cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">상세 필터</summary>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
              <div className="min-w-0">
                <Select
                  value={status || "all"}
                  onValueChange={(v) => {
                    setPage(1);
                    setStatus(v === "all" ? "" : (v as string));
                  }}
                >
                  <SelectTrigger
                    className="h-9 w-full min-w-0 text-ui-label"
                    aria-label="대여 상태 필터"
                  >
                    <SelectValue placeholder="상태(전체)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">상태(전체)</SelectItem>
                    <SelectItem value="pending">대기중</SelectItem>
                    <SelectItem value="paid">인도 대기</SelectItem>
                    <SelectItem value="out">대여중</SelectItem>
                    <SelectItem value="returned">반납완료</SelectItem>
                    <SelectItem value="canceled">취소</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-0">
                <Select
                  value={payFilter}
                  onValueChange={(v) => {
                    setPage(1);
                    if (PAY_FILTERS.includes(v as AdminRentalPaymentFilter))
                      setPayFilter(v as AdminRentalPaymentFilter);
                  }}
                >
                  <SelectTrigger
                    className="h-9 w-full min-w-0 text-ui-label"
                    aria-label="대여 결제 상태 필터"
                  >
                    <SelectValue placeholder="결제(전체)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">결제(전체)</SelectItem>
                    <SelectItem value="unpaid">결제대기</SelectItem>
                    <SelectItem value="paid">결제완료</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-0">
                <Select
                  value={shipFilter}
                  onValueChange={(v) => {
                    setPage(1);
                    if (SHIP_FILTERS.includes(v as AdminRentalShippingFilter))
                      setShipFilter(v as AdminRentalShippingFilter);
                  }}
                >
                  <SelectTrigger
                    className="h-9 w-full min-w-0 text-ui-label"
                    aria-label="대여 배송 및 운송장 필터"
                  >
                    <SelectValue placeholder="배송/운송장(전체)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">배송/운송장(전체)</SelectItem>
                    <SelectItem value="none">운송장 없음 / 방문 수령</SelectItem>
                    <SelectItem value="outbound-set">인도 운송장</SelectItem>
                    <SelectItem value="return-set">반납 운송장</SelectItem>
                    <SelectItem value="both-set">인도+반납</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="date"
                value={from}
                onChange={(e) => {
                  setPage(1);
                  setFrom(e.target.value);
                }}
                placeholder="시작일"
                aria-label="시작일(From)"
                className="h-9 w-[150px] min-w-0 tabular-nums"
              />
              <span className="text-xs text-muted-foreground">~</span>
              <Input
                type="date"
                value={to}
                onChange={(e) => {
                  setPage(1);
                  setTo(e.target.value);
                }}
                placeholder="종료일"
                aria-label="종료일(To)"
                className="h-9 w-[150px] min-w-0 tabular-nums"
              />

              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => setPreset("today")}>
                  오늘
                </Button>
                <Button type="button" variant="outline" onClick={() => setPreset("7d")}>
                  7일
                </Button>
                <Button type="button" variant="outline" onClick={() => setPreset("30d")}>
                  30일
                </Button>
                <Button type="button" variant="outline" onClick={() => setPreset("thisMonth")}>
                  이번 달
                </Button>
              </div>
            </div>
          </details>
        </div>
      </AdminFilterBar>

      <AdminListTable
        title="대여 목록"
        viewLabel={currentViewLabel}
        resultLabel={
          hasDataError ? "조회 실패" : data ? `총 ${data.total}건` : "불러오는 중…"
        }
        columnsClassName={RENTAL_LIST_COLUMNS}
        ariaLabel="대여 관리 목록"
      >
        <AdminListColumnHeader columnsClassName={RENTAL_LIST_COLUMNS}>
          <div
            role="columnheader"
            aria-sort={
              sortBy === "date" ? (sortDirection === "asc" ? "ascending" : "descending") : "none"
            }
            className="min-w-0 px-4 py-2.5"
          >
            <button
              type="button"
              aria-label="생성일 정렬"
              onClick={() => handleSort("date")}
              className={cn(
                "inline-flex min-h-8 items-center gap-1 rounded-sm text-left transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                sortBy === "date" && "text-primary",
              )}
            >
              대여 / 고객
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
          <div role="columnheader" className="min-w-0 px-4 py-2.5">
            라켓 / 기간
          </div>
          <div role="columnheader" className="min-w-0 px-4 py-2.5">
            결제 상태
          </div>
          <div role="columnheader" className="min-w-0 px-4 py-2.5">
            대여 진행 / 다음 작업
          </div>
          <div
            role="columnheader"
            aria-sort={
              sortBy === "total" ? (sortDirection === "asc" ? "ascending" : "descending") : "none"
            }
            className="min-w-0 px-4 py-2.5 text-right"
          >
            <button
              type="button"
              aria-label="주문 총액 정렬"
              onClick={() => handleSort("total")}
              className={cn(
                "ml-auto inline-flex min-h-8 items-center justify-end gap-1 rounded-sm text-right transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                sortBy === "total" && "text-primary",
              )}
            >
              총액 / 보증금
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
          {isLoading ? (
            Array.from({ length: 4 }).map((_, rowIndex) => (
              <AdminListRow
                key={`rentals-list-skeleton-${rowIndex}`}
                columnsClassName={RENTAL_LIST_COLUMNS}
                ariaLabel="대여 불러오는 중"
              >
                {Array.from({ length: 6 }).map((__, cellIndex) => (
                  <AdminListCell key={`rentals-list-skeleton-${rowIndex}-${cellIndex}`}>
                    <Skeleton className="h-6 w-full" />
                  </AdminListCell>
                ))}
              </AdminListRow>
            ))
          ) : hasDataError ? (
            <AdminListRow columnsClassName={RENTAL_LIST_COLUMNS} ariaLabel="대여 목록 오류">
              <AdminListCell className="col-span-6 py-6 text-center">
                데이터를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
              </AdminListCell>
            </AdminListRow>
          ) : shouldShowActualEmpty ? (
            <AdminListRow columnsClassName={RENTAL_LIST_COLUMNS} ariaLabel="대여 목록 비어 있음">
              <AdminListCell className="col-span-6 py-6">
                <div className="flex flex-col items-center gap-2 text-center">
                  <Search className="h-8 w-8 text-muted-foreground/50" />
                  <p className={adminTypography.body}>
                    아직 등록된 대여가 없습니다. 새 대여가 접수되면 이곳에 표시됩니다.
                  </p>
                </div>
              </AdminListCell>
            </AdminListRow>
          ) : shouldShowSearchEmpty ? (
            <AdminListRow columnsClassName={RENTAL_LIST_COLUMNS} ariaLabel="대여 검색 결과 없음">
              <AdminListCell className="col-span-6 py-6 text-center">
                적용한 검색어와 필터에 맞는 대여가 없습니다. 조건을 조정하거나 필터를 초기화해
                주세요.
              </AdminListCell>
            </AdminListRow>
          ) : (
            rentals.map((r, idx) => {
              const rid = r.id;
              const rentalHref = `/admin/rentals/${rid}`;
              const canReturn = !readOnly && Boolean(rid) && r.status === "out";
              const serviceLabel = r.withStringService ? "교체서비스 포함" : "일반 대여";
              const overdueDays = getRentalOverdueDays(r.status, r.dueAt);
              const paymentLabel = r.paymentLifecycle
                ? r.paymentLifecycle.reason === "processing"
                  ? "결제·PG 처리 결과 확인 중"
                  : paymentLifecycleLabel(r.paymentLifecycle)
                : r.paymentStatusSource === "explicit" ? r.paymentStatusLabel : "결제 확인 필요";
              const paymentSpec = getPaymentStatusBadgeSpec(paymentLabel);
              const applicationStatusLabel = r.stringingApplicationStatus
                ? getStringingApplicationStatusDisplayLabel(r.stringingApplicationStatus)
                : null;

              return (
                <AdminListRow
                  key={rid || `row-${idx}`}
                  columnsClassName={RENTAL_LIST_COLUMNS}
                  ariaLabel={`${r.customer?.name || "고객명 없음"} 대여`}
                >
                  <AdminListCell>
                    <AdminListPrimary
                      title={
                        <Link
                          href={`/admin/rentals/${rid}`}
                          className="rounded-sm font-semibold text-foreground underline-offset-4 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {r.customer?.name || "고객명 없음"}
                        </Link>
                      }
                      meta={
                        <>
                          <PortfolioDemoDataBadge kind={r.portfolioDemoDataKind} />
                          <span className="font-mono">ID {shortenId(rid)}</span>
                          <span className="tabular-nums">
                            {r.createdAt ? formatDate(r.createdAt) : "생성일 미등록"}
                          </span>
                        </>
                      }
                      supporting={
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <span>{serviceLabel}</span>
                          <AdminReferencePopover
                            title="대여 참조 정보"
                            trigger={
                              <button type="button" className={adminDataTable.referenceTrigger}>
                                연락처·연결 문서 보기
                              </button>
                            }
                            items={[
                              { label: "대여 ID", value: rid, copyValue: rid },
                              {
                                label: "이메일",
                                value: r.customer?.email || null,
                                copyValue: r.customer?.email || undefined,
                              },
                              {
                                label: "신청서 ID",
                                value: r.stringingApplicationId
                                  ? String(r.stringingApplicationId)
                                  : null,
                                copyValue: r.stringingApplicationId
                                  ? String(r.stringingApplicationId)
                                  : undefined,
                              },
                            ]}
                          />
                        </div>
                      }
                    />
                  </AdminListCell>

                  <AdminListCell>
                    <AdminListPrimary
                      title={`${racketBrandLabel(r.brand)} ${r.model}`}
                      meta={
                        <>
                          <span className="tabular-nums">
                            {r.outAt ? `시작 ${formatDate(r.outAt)}` : "시작 처리 미완료"}
                          </span>
                          <span>{r.days}일</span>
                        </>
                      }
                      supporting={
                        <span
                          className={cn(
                            "tabular-nums",
                            overdueDays !== null && "font-medium text-destructive",
                          )}
                        >
                          {overdueDays !== null
                            ? `연체 · ${overdueDays > 0 ? `${overdueDays}일 경과` : "1일 미만 경과"}`
                            : `반납 예정 ${r.dueAt ? formatDate(r.dueAt) : "미등록"}`}
                        </span>
                      }
                    />
                  </AdminListCell>

                  <AdminListCell>
                    <Badge
                      variant={paymentSpec.variant}
                      className={cn(badgeBase, badgeSizeSm, "whitespace-normal")}
                    >
                      {paymentLabel}
                    </Badge>
                  </AdminListCell>

                  <AdminListCell>
                    <AdminListPrimary
                      title={getRentalStatusDisplayLabel(r.status)}
                      supporting={
                        <>
                          <p className={cn(r.work.attention && "font-medium text-warning")}>{r.work.nextAction}</p>
                          {r.pickupMethodLabel && <p>{r.pickupMethodLabel}</p>}
                          {applicationStatusLabel && <p>교체서비스 · {applicationStatusLabel}</p>}
                        </>
                      }
                    />
                  </AdminListCell>

                  <AdminListCell align="end">
                    <AdminMoneyBlock
                      amount={`${r.paymentLifecycle?.paymentState === "paid" ? "" : "주문 총액 "}${won(r.amount.total)}`}
                      meta={`보증금 ${won(r.amount.deposit)} · ${r.work.depositLabel}`}
                      detailAction={
                        <AdminReferencePopover
                          title="결제·보증금 구성"
                          align="end"
                          trigger={
                            <button type="button" className={adminDataTable.referenceTrigger}>
                              금액 상세 보기
                            </button>
                          }
                          items={[
                            { label: "총액", value: won(r.amount.total) },
                            { label: "수수료", value: won(r.amount.fee) },
                            { label: "보증금", value: won(r.amount.deposit) },
                            {
                              label: "스트링",
                              value:
                                (r.amount.stringPrice ?? 0) > 0
                                  ? won(r.amount.stringPrice ?? 0)
                                  : null,
                            },
                            {
                              label: "교체비",
                              value:
                                (r.amount.stringingFee ?? 0) > 0
                                  ? won(r.amount.stringingFee ?? 0)
                                  : null,
                            },
                          ]}
                        />
                      }
                    />
                  </AdminListCell>

                  <AdminListCell align="end" className="px-2">
                    <AdminRowActions>
                      <AdminRowActionMenu ariaLabel={`${r.customer?.name || r.id} 대여 관리 메뉴`}>
                          <DropdownMenuItem asChild>
                            <Link href={rentalHref}>대여 상세 보기</Link>
                          </DropdownMenuItem>
                          {r.stringingApplicationId ? (
                            <DropdownMenuItem asChild>
                              <Link
                                href={`/admin/applications/stringing/${encodeURIComponent(
                                  String(r.stringingApplicationId),
                                )}`}
                              >
                                <Eye className="mr-2 h-4 w-4" /> 연결 신청서 보기
                              </Link>
                            </DropdownMenuItem>
                          ) : null}
                          {canReturn && (
                            <DropdownMenuItem onClick={() => setPendingReturnId(rid)} disabled={busyId !== null}>
                              <Package className="mr-2 h-4 w-4" /> 반납 처리
                            </DropdownMenuItem>
                          )}
                          {r.work.depositActionLabel && (
                            <DropdownMenuItem asChild>
                              <Link href={`${rentalHref}#admin-rental-deposit`}>{r.work.depositActionLabel}</Link>
                            </DropdownMenuItem>
                          )}
                      </AdminRowActionMenu>
                    </AdminRowActions>
                  </AdminListCell>
                </AdminListRow>
              );
            })
          )}
        </AdminListBody>

        {!hasDataError && totalPages && totalPages > 1 ? (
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
                  onClick={() => setPage((p) => Math.min(totalPages ?? 1, p + 1))}
                  disabled={!totalPages || page >= totalPages}
                >
                  다음
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </AdminListTable>
      <AdminConfirmDialog
        open={pendingReturnId !== null}
        onOpenChange={(open) => { if (!open) setPendingReturnId(null); }}
        onCancel={() => setPendingReturnId(null)}
        onConfirm={() => {
          if (pendingReturnId) void onReturn(pendingReturnId);
          setPendingReturnId(null);
        }}
        severity="danger"
        title="반납 처리할까요?"
        description="선택한 대여 건의 상태가 반납완료로 변경됩니다."
        confirmText="반납 처리"
        cancelText="취소"
        eventKey="admin-rentals-return-confirm"
        eventMeta={{ rentalId: pendingReturnId }}
      />
    </AdminPageShell>
  );
}
