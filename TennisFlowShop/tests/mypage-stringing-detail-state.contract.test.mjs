import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = process.cwd();
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const handlers = read("app/features/stringing-applications/api/handlers.ts");
const client = read(
  "app/features/stringing-applications/components/StringingApplicationDetailClient.tsx",
);

const adminWorkflow = read("app/features/stringing-applications/components/AdminStringingWorkflow.tsx");

test("마이페이지 교체서비스 상세는 연결 거래 상태와 결제 상태를 분리한다", () => {
  assert.match(handlers, /linkedOrderSummary/);
  assert.match(handlers, /linkedRentalSummary/);
  assert.match(handlers, /primaryLinkedSource/);
  assert.match(handlers, /status:\s*1,[\s\S]*amount:\s*1/);
  assert.match(handlers, /totalPrice:\s*1,[\s\S]*totalAmount:\s*1/);
  assert.match(
    handlers,
    /explicitOrderSource[\s\S]*explicitRentalSource[\s\S]*primaryLinkedSource/,
  );
  assert.doesNotMatch(handlers, /\(paymentSourceRaw\.startsWith\("order:"\) \|\| app\.orderId\)/);
  assert.match(handlers, /getCustomerTransactionPaymentStatusLabel/);
  assert.match(handlers, /totalPrice:\s*toNullableFiniteNumber\(app\.totalPrice\)/);
  assert.doesNotMatch(handlers, /app\.totalPrice \?\? 0/);

  assert.match(client, /const applicationStatusLabel = getCustomerApplicationStatusLabel\(data\.status\)/);
  assert.match(
    client,
    /const linkedOrderStatusLabel = linkedOrderSummary\s*\? getCommonOrderStatusLabel\(linkedOrderSummary\.status\)\s*\?\?\s*linkedOrderSummary\.status\s*:\s*null/,
  );
  assert.match(
    client,
    /const linkedRentalStatusLabel = linkedRentalSummary\s*\? getCommonRentalStatusLabel\(linkedRentalSummary\.status\)\s*\?\?\s*linkedRentalSummary\.status\s*:\s*null/,
  );

  const customerHero = client.match(/\{!isAdmin && \(\s*<MypageDetailHero\b[\s\S]*?statusTitle=\{([\s\S]*?)\}\s*identifier=/)?.[1] ?? "";
  assert.match(
    customerHero,
    /<Badge\s+variant=\{applicationStatusBadgeSpec\.variant\}\s+aria-label=\{`교체서비스 진행 상태: \$\{applicationStatusLabel\}`\}\s*>\s*\{applicationStatusLabel\}\s*<\/Badge>/,
  );
  assert.match(client, /const needsCustomerCardPaymentCheck = !isAdmin && data\.workPaymentCheckRequired === true/);
  assert.match(
    customerHero,
    /\{needsCustomerCardPaymentCheck && \(\s*<Badge variant=\{paymentStatusBadgeSpec\.variant\}>\{paymentStatusLabel\}<\/Badge>\s*\)\}/,
  );

  const paymentCardHeader = client.match(/const paymentCard = \([\s\S]*?<CardHeader\b([\s\S]*?)<\/CardHeader>/)?.[1] ?? "";
  assert.match(
    paymentCardHeader,
    /\{!isAdmin && \(\(\) => \{\s*const pay = getPaymentStatusBadgeSpec\(paymentStatusLabel\);\s*return \(\s*<Badge\b[^>]*aria-label=\{`결제 상태: \$\{paymentStatusLabel\}`\}[^>]*>\s*\{paymentStatusLabel\}\s*<\/Badge>/,
  );

  assert.match(client, /const adminWorkStatus = getCommonApplicationStatusLabel\(data\.status\) \?\? data\.status/);
  assert.match(client, /statusLabel=\{adminWorkStatus\}/);
  assert.match(client, /paymentBadge=\{<Badge variant=\{getPaymentStatusBadgeSpec\(adminPaymentStatusLabel\)\.variant\}>\{adminPaymentStatusLabel\}/);
  assert.match(client, /\["결제 문맥", paymentContextLabel\]/);
  assert.match(client, /\["연결 주문 상태", linkedOrderStatusLabel\]/);
  assert.match(client, /\["연결 대여 상태", linkedRentalStatusLabel\]/);
  assert.match(client, /adminPaymentReview && <p className=\{adminTypography.warning\}>/);
  assert.match(client, /href="#admin-stringing-payment" onClick=\{handleAdminSectionLink\}/);
  assert.match(client, /const canChangeWork = !readOnly && isStandaloneApplication && !isAdminApplicationClosed &&\s*!needsAdminCancelReview && canWorkWithPayment/);
  assert.match(adminWorkflow, /APPLICATION_STATUSES\.map/);
  assert.match(adminWorkflow, /await requestApplicationStatusChange\(applicationId, target, dialog\.before, dialog\.revision, dialog\.requestId\)/);
  assert.match(client, /const adminPaymentReview = Boolean\(data\.workPaymentCheckRequired \|\| data\.paymentLifecycle\?\.needsPaymentCheck \|\|\s*data\.paymentLifecycle\?\.paymentState === "partial_cancel"\)/);
  assert.match(
    client,
    /const adminPaymentStatusLabel = packageApplied && \(!data\.paymentLifecycle \|\| data\.paymentLifecycle\.paymentState === "package_applied"\)\s*\? isAdminCancelProcessing\s*\? "취소 처리 중"\s*:\s*adminPaymentReview\s*\? "결제 결과 확인 필요"\s*:\s*"패키지 이용"\s*:\s*paymentStatusLabel;/,
  );
  assert.doesNotMatch(client, /getPaymentStatusBadgeSpec\(linkedPaymentContextLabel\)/);
  assert.doesNotMatch(client, /getPaymentStatusBadgeSpec\(paymentHeaderBadgeLabel\)/);
  assert.match(client, /const paymentContextLabel/);
  assert.doesNotMatch(
    client,
    /className="flex flex-wrap items-center gap-2 text-ui-body-sm font-medium text-foreground"[\s\S]*?\{paymentStatusLabel\}/,
  );
  assert.doesNotMatch(client, /\?\? "결제대기"/);
  assert.doesNotMatch(client, /\?\? "무통장입금"/);
  assert.match(client, /금액 확인 중/);
  assert.match(client, /LinkedDocsCard/);
  assert.match(client, /<AdminStringingWorkflow/);
  assert.match(client, /PaymentEditForm/);
});

test("관리자 입금 확인은 작업 탭과 확인창의 버전 및 포커스 복귀를 유지한다", () => {
  assert.match(client, /workflowRevision=\{data\.workflowRevision\} pendingBankAmount=\{readOnly \? null : data\.pendingBankAmount\}/);
  assert.match(client, /bankConfirmed && latest\.paymentLifecycle\?\.paymentState !== "paid"/);
  assert.match(adminWorkflow, /action: "confirm_bank_transfer", expectedStatus: dialog\.before, expectedRevision: dialog\.revision/);
  assert.match(adminWorkflow, /expectedAmount: dialog\.amount, depositVerified/);
  assert.match(adminWorkflow, /checked=\{depositVerified\}/);
  assert.match(adminWorkflow, /onCloseAutoFocus=\{[\s\S]*?trigger\.current\.focus\(\)/);
  for (const tab of ["work", "payment", "history"]) {
    assert.ok(client.includes(`<TabsContent value="${tab}"`));
  }
});

test("마이페이지 교체서비스 상세는 연결 참조와 단독 신청을 분리한다", () => {
  assert.match(client, /const hasOrderLink = Boolean\(linkedOrderSummary \|\| data\.orderId\)/);
  assert.match(client, /const hasRentalLink = Boolean\(linkedRentalSummary \|\| data\.rentalId\)/);
  assert.match(client, /const hasAnyLinkedReference = hasOrderLink \|\| hasRentalLink/);
  assert.match(
    client,
    /const isStandaloneApplication = primaryLinkedSource === null && !hasAnyLinkedReference/,
  );
  assert.match(
    client,
    /const isResolvedOrderLinkedApplication =[\s\S]*primaryLinkedSource === "order" && Boolean\(linkedOrderSummary\)/,
  );
  assert.match(
    client,
    /const isResolvedRentalLinkedApplication =[\s\S]*primaryLinkedSource === "rental" && Boolean\(linkedRentalSummary\)/,
  );
  assert.match(
    client,
    /const isMissingPrimaryLinkedDocument =[\s\S]*primaryLinkedSource === "order" && !linkedOrderSummary[\s\S]*primaryLinkedSource === "rental" && !linkedRentalSummary/,
  );
  assert.match(
    client,
    /const isUnresolvedLinkedApplication =[\s\S]*isMissingPrimaryLinkedDocument[\s\S]*primaryLinkedSource === null && hasAnyLinkedReference/,
  );
  assert.match(
    client,
    /const isAmbiguousLinkedApplication =[\s\S]*primaryLinkedSource === null && hasOrderLink && hasRentalLink/,
  );
  assert.match(client, /주문·대여 연결 작업/);
  assert.match(client, /연결 거래 확인 중/);
  assert.match(
    client,
    /const isLinkedApplication = hasAnyLinkedReference \|\| primaryLinkedSource !== null/,
  );
});

test("마이페이지 교체서비스 상세는 미해결 연결의 결제와 입금계좌를 확정하지 않는다", () => {
  assert.match(
    client,
    /const legacyPaymentStatusLabel =[\s\S]*isResolvedOrderLinkedApplication[\s\S]*isResolvedRentalLinkedApplication[\s\S]*isUnresolvedLinkedApplication[\s\S]*\? "결제 상태 확인 중"[\s\S]*getCustomerTransactionPaymentStatusLabel/,
  );
  assert.match(
    client,
    /const paymentMethodForDisplay =[\s\S]*isResolvedOrderLinkedApplication[\s\S]*linkedOrderSummary\.paymentMethod[\s\S]*isResolvedRentalLinkedApplication[\s\S]*linkedRentalSummary\.paymentMethod[\s\S]*isUnresolvedLinkedApplication[\s\S]*\? null[\s\S]*: applicationPaymentMethod/,
  );
  assert.match(
    client,
    /shouldShowCustomerBankAccount =[\s\S]*isStandaloneApplication[\s\S]*!isUnresolvedLinkedApplication[\s\S]*totalPrice !== null[\s\S]*totalPrice > 0[\s\S]*isBankTransferMethod[\s\S]*legacyPaymentStatusLabel === "입금 확인 대기"/,
  );
});

test("마이페이지 교체서비스 상세는 서비스 금액과 실제 거래 결제금액을 분리한다", () => {
  assert.match(client, /const serviceAmount = totalPrice/);
  assert.match(client, /const transactionPaymentAmount = packageApplied/);
  assert.match(client, /isResolvedOrderLinkedApplication[\s\S]*linkedOrderSummary\.totalAmount/);
  assert.match(client, /isResolvedRentalLinkedApplication[\s\S]*linkedRentalSummary\.totalAmount/);
  assert.match(client, /isUnresolvedLinkedApplication[\s\S]*\? null[\s\S]*: totalPrice/);
  assert.match(client, /transactionPaymentAmountLabel =[\s\S]*"패키지 사용"/);
  assert.match(
    client,
    /transactionPaymentAmountLabel =[\s\S]*isUnresolvedLinkedApplication[\s\S]*"연결 결제 확인 중"/,
  );
  assert.match(client, /주문 총 결제금액/);
  assert.match(client, /대여 총 결제금액/);
  assert.match(client, /연결 거래 결제금액/);
  assert.match(client, /서비스 금액[\s\S]*serviceAmount/);
  assert.match(client, /transactionPaymentAmountTitle/);
  assert.match(client, /transactionPaymentAmountLabel/);
});

test("마이페이지 교체서비스 상세는 미해결 연결에서 일반 사용자 액션을 제한한다", () => {
  assert.match(
    client,
    /const isEditableAllowed =[\s\S]*!isRentalLinkedApplication[\s\S]*isAdmin \|\| \(!isUnresolvedLinkedApplication && userEditableStatuses\.includes\(data\.status\)\)/,
  );
  assert.match(
    client,
    /const canShowUserCancelAction =[\s\S]*!isAdmin && !isRentalLinkedApplication && !isUnresolvedLinkedApplication && !isCancelled/,
  );
  assert.match(client, /const canUserRequestCancel =[\s\S]*canShowUserCancelAction/);
  assert.match(client, /const canUserWithdrawCancelRequest = canShowUserCancelAction/);
});

test("마이페이지 교체서비스 상세는 고객 상태 별칭에 맞는 배지 의미를 사용한다", () => {
  assert.match(client, /getCustomerStringingStatusBadgeSpec/);
  assert.match(client, /raw === "승인" \|\| normalized === "approved"/);
  assert.match(client, /raw === "거절" \|\| normalized === "rejected"/);
  assert.match(client, /raw\.includes\("환불"\) \|\| normalized === "refunded"/);
  assert.match(client, /getApplicationStatusBadgeSpec\("작업 대기"\)/);
  assert.match(client, /getApplicationStatusBadgeSpec\("취소"\)/);
  assert.match(
    client,
    /const applicationStatusBadgeSpec = getCustomerStringingStatusBadgeSpec\(data\.status\)/,
  );
});

test("교체서비스 결제 표기는 서버 표시 모델을 우선하고 기존 업무 조건을 보존한다", () => {
  assert.match(client, /const paymentStatusLabel = data\.paymentLifecycle\s*\? paymentLifecycleLabel\(data\.paymentLifecycle\)\s*:\s*legacyPaymentStatusLabel/);
  assert.match(client, /lifecycleStatusLabel=\{data\.paymentLifecycle \? paymentStatusLabel : undefined\}/);
  assert.match(client, /const paymentStatus = legacyPaymentStatusLabel/);
  assert.match(client, /!data\.paymentLifecycle\?\.needsPaymentCheck[^\n]*\n\s*<ApplicationNiceCheckoutButton/);
});
