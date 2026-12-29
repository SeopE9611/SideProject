"use client";

import {
  ClipboardCheck,
  CreditCard,
  Link2,
  RefreshCw,
  Search,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import useSWR, { useSWRConfig } from "swr";

import { adminSurface, adminTypography } from "@/components/admin/admin-typography";
import { adminDataTable } from "@/components/admin/AdminDataTable";
import {
  AdminListBody,
  AdminListCell,
  AdminListColumnHeader,
  AdminListRow,
  AdminListTable,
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
import { opsKindLabel } from "@/lib/admin-ops-taxonomy";
import { adminMutator, getAdminErrorMessage } from "@/lib/admin/adminFetcher";
import {
  formatElapsedText,
  getElapsedHours,
  OPERATION_PRIORITY_META,
} from "@/lib/admin/operations-sla";
import {
  isOperationWorkStage,
  OPERATION_WORK_STAGE_LABELS,
} from "@/lib/admin/operations-group-classification";
import { buildQueryString } from "@/lib/admin/urlQuerySync";
import {
  badgeBase,
  badgeSizeSm,
  badgeToneClass,
  getPaymentStatusBadgeSpec,
  getWorkflowMetaBadgeSpec,
} from "@/lib/badge-style";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import { shortenId } from "@/lib/shorten";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { AppsInTossReconciliationResponse } from "@/types/admin/apps-in-toss-reconciliation";
import type {
  AdminDailyOperationsSummaryResponse,
  AdminOperationsListResponseDto,
  AdminOperationsQuickView,
  AdminOperationsWarnSort,
  OperationTaskCounts,
} from "@/types/admin/operations";
import { copyToClipboard } from "./actions/operationsActions";
import { prevMonthYyyymmKST, type Kind } from "./filters/operationsFilters";
import {
  buildOperationsViewQueryString,
  readOperationsStateFromQuery,
  useSyncOperationsQuery,
  type FlowValue,
} from "./hooks/useOperationsQueryState";
import { formatKST, type OpItem } from "./table/operationsTableUtils";

const won = (n: number) => (n || 0).toLocaleString("ko-KR") + "원";

type NavigationSummaryResponse = {
  operationTaskCounts?: Partial<OperationTaskCounts>;
};

const PAGE_COPY = {
  title: "운영 업무",
  description: "대표 업무와 결제·정산 확인 항목을 구분해 남은 운영 업무를 확인합니다.",
  actionsTitle: "도움말",
  actions: [
    {
      title: "주의(오류) 우선 처리",
      description: "데이터 연결/무결성 오류 신호를 먼저 점검해 운영 리스크를 줄입니다.",
    },
    {
      title: "확인 필요 항목 점검",
      description: "오류는 아니지만 운영 확인이 필요한 건의 검수 사유를 빠르게 확인합니다.",
    },
    {
      title: "상세 이동",
      description: "주문·신청서·대여 상세 화면으로 즉시 이동합니다.",
    },
    {
      title: "정산 관리 이동",
      description: "지난달 기준 정산 화면으로 빠르게 이동해 마감합니다.",
    },
  ],
};

const OPERATOR_TERM_MAP: Array<[RegExp, string]> = [
  [/\bpaymentStatus\b/gi, "결제 상태 정보"],
  [/\bpaymentSource\b/gi, "결제 연결 정보"],
  [/\bREVIEW_INFO\b/g, "자동 계산 정보"],
  [/\bderived\b/gi, "주문 정보를 기준으로 계산된"],
  [/\bsignal\b/gi, "확인 신호"],
  [/\bwarn\b/gi, "주의"],
  [/\bpending\b/gi, "미처리"],
];

function toOperatorSentence(text?: string | null) {
  if (!text) return "";
  let next = text;
  for (const [pattern, replacement] of OPERATOR_TERM_MAP) {
    next = next.replace(pattern, replacement);
  }
  return next
    .replace(
      /신청서 paymentStatus가 비어 있어 파생 결제상태를 사용했습니다\./gi,
      "신청서에 결제 정보가 비어 있어, 주문 정보를 기준으로 결제 상태를 표시했습니다.",
    )
    .replace(/파생 결제상태/gi, "주문 정보를 기준으로 계산한 결제 상태")
    .trim();
}

function normalizeOperationStatusLabel(value?: string | null) {
  return String(value ?? "")
    .replace(/\s+/g, "")
    .replace(/[·/_-]/g, "")
    .trim()
    .toLowerCase();
}

type PresetKey = "paymentMismatch" | "integratedReview" | "singleApplication";
const QUICK_VIEWS: Array<{
  key: AdminOperationsQuickView;
  label: string;
  description: string;
}> = [
  { key: "all", label: "전체", description: "모든 운영 업무를 확인합니다." },
  {
    key: "actionable",
    label: "처리할 업무",
    description: "즉시 처리, 확인 필요, 일반 처리 업무를 확인합니다.",
  },
  {
    key: "monitoring",
    label: "모니터링",
    description: "완료 후 모니터링 중인 업무를 확인합니다.",
  },
  {
    key: "today",
    label: "대표 업무",
    description: "주문·대여·단독 교체서비스 기준 대표 업무를 확인합니다.",
  },
  {
    key: "cancelRequests",
    label: "취소 요청",
    description: "취소 요청 접수 건을 확인합니다.",
  },
  {
    key: "paymentCheck",
    label: "결제 확인",
    description: "입금 또는 결제 확인이 필요한 처리 항목을 확인합니다.",
  },
  {
    key: "shippingMissing",
    label: "배송 누락",
    description: "배송/운송장 확인이 필요한 건을 확인합니다.",
  },
  {
    key: "rentalDue",
    label: "반납·보증금 전체",
    description: "반납 확인이 필요한 대여 업무를 확인합니다.",
  },
  {
    key: "linkedWork",
    label: "연결된 업무",
    description: "주문·신청·대여가 함께 묶인 운영 업무를 확인합니다.",
  },
  {
    key: "linkedIssues",
    label: "연결 오류",
    description: "연결 문서 상태가 일치하지 않는 운영 업무를 확인합니다.",
  },
];

const QUICK_VIEW_GROUPS: Array<{ label: string; views: AdminOperationsQuickView[] }> = [
  { label: "입고·접수", views: ["intakeReview", "inboundCheck"] },
  { label: "교체 작업", views: ["stringingWaiting", "stringingWorking"] },
  { label: "배송·인도", views: ["dispatchPreparing", "rentalHandoff", "shippingMissing"] },
  { label: "반납·보증금", views: ["rentalDue", "rentalReturnDue", "depositRefund"] },
  { label: "예외·기타", views: ["today", "cancelRequests", "cancelFollowup", "linkedIssues", "linkedWork", "otherReview"] },
];

function readQuickView(value: string | null): AdminOperationsQuickView {
  if (isOperationWorkStage(value)) return value;
  return QUICK_VIEWS.find(({ key }) => key === value)?.key ?? "all";
}

function appendQuickViewParam(params: URLSearchParams, view: AdminOperationsQuickView) {
  if (view === "all") {
    params.delete("view");
    return;
  }
  params.set("view", view);
}

const PRESET_CONFIG: Record<
  PresetKey,
  {
    label: string;
    helperText: string;
    priorityReason: string;
    nextAction: string;
    params: Partial<{
      q: string;
      kind: "all" | Kind;
      flow: FlowValue;
      integrated: "all" | "1" | "0";
      warn: boolean;
    }>;
    isActive: (state: {
      integrated: "all" | "1" | "0";
      flow: FlowValue;
      kind: "all" | Kind;
      onlyWarn: boolean;
    }) => boolean;
  }
> = {
  paymentMismatch: {
    label: "주의(오류) 우선 점검",
    helperText: "데이터 연결/무결성 오류(주의) 건을 우선 처리하는 뷰입니다.",
    priorityReason:
      "주의는 실제 데이터 오류 신호이므로 CS·정산 이슈로 확산되기 전에 우선 조치가 필요합니다.",
    nextAction:
      "연결 누락/불일치 원인을 확인해 문서를 재연결하거나 상태를 정정하고 조치 이력을 남기세요.",
    params: { warn: true, integrated: "all", flow: "all", kind: "all" },
    isActive: ({ onlyWarn }) => onlyWarn,
  },
  integratedReview: {
    label: "연결 주문 확인",
    helperText: "주문/대여와 신청서가 연결된 통합 건만 모아 확인합니다.",
    priorityReason: "연결 구조가 복잡해 문서 누락/상태 불일치가 가장 자주 발생합니다.",
    nextAction: "앵커 문서 기준으로 연결 문서의 상태·금액·정산 대상 월을 차례대로 검수하세요.",
    params: { integrated: "1", flow: "all", kind: "all", warn: false },
    isActive: ({ integrated, flow, kind, onlyWarn }) =>
      integrated === "1" && flow === "all" && kind === "all" && !onlyWarn,
  },
  singleApplication: {
    label: "단독 신청서 처리",
    helperText: "연결되지 않은 교체서비스 신청서만 빠르게 처리합니다.",
    priorityReason:
      "단독 신청서는 후속 주문/대여 연결이 없어 처리 누락 시 장기 미처리로 남기 쉽습니다.",
    nextAction: "미처리 사유를 우선 확인하고 담당자 배정 또는 상태 업데이트를 즉시 진행하세요.",
    params: {
      integrated: "0",
      flow: "3",
      kind: "stringing_application",
      warn: false,
    },
    isActive: ({ integrated, flow, kind, onlyWarn }) =>
      integrated === "0" && flow === "3" && kind === "stringing_application" && !onlyWarn,
  },
};

function cancelBadgeSpec(status?: NonNullable<OpItem["cancel"]>["status"]) {
  if (status === "requested")
    return {
      label: "취소요청",
      spec: getWorkflowMetaBadgeSpec("cancel_requested"),
    };
  if (status === "approved_pending_pg_cancel")
    return { label: "취소처리중", spec: getPaymentStatusBadgeSpec("결제대기") };
  if (status === "approved") return { label: "취소승인", spec: getPaymentStatusBadgeSpec("환불") };
  if (status === "rejected")
    return { label: "취소거절", spec: getPaymentStatusBadgeSpec("결제대기") };
  return null;
}

function cancelQuickSignalSpec(cancel?: OpItem["cancel"]): {
  label: "계좌확인 필요" | "검토 가능" | "PG 취소대기";
  tone: "warning" | "success";
  tooltipCopy: string;
} | null {
  if (cancel?.status === "approved_pending_pg_cancel") {
    return {
      label: "PG 취소대기",
      tone: "warning",
      tooltipCopy: "NICE 입금 후 취소 완료 여부와 PG 상태 확인이 필요합니다.",
    };
  }
  if (cancel?.status !== "requested") return null;
  if (cancel.refundAccountReady === true) {
    return {
      label: "검토 가능",
      tone: "success",
      tooltipCopy: "환불 계좌 준비가 완료되어 검토 가능합니다.",
    };
  }
  return {
    label: "계좌확인 필요",
    tone: "warning",
    tooltipCopy: "환불 계좌 확인이 필요합니다.",
  };
}

const OPERATIONS_LIST_COLUMNS =
  "grid-cols-[minmax(160px,1fr)_minmax(144px,1fr)_108px_minmax(180px,1.3fr)_108px_52px]";

export default function OperationsClient({ portfolioDemo = false }: { portfolioDemo?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();

  /**
   * replaceNoScroll
   * - 필터 변경 시 URL(쿼리스트링)을 동기화하면서도 스크롤을 상단으로 올리지 않기 위한 래퍼 함수.
   * - Next.js App Router의 router.replace는 기본적으로 네비게이션으로 간주되어 스크롤이 튈 수 있음.
   * - { scroll: false } 옵션을 주면 "URL만 변경"하고 현재 스크롤 위치를 유지.
   *
   * useCallback을 쓰는 이유
   * - 이 함수는 컴포넌트 렌더 때마다 새로 생성되면(참조값 변경),
   *   useSyncOperationsQuery 내부의 useEffect/debounce 의존성에 걸려
   *   불필요한 재실행/타이머 리셋이 발생할 수 있음.
   * - useCallback으로 함수 참조를 안정화해서
   *   "필터 값이 바뀔 때만" 의도대로 URL 동기화가 일어나게 함.
   */
  const replaceNoScroll = useCallback(
    (url: string) => {
      router.replace(url, { scroll: false });
    },
    [router],
  );

  const [initialFilters] = useState(() => readOperationsStateFromQuery(sp));
  const [q, setQ] = useState(initialFilters.q);
  const [inputValue, setInputValue] = useState(initialFilters.q);
  const [kind, setKind] = useState(initialFilters.kind);
  const [flow, setFlow] = useState(initialFilters.flow);
  const [integrated, setIntegrated] = useState(initialFilters.integrated);
  const [onlyWarn, setOnlyWarn] = useState(initialFilters.onlyWarn);
  const [warnFilter, setWarnFilter] = useState(initialFilters.warnFilter);
  const [warnSort, setWarnSort] = useState(initialFilters.warnSort);
  const [page, setPage] = useState(initialFilters.page);
  const [showActionsGuide, setShowActionsGuide] = useState(false);
  const [displayDensity, setDisplayDensity] = useState<"default" | "compact">("default");
  const [activeQuickView, setActiveQuickView] = useState<AdminOperationsQuickView>(
    () => readQuickView(sp.get("view")),
  );
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [isRefreshingList, setIsRefreshingList] = useState(false);
  const [syncingNiceOrderId, setSyncingNiceOrderId] = useState<string | null>(null);

  const replaceSyncedOperationsUrl = useCallback(
    (url: string) => {
      const [base, query = ""] = url.split("?");
      const params = new URLSearchParams(query);

      appendQuickViewParam(params, activeQuickView);

      const nextQuery = params.toString();
      const nextHref = nextQuery ? `${base}?${nextQuery}` : base;
      if (nextHref !== `${window.location.pathname}${window.location.search}`) {
        replaceNoScroll(nextHref);
      }
    },
    [activeQuickView, replaceNoScroll],
  );

  const [shareLinkCopied, setShareLinkCopied] = useState(false);
  const defaultPageSize = 50;
  // 주의(오류)만 보기에서는 "놓침"을 줄이기 위해 조회 범위를 넓힘(표시/운영 안전 목적)
  // - API/스키마 변경 없음 (그냥 pageSize 파라미터만 키움)
  const effectivePageSize = onlyWarn ? 200 : defaultPageSize;

  // 상단 CTA: 정산 관리로 빠르게 이동할 수 있도록 지난달(YYYYMM)을 기본 세팅
  const settlementYyyymm = useMemo(() => prevMonthYyyymmKST(), []);
  const settlementsHref = useMemo(
    () => `/admin/settlements?yyyymm=${settlementYyyymm}`,
    [settlementYyyymm],
  );

  // 뒤로 가기나 링크 이동으로 URL이 바뀌면 검색과 필터 상태를 복원한다.
  useEffect(() => {
    const filters = readOperationsStateFromQuery(sp);
    setInputValue(filters.q);
    setQ(filters.q);
    setKind(filters.kind);
    setFlow(filters.flow);
    setIntegrated(filters.integrated);
    setOnlyWarn(filters.onlyWarn);
    setWarnFilter(filters.warnFilter);
    setWarnSort(filters.warnSort);
    setPage(filters.page);
    setActiveQuickView(readQuickView(sp.get("view")));
  }, [sp]);

  useEffect(() => {
    if (inputValue === q) return;
    const timer = window.setTimeout(() => {
      setQ(inputValue);
      setPage(1);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [inputValue, q]);

  useEffect(() => {
    if (!onlyWarn) return;
    if (warnFilter === "warn") return;
    setWarnFilter("warn");
    setPage(1);
  }, [onlyWarn, warnFilter]);

  // 2) 상태 → URL 동기화
  /**
   * useSyncOperationsQuery는 필터 상태가 변하면 URL에 반영(쿼리스트링 sync)하는 역할.
   * 검색어(q)는 inputValue -> q 단계에서 먼저 400ms 디바운스가 적용된다.
   * 여기서 replace를 scroll:false 버전으로 넘겨서, 필터 변경 시 화면이 위로 튀지 않게 함.
   */
  useSyncOperationsQuery(
    { q, kind, flow, integrated, onlyWarn, warnFilter, warnSort, page },
    pathname,
    replaceSyncedOperationsUrl,
  );

  // 3) API 키 구성
  const queryString = buildQueryString({
    q: q.trim() || undefined,
    kind,
    flow,
    integrated,
    warnFilter,
    warnSort,
    page,
    pageSize: effectivePageSize,
    warn: onlyWarn ? "1" : undefined,
    view: activeQuickView === "all" ? undefined : activeQuickView,
  });
  const key = `/api/admin/operations?${queryString}`;
  const navigationSummaryKey = "/api/admin/navigation-summary";
  const { cache } = useSWRConfig();
  const navigationSummary = cache.get(navigationSummaryKey)?.data as
    | NavigationSummaryResponse
    | undefined;

  const { data, isLoading, error, mutate } = useSWR<AdminOperationsListResponseDto>(
    key,
    authenticatedSWRFetcher,
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      shouldRetryOnError: false,
      dedupingInterval: 30_000,
    },
  );
  const { data: dailySummary, error: dailySummaryError } =
    useSWR<AdminDailyOperationsSummaryResponse>(
      "/api/admin/operations/daily-summary",
      authenticatedSWRFetcher,
      {
        revalidateOnFocus: false,
        revalidateOnReconnect: false,
        shouldRetryOnError: false,
        dedupingInterval: 60_000,
      },
    );
  const { data: appsInTossReconciliation, isLoading: isAppsInTossLoading, error: appsInTossError } =
    useSWR<AppsInTossReconciliationResponse>(
      "/api/admin/apps-in-toss/reconciliation?issueType=all&environment=all&page=1&limit=1",
      authenticatedSWRFetcher,
      {
        revalidateOnFocus: false,
        revalidateOnReconnect: false,
        shouldRetryOnError: false,
        dedupingInterval: 60_000,
      },
    );
  const totalGroups = data?.pagination?.totalGroups;
  const pageSize = data?.pagination?.pageSize ?? effectivePageSize;
  const totalPages =
    typeof totalGroups === "number" ? Math.max(1, Math.ceil(totalGroups / pageSize)) : null;

  const groups = useMemo(() =>
    Array.isArray(data?.groups) ? data.groups.flatMap((group) => {
      const anchor = group.items.find(({ id, kind }) => id === group.anchorId && kind === group.anchorKind) ?? group.items[0];
      return anchor ? [{ ...group, anchor }] : [];
    }) : [], [data?.groups]);
  const hasResolvedGroups = !isLoading && !error && Array.isArray(data?.groups);
  const shouldShowEmptyState = hasResolvedGroups && groups.length === 0;

  async function handleRefreshList() {
    setIsRefreshingList(true);
    try {
      await mutate();
      showSuccessToast("운영업무 목록을 새로고침했습니다.");
    } catch (error: any) {
      showErrorToast(error?.message || "운영업무 목록 새로고침에 실패했습니다.");
    } finally {
      setIsRefreshingList(false);
    }
  }

  async function handleNicePaymentSync(orderId: string) {
    if (syncingNiceOrderId) return;
    setSyncingNiceOrderId(orderId);
    try {
      const json = await adminMutator<{ success?: boolean; error?: string }>(
        `/api/admin/payments/nice/sync/${orderId}`,
        { method: "POST" },
      );
      if (json?.success === false) {
        throw new Error(json?.error || "PG 상태 확인에 실패했습니다.");
      }
      await mutate();
      showSuccessToast("PG 결제 상태를 확인했습니다.");
    } catch (error: any) {
      showErrorToast(`PG 상태 확인 실패: ${getAdminErrorMessage(error)}`);
    } finally {
      setSyncingNiceOrderId(null);
    }
  }

  const shouldShowGlobalError = Boolean(error) && !Array.isArray(data?.groups);

  const shareViewHref = useMemo(() => {
    const qs = buildOperationsViewQueryString({
      q,
      kind,
      flow,
      integrated,
      onlyWarn,
      warnFilter,
      warnSort,
      page,
    });
    const params = new URLSearchParams(qs);
    appendQuickViewParam(params, activeQuickView);
    const nextQs = params.toString();
    return nextQs ? `${pathname}?${nextQs}` : pathname;
  }, [activeQuickView, flow, integrated, kind, onlyWarn, page, pathname, q, warnFilter, warnSort]);
  const shareViewFullHref = useMemo(() => {
    if (typeof window === "undefined") return shareViewHref;
    return `${window.location.origin}${shareViewHref}`;
  }, [shareViewHref]);

  function applyPreset(
    next: Partial<{
      q: string;
      kind: typeof kind;
      flow: typeof flow;
      integrated: typeof integrated;
      warn: boolean;
    }>,
  ) {
    if (next.q !== undefined) {
      setQ(next.q);
      setInputValue(next.q);
    }
    if (next.kind !== undefined) setKind(next.kind);
    if (next.flow !== undefined) setFlow(next.flow);
    if (next.integrated !== undefined) setIntegrated(next.integrated);
    if (next.warn !== undefined) setOnlyWarn(next.warn);
    setPage(1);
  }

  async function copyShareViewLink() {
    await copyToClipboard(shareViewFullHref);
    setShareLinkCopied(true);
    setTimeout(() => setShareLinkCopied(false), 1200);
  }

  function reset() {
    setQ("");
    setInputValue("");
    setKind("all");
    setFlow("all");
    setIntegrated("all");
    setOnlyWarn(false);
    setWarnFilter("all");
    setWarnSort("priority_first");
    setActiveQuickView("all");
    setPage(1);
    /**
     * reset도 URL을 초기화하지만,
     * "초기화 버튼 누를 때마다 화면이 위로 튀는 것"이 싫다면 scroll:false로 동일하게 처리.
     * (만약 reset 시에는 위로 올리고 싶다면 이 줄만 scroll:true로 분리하면 됨)
     */
    router.replace(pathname, { scroll: false });
  }
  function scrollToOperationsList() {
    requestAnimationFrame(() => {
      document.getElementById("operations-list")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
  }

  function applyQuickView(view: AdminOperationsQuickView) {
    setActiveQuickView(view);
    setPage(1);
    scrollToOperationsList();
    const nextParams = new URLSearchParams(sp.toString());
    appendQuickViewParam(nextParams, view);
    nextParams.delete("page");
    const nextQuery = nextParams.toString();
    replaceNoScroll(nextQuery ? `${pathname}?${nextQuery}` : pathname);
  }

  function clearPresetMode() {
    applyPreset({ integrated: "all", flow: "all", kind: "all", warn: false });
    setWarnFilter("all");
    setWarnSort("priority_first");
  }

  // 프리셋 버튼 "활성" 판정(현재 필터 상태가 프리셋과 일치하는지)
  const presetActive = {
    paymentMismatch: PRESET_CONFIG.paymentMismatch.isActive({
      integrated,
      flow,
      kind,
      onlyWarn,
    }),
    integratedReview: PRESET_CONFIG.integratedReview.isActive({
      integrated,
      flow,
      kind,
      onlyWarn,
    }),
    singleApplication: PRESET_CONFIG.singleApplication.isActive({
      integrated,
      flow,
      kind,
      onlyWarn,
    }),
  };

  const activePresetKey = useMemo(() => {
    if (presetActive.paymentMismatch) return "paymentMismatch" as const;
    if (presetActive.integratedReview) return "integratedReview" as const;
    if (presetActive.singleApplication) return "singleApplication" as const;
    return null;
  }, [presetActive.integratedReview, presetActive.paymentMismatch, presetActive.singleApplication]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (q.trim()) count += 1;
    if (kind !== "all") count += 1;
    if (flow !== "all") count += 1;
    if (integrated !== "all") count += 1;
    if (onlyWarn) count += 1;
    if (warnFilter !== "all") count += 1;
    if (warnSort !== "priority_first") count += 1;
    return count;
  }, [flow, integrated, kind, onlyWarn, q, warnFilter, warnSort]);
  const activeQuickViewLabel = isOperationWorkStage(activeQuickView)
    ? OPERATION_WORK_STAGE_LABELS[activeQuickView]
    : QUICK_VIEWS.find((view) => view.key === activeQuickView)?.label ?? "전체";

  useEffect(() => {
    if (activeFilterCount > 0) {
      setShowAdvancedFilters(true);
    }
  }, [activeFilterCount]);

  const taskCounts = error || isLoading ? undefined : data?.operationSignalCounts;
  const closedCount = error || isLoading ? undefined : data?.pagination.quickViewCounts?.closed;
  const quickCounts: Partial<Record<AdminOperationsQuickView, number>> = {
    ...(error || isLoading ? undefined : data?.operationWorkStageCounts),
    ...(error || isLoading ? undefined : data?.pagination.quickViewCounts),
    paymentCheck: taskCounts?.paymentCheck,
    cancelRequests: taskCounts?.cancelRequests,
    shippingMissing: taskCounts?.shippingMissing,
    rentalDue: taskCounts?.rentalDue,
    linkedIssues: taskCounts?.linkedReview,
  };
  function quickViewButton(view: AdminOperationsQuickView) {
    const label = isOperationWorkStage(view) ? OPERATION_WORK_STAGE_LABELS[view] : QUICK_VIEWS.find(({ key }) => key === view)?.label;
    const count = quickCounts[view];
    return (
      <Button key={view} type="button" size="sm" wrap="normal"
        variant={activeQuickView === view ? "default" : "outline"}
        aria-pressed={activeQuickView === view} onClick={() => applyQuickView(view)}>
        {label}{count !== undefined && <span className="tabular-nums">{count.toLocaleString("ko-KR")}건</span>}
      </Button>
    );
  }
  const offlineCount =
    navigationSummary?.operationTaskCounts?.offline ?? dailySummary?.remaining.offline;
  const academyCount =
    navigationSummary?.operationTaskCounts?.academyApplications ??
    dailySummary?.remaining.academyApplications;
  const operationCountStatus = error ? "조회 실패" : isLoading ? "조회 중" : "미조회";
  const externalCountStatus = dailySummaryError ? "조회 실패" : dailySummary ? "미조회" : "조회 중";
  const referenceTasks = [
    {
      title: "취소 요청",
      count: taskCounts?.cancelRequests,
      description: "취소 요청과 환불 정보를 우선 확인",
      action: "취소 요청 검토",
      onClick: () => applyQuickView("cancelRequests"),
      tone: "danger" as const,
    },
    {
      title: "결제 확인 신호",
      count: taskCounts?.paymentCheck,
      description: "입금·결제 확인이 필요한 대표 업무",
      action: "결제 확인 처리",
      onClick: () => applyQuickView("paymentCheck"),
      tone: "warning" as const,
    },
    {
      title: "패키지 결제 확인",
      count: error ? undefined : data?.operationGroupCounts?.packageRepresentativeRows,
      description: "입금 확인 후 이용권 활성화",
      action: "패키지 결제 확인",
      href: "/admin/operations?kind=package_purchase",
      tone: "warning" as const,
    },
    {
      title: "배송/반송 정보 신호",
      count: taskCounts?.shippingMissing,
      description: "운송장·방문 수령 정보 등록 필요",
      action: "운송장 등록 필요",
      onClick: () => applyQuickView("shippingMissing"),
      tone: "warning" as const,
    },
    {
      title: "교체 작업 단계 참고",
      count: taskCounts?.stringingWork,
      description: "연결 업무를 포함한 참고 건수입니다. 교체서비스 목록은 별도 기준으로 표시됩니다.",
      action: "교체서비스 목록",
      href: "/admin/orders?preset=stringing",
      tone: "info" as const,
    },
    {
      title: "대여 반납",
      count: taskCounts?.rentalDue,
      description: "반납·연체·보증금 환불 확인",
      action: "바로 처리",
      onClick: () => applyQuickView("rentalDue"),
      tone: "warning" as const,
    },
    {
      title: "연결 오류 확인",
      count: taskCounts?.linkedReview,
      description: "연결 문서 상태 불일치 점검",
      action: "바로 처리",
      onClick: () => applyQuickView("linkedIssues"),
      tone: "warning" as const,
    },
    {
      title: "오프라인 미결제/보정",
      count: offlineCount,
      unavailable: externalCountStatus,
      description: "미결제·발급 실패·보정 필요 확인",
      action: "미결제 보정",
      href: "/admin/offline/reconciliation",
      tone: "warning" as const,
    },
    {
      title: "Apps in Toss 결제 점검",
      count: appsInTossError ? undefined : appsInTossReconciliation?.summary.total,
      unavailable: appsInTossError ? "조회 실패" : isAppsInTossLoading ? "조회 중" : "미조회",
      description: "토스 앱 결제 중 자동 처리 미완료·대사 필요 건 확인",
      action: "결제 점검 열기",
      href: "/admin/operations/apps-in-toss-reconciliation",
      tone: "warning" as const,
    },
    {
      title: "아카데미 상담",
      count: academyCount,
      unavailable: externalCountStatus,
      description: "상담 대기·등록 확정 대기 확인",
      action: "상담 대기 확인",
      href: "/admin/academy/applications",
      tone: "info" as const,
    },
  ];

  const dailySummaryValue = (value?: number) =>
    typeof value === "number" ? `${value.toLocaleString("ko-KR")}건` : "-";
  const dailySummaryInlineValue = (label: string, value?: number) =>
    `${label} ${typeof value === "number" ? value.toLocaleString("ko-KR") : "-"}`;
  return (
    <AdminPageShell variant="wide">
      {shouldShowGlobalError && (
        <AsyncState
          kind="error"
          tone="admin"
          variant="inline"
          resourceName="운영 데이터"
          className="mb-3"
          onAction={() => {
            void mutate();
          }}
        />
      )}
      {/* 페이지 헤더 */}
      <div className="w-full">
        <AdminPageHeader
          title={PAGE_COPY.title}
          description={PAGE_COPY.description}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 px-2.5 text-xs"
                disabled={isRefreshingList}
                onClick={() => {
                  void handleRefreshList();
                }}
              >
                <RefreshCw
                  className={cn("mr-1.5 h-3.5 w-3.5", isRefreshingList && "animate-spin")}
                />
                {isRefreshingList ? "새로고침 중..." : "목록 새로고침"}
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link href="/admin/dashboard">대시보드</Link>
              </Button>
            </div>
          }
        />
        {portfolioDemo ? (
          <div
            className={cn(
              adminSurface.cardMuted,
              "mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 p-3",
              adminTypography.body,
            )}
          >
            <span className="flex items-center gap-2">
              <PortfolioDemoDataBadge kind="seed" /> 미리 준비된 운영 예시
            </span>
            <span className="flex items-center gap-2">
              <PortfolioDemoDataBadge kind="current_interaction" /> 방금 고객 화면에서 만든 임시
              데이터
            </span>
            <span className="flex items-center gap-2">
              <PortfolioDemoDataBadge kind="interaction" /> Demo에서 생성된 다른 임시 데이터
            </span>
          </div>
        ) : null}

        <nav aria-label="운영 업무 빠른 보기" className="my-4 flex flex-wrap items-start gap-2">
          {quickViewButton("all")}
          {q.trim() && closedCount !== undefined && closedCount > 0 && (
            <span className={adminTypography.caption}>전체 중 처리 종료 {closedCount.toLocaleString("ko-KR")}건</span>
          )}
          {quickViewButton("actionable")}
          {quickViewButton("monitoring")}
          {quickViewButton("paymentCheck")}
          {QUICK_VIEW_GROUPS.map(({ label, views }) => (
            <details key={label} open={views.includes(activeQuickView) || undefined}>
              <summary className={cn(
                "min-h-9 cursor-pointer rounded-lg border px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                views.includes(activeQuickView) ? "border-primary bg-primary/10 text-primary" : "border-border bg-card",
              )}>{label}</summary>
              <div className="mt-2 flex max-w-sm flex-wrap gap-2">
                {views.map(quickViewButton)}
              </div>
            </details>
          ))}
        </nav>
      </div>

      <section id="operations-list" aria-label="운영 업무 검색과 결과" className={cn(adminSurface.card, "scroll-mt-20 min-w-0")}>
        <div className="border-b border-border p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 grow basis-64">
              <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <Input type="search" aria-label="운영 업무 검색" className="w-full pl-9"
                value={inputValue} onChange={(event) => setInputValue(event.target.value)}
                placeholder="전체 거래번호, 고객명, 이메일, 상품명 검색" />
              {/^#?[a-f0-9]{6}$/i.test(inputValue.trim()) && (
                <p role="status" className={adminTypography.caption}>거래번호는 참조 정보에서 복사한 24자리 전체 ID로 검색하세요.</p>
              )}
            </div>
            <Select value={warnSort} onValueChange={(value: AdminOperationsWarnSort) => {
              setWarnSort(value);
              setPage(1);
            }}>
              <SelectTrigger aria-label="업무 정렬" className="w-auto min-w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">기본 정렬</SelectItem>
                <SelectItem value="priority_first">처리 우선순위 순</SelectItem>
                <SelectItem value="warn_first">주의 우선</SelectItem>
                <SelectItem value="safe_first">정상 항목 우선</SelectItem>
              </SelectContent>
            </Select>
            <Button type="button" variant="outline" aria-expanded={showAdvancedFilters}
              onClick={() => setShowAdvancedFilters((prev) => !prev)}>
              상세 필터{activeFilterCount > 0 ? ` · ${activeFilterCount}개 적용` : ""}
            </Button>
            <Button type="button" variant="ghost" onClick={reset}>초기화</Button>
          </div>
          {error && !shouldShowGlobalError && (
            <p role="status" className={cn("mt-2", adminTypography.warning)}>다시 불러오지 못해 직전 결과를 표시합니다.</p>
          )}
          {showAdvancedFilters && (
            <div className="space-y-3 pt-3">
              <section className="rounded-lg border border-border/60 bg-muted/10 px-3 py-2">
                <h2 className="text-ui-body-sm font-semibold text-foreground">주의 항목 정밀 검수</h2>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant={presetActive.paymentMismatch ? "default" : "outline"}
                    size="sm"
                    aria-pressed={presetActive.paymentMismatch}
                    onClick={() => applyPreset(PRESET_CONFIG.paymentMismatch.params)}
                    className={cn(
                      "h-9 min-h-9 px-3 text-xs font-semibold",
                      presetActive.paymentMismatch
                        ? "border-primary/70 bg-primary text-primary-foreground shadow-sm"
                        : "border-border bg-background text-foreground hover:bg-muted/70",
                    )}
                  >
                    {PRESET_CONFIG.paymentMismatch.label}
                  </Button>
                  <Button
                    type="button"
                    variant={presetActive.integratedReview ? "default" : "outline"}
                    size="sm"
                    aria-pressed={presetActive.integratedReview}
                    onClick={() => applyPreset(PRESET_CONFIG.integratedReview.params)}
                    className={cn(
                      "h-9 min-h-9 px-3 text-xs font-semibold",
                      presetActive.integratedReview
                        ? "border-primary/70 bg-primary text-primary-foreground shadow-sm"
                        : "border-border bg-background text-foreground hover:bg-muted/70",
                    )}
                  >
                    {PRESET_CONFIG.integratedReview.label}
                  </Button>
                  <Button
                    type="button"
                    variant={presetActive.singleApplication ? "default" : "outline"}
                    size="sm"
                    aria-pressed={presetActive.singleApplication}
                    onClick={() => applyPreset(PRESET_CONFIG.singleApplication.params)}
                    className={cn(
                      "h-9 min-h-9 px-3 text-xs font-semibold",
                      presetActive.singleApplication
                        ? "border-primary/70 bg-primary text-primary-foreground shadow-sm"
                        : "border-border bg-background text-foreground hover:bg-muted/70",
                    )}
                  >
                    {PRESET_CONFIG.singleApplication.label}
                  </Button>
                  {(["warn", "caution", "pending"] as const).map((filter) => (
                    <Button
                      key={filter}
                      type="button"
                      size="sm"
                      variant={warnFilter === filter ? "default" : "outline"}
                      aria-pressed={warnFilter === filter}
                      onClick={() => {
                        setActiveQuickView("all");
                        setWarnFilter(filter);
                        setOnlyWarn(false);
                        setPage(1);
                      }}
                    >
                      {{ warn: "데이터 오류", caution: "우선 확인", pending: "미처리" }[filter]}
                    </Button>
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={clearPresetMode}
                    className="h-9 min-h-9 px-3 text-xs font-semibold text-muted-foreground hover:text-foreground"
                  >
                    전체 보기
                  </Button>
                </div>
              </section>

              {/* 필터 컴포넌트들 */}
              <div className="grid w-full grid-cols-1 gap-2 border-t border-border pt-2.5 md:grid-cols-2 xl:grid-cols-5">
                <Select
                  value={kind}
                  onValueChange={(v: any) => {
                    setKind(v);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="w-full min-w-0 text-left">
                    <SelectValue placeholder="종류(전체)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">종류(전체)</SelectItem>
                    <SelectItem value="order">주문</SelectItem>
                    <SelectItem value="stringing_application">신청서</SelectItem>
                    <SelectItem value="rental">대여</SelectItem>
                    <SelectItem value="package_purchase">패키지 구매</SelectItem>
                  </SelectContent>
                </Select>

                <Select
                  value={flow}
                  onValueChange={(v: any) => {
                    setFlow(v);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="w-full min-w-0 text-left">
                    <SelectValue placeholder="운영 흐름(전체)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">운영 흐름(전체)</SelectItem>
                    <SelectItem value="1">레거시 · 스트링 단품 구매</SelectItem>
                    <SelectItem value="2">스트링 구매 + 교체서비스 신청(통합)</SelectItem>
                    <SelectItem value="3">교체서비스 단일 신청</SelectItem>
                    <SelectItem value="4">레거시 · 라켓 단품 구매</SelectItem>
                    <SelectItem value="5">
                      라켓 구매 + 스트링 선택 + 교체서비스 신청(통합)
                    </SelectItem>
                    <SelectItem value="6">레거시 · 라켓 단품 대여</SelectItem>
                    <SelectItem value="7">
                      라켓 대여 + 스트링 선택 + 교체서비스 신청(통합)
                    </SelectItem>
                    <SelectItem value="8">패키지 구매</SelectItem>
                  </SelectContent>
                </Select>
                <p className={cn("w-full md:col-span-2 xl:col-span-5", adminTypography.metaMuted)}>
                  레거시 유형은 기존 데이터 확인용이며 신규 접수 흐름은 현재 운영하지 않습니다.
                </p>

                <Select
                  value={integrated}
                  onValueChange={(v: any) => {
                    setIntegrated(v);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="w-full min-w-0 text-left">
                    <SelectValue placeholder="연결(전체)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">연결(전체)</SelectItem>
                    <SelectItem value="1">통합(연결됨)</SelectItem>
                    <SelectItem value="0">단독</SelectItem>
                  </SelectContent>
                </Select>

                <Select
                  value={warnFilter}
                  onValueChange={(v: any) => {
                    if (onlyWarn && v !== "warn") return;
                    setWarnFilter(v);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="w-full min-w-0 text-left">
                    <SelectValue placeholder="문제 유형 필터" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">전체</SelectItem>
                    <SelectItem value="warn">데이터 오류만</SelectItem>
                    <SelectItem value="caution" disabled={onlyWarn}>
                      우선 확인만
                    </SelectItem>
                    <SelectItem value="review" disabled={onlyWarn}>
                      검수 신호만
                    </SelectItem>
                    <SelectItem value="pending" disabled={onlyWarn}>
                      미처리만
                    </SelectItem>
                    <SelectItem value="clean" disabled={onlyWarn}>
                      정상 항목만
                    </SelectItem>
                  </SelectContent>
                </Select>


              </div>

              {activePresetKey && (
                <div className="mt-1 grid grid-cols-1 gap-2 rounded-lg border border-primary/25 bg-primary/5 p-3 text-xs text-muted-foreground lg:grid-cols-3">
                  <div>
                    <p className={cn("mb-1", adminTypography.caution)}>현재 결과</p>
                    <p className="text-sm font-medium text-foreground">
                      {typeof totalGroups === "number"
                        ? `${totalGroups.toLocaleString("ko-KR")}건`
                        : "-"}
                    </p>
                  </div>
                  <div>
                    <p className={cn("mb-1", adminTypography.caution)}>우선 처리 이유</p>
                    <p>{PRESET_CONFIG[activePresetKey].helperText}</p>
                  </div>
                  <div>
                    <p className={cn("mb-1", adminTypography.caution)}>다음 처리</p>
                    <p>{PRESET_CONFIG[activePresetKey].nextAction}</p>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        <AdminListTable
          className="rounded-t-none border-0"
          title="업무 목록"
          viewLabel={activePresetKey ? PRESET_CONFIG[activePresetKey].label : activeQuickViewLabel}
          description={q ? `검색어 “${q}” · 대표 거래 기준` : "대표 거래 기준"}
          resultLabel={isLoading ? "조회 중" : error ? "조회 실패" : typeof totalGroups === "number"
            ? `총 ${totalGroups.toLocaleString("ko-KR")}건`
            : "미조회"}
          columnsClassName={OPERATIONS_LIST_COLUMNS}
          ariaLabel="운영 업무 목록"
          headerActions={
            <Button type="button" size="sm" variant="ghost"
              onClick={() => setDisplayDensity((value) => value === "default" ? "compact" : "default")}
              aria-pressed={displayDensity === "compact"}>
              핵심만 보기
            </Button>
          }
        >
        <AdminListColumnHeader columnsClassName={OPERATIONS_LIST_COLUMNS}>
          {["거래 · 고객", "상품 · 라켓", "결제", "상태 · 다음 작업", "우선순위", "작업"].map((label) => (
            <div key={label} role="columnheader" className="min-w-0 px-3 py-2.5">{label}</div>
          ))}
        </AdminListColumnHeader>

        <AdminListBody>
          {isLoading ? (
            Array.from({ length: 4 }).map((_, rowIndex) => (
              <AdminListRow
                key={`operations-list-skeleton-${rowIndex}`}
                columnsClassName={OPERATIONS_LIST_COLUMNS}
                ariaLabel="운영업무 불러오는 중"
              >
                {Array.from({ length: 6 }).map((__, cellIndex) => (
                  <AdminListCell key={`operations-list-skeleton-${rowIndex}-${cellIndex}`}>
                    <Skeleton className="h-6 w-full" />
                  </AdminListCell>
                ))}
              </AdminListRow>
            ))
          ) : groups.length > 0 ? (
            groups.map((g) => {
              const children = g.items.filter((item) => item !== g.anchor);
              const priority = OPERATION_PRIORITY_META[g.operationPriority ?? "routine"];
              const customerName = g.anchor.customer?.name?.trim() || "";
              const customerEmail = g.anchor.customer?.email?.trim() || "";
              const docLabel = `${opsKindLabel(g.anchor.kind)} · ${shortenId(g.anchor.id)}`;
              const workflowStatusLabel = g.anchor.statusDisplayLabel ?? g.anchor.statusLabel ?? "상태 확인";
              const paymentStatusLabel = g.anchor.paymentDisplayLabel ?? g.anchor.paymentLabel ?? "";
              const isDuplicatePaymentStatus =
                Boolean(paymentStatusLabel) &&
                normalizeOperationStatusLabel(workflowStatusLabel) === normalizeOperationStatusLabel(paymentStatusLabel);
              const primarySignal = g.signals.find(({ level }) => level !== "info");
              const exceptionLabel =
                cancelQuickSignalSpec(g.anchor.cancel)?.label ??
                g.linkedFlowStatusIssue?.title ??
                (g.anchor.needsStringingApplication ? "교체 신청서 미접수" : null) ??
                (primarySignal ? toOperatorSentence(primarySignal.title) : null) ??
                cancelBadgeSpec(g.anchor.cancel?.status)?.label;
              const linkedWarning = g.linkedFlowStatusIssue?.severity === "warning"
                ? toOperatorSentence(g.linkedFlowStatusIssue.message) : null;
              const closed = g.operationPriority === "closed";
              const nextAction = closed ? null : toOperatorSentence(g.nextAction ?? g.anchor.nextAction);
              const paymentVariant =
                g.anchor.paymentStateKind === "paid"
                  ? "success"
                  : g.anchor.paymentStateKind === "bank_pending" ||
                      g.anchor.paymentStateKind === "pg_pending" ||
                      g.anchor.paymentStateKind === "pending"
                    ? "warning"
                    : g.anchor.paymentStateKind === "canceled" ||
                        g.anchor.paymentStateKind === "refunded" ||
                        g.anchor.paymentStateKind === "failed"
                      ? "danger"
                      : "info";

              return (
                <AdminListRow
                  key={g.groupKey}
                  columnsClassName={OPERATIONS_LIST_COLUMNS}
                  ariaLabel={`${customerName || docLabel} ${workflowStatusLabel}`}
                  className={displayDensity === "compact" ? "min-h-16" : undefined}
                >
                  <AdminListCell>
                    <Link href={g.anchor.href}
                      className="block rounded-sm font-semibold text-foreground underline-offset-4 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [overflow-wrap:anywhere]">
                      {customerName || docLabel}
                    </Link>
                    <p className={adminTypography.tableSecondary}>{docLabel}</p>
                    <PortfolioDemoDataBadge kind={g.anchor.portfolioDemoDataKind} />
                    <AdminReferencePopover
                      title="업무 참조 정보"
                      trigger={<button type="button" className={adminDataTable.referenceTrigger}>참조 정보</button>}
                      items={[
                        { label: "문서 ID", value: g.anchor.id, copyValue: g.anchor.id },
                        { label: "이메일", value: customerEmail || null, copyValue: customerEmail || undefined },
                        { label: "접수 시각", value: formatKST(g.anchor.createdAt ?? g.createdAt) },
                        { label: "대표 거래 금액", value: won(g.anchor.amount) },
                        { label: "금액 문맥", value: g.anchor.amountNote ?? g.anchor.amountReferenceLabel },
                        ...children.map((item) => ({
                          label: opsKindLabel(item.kind), value: item.id, href: item.href, copyValue: item.id,
                        })),
                      ]}
                    />
                  </AdminListCell>

                  <AdminListCell className="[overflow-wrap:anywhere]">
                    <p className={adminTypography.tablePrimary}>{g.anchor.title?.trim() || "상품 정보 없음"}</p>
                    {displayDensity === "default" && g.anchor.stringingSummary?.name && (
                      <p className={adminTypography.tableSecondary}>{g.anchor.stringingSummary.name}</p>
                    )}
                  </AdminListCell>

                  <AdminListCell className="[overflow-wrap:anywhere]">
                    {paymentStatusLabel ? (
                      <Badge variant={paymentVariant} wrap="normal">{paymentStatusLabel}</Badge>
                    ) : "미조회"}
                  </AdminListCell>

                  <AdminListCell className="[overflow-wrap:anywhere]">
                    {!isDuplicatePaymentStatus && <p className={adminTypography.tablePrimary}>{workflowStatusLabel}</p>}
                    {nextAction && nextAction !== paymentStatusLabel && nextAction !== workflowStatusLabel && <p className={adminTypography.tableSecondary}>{nextAction}</p>}
                    {!closed && linkedWarning && <p className={adminDataTable.attentionText}>{linkedWarning}</p>}
                    {!closed && exceptionLabel && exceptionLabel !== nextAction && exceptionLabel !== workflowStatusLabel &&
                      (!linkedWarning || exceptionLabel !== g.linkedFlowStatusIssue?.title) && (
                        <p className={adminDataTable.attentionText}>{exceptionLabel}</p>
                      )}
                  </AdminListCell>

                  <AdminListCell className="[overflow-wrap:anywhere]">
                    <Badge tone={priority.tone} wrap="normal">{priority.label}</Badge>
                    {!closed && displayDensity === "default" && (
                      <p className={adminTypography.tableSecondary}>{formatElapsedText(getElapsedHours(g.createdAt))}</p>
                    )}
                  </AdminListCell>

                  <AdminListCell align="end" className="px-2">
                    <AdminRowActions>
                      <AdminRowActionMenu ariaLabel={`${docLabel} 작업 메뉴 열기`}>
                        <DropdownMenuItem asChild>
                          <Link href={g.anchor.href}>
                            <Link2 className="mr-2 h-4 w-4" aria-hidden="true" />
                            상세 보기
                          </Link>
                        </DropdownMenuItem>

                        {g.anchor.canSyncNicePayment ? (
                          <DropdownMenuItem
                            className="whitespace-nowrap"
                            title="NICEPAY의 현재 결제 상태를 다시 조회합니다."
                            disabled={syncingNiceOrderId === g.anchor.id}
                            onClick={() => {
                              void handleNicePaymentSync(g.anchor.id);
                            }}
                          >
                            <CreditCard className="mr-2 h-4 w-4" aria-hidden="true" />
                            {syncingNiceOrderId === g.anchor.id ? "확인 중..." : "PG 상태 확인"}
                          </DropdownMenuItem>
                        ) : null}
                      </AdminRowActionMenu>
                    </AdminRowActions>
                  </AdminListCell>
                </AdminListRow>
              );
            })
          ) : shouldShowEmptyState ? (
            <AdminListRow columnsClassName={OPERATIONS_LIST_COLUMNS} ariaLabel="운영업무 없음">
              <AdminListCell className="col-span-6 py-8 text-center">
                <div className="flex flex-col items-center gap-2">
                  <Search className="h-8 w-8 text-muted-foreground/50" />
                  <p className={adminTypography.body}>
                    {activeQuickView !== "all"
                      ? "선택한 빠른 보기에 해당하는 운영 업무가 없습니다."
                      : onlyWarn
                        ? "주의(실제 오류) 조건에 해당하는 결과가 없습니다."
                        : activeFilterCount > 0 ? "적용한 검색·필터에 해당하는 결과가 없습니다." : "현재 운영 업무가 0건입니다."}
                  </p>
                  {activeQuickView !== "all" ? (
                    <>
                      <p className={adminTypography.metaMuted}>
                        다른 빠른 보기를 선택하거나 전체 보기로 돌아가세요.
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => applyQuickView("all")}
                      >
                        전체 보기
                      </Button>
                    </>
                  ) : null}
                </div>
              </AdminListCell>
            </AdminListRow>
          ) : !error ? (
            <AdminListRow columnsClassName={OPERATIONS_LIST_COLUMNS}>
              <AdminListCell className="col-span-6 py-8 text-center">운영 업무 미조회</AdminListCell>
            </AdminListRow>
          ) : null}
        </AdminListBody>

        {totalPages && totalPages > 1 ? (
          <div role="rowgroup" className="border-t border-border">
            <div role="row">
              <div
                role="cell"
                aria-colspan={6}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
              >
                <p className="text-xs text-muted-foreground">
                  {page} / {totalPages} 페이지 (총 {(totalGroups ?? 0).toLocaleString("ko-KR")}그룹)
                </p>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 bg-transparent px-3"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    이전
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 bg-transparent px-3"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    다음
                  </Button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </AdminListTable>
      </section>

      <details className="mt-4">
        <summary className="w-fit cursor-pointer rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
          보조 도구
        </summary>
        <div className="my-2 flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={copyShareViewLink}>
            {shareLinkCopied ? "링크 복사됨" : "현재 뷰 링크 복사"}
          </Button>
          <Button asChild variant="outline" size="sm"><Link href={settlementsHref}>정산 관리</Link></Button>
          <Button type="button" variant="ghost" size="sm"
            aria-expanded={showActionsGuide} onClick={() => setShowActionsGuide((prev) => !prev)}>
            {showActionsGuide ? "도움말 닫기" : "도움말 보기"}
          </Button>
        </div>
        {showActionsGuide && (
          <dl className={cn(adminSurface.fieldPanelMuted, "space-y-2")}>
            {PAGE_COPY.actions.map(({ title, description }) => (
              <div key={title}>
                <dt className={adminTypography.panelTitle}>{title}</dt>
                <dd className={adminTypography.body}>{description}</dd>
              </div>
            ))}
          </dl>
        )}
      </details>

      <details className={cn(adminSurface.card, "mt-3 overflow-hidden")}>
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-ui-body-sm font-semibold text-foreground [&::-webkit-details-marker]:hidden">
          <span className="inline-flex items-center gap-2">
            <ClipboardCheck className="h-4 w-4 text-primary" />
            업무 참고
          </span>
          <span className="text-ui-label font-normal text-muted-foreground">
            유형별 참고 신호와 오늘 상태 변경
          </span>
        </summary>
        <div className="space-y-4 border-t border-border/60 p-3">
          <section aria-labelledby="operation-reference-types">
            <h2 id="operation-reference-types" className={adminTypography.panelTitle}>
              업무 유형별 현황
            </h2>
            <p className={cn("mt-1", adminTypography.metaMuted)}>
              항목은 서로 겹칠 수 있으며, 일부 참고 건수는 현재 목록의 검색 조건을 따릅니다.
            </p>
            <div className="mt-2 space-y-1.5">
              {referenceTasks.map((task) => (
                <div
                  key={task.title}
                  className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border/60 bg-background/50 px-3 py-2"
                >
                  <div className="min-w-[min(100%,18rem)] flex-1">
                    <p className={cn("break-words", adminTypography.panelTitle)}>
                      {task.title}
                    </p>
                    <p className={cn("break-words", adminTypography.metaMuted)}>
                      {task.description}
                    </p>
                  </div>
                  <Badge variant={task.tone} className="shrink-0 whitespace-nowrap">
                    {typeof task.count === "number"
                      ? dailySummaryValue(task.count)
                      : task.unavailable ?? operationCountStatus}
                  </Badge>
                  {"href" in task && task.href ? (
                    <Button asChild size="sm" variant="outline" className="w-fit shrink-0">
                      <Link href={task.href}>{task.action}</Link>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="w-fit shrink-0"
                      onClick={"onClick" in task ? task.onClick : undefined}
                    >
                      {task.action}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section aria-labelledby="operation-daily-close">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="operation-daily-close" className={adminTypography.panelTitle}>
                오늘 업무 마감
              </h2>
              <Badge variant="neutral">{dailySummary?.date ?? "오늘"}</Badge>
            </div>
            <dl className="mt-2 divide-y divide-border/60 rounded-md border border-border/60 bg-background/50 px-3">
              <div className="flex flex-wrap justify-between gap-2 py-2">
                <dt className={adminTypography.bodyStrong}>오늘 상태 변경 참고</dt>
                <dd className="min-w-0 text-right">
                  <span className={adminTypography.kpiValue}>
                    {dailySummaryValue(dailySummary?.completedToday.total)}
                  </span>
                  <p className={adminTypography.metaMuted}>
                    {dailySummary
                      ? [
                          dailySummaryInlineValue("주문", dailySummary.completedToday.orders),
                          dailySummaryInlineValue(
                            "교체",
                            dailySummary.completedToday.stringingApplications,
                          ),
                          dailySummaryInlineValue("대여", dailySummary.completedToday.rentals),
                          dailySummaryInlineValue(
                            "오프라인",
                            dailySummary.completedToday.offline,
                          ),
                          dailySummaryInlineValue(
                            "아카데미",
                            dailySummary.completedToday.academyApplications,
                          ),
                        ].join(" · ")
                      : dailySummaryError
                        ? "요약을 불러오지 못했습니다."
                        : "불러오는 중..."}
                  </p>
                </dd>
              </div>
            </dl>
          </section>
        </div>
      </details>
    </AdminPageShell>
  );
}
