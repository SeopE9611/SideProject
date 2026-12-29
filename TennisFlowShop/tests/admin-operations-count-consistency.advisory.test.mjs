import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { ObjectId } from "mongodb";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

async function importOperationsClassification() {
  const source = read("lib/admin/operations-group-classification.ts");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

test("Dashboard 문서 신호 합계는 대표 업무 수와 구분한다", () => {
  const dashboard = read("app/admin/dashboard/_components/AdminDashboardClient_view.tsx");

  assert.match(dashboard, /count: groups\?\.actionableRepresentativeTasks, href: quickViewHref\("actionable"\)/);
  assert.match(dashboard, /quickViewHref\("monitoring"\)[\s\S]*groups\?\.monitoringRepresentativeTasks/);
  assert.match(dashboard, /priorityGroups \? "처리할 업무가 없습니다\." : "업무 미조회"/);
  assert.match(dashboard, /한 업무가 여러 항목에 표시될 수 있습니다/);
  assert.match(dashboard, /operations\.data\?\.operationWorkStageCounts/);
  assert.doesNotMatch(dashboard, /data\.kpi\.queue\.cancelRequests\s*\+/);
});

test("Operations 데이터 오류는 warn signal을 가진 대표 그룹으로 집계한다", () => {
  const handler = read("app/api/admin/operations/lib/operationsGetHandler.ts");
  const client = read("app/admin/operations/_components/OperationsClient.tsx");

  assert.match(handler, /group\.signals\.some\(\(signal\) => signal\.level === "warn"\)/);
  assert.match(handler, /if \(isGroupWarn\(group\)\) acc\.dataIssue \+= 1/);
  assert.match(client, /warn: "데이터 오류"/);
  assert.doesNotMatch(client, /dailyTodoLabels:\s*\{[\s\S]*?urgent: "긴급"/);
});

test("Operations 빠른 보기와 신호 집계는 같은 대표 그룹 판정을 사용한다", async () => {
  const { countOperationSignalGroups, matchesOperationsQuickView } =
    await importOperationsClassification();
  const item = (overrides = {}) => ({
    id: overrides.id ?? crypto.randomUUID(),
    kind: "order",
    statusLabel: "대기중",
    items: [],
    ...overrides,
  });
  const group = (items, overrides = {}) => ({
    items,
    groupQueueBucket: "pending",
    linkedFlowStatusIssue: null,
    ...overrides,
  });

  const payment = group([item({ paymentNeedsCheck: true })]);
  const packagePayment = group([
    item({
      kind: "package_purchase",
      paymentLabel: "결제대기",
      statusLabel: "활성화대기",
    }),
  ]);
  const shipping = group([
    item({ hasOutboundTracking: false, nextAction: "인도 운송장 등록 필요" }),
  ]);
  const rental = group([
    item({ kind: "rental", statusLabel: "대여중", nextAction: "반납 확인 필요" }),
  ]);
  const cancel = group([item({ cancel: { status: "requested" } })]);
  const linkedIssue = group([item()], {
    linkedFlowStatusIssue: { code: "LINKED_STATUS_MISMATCH" },
  });
  const stringing = group([item({ kind: "stringing_application", statusLabel: "작업 중" })]);
  const blockedStringing = group([item({
    kind: "stringing_application", statusLabel: "작업 중", paymentLabel: "결제완료",
    paymentNeedsCheck: true, nextAction: "운송장 확인",
  })]);
  const groups = [payment, packagePayment, shipping, rental, cancel, linkedIssue, stringing, blockedStringing];

  assert.deepEqual(countOperationSignalGroups(groups), {
    cancelRequests: 1,
    paymentCheck: 2,
    packagePaymentCheck: 1,
    shippingMissing: 1,
    stringingWork: 1,
    rentalDue: 1,
    linkedReview: 1,
    offline: 0,
    academyApplications: 0,
  });
  assert.equal(matchesOperationsQuickView(payment, "paymentCheck"), true);
  assert.equal(matchesOperationsQuickView(blockedStringing, "paymentCheck"), true);
  assert.equal(matchesOperationsQuickView(blockedStringing, "shippingMissing"), false);
  assert.equal(matchesOperationsQuickView(packagePayment, "paymentCheck"), false);
  assert.equal(matchesOperationsQuickView(shipping, "shippingMissing"), true);
  assert.equal(matchesOperationsQuickView(rental, "rentalDue"), true);
  assert.equal(matchesOperationsQuickView(linkedIssue, "linkedIssues"), true);
});

test("Operations 빠른 보기는 서버 페이지네이션 전에 적용한다", () => {
  const handler = read("app/api/admin/operations/lib/operationsGetHandler.ts");
  const client = read("app/admin/operations/_components/OperationsClient.tsx");

  assert.match(handler, /const view = parseQuickView\(url\.searchParams\.get\("view"\)\)/);
  assert.match(
    handler,
    /groups = groups\.filter\(\(group\) => matchesOperationsQuickView\(group, view\)\)/,
  );
  assert.match(client, /view: activeQuickView === "all" \? undefined : activeQuickView/);
  assert.match(client, /resultLabel=[\s\S]*?totalGroups\.toLocaleString/);
});

test("Operations 문제 유형 문구는 서로 다른 집계 축을 구분한다", () => {
  const client = read("app/admin/operations/_components/OperationsClient.tsx");

  assert.match(client, /<SelectItem value="warn">데이터 오류만<\/SelectItem>/);
  assert.match(client, /<SelectItem value="caution" disabled=\{onlyWarn\}>\s*우선 확인만/);
  assert.match(client, /<SelectItem value="review" disabled=\{onlyWarn\}>\s*검수 신호만/);
  assert.match(client, /OPERATION_PRIORITY_META\[g\.operationPriority/);
  assert.doesNotMatch(client, /resolveOperationsSlaLevel\(/);
});

test("대표 업무 경량 집계는 비종결 상태와 완료 후 배송 후속조치를 포함한다", () => {
  const counts = read("app/api/admin/_lib/adminOperationCounts.ts");

  assert.match(counts, /const orderRepresentativeGroupFilter/);
  assert.match(counts, /const rentalRepresentativeGroupFilter/);
  assert.match(counts, /const standaloneStringingRepresentativeGroupFilter/);
  assert.match(counts, /"shippingInfo\.returnTrackingNo"/);
  assert.match(counts, /packageRepresentativeRows/);
  assert.match(counts, /operations: operationGroupCounts\.totalRepresentativeTasks/);
});

test("구매확정 주문도 외부 결제취소 finalization이 남으면 대표 업무에 포함한다", () => {
  const counts = read("app/api/admin/_lib/adminOperationCounts.ts");
  const finalization = read("lib/orders/cancel-finalization.ts");
  const handler = read("app/api/admin/operations/lib/operationsGetHandler.ts");

  assert.match(counts, /const orderCancelFinalizationRequiredFilter/);
  assert.match(
    counts,
    /orderCancelFinalizationRequiredFilter,[\s\S]*ORDER_CONFIRMED_TERMINAL_VALUES/,
  );
  assert.match(counts, /EXTERNALLY_CANCELED_PAYMENT_STATUS/);
  assert.match(counts, /EXTERNALLY_CANCELED_PAYMENT_INFO_STATUSES/);
  assert.match(counts, /CANCEL_FINALIZED_ORDER_STATUS_VALUES/);
  assert.match(finalization, /export const EXTERNALLY_CANCELED_PAYMENT_STATUS/);
  assert.match(finalization, /export const CANCEL_FINALIZED_ORDER_STATUS_VALUES/);
  assert.match(handler, /if \(item\.needsCancelFinalization\) return false/);
});

test("완료 교체서비스의 모든 방문수령 필드는 배송 후속 대표 업무에서 제외한다", () => {
  const counts = read("app/api/admin/_lib/adminOperationCounts.ts");
  const handler = read("app/api/admin/operations/lib/operationsGetHandler.ts");

  for (const field of [
    "collectionMethod",
    "shippingInfo.collectionMethod",
    "shippingInfo.shippingMethod",
    "shippingInfo.deliveryMethod",
    "shippingInfo.pickupMethod",
    "shippingInfo.servicePickupMethod",
  ]) {
    assert.ok(counts.includes(field), `${field} 경량 필터가 필요합니다.`);
  }

  assert.match(handler, /shippingInfo\?\.deliveryMethod/);
  assert.match(handler, /shippingInfo\?\.pickupMethod/);
  assert.match(handler, /shippingInfo\?\.servicePickupMethod/);
  assert.match(handler, /item\.paymentNeedsCheck \|\| item\.workStageFacts\?\.cancelFollowup\) return false/);
  assert.match(handler, /if \(item\.shippingFollowupRequired\) return false/);
});

test("반납완료 대여는 보증금 환불 완료 여부에 따라 대표 업무를 분류한다", () => {
  const counts = read("app/api/admin/_lib/adminOperationCounts.ts");
  const handler = read("app/api/admin/operations/lib/operationsGetHandler.ts");

  assert.match(counts, /const rentalDepositRefundRequiredFilter/);
  assert.match(counts, /depositRefundedAt: \{ \$exists: false \}/);
  assert.match(handler, /if \(item.kind === "rental"\) return isRentalWorkTerminal\(item\)/);
  assert.match(handler, /if \(item.kind === "rental" && item.workStageFacts\?\.depositRefundPending\) return false/);
  assert.match(handler, /group.items.every\(isTerminalOperationItem\)/);
});

test("업무 단계 필터는 대표 그룹을 중복 합산하지 않고 미분류 집합을 조회한다", async () => {
  const { countOperationWorkStages, matchesOperationsQuickView, OPERATION_WORK_STAGE_LABELS } =
    await importOperationsClassification();
  const order = {
    id: "order",
    kind: "order",
    statusLabel: "결제완료",
    workStageFacts: { paymentConfirmed: true },
  };
  const application = (facts, overrides = {}) => ({
    id: "app",
    kind: "stringing_application",
    statusLabel: "접수완료",
    workStageFacts: facts,
    ...overrides,
  });
  const linked = (facts) => application(facts, {
    related: { kind: "order", id: order.id },
    isIntegrated: true,
  });
  const group = (...items) => ({ items });
  const cases = [
    [group(order, linked({ stringingState: "review", inbound: "visit" })), ["intakeReview"]],
    [group(order, linked({ stringingState: "waiting", inbound: "selfShipTracked" })), ["inboundCheck"]],
    [group(order, linked({ stringingState: "waiting", inbound: "provided" })), ["stringingWaiting"]],
    [group(order, linked({ stringingState: "waiting", inbound: "visit" })), ["otherReview"]],
    [group(application({ stringingState: "review", paymentConfirmed: true, inbound: "visit" })), ["intakeReview"]],
    [group(application({ stringingState: "completed", paymentConfirmed: true, inbound: "visit" })), ["otherReview"]],
    [group({ ...order, needsStringingApplication: true }), ["intakeReview"]],
    [group(application({ stringingState: "working", paymentConfirmed: true })), ["stringingWorking"]],
    [group(
      order,
      linked({ stringingState: "working" }),
      { ...linked({ stringingState: "working" }), id: "app-2" },
    ), ["stringingWorking"]],
    [group(application({ stringingState: "completed", paymentConfirmed: true }, {
      shippingFollowupRequired: true,
    })), ["dispatchPreparing"]],
    [group({ ...order, workStageFacts: { paymentConfirmed: true, dispatchPreparing: true } }), ["dispatchPreparing"]],
    [group(application({ stringingState: "working", paymentConfirmed: true }, {
      paymentNeedsCheck: true,
    })), []],
    [group({ ...order, paymentNeedsCheck: true, workStageFacts: { paymentConfirmed: false } },
      linked({ stringingState: "review", inbound: "visit" })), []],
    [group(application({ stringingState: "waiting", paymentConfirmed: true, inbound: "unverified" }, {
      isIntegrated: true,
    })), ["otherReview"]],
    [group({ kind: "rental", statusLabel: "인도 대기", workStageFacts: { rentalHandoffPending: true } }), ["rentalHandoff"]],
    [group(
      { id: "rental", kind: "rental", statusLabel: "인도 대기", workStageFacts: { paymentConfirmed: true } },
      application({ stringingState: "waiting", inbound: "provided" }, {
        related: { kind: "rental", id: "rental" },
        isIntegrated: true,
      }),
    ), ["stringingWaiting"]],
    [group({ kind: "rental", statusLabel: "대여중", workStageFacts: { rentalReturnDue: true } }), ["rentalReturnDue"]],
    [group({ kind: "rental", statusLabel: "반납완료", workStageFacts: { depositRefundPending: true } }), ["depositRefund"]],
    [group({ ...order, cancel: { status: "requested" } }, linked({ stringingState: "working" })), []],
    [group({ ...order, workStageFacts: { cancelFollowup: true, dispatchPreparing: true } }), ["cancelFollowup"]],
    [group({ ...order, statusLabel: "환불완료", workStageFacts: { blocked: true, dispatchPreparing: true } }), ["otherReview"]],
    [group({ kind: "package_purchase", statusLabel: "주문접수" }), []],
    [group(order, linked({ stringingState: "review", inbound: "selfShipTracked" })), ["inboundCheck", "intakeReview"]],
  ];
  const counts = countOperationWorkStages(cases.map(([representative]) => representative));
  for (const stage of Object.keys(OPERATION_WORK_STAGE_LABELS)) {
    for (const [representative, expected] of cases) {
      assert.equal(matchesOperationsQuickView(representative, stage), expected.includes(stage), stage);
    }
    assert.equal(counts[stage], cases.filter(([, expected]) => expected.includes(stage)).length, stage);
  }
});

test("신규 업무 단계는 저장 근거를 사용하고 같은 집합에서 집계와 목록을 만든다", () => {
  const handler = read("app/api/admin/operations/lib/operationsGetHandler.ts");
  assert.match(handler, /isOperationWorkStage\(v\)\) return v/);
  assert.match(handler, /selfShip\)\?\.trackingNo/);
  assert.match(handler, /!workPaymentCheckRequired\s*&&/);
  assert.match(handler, /a\.packageApplied === true \|\| paymentDerived\.paymentLabel === "결제완료"/);
  assert.match(handler, /rentalHandoffPending: rentalWork.handover/);
  assert.match(handler, /isRentalDueSoon\(rentalDueAt\) === true/);
  assert.match(handler, /countOperationWorkStages\(activeGroups\)[\s\S]*groups\.filter\(\(group\) => matchesOperationsQuickView\(group, view\)\)[\s\S]*groups\.slice\(start, start \+ pageSize\)/);
});


// 실제 순수 판정 모듈을 프로젝트 별칭으로 연결한다. API와 DB는 호출하지 않는다.
function loadOperationModule(file) {
  const compiled = ts.transpileModule(read(`${file}.ts`), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  Function("exports", "require", compiled)(exports, (specifier) => {
    assert.match(specifier, /^@\/lib\//);
    return loadOperationModule(specifier.slice(2));
  });
  return exports;
}

test("대여 결제 근거는 인도 대기, 업무 예외, 반납·보증금과 독립적으로 안내한다", () => {
  const { inferNextActionForOperationItem: itemGuide, inferNextActionForOperationGroup: groupGuide } =
    loadOperationModule("lib/admin/next-action-guidance");
  const rental = { kind: "rental", statusLabel: "인도 대기", paymentLabel: "결제완료" };
  assert.match(itemGuide(rental).nextAction, /인도 운송장 등록/);
  assert.match(itemGuide({ ...rental, hasOutboundTracking: true }).nextAction, /대여 시작/);
  assert.match(itemGuide({ ...rental, shippingMethod: "visit" }).nextAction, /방문 수령/);
  assert.match(itemGuide({ ...rental, paymentLabel: "결제대기" }).nextAction, /대여 결제 확인/);
  assert.match(itemGuide({ ...rental, paymentNeedsCheck: true }).nextAction, /승인·반영 상태/);
  assert.match(groupGuide([rental, { kind: "stringing_application", statusLabel: "작업 중" }]).nextAction, /교체 작업 단계/);
  assert.match(groupGuide([{ ...rental, shippingMethod: "visit" }, { kind: "stringing_application", statusLabel: "completed" }]).nextAction, /방문 수령/);
  assert.match(itemGuide({ ...rental, statusLabel: "대여중", rentalDueAt: "2020-01-01" }).nextAction, /반납 확인/);
  assert.match(itemGuide({ ...rental, statusLabel: "반납완료" }).nextAction, /보증금 환불 확인/);
  assert.match(itemGuide({ ...rental, cancelStatus: "approved_pending_pg_cancel" }).nextAction, /취소 완료 여부/);
});

test("배송·교체 완료의 경과 시간은 모니터링을 긴급으로 바꾸지 않고 예외는 우선한다", () => {
  const { resolveOperationPriority, compareOperationPriority } = loadOperationModule("lib/admin/operations-sla");
  const now = Date.parse("2026-01-10T12:00:00Z");
  const order = { id: "order", kind: "order", statusLabel: "배송완료", workStageFacts: { paymentConfirmed: true } };
  const child = { id: "app", kind: "stringing_application", statusLabel: "교체완료" };
  const base = { anchorId: order.id, anchorKind: order.kind, createdAt: "2026-01-01T00:00:00Z", signals: [], items: [order, child] };
  const cases = [
    ["monitoring", base],
    ["immediate", { ...base, items: [{ ...order, cancel: { status: "requested" } }, child] }],
    ["immediate", { ...base, items: [{ ...order, needsCancelFinalization: true }, child] }],
    ["immediate", { ...base, items: [{ ...order, paymentNeedsCheck: true }, child] }],
    ["review", { ...base, linkedFlowStatusIssue: { severity: "warning" } }],
    ["routine", { ...base, items: [order, { ...child, statusLabel: "작업 중" }] }],
    ["immediate", { ...base, items: [{ kind: "rental", rentalDueAt: "2026-01-09", workStageFacts: { rentalReturnDue: true } }] }],
    ["routine", { ...base, items: [{ kind: "rental", statusLabel: "반납완료", workStageFacts: { depositRefundPending: true } }] }],
  ];
  const classified = cases.map(([expected, group], index) => {
    const priority = resolveOperationPriority(group, now);
    assert.equal(priority, expected);
    return { ...group, groupKey: String(index), operationPriority: priority };
  });
  assert.deepEqual([...classified].sort(compareOperationPriority).slice(0, 5).map(({ groupKey }) => groupKey), ["1", "2", "3", "6", "4"]);
  const { countOperationPriorityGroups, matchesOperationsQuickView } = loadOperationModule("lib/admin/operations-group-classification");
  const [completed, cancel, , , linked, working] = classified;
  assert.deepEqual(countOperationPriorityGroups([]), { all: 0, actionable: 0, monitoring: 0, closed: 0 });
  assert.deepEqual(countOperationPriorityGroups([completed]), { all: 1, actionable: 0, monitoring: 1, closed: 0 });
  const mixed = [completed, cancel, linked, working, { ...completed, groupKey: "second" }];
  assert.deepEqual(countOperationPriorityGroups(mixed), { all: 5, actionable: 3, monitoring: 2, closed: 0 });
  for (const group of classified) {
    assert.equal(matchesOperationsQuickView(group, "actionable"), group !== completed);
    assert.equal(matchesOperationsQuickView(group, "monitoring"), group === completed);
  }
  const actions = classified.filter((group) => matchesOperationsQuickView(group, "actionable"));
  assert.deepEqual(actions.sort(compareOperationPriority).slice(0, 5).map(({ groupKey }) => groupKey), ["1", "2", "3", "6", "4"]);
  assert.ok(compareOperationPriority({ ...base, createdAt: "2026-01-09" }, base) < 0);
});

test("종결 이력은 전체 검색에만 남기고 결제·취소·연결·환불 예외는 처리 대상으로 유지한다", () => {
  const handler = read("app/api/admin/operations/lib/operationsGetHandler.ts");
  const status = loadOperationModule("lib/status/flow-status");
  const { isRentalWorkTerminal } = loadOperationModule("lib/admin/next-action-guidance");
  const { resolveOrderPaymentLifecycle } = loadOperationModule("lib/payments/payment-lifecycle-view");
  const { countOperationPriorityGroups, matchesOperationsQuickView } = loadOperationModule("lib/admin/operations-group-classification");
  const { compareOperationPriority, resolveOperationPriority } = loadOperationModule("lib/admin/operations-sla");
  // DB 접근 없이 서버에서 사용하는 종결 판정 함수만 실행한다.
  const source = handler.slice(handler.indexOf("function isCancelApproved("), handler.indexOf("function isClosedForNicePaymentSync(")) +
    handler.slice(handler.indexOf("function isApplicationTerminalStatus("), handler.indexOf("function buildItemSignals("));
  const dependencies = { ...status, isSharedOrderTerminalStatus: status.isOrderTerminalStatus, isRentalWorkTerminal };
  const terminal = Function(...Object.keys(dependencies),
    ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText +
    "\nreturn isOperationallyTerminalGroup;")(...Object.values(dependencies));
  const order = { id: "o", kind: "order", statusLabel: "구매확정", workStageFacts: { paymentConfirmed: true } };
  const app = { id: "a", kind: "stringing_application", statusLabel: "교체완료" };
  const group = (...items) => ({ anchorId: items[0].id, anchorKind: items[0].kind, items, signals: [] });
  const history = group(order, app);
  assert.ok(terminal(history));
  for (const statusLabel of ["취소", "환불완료"]) assert.ok(terminal(group({ ...order, statusLabel })));
  const now = new Date("2026-01-01");
  for (const paymentInfo of [{ provider: "nicepay" }, { method: "bank_transfer", total: 999 }, { status: "부분취소" }]) {
    const view = resolveOrderPaymentLifecycle({ status: "구매확정", paymentStatus: "paid", totalPrice: 1000, paymentInfo }, now);
    assert.ok(view.needsPaymentCheck || view.paymentState === "partial_cancel");
    assert.equal(terminal(group({ ...order, paymentNeedsCheck: true })), false);
  }
  for (const exception of [{ cancel: { status: "requested" } }, { needsCancelFinalization: true },
    { workStageFacts: { cancelFollowup: true } }, { paymentNeedsCheck: true }, { shippingFollowupRequired: true }]) {
    assert.equal(terminal(group(order, { ...app, ...exception })), false);
  }
  assert.equal(terminal({ ...history, linkedFlowStatusIssue: { severity: "warning" } }), false);
  const rental = { id: "r", kind: "rental", statusLabel: "반납완료" };
  assert.equal(terminal(group({ ...rental, workStageFacts: { depositRefundPending: true } }, app)), false);
  assert.ok(terminal(group({ ...rental, depositRefundedAt: now.toISOString() }, app)));
  const groups = [history, group({ ...order, statusLabel: "배송완료" }, app),
    group({ ...order, cancel: { status: "requested" } }, app)].map((g) => ({
      ...g, operationPriority: terminal(g) ? "closed" : resolveOperationPriority(g, now.getTime()),
    }));
  assert.deepEqual(countOperationPriorityGroups(groups), { all: 3, actionable: 1, monitoring: 1, closed: 1 });
  assert.deepEqual(groups.sort(compareOperationPriority).map(g => g.operationPriority), ["immediate", "monitoring", "closed"]);
  assert.deepEqual(["all", "actionable", "monitoring", "otherReview"].map(view =>
    matchesOperationsQuickView(groups[2], view)), [true, false, false, false]);
  assert.match(handler, /isTerminalGroup \? "closed" : resolveOperationPriority/);
  assert.match(handler, /const allGroups = q\s*\? groupsWithQueue\s*: groupsWithQueue.filter\(\(group\) => group.operationPriority !== "closed"\)/);
});

test("우선순위 정렬을 서버 페이지 경계 전에 적용하고 기존 보기 및 정렬은 유지한다", () => {
  const handler = read("app/api/admin/operations/lib/operationsGetHandler.ts");
  const dashboard = read("app/admin/dashboard/_components/AdminDashboardClient_view.tsx");
  const filters = read("app/admin/operations/_components/hooks/useOperationsQueryState.ts");
  assert.match(handler, /v === "actionable"[\s\S]*v === "monitoring"[\s\S]*v === "today"/);
  assert.match(handler, /countOperationPriorityGroups\(allGroups\)[\s\S]*const quickViewCounts[\s\S]*matchesOperationsQuickView\(group, view\)[\s\S]*sort\(compareOperationPriority\)[\s\S]*const filteredGroupsCount = groups.length/);
  assert.match(handler, /warnSort === "priority_first"[\s\S]*sort\(compareOperationPriority\)[\s\S]*warnSort === "warn_first"[\s\S]*groups\.slice\(start, start \+ pageSize\)/);
  assert.match(handler, /countOperationSignalGroups\(activeGroups\)/);
  assert.match(dashboard, /pageSize=5&view=actionable&warnSort=priority_first/);
  assert.match(dashboard, /OPERATION_PRIORITY_META\[priority\]/);
  assert.match(filters, /"default", "warn_first", "safe_first", "priority_first"/);
});


test("대여 조회는 검증된 결제와 교체 완료 근거로 인도를 판정한다", () => {
  const { resolveAdminRentalWork } = loadOperationModule("lib/admin/rental-work");
  const { inferNextActionForOperationItem } = loadOperationModule("lib/admin/next-action-guidance");
  const now = new Date("2026-12-13T03:00:00Z");
  const bank = { status: "paid", paymentStatus: "paid", paymentMethod: "bank_transfer", amount: { total: 15000, deposit: 5000 } };

  for (const visit of [false, true]) {
    const work = resolveAdminRentalWork({ ...bank, servicePickupMethod: visit ? "SHOP_VISIT" : "DELIVERY" }, now, null);
    assert.deepEqual([work.paid, work.payment, work.handover], [true, false, true]);
    const guide = inferNextActionForOperationItem({ kind: "rental", statusLabel: "인도 대기",
      shippingMethod: visit ? "visit" : null, workStageFacts: { paymentConfirmed: work.paid, rentalAwaitingHandoff: work.awaitingHandover } });
    assert.match(guide.nextAction, visit ? /방문 수령/ : /인도 운송장/);
  }

  const missing = resolveAdminRentalWork({ status: "paid", paidAt: now }, now, null);
  assert.equal(missing.lifecycle.reason, "insufficient_evidence");
  assert.deepEqual([missing.payment, missing.paid, missing.handover], [true, false, false]);

  const card = { ...bank, paymentMethod: "card", paymentInfo: {
    provider: "nicepay", tid: "fixture-tid", approvedAt: now,
    rawSummary: { orderId: "fixture-order", totalAmount: 15000, resultCode: "0000" },
  } };
  assert.equal(resolveAdminRentalWork(card, now, null).handover, true);
  for (const rawPatch of [{ totalAmount: 14000 }, { resultCode: "9999" }]) {
    const work = resolveAdminRentalWork({ ...card, paymentInfo: { ...card.paymentInfo,
      rawSummary: { ...card.paymentInfo.rawSummary, ...rawPatch } } }, now, null);
    assert.deepEqual([work.paymentReview, work.paid, work.handover], [true, false, false]);
  }
  const partial = resolveAdminRentalWork({ ...card, paymentStatus: "부분취소" }, now, null);
  assert.deepEqual([partial.lifecycle.paymentState, partial.paymentReview, partial.handover], ["partial_cancel", true, false]);
  const linked = resolveAdminRentalWork(bank, now, "작업 중", { linkedApplication: true });
  assert.deepEqual([linked.paid, linked.stringingBlocked, linked.handover], [true, true, false]);
  assert.equal(resolveAdminRentalWork({ ...bank, outAt: now }, now, null).handover, false);
  assert.equal(resolveAdminRentalWork(bank, now, "completed", { linkedApplication: true }).handover, true);
});

test("보증금 환불 판정을 종료·집계·안내·우선순위에 반영한다", () => {
  const { resolveAdminRentalWork } = loadOperationModule("lib/admin/rental-work");
  const { inferNextActionForOperationItem, isRentalWorkTerminal } = loadOperationModule("lib/admin/next-action-guidance");
  const { countOperationSignalGroups, countOperationWorkStages, matchesOperationsQuickView } =
    loadOperationModule("lib/admin/operations-group-classification");
  const { resolveOperationPriority } = loadOperationModule("lib/admin/operations-sla");
  const now = new Date("2026-12-13T03:00:00Z");
  const date = "2026-12-13T02:30:00Z";
  const bank = { status: "returned", paymentStatus: "paid", paymentMethod: "bank_transfer", amount: { total: 15000, deposit: 5000 } };
  const refund = { provider: "nicepay", status: "completed", amount: 5000, tid: "fixture-tid", pgStatus: "partialcanceled" };
  const card = { ...bank, paymentMethod: "card", depositRefundedAt: date, paymentInfo: {
    provider: "nicepay", tid: refund.tid, approvedAt: now,
    rawSummary: { orderId: "fixture-order", totalAmount: 15000, resultCode: "0000" },
  } };

  function outcomes(doc, cancel) {
    const work = resolveAdminRentalWork(doc, now, null);
    const item = { id: "rental", kind: "rental", statusLabel: "반납완료", depositRefundedAt: doc.depositRefundedAt,
      paymentNeedsCheck: work.payment, cancel,
      workStageFacts: { paymentConfirmed: work.paid, depositRefundPending: work.deposit, depositRefundReview: work.depositReview } };
    const group = { anchorId: item.id, anchorKind: item.kind, signals: [], items: [item] };
    assert.equal(countOperationSignalGroups([group]).rentalDue, Number(work.deposit));
    assert.equal(countOperationWorkStages([group]).depositRefund, Number(work.deposit));
    assert.equal(matchesOperationsQuickView(group, "depositRefund"), work.deposit);
    assert.equal(matchesOperationsQuickView(group, "rentalDue"), work.deposit);
    return { work, terminal: isRentalWorkTerminal(item),
      next: inferNextActionForOperationItem(item).nextAction, priority: resolveOperationPriority(group, now.getTime()) };
  }

  const pending = outcomes(bank);
  assert.equal(pending.terminal, false);
  assert.match(pending.next, /보증금 환불 확인/);
  for (const status of ["processing", "failed", "needs_reconciliation"]) {
    const doc = { ...card, paymentInfo: { ...card.paymentInfo, depositRefund: { ...refund, status } } };
    const result = outcomes(doc);
    assert.deepEqual([result.work.depositReview, result.work.payment, result.terminal, result.priority], [true, false, false, "review"]);
    assert.match(result.next, /환불 처리 결과 확인/);
    const pgCancel = outcomes({ ...doc, cancelRequest: { status: "approved_pending_pg_cancel" } }, { status: "approved_pending_pg_cancel" });
    assert.equal(pgCancel.priority, "immediate");
    assert.equal(pgCancel.terminal, false);
    assert.match(pgCancel.next, /취소 완료 여부/);
  }
  const done = outcomes({ ...card, paymentStatus: "부분취소",
    paymentInfo: { ...card.paymentInfo, status: "partialCanceled", depositRefund: refund } });
  assert.deepEqual([done.work.lifecycle.paymentState, done.work.deposit, done.terminal], ["paid", false, true]);
  const noDeposit = outcomes({ ...bank, amount: { total: 10000, deposit: 0 } });
  assert.deepEqual([noDeposit.work.deposit, noDeposit.terminal], [false, true]);
  const cancel = outcomes({ ...bank, cancelRequest: { status: "requested" } }, { status: "requested" });
  assert.equal(cancel.priority, "immediate");
  assert.equal(cancel.terminal, false);
  assert.match(cancel.next, /환불 계좌 확인/);
});

// 대여 목록 계약과 같은 커서 방식으로 검색·보강·그룹화·페이지 응답을 함께 검증한다.
function operationsFixture(collections) {
  function matches(doc, query) {
    return Object.entries(query).every(([key, expected]) => {
      if (key === "$or") return expected.some((part) => matches(doc, part));
      const value = key.split(".").reduce((obj, field) => Array.isArray(obj) ? obj.map(row => row[field]) : obj?.[field], doc);
      if (expected instanceof RegExp) return [value].flat().some(v => typeof v === "string" && expected.test(v));
      if (expected?.$in) return expected.$in.some((id) => typeof value === typeof id && String(value) === String(id));
      if (expected?.$ne) return value !== expected.$ne;
      return value === expected;
    });
  }
  const db = { collection: (name) => ({
    find(query) {
      let rows = (collections[name] ?? []).filter((doc) => matches(doc, query));
      return {
        project(fields) {
          rows = rows.map(doc => Object.fromEntries(Object.entries(doc).filter(([key]) => fields[key])));
          return this;
        },
        sort() { rows.sort((a, b) => b.createdAt - a.createdAt); return this; },
        limit(size) { rows = rows.slice(0, size); return this; },
        toArray: async () => rows,
      };
    },
  }) };
  const modules = [
    "lib/admin-ops-normalize", "lib/admin/linked-flow-stage", "lib/admin/next-action-guidance",
    "lib/payments/nice/stringing-payment-policy", "lib/admin/order-payment-display",
    "lib/admin/operations-group-classification", "lib/admin/operations-sla", "lib/payments/payment-lifecycle-view",
    "lib/admin/rental-work", "lib/order-shipping", "lib/admin/status-labels", "lib/rental-stringing-flow",
    "lib/orders/cancel-finalization", "lib/search-email", "lib/status/flow-status",
  ];
  const { handleAdminOperationsGet } = compileTsModule("app/api/admin/operations/lib/operationsGetHandler.ts", {
    ...Object.fromEntries(modules.map(path => ["@/" + path, loadOperationModule(path)])),
    "@/app/features/stringing-applications/lib/collection": compileTsModule("app/features/stringing-applications/lib/collection.ts"),
    "@/app/api/admin/_lib/packagePaymentCheckFilter": { createPackagePaymentCheckFilter: () => ({}) },
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, db, admin: { _id: "admin" } }) },
    "@/lib/admin/adminEndpointCostPolicy": { ADMIN_EXPENSIVE_ENDPOINT_POLICIES: {} },
    "@/lib/admin/adminRateLimit": { enforceAdminRateLimit: async () => null },
    "@/lib/portfolio-demo/tour.server": { getVerifiedPortfolioDemoTourContext: async () => null },
    "@/lib/portfolio-demo/data-kind.server": { classifyPortfolioDemoData: () => null },
    "@/lib/cancel-request/refund-account": {},
    "next/server": { NextResponse: { json: value => value } },
  });
  return (q, filters = "&pageSize=20") => handleAdminOperationsGet(new Request(
    "https://fixture.invalid/api/admin/operations?q=" + encodeURIComponent(q) + filters));
}

const oid = n => new ObjectId(String(n).padStart(24, "0"));
const paid = { paymentStatus: "paid", paymentInfo: { method: "bank_transfer" }, totalPrice: 1000 };
const order = { ...paid, _id: oid(1), status: "confirmed", stringingApplicationId: oid(2) };
const application = { _id: oid(2), orderId: oid(1), customer: { name: "신청인" },
  status: "교체완료", collectionMethod: "visit", paymentStatus: "paid" };

test("연결 검색은 최초 일치 그룹만 부모 기준으로 분류하고 페이지를 나눈다", async () => {
  const docs = {
    orders: [order],
    rental_orders: [{ ...paid, _id: oid(3), status: "returned", amount: { total: 1000, deposit: 0 }, stringingApplicationId: oid(4) }],
    stringing_applications: [application, { ...application, _id: oid(4), orderId: null, rentalId: String(oid(3)) }],
  };
  const list = operationsFixture(docs);
  const rental = await list(oid(4));
  assert.equal(rental.groups[0].anchorKind, "rental");
  assert.equal(rental.groups[0].operationPriority, "closed");
  assert.equal(rental.groups[0].signals.length, 0);
  for (const search of [order._id, application._id, "신청인"]) {
    const result = await list(search);
    assert.deepEqual(result.groups.map(g => [g.anchorKind, g.items.length, g.operationPriority]).sort(),
      search === "신청인" ? [["order", 2, "closed"], ["rental", 2, "closed"]] : [["order", 2, "closed"]]);
    assert.equal(result.operationSignalCounts.linkedReview, 0);
  }
  // 부모 보강 후에만 발견되는 비활성 신청서는 별도 검색 결과가 아니다.
  docs.stringing_applications.push({ ...application, _id: oid(5), status: "취소", customer: { name: "별도 기록" } });
  const page = await list("신청인", "&pageSize=1&page=2");
  assert.equal(page.groups.length, 1);
  assert.equal(page.pagination.totalGroups, 2);
  assert.equal((await list("신청인", "&view=actionable")).pagination.totalGroups, 0);
  docs.orders = [{ ...order, status: "delivered" }];
  assert.equal((await list("신청인", "&view=monitoring")).groups[0].anchorId, String(order._id));
  assert.equal((await list(application._id, "&kind=stringing_application")).groups[0].operationPriority, "monitoring");
  docs.orders = [{ ...order, paymentInfo: { method: "bank_transfer", total: 990 } }];
  assert.equal((await list("신청인", "&view=actionable")).groups[0].items[0].paymentNeedsCheck, true);
  docs.orders = [{ ...order, paymentStatus: "결제취소" }];
  assert.equal((await list("신청인", "&view=actionable")).groups[0].operationPriority, "immediate");

  // 같은 이름의 최신 주문 4천 건이 먼저 조회되어도 신청서가 가리키는 이전 주문을 복원한다.
  docs.orders = Array.from({ length: 4000 }, (_, index) => ({
    ...paid, _id: oid(index + 100), createdAt: new Date(index + 1), customer: application.customer, status: "confirmed",
  }));
  docs.orders.push({ ...order, customer: application.customer, createdAt: new Date(0) });
  const capped = await list("신청인", "&kind=order&integrated=1");
  assert.equal(capped.pagination.totalGroups, 1);
  assert.equal(capped.groups[0].anchorId, String(order._id));
  assert.equal(capped.groups[0].operationPriority, "closed");
});

test("종결 상태의 연결 오류도 신호와 빠른 보기 및 다음 작업에 남는다", async () => {
  const docs = { orders: [], stringing_applications: [application] };
  const list = operationsFixture(docs);
  for (const parent of [null, { ...order, stringingApplicationId: oid(8) }, { ...order, userId: oid(20) }]) {
    docs.orders = parent ? [parent] : [];
    docs.stringing_applications = [{ ...application, userId: oid(19) }];
    const result = await list("신청인", "&view=linkedIssues");
    assert.equal(result.operationSignalCounts.linkedReview, 1);
    assert.equal(result.pagination.totalGroups, 1);
    const [group] = result.groups;
    assert.equal(group.operationPriority, "review");
    assert.ok(group.signals.some(signal => signal.code === "WARN_INTEGRITY"));
    assert.notEqual(group.nextAction, "처리 종료");
    assert.match(group.linkedFlowStatusIssue.message, parent ? /불일치|일치하지|찾지 못/ : /찾지 못/);
    assert.equal(group.items.at(-1).href, "/admin/applications/stringing/" + application._id);
  }
  docs.rental_orders = [{ ...paid, _id: oid(3), status: "returned", amount: { total: 1000, deposit: 0 } }];
  docs.stringing_applications = [{ ...application, orderId: null, rentalId: oid(3) }];
  const rental = await list("신청인", "&view=linkedIssues");
  assert.equal(rental.groups[0].operationPriority, "review");
  assert.equal(rental.groups[0].anchorKind, "rental");
  assert.equal(rental.operationSignalCounts.linkedReview, 1);
  docs.orders = [order];
  docs.stringing_applications = [application, { ...application, _id: oid(7), customer: {} }];
  for (const filters of ["&warnFilter=warn", "&warnFilter=clean"]) {
    const result = await list("신청인", "&view=linkedIssues" + filters);
    assert.equal(result.operationSignalCounts.linkedReview, result.pagination.totalGroups);
    assert.equal(result.pagination.totalGroups, filters.endsWith("warn") ? 1 : 0);
    if (result.groups.length) assert.equal(result.groups[0].items.length, 3);
  }
});

test("전체 번호와 일반 검색은 최초 일치한 대표 거래만 반환한다", async () => {
  const id = new ObjectId("000000000000000000abcd12");
  const list = operationsFixture({
    orders: [{ ...paid, _id: id, status: "confirmed", customer: { name: "abcdef" },
      searchEmailLower: "test@example.org", items: [{ title: "테스트 상품" }] }],
    rental_orders: [{ ...paid, _id: oid(3), status: "returned", model: "라켓모델", amount: { total: 1000, deposit: 0 } }],
    stringing_applications: [{ ...application, orderId: null }],
  });
  for (const q of [id, "  #" + String(id).toUpperCase() + " ", "ABCDEF", "test@example.org", "테스트 상품"]) {
    assert.deepEqual((await list(q)).groups.map(g => g.anchorId), [String(id)]);
  }
  assert.equal((await list(application._id)).groups[0].anchorKind, "stringing_application");
  assert.equal((await list(oid(3))).groups[0].anchorKind, "rental");
  assert.equal((await list("라켓모델")).groups[0].anchorKind, "rental");
});

test("양방향 취소 이력만 주문으로 묶고 충돌과 실제 누락은 확인 대상으로 남긴다", async () => {
  const canceled = { status: "취소", paymentStatus: "결제취소", cancelRequest: { status: "approved" } };
  const parent = { ...order, ...canceled, shippingInfo: { withStringService: true } };
  const child = { ...application, ...canceled, orderId: String(order._id) };
  const docs = { orders: [parent], stringing_applications: [child] };
  const list = operationsFixture(docs);
  for (const q of [parent._id, child._id, "신청인"]) {
    const result = await list(q);
    assert.equal(result.pagination.totalGroups, 1);
    const [group] = result.groups;
    assert.equal(group.anchorId, String(parent._id));
    assert.equal(group.operationPriority, "closed");
    assert.equal(group.nextAction, "처리 종료");
    assert.equal(group.signals.length, 0);
    assert.equal(group.items.length, 2);
    assert.equal(group.items[1].href, "/admin/applications/stringing/" + child._id);
    assert.equal(result.operationSignalCounts.shippingMissing, 0);
  }
  for (const [parents, children] of [
    [[], [child]], [[{ ...parent, stringingApplicationId: oid(9) }], [child]],
    [[{ ...parent, userId: oid(7) }], [{ ...child, userId: oid(8) }]],
    [[parent], [child, { ...child, _id: oid(9) }]], [[parent], [{ ...child, rentalId: oid(3) }]],
  ]) {
    docs.orders = parents;
    docs.stringing_applications = children;
    const result = await list("신청인", "&view=linkedIssues");
    assert.ok(result.groups.some(g => g.operationPriority === "review" && g.items.length === 1));
  }
});

test("일반 주문의 발송 준비와 운송장 누락은 결제·취소 및 교체 작업을 앞서지 않는다", async () => {
  const courier = { shippingMethod: "courier", estimatedDate: "2026-02-01" };
  const ready = { ...courier, invoice: { courier: "택배사", trackingNumber: "123" } };
  const base = { ...paid, _id: oid(1), status: "결제완료" };
  const docs = { orders: [] };
  const list = operationsFixture(docs);
  for (const [patch, action, missing] of [
    ...[{}, { address: "주소" }, { deliveryMethod: "delivery" }, courier, { ...courier, invoice: { courier: "택배사", trackingNumber: "  " } }]
      .map(shippingInfo => [{ shippingInfo }, /운송장 등록 필요/, 1]),
    [{ shippingInfo: ready }, /실제 발송 확인/, 0],
    [{ shippingInfo: ready, status: "배송중" }, /배송 진행 상태 확인/, 0],
    [{ shippingInfo: ready, status: "배송완료" }, /모니터링/, 0],
    [{ shippingInfo: { shippingMethod: "visit" } }, /방문 수령 준비/, 0],
    [{ paymentStatus: "pending" }, /입금 확인/, 0],
    [{ paymentStatus: "pending", paymentInfo: { method: "card", provider: "nicepay" } }, /결제 승인/, 0],
    [{ cancelRequest: { status: "requested" } }, /취소/, 0],
  ]) {
    docs.orders = [{ ...base, ...patch }];
    const result = await list(base._id);
    assert.match(result.groups[0].nextAction, action, JSON.stringify(patch) + result.groups[0].nextAction);
    assert.equal(result.operationSignalCounts.shippingMissing, missing);
    assert.equal(result.operationWorkStageCounts.dispatchPreparing, missing);
    assert.equal((await list(base._id, "&view=shippingMissing")).pagination.totalGroups, missing);
  }
  docs.orders = [{ ...base, stringingApplicationId: application._id }];
  docs.stringing_applications = [{ ...application, status: "작업 중", collectionMethod: "self_ship" }];
  assert.doesNotMatch((await list(base._id)).groups[0].nextAction, /운송장 등록|발송 확인/);
  docs.stringing_applications[0].status = "교체완료";
  assert.equal((await list(base._id)).groups[0].nextAction, "통합 단계 확인 필요");
  docs.orders[0].status = "배송중";
  assert.equal((await list(base._id)).groups[0].nextAction, "반송·수령 준비");
});

test("대표 거래 배지는 모니터링을 포함하고 기본 큐의 정상 종료는 제외한다", async () => {
  const row = { ...paid, _id: oid(1), status: "배송완료", customer: { name: "혼합" } };
  const docs = { orders: [row] };
  const list = operationsFixture(docs);
  const counts = async q => {
    const result = await list(q, "&pageSize=1");
    const c = result.operationGroupCounts;
    return [c.orderManagementRepresentativeRows, c.actionableRepresentativeTasks,
      c.monitoringRepresentativeTasks, c.closedRepresentativeTasks];
  };
  assert.deepEqual(await counts(""), [1, 0, 1, 0]);
  docs.orders.push({ ...row, _id: oid(2), status: "결제완료" }, { ...row, _id: oid(3), status: "confirmed" });
  assert.deepEqual(await counts(""), [2, 1, 1, 0]);
  assert.deepEqual(await counts("혼합"), [3, 1, 1, 1]);

  const config = read("components/admin/sidebar-navigation.ts");
  const menu = read("components/admin/AdminSidebar.tsx");
  assert.match(config, /badgeLabel: "주문·단독 교체 대표 거래"/);
  assert.match(config, /badgeLabel: "대여 대표 거래"/);
  assert.ok(menu.includes('item.key === "orders" || item.key === "rentals"'));
  assert.ok(menu.includes('title={countDescription}') && menu.includes('className="sr-only">{countDescription}'));
});
