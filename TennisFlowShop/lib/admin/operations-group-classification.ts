import type {
  AdminOperationItem,
  AdminOperationsGroup,
  AdminOperationsQuickView,
  OperationSignalCounts,
  OperationWorkStage,
  OperationWorkStageCounts,
} from "@/types/admin/operations";

type OperationGroupLike = Pick<
  AdminOperationsGroup,
  "operationPriority" | "groupQueueBucket" | "items" | "linkedFlowStatusIssue"
>;

function normalizeText(value?: string | null) {
  return (value ?? "").toLowerCase().trim();
}

export function isTodayQueueGroup(group: OperationGroupLike) {
  return ["urgent", "caution", "pending"].includes(group.groupQueueBucket ?? "clean");
}

export function isCancelRequestedGroup(group: OperationGroupLike) {
  return group.items.some(
    (item) =>
      item.cancel?.status === "requested" || item.cancel?.status === "approved_pending_pg_cancel",
  );
}

function itemNeedsPaymentCheck(item: AdminOperationItem) {
  const excludeKeywords = ["결제완료", "환불완료", "취소완료"];
  const includeKeywords = [
    "결제대기",
    "입금대기",
    "미입금",
    "입금 확인",
    "결제 확인",
    "동기화 필요",
  ];

  if (typeof item.paymentNeedsCheck === "boolean") {
    return item.paymentNeedsCheck;
  }

  const statusText = `${item.statusDisplayLabel ?? ""} ${item.statusLabel ?? ""}`;
  if (excludeKeywords.some((word) => statusText.includes(word))) return false;

  const paymentStatus = normalizeText(item.stage);
  if (paymentStatus.includes("pending") || paymentStatus.includes("unpaid")) return true;

  const combined = `${item.paymentLabel ?? ""} ${statusText} ${item.nextAction ?? ""}`;
  return includeKeywords.some((word) => combined.includes(word));
}

export function hasPaymentCheckNeeded(
  group: OperationGroupLike,
  options: { includePackagePurchases?: boolean } = {},
) {
  const includePackagePurchases = options.includePackagePurchases ?? false;
  return group.items.some(
    (item) =>
      (includePackagePurchases || item.kind !== "package_purchase") && itemNeedsPaymentCheck(item),
  );
}

export function hasPackagePaymentCheckNeeded(group: OperationGroupLike) {
  return group.items.some(
    (item) => item.kind === "package_purchase" && itemNeedsPaymentCheck(item),
  );
}

export function hasShippingMissing(group: OperationGroupLike) {
  if (isCancelRequestedGroup(group) || group.linkedFlowStatusIssue?.severity === "warning" ||
    group.items.some((item) => item.paymentNeedsCheck || item.needsCancelFinalization || item.workStageFacts?.cancelFollowup)) return false;
  const excludeKeywords = ["배송완료", "수령완료", "방문 수령 완료", "반납완료"];
  const includeKeywords = [
    "운송장",
    "배송 등록",
    "운송장 등록",
    "배송 필요",
    "발송 필요",
    "출고 필요",
    "인도 필요",
    "인도 운송장",
    "인도 정보",
    "배송 누락",
  ];

  return group.items.some((item) => {
    if (item.kind === "order" && item.workStageFacts?.dispatchPreparing !== undefined) {
      return !item.workStageFacts.blocked && item.workStageFacts.dispatchPreparing;
    }
    if (item.shippingFollowupRequired === true) return true;

    const statusText = `${item.statusDisplayLabel ?? ""} ${item.statusLabel ?? ""}`;
    if (excludeKeywords.some((word) => statusText.includes(word))) return false;

    const warningText = (item.warnReasons ?? []).join(" ");
    const nextActionText = item.nextAction ?? "";
    const combined = `${statusText} ${warningText} ${nextActionText}`;
    const needsTracking = item.hasShippingInfo === false || item.hasOutboundTracking === false;
    if (needsTracking && includeKeywords.some((word) => combined.includes(word))) return true;
    return includeKeywords.some(
      (word) => warningText.includes(word) || nextActionText.includes(word),
    );
  });
}

export function hasRentalDue(group: OperationGroupLike) {
  const includeStageKeywords = ["overdue", "duesoon", "returndue", "active", "ongoing"];
  const includeStatusKeywords = ["대여중", "반납대기", "반납예정"];
  const includeActionKeywords = ["반납 확인", "반납확인", "반납 예정", "반납 필요"];
  const excludeKeywords = ["반납완료", "완료", "환불완료"];

  return group.items.some((item) => {
    if (item.kind !== "rental") return false;
    if (item.workStageFacts?.depositRefundPending) return true;

    const combined = `${item.statusDisplayLabel ?? ""} ${item.statusLabel ?? ""} ${item.nextAction ?? ""}`;
    const isReturned = combined.toLowerCase().includes("returned") || combined.includes("반납완료");
    const hasDepositRefundSignal =
      item.signals?.some((signal) => signal.code === "RENTAL_DEPOSIT_REFUND_REQUIRED") === true;
    const needsDepositRefund = item.workStageFacts?.depositRefundPending === undefined &&
      (hasDepositRefundSignal || (!item.depositRefundedAt && isReturned && combined.includes("보증금")));
    if (needsDepositRefund) return true;
    if (excludeKeywords.some((word) => combined.includes(word))) return false;

    const stage = normalizeText(item.stage);
    if (includeStageKeywords.some((word) => stage.includes(word))) return true;
    if (includeStatusKeywords.some((word) => combined.includes(word))) return true;
    return includeActionKeywords.some((word) => (item.nextAction ?? "").includes(word));
  });
}

export function hasStringingWork(group: OperationGroupLike) {
  const terminalStatuses = [
    "completed",
    "done",
    "work_done",
    "교체완료",
    "canceled",
    "cancelled",
    "취소",
  ];

  return group.items.some((item) => {
    if (item.kind !== "stringing_application" || item.paymentNeedsCheck) return false;
    const status = normalizeText(item.statusLabel).replace(/\s+/g, "");
    return !terminalStatuses.some((value) => status === value.replace(/\s+/g, ""));
  });
}

export function isLinkedWorkGroup(group: OperationGroupLike) {
  return group.items.some((item) => Boolean(item.related)) || group.items.length > 1;
}

export function hasLinkedReviewIssue(group: OperationGroupLike) {
  return Boolean(group.linkedFlowStatusIssue);
}

export const OPERATION_WORK_STAGE_LABELS = {
  intakeReview: "주문·교체 신청 접수 확인",
  inboundCheck: "발송 라켓 입고 확인",
  stringingWaiting: "교체 작업 대기",
  stringingWorking: "교체 작업 진행 중",
  dispatchPreparing: "배송·반송 준비",
  rentalHandoff: "대여 인도 준비",
  rentalReturnDue: "대여 반납 임박·연체",
  depositRefund: "보증금 환불 확인",
  cancelFollowup: "결제 취소 후처리 확인",
  otherReview: "기타 확인 필요",
} satisfies Record<OperationWorkStage, string>;

export function isOperationWorkStage(value: string | null): value is OperationWorkStage {
  return value !== null && Object.prototype.hasOwnProperty.call(OPERATION_WORK_STAGE_LABELS, value);
}

function classifyOperationWorkStages(group: OperationGroupLike): Set<OperationWorkStage> {
  const stages = new Set<OperationWorkStage>();
  const { items } = group;
  if (items.some((item) => item.workStageFacts?.cancelFollowup)) stages.add("cancelFollowup");
  if (items.some((item) => item.workStageFacts?.depositRefundPending)) stages.add("depositRefund");

  const hasBlockingIssue =
    isCancelRequestedGroup(group) ||
    stages.has("cancelFollowup") ||
    group.linkedFlowStatusIssue?.severity === "warning";
  if (!hasBlockingIssue) {
    for (const item of items) {
      const facts = item.workStageFacts;
      if (!facts || facts.blocked) continue;

      if (facts.rentalReturnDue) stages.add("rentalReturnDue");
      if (facts.rentalHandoffPending) stages.add("rentalHandoff");
      if (facts.dispatchPreparing) stages.add("dispatchPreparing");

      if (item.kind === "order" && facts.paymentConfirmed && item.needsStringingApplication) {
        stages.add("intakeReview");
      }
      if (item.kind !== "stringing_application") continue;

      const anchor = item.related
        ? items.find(({ id, kind }) => id === item.related?.id && kind === item.related?.kind)
        : undefined;
      const paymentConfirmed = item.related
        ? anchor?.workStageFacts?.paymentConfirmed && !anchor.workStageFacts.blocked
        : !item.isIntegrated && facts.paymentConfirmed;
      if (!paymentConfirmed || item.paymentNeedsCheck) continue;

      if (facts.stringingState === "working") {
        stages.add("stringingWorking");
      } else if (facts.stringingState === "review" || facts.stringingState === "waiting") {
        if (facts.inbound === "selfShipTracked") stages.add("inboundCheck");
        if (facts.stringingState === "review") stages.add("intakeReview");
        if (facts.stringingState === "waiting" && facts.inbound === "provided") {
          stages.add("stringingWaiting");
        }
      } else if (facts.stringingState === "completed" && item.shippingFollowupRequired) {
        stages.add("dispatchPreparing");
      }
    }
  }

  if (
    stages.size === 0 &&
    !isCancelRequestedGroup(group) &&
    !hasPaymentCheckNeeded(group) &&
    !hasShippingMissing(group) &&
    !hasRentalDue(group) &&
    !hasLinkedReviewIssue(group) &&
    !items.some((item) => item.kind === "package_purchase")
  ) {
    stages.add("otherReview");
  }

  return stages;
}

export function countOperationWorkStages(groups: OperationGroupLike[]): OperationWorkStageCounts {
  const counts: OperationWorkStageCounts = {
    intakeReview: 0,
    inboundCheck: 0,
    stringingWaiting: 0,
    stringingWorking: 0,
    dispatchPreparing: 0,
    rentalHandoff: 0,
    rentalReturnDue: 0,
    depositRefund: 0,
    cancelFollowup: 0,
    otherReview: 0,
  };
  for (const group of groups) {
    for (const stage of classifyOperationWorkStages(group)) counts[stage] += 1;
  }
  return counts;
}

function priorityScope(group: OperationGroupLike) {
  const priority = group.operationPriority ?? "routine";
  return priority === "closed" || priority === "monitoring" ? priority : "actionable";
}

export function countOperationPriorityGroups(groups: OperationGroupLike[]) {
  const counts = { all: groups.length, actionable: 0, monitoring: 0, closed: 0 };
  for (const group of groups) counts[priorityScope(group)] += 1;
  return counts;
}

export function matchesOperationsQuickView(
  group: OperationGroupLike,
  view: AdminOperationsQuickView,
) {
  if (group.operationPriority === "closed") return view === "all";
  if (isOperationWorkStage(view)) return classifyOperationWorkStages(group).has(view);

  switch (view) {
    case "actionable":
    case "monitoring":
      return priorityScope(group) === view;
    case "today":
      return isTodayQueueGroup(group);
    case "cancelRequests":
      return isCancelRequestedGroup(group);
    case "paymentCheck":
      return hasPaymentCheckNeeded(group);
    case "shippingMissing":
      return hasShippingMissing(group);
    case "rentalDue":
      return hasRentalDue(group);
    case "linkedWork":
      return isLinkedWorkGroup(group);
    case "linkedIssues":
      return hasLinkedReviewIssue(group);
    default:
      return true;
  }
}

export function countOperationSignalGroups(groups: OperationGroupLike[]): OperationSignalCounts {
  return {
    cancelRequests: groups.filter(isCancelRequestedGroup).length,
    paymentCheck: groups.filter((group) => hasPaymentCheckNeeded(group)).length,
    packagePaymentCheck: groups.filter(hasPackagePaymentCheckNeeded).length,
    shippingMissing: groups.filter(hasShippingMissing).length,
    stringingWork: groups.filter(hasStringingWork).length,
    rentalDue: groups.filter(hasRentalDue).length,
    linkedReview: groups.filter(hasLinkedReviewIssue).length,
    offline: 0,
    academyApplications: 0,
  };
}
