import type { AdminOrderPaymentStateKind } from "@/lib/admin/order-payment-display";
import type { PortfolioDemoDataKind } from "@/types/portfolio-demo";
/**
 * Responsibility: mapping only (admin operations 도메인 타입 정의).
 * - API route 로직은 이 파일을 import 해서 도메인 타입을 공유합니다.
 */
export type AdminOperationKind = "order" | "stringing_application" | "rental" | "package_purchase";
export type AdminOperationFlow = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export type SettlementAnchor = "order" | "rental" | "application" | "package_purchase";
export type AdminOperationReviewLevel = "none" | "info" | "action";
export type AdminOperationCancelStatus =
  | "none"
  | "requested"
  | "approved"
  | "rejected"
  | "approved_pending_pg_cancel";

export type OperationSignalLevel = "warn" | "review" | "pending" | "info";

export type OperationSignal = {
  code: string;
  level: OperationSignalLevel;
  sourceKind: AdminOperationKind;
  sourceId: string;
  title: string;
  description: string;
  nextAction?: string;
};

export type LinkedFlowStatusIssue = {
  severity: "warning" | "review";
  code: "LINKED_DOC_MISSING" | "LINKED_DOC_REFERENCE_MISMATCH" | "LINKED_STATUS_MISMATCH";
  title: string;
  message: string;
  orderStatus: string;
  applicationStatus: string;
  actionHref: string;
  actionLabel: string;
};

export type AdminOperationItem = {
  portfolioDemoDataKind?: PortfolioDemoDataKind | null;
  id: string;
  kind: AdminOperationKind;
  createdAt: string | null;
  customer: { name: string; email: string };
  title: string;
  statusLabel: string;
  statusDisplayLabel?: string;
  paymentLabel?: string;
  paymentMethod?: string | null;
  paymentProvider?: string | null;
  paymentTid?: string | null;

  paymentDisplayLabel?: string;
  paymentStateKind?: AdminOrderPaymentStateKind;
  paymentNeedsCheck?: boolean;
  paymentActionLabel?: string | null;
  paymentInfo?: {
    method?: string | null;
    provider?: string | null;
    tid?: string | null;
    status?: string | null;
    niceSync?: { pgStatus?: string | null; lastSyncedAt?: string | null } | null;
  } | null;
  canSyncNicePayment?: boolean;
  amount: number;
  amountNote?: string;
  amountReference?: number;
  amountReferenceLabel?: string;
  flow: AdminOperationFlow;
  flowLabel: string;
  settlementAnchor: SettlementAnchor;
  settlementLabel: string;
  href: string;
  related?: { kind: AdminOperationKind; id: string; href: string } | null;
  isIntegrated: boolean;
  warnReasons?: string[];
  pendingReasons?: string[];
  warn?: boolean;
  needsReview?: boolean;
  reviewLevel?: AdminOperationReviewLevel;
  reviewTitle?: string;
  reviewReasons?: string[];
  signals?: OperationSignal[];
  primarySignal?: OperationSignal | null;
  stringingSummary?: {
    requested: boolean;
    name?: string;
    price?: number;
    mountingFee?: number;
    applicationStatus?: string;
  };

  expectsStringingApplication?: boolean;
  needsStringingApplication?: boolean;

  workStageFacts?: {
    paymentConfirmed?: boolean;
    stringingState?: "review" | "waiting" | "working" | "completed";
    inbound?: "provided" | "visit" | "selfShipTracked" | "unverified";
    dispatchPreparing?: boolean;
    rentalAwaitingHandoff?: boolean;
    rentalHandoffPending?: boolean;
    rentalReturnDue?: boolean;
    depositRefundPending?: boolean;
    depositRefundReview?: boolean;
    blocked?: boolean;
    cancelFollowup?: boolean;
  };
  stage?: string;
  nextAction?: string;
  shippingMethod?: string | null;
  hasShippingInfo?: boolean;
  hasOutboundTracking?: boolean;
  shippingFollowupRequired?: boolean;
  needsCancelFinalization?: boolean;
  rentalDueAt?: string | null;
  depositRefundedAt?: string | null;
  cancel?: {
    status: AdminOperationCancelStatus;
    requestedAt?: string | null;
    handledAt?: string | null;
    reason?: string;
    refundAccountReady?: boolean;
    refundBankLabel?: string | null;
  };
};

export type OperationPriority = "immediate" | "review" | "routine" | "monitoring" | "closed";

export type AdminOperationsGroup = {
  groupKey: string;
  anchorId: string;
  anchorKind: AdminOperationKind;
  createdAt: string | null;
  items: AdminOperationItem[];
  primarySignal: OperationSignal | null;
  signals: OperationSignal[];
  nextAction?: string | null;
  linkedFlowStatusIssue?: LinkedFlowStatusIssue | null;
  groupReviewLevel?: AdminOperationReviewLevel;
  groupNeedsReview?: boolean;
  operationPriority?: OperationPriority;
  groupQueueBucket?: "urgent" | "caution" | "pending" | "clean";
};

export type AdminOperationsSummary = {
  dataIssue: number;
  priorityReview: number;
  pending: number;
};

export type OperationGroupCounts = {
  /** 주문관리 기본 목록에서 주문 문서와 연결 신청서를 합친 대표 행 수 */
  orderManagementRepresentativeRows?: number;
  /** 운영업무 목록의 대여 대표 행 수 */
  rentalRepresentativeRows?: number;
  /** 주문·대여에 연결되지 않은 교체서비스 신청서 대표 행 수 */
  standaloneStringingRepresentativeRows?: number;
  /** 운영업무 목록의 패키지 처리 대상 대표 행 수 */
  packageRepresentativeRows?: number;
  /** 운영업무 목록에 노출되는 전체 대표 업무 수 */
  totalRepresentativeTasks: number;
  todayRepresentativeTasks?: number;
  actionableRepresentativeTasks?: number;
  monitoringRepresentativeTasks?: number;
  closedRepresentativeTasks?: number;
};

export type OperationSignalCounts = {
  cancelRequests: number;
  paymentCheck: number;
  packagePaymentCheck: number;
  shippingMissing: number;
  stringingWork: number;
  rentalDue: number;
  linkedReview: number;
  offline: number;
  academyApplications: number;
};

export type OperationTaskCounts = {
  cancelRequests: number;
  paymentCheck: number;
  packagePaymentCheck: number;
  shippingMissing: number;
  stringingWork: number;
  rentalDue: number;
  linkedReview: number;
  offline: number;
  academyApplications: number;
};

export type AdminDailyOperationsSummaryResponse = {
  date: string;
  completedToday: {
    orders: number;
    stringingApplications: number;
    rentals: number;
    offline: number;
    academyApplications: number;
    total: number;
  };
  remaining: OperationTaskCounts & { total: number };
  operationGroupCounts?: OperationGroupCounts;
  operationSignalCounts?: OperationSignalCounts;
  attention: {
    urgentRemaining: number;
    watchRemaining: number;
    message: string;
  };
};

export type AdminOperationsKindFilter = AdminOperationKind | "all";
export type AdminOperationsWarnFilter = "all" | "warn" | "caution" | "review" | "pending" | "clean";
export type AdminOperationsWarnSort = "default" | "warn_first" | "safe_first" | "priority_first";
export type OperationWorkStage =
  | "intakeReview"
  | "inboundCheck"
  | "stringingWaiting"
  | "stringingWorking"
  | "dispatchPreparing"
  | "rentalHandoff"
  | "rentalReturnDue"
  | "depositRefund"
  | "cancelFollowup"
  | "otherReview";

export type OperationWorkStageCounts = Record<OperationWorkStage, number>;

export type AdminOperationsQuickView =
  | OperationWorkStage
  | "all"
  | "actionable"
  | "monitoring"
  | "today"
  | "cancelRequests"
  | "paymentCheck"
  | "shippingMissing"
  | "rentalDue"
  | "linkedWork"
  | "linkedIssues";

export interface AdminOperationsListRequestDto {
  page: number;
  pageSize: number;
  kind: AdminOperationsKindFilter;
  q: string;
  warn: boolean;
  flow: AdminOperationFlow | null;
  integrated: boolean | null;
  warnFilter: AdminOperationsWarnFilter;
  warnSort: AdminOperationsWarnSort;
  view: AdminOperationsQuickView;
}

export interface AdminOperationsListResponseDto {
  summaryAll: AdminOperationsSummary;
  groups: AdminOperationsGroup[];
  operationGroupCounts?: OperationGroupCounts;
  operationSignalCounts?: OperationSignalCounts;
  operationWorkStageCounts?: OperationWorkStageCounts;
  pagination: {
    page: number;
    pageSize: number;
    totalGroupsAll: number;
    /** 상세 필터 적용 후, 빠른 보기 적용 전의 대표 업무 수 */
    quickViewCounts?: { all: number; actionable: number; monitoring: number; closed: number };
    filteredGroupsCount: number;
    totalGroups: number;
  };
  /** @deprecated transitional shape */
  items?: AdminOperationItem[];
  /** @deprecated transitional shape */
  total?: number;
}
