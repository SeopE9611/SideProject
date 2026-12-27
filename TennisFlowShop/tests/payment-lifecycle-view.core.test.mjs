import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const date = compileTsModule("lib/date/payment-event-date.ts");
const { resolvePaymentLifecycle: resolve, resolveOrderPaymentLifecycle } = compileTsModule("lib/payments/payment-lifecycle-view.ts", {
  "@/lib/date/payment-event-date": date,
  "@/lib/orders/cancel-finalization": compileTsModule("lib/orders/cancel-finalization.ts"),
  "@/lib/status/flow-status": compileTsModule("lib/status/flow-status.ts"),
  "@/lib/payments/nice/session-evidence": compileTsModule("lib/payments/nice/session-evidence.ts", {
    "@/lib/date/payment-event-date": date,
  }),
  "@/lib/payments/nice/stringing-payment-policy": compileTsModule("lib/payments/nice/stringing-payment-policy.ts", {
    "@/lib/date/payment-event-date": date,
  }),
});
const now = new Date("2026-12-13T03:00:00Z");
const record = {
  _id: "fixture-order", userId: "fixture-user", status: "대기중", paymentStatus: "결제완료", totalPrice: 15000,
  paymentInfo: { provider: "nicepay", method: "card", status: "paid", tid: "fixture-tid",
    approvedAt: "2026-12-13T02:00:00Z", rawSummary: { orderId: "fixture-pg", totalAmount: 15000 } },
};
const session = {
  provider: "nicepay", userId: record.userId, status: "approved", flowType: "checkout_order",
  mongoOrderId: record._id, niceOrderId: "fixture-pg", paymentKey: "fixture-tid", amount: 15000,
  expiresAt: "2026-12-13T04:00:00Z", niceApprovalEvidence: { resultCode: "0000" },
};
const read = (input) => resolve(input, now);

test("결제 완료와 업무 완료를 별도로 표시한다", () => {
  for (const kind of ["product_order", "product_stringing_order", "racket_stringing_order"]) {
    const view = read({ kind, record: { ...record, amount: 15000 } });
    assert.equal(view.paymentState, "paid");
    assert.equal(view.businessStatus, "대기중");
  }
  const rental = read({ kind: "rental", record: { ...record, status: " RETURNED ", amount: { total: 15000, deposit: 5000 } } });
  assert.deepEqual([rental.paymentState, rental.rentalDeposit, rental.adminCategory], ["paid", 5000, "ended"]);
  for (const status of ["배송완료", " PURCHASE_CONFIRMED "]) {
    const view = read({ kind: "product_order", record: { ...record, status } });
    assert.deepEqual([view.paymentState, view.businessStatus, view.adminCategory], ["paid", status.trim(), "ended"]);
  }
});

test("연결 교체서비스는 검증된 부모 결제를 상속하고 독립 거래에서 제외한다", () => {
  for (const kind of ["product_stringing_order", "racket_stringing_order", "rental"]) {
    const link = kind === "rental" ? { rentalId: record._id } : { orderId: record._id };
    const app = { ...link, status: "작업 중", userId: record.userId, paymentStatus: "결제대기" };
    const inherited = read({ kind: "stringing", record: app, parent: { kind, record } });
    assert.deepEqual([inherited.paymentState, inherited.independent, inherited.businessStatus, inherited.adminCategory],
      ["paid", false, "작업 중", null]);
    assert.equal(read({ kind: "stringing", record: app }).reason, "missing_parent");
    assert.equal(read({ kind: "stringing", record: { ...app, userId: "other" }, parent: { kind, record } }).amount, null);
  }
  assert.equal(read({ kind: "stringing", record: { packageApplied: true } }).paymentState, "package_applied");
});

test("단독 교체서비스는 기존 승인 검사와 검증된 시도 상태를 재사용한다", () => {
  const app = { ...record, servicePaid: true, paymentMethod: "nicepay" };
  assert.equal(read({ kind: "stringing", record: app }).paymentState, "paid");
  for (const status of ["approval_unknown", "approved_unapplied"]) {
    assert.equal(read({ kind: "stringing", record: { ...app, nicePaymentAttempt: { status } } }).paymentState, "checking");
  }
  for (const [status, expected] of [["ready", "waiting"], ["expired", "expired"], ["declined", "failed"]]) {
    const input = { kind: "stringing", record: { ...app, servicePaid: false,
      paymentStatus: "결제대기", paymentInfo: undefined, nicePaymentAttempt: { status } } };
    assert.equal(read(input).paymentState, "checking");
    assert.equal(read({ ...input, stringingCheckout: { state: "available" } }).paymentState, expected);
  }
});

test("패키지 완료는 세션 확정과 일치하는 패스를 요구한다", () => {
  const input = { kind: "package", record: { ...record, packageInfo: { id: "fixture", sessions: 3 } },
    session: { ...session, flowType: "package_order" } };
  for (const status of ["expired", "active"]) {
    assert.equal(read({ ...input, packagePass: { orderId: record._id, userId: record.userId,
      orderItemId: "package:fixture:3", status, remainingCount: 0 } }).paymentState, "paid");
  }
  assert.equal(read(input).reason, "application_unverified");
  for (const failureStage of ["insert_package_after_approve", "apply_package_and_pass_after_approve", "finalize_package_session"]) {
    const view = read({ ...input, session: { ...input.session, status: "processing", failureStage } });
    assert.equal(view.paymentState, "checking");
    assert.equal(view.failureStage, failureStage);
  }
});

test("불확실한 거래, 상태 불일치, 레거시 누락은 확인 필요로 보낸다", () => {
  for (const status of ["processing", "approval_unknown", "approve_succeeded_order_failed", "cancel_unknown", "approve_succeeded_auto_cancel_failed"]) {
    assert.equal(read({ kind: "product_order", record, session: { ...session, status } }).paymentState, "checking");
  }
  for (const patch of [{ amount: 16000 }, { userId: "other" }, { flowType: "rental_order" }]) {
    assert.equal(read({ kind: "product_order", record, session: { ...session, ...patch } }).reason, "session_mismatch");
  }
  for (const patch of [{ approvedAt: undefined }, { approvedAt: "2026-02-30T03:00:00Z" }, { tid: undefined }]) {
    assert.equal(read({ kind: "product_order", record: { ...record, paymentInfo: { ...record.paymentInfo, ...patch } } }).paymentState, "checking");
  }
  assert.equal(read({ kind: "product_order", record, lookupFailed: true }).reason, "lookup_failed");
  assert.equal(read({ kind: "product_order", record: { totalPrice: "15000" } }).amount, null);
  assert.equal(read({ kind: "product_order", record: { status: "대기중" } }).amount, null);
});

test("시간 경과는 미승인 근거 없이 만료 또는 신청 종료로 분류하지 않는다", () => {
  const ready = { ...session, status: "ready", niceApprovalEvidence: undefined, paymentKey: undefined, mongoOrderId: undefined };
  const input = { kind: "product_order", session: ready };
  assert.equal(read(input).paymentState, "waiting");
  const past = { ...ready, expiresAt: "2026-12-13T02:00:00Z" };
  assert.equal(read({ ...input, session: past }).paymentState, "checking");
  assert.equal(read({ ...input, session: { ...past, status: "failed", failureCode: "SESSION_EXPIRED",
    failureStage: "session_expired_before_confirm" } }).paymentState, "expired");
  assert.equal(read({ ...input, session: { ...ready, expiresAt: "invalid" } }).deadline.state, "unknown");
});

test("무통장 입금과 취소·환불 상태를 각각 보존한다", () => {
  for (const [paymentStatus, expected] of [["결제대기", "transfer"], ["입금완료", "paid"]]) {
    assert.equal(read({ kind: "product_order", record: { ...record, paymentStatus,
      paymentInfo: { method: "무통장 입금", total: 15000 } } }).paymentState, expected);
  }
  for (const [status, paymentStatus, expected] of [
    ["취소완료", "결제취소", "canceled"], ["대기중", "부분취소", "partial_cancel"], ["환불완료", "환불완료", "refunded"],
  ]) {
    const view = read({ kind: "product_order", record: { ...record, status, paymentStatus } });
    assert.equal(view.paymentState, expected);
    assert.equal(view.refundStatus, expected);
    assert.equal(view.businessStatus, status);
  }
});

test("개인결제는 사용자 필드 없이 실제 문서와 세션 및 승인 거래를 연결한다", () => {
  const _id = "66b111111111111111111111";
  const personal = {
    _id, status: "active", paymentStatus: "결제완료", amount: 15000,
    paidAt: record.paymentInfo.approvedAt,
    paymentInfo: { ...record.paymentInfo, niceOrderId: "fixture-pg", total: 15000 },
  };
  const linked = { ...session, userId: null, flowType: "private_payment", privatePaymentId: _id, mongoOrderId: _id };
  const input = { kind: "private_payment", record: personal, session: linked };
  assert.equal(read(input).paymentState, "paid");
  assert.equal(read({ ...input,
    record: { ...personal, paymentStatus: "결제대기", paymentInfo: undefined, paidAt: undefined },
    session: { ...linked, status: "ready", mongoOrderId: undefined, paymentKey: undefined, niceApprovalEvidence: undefined },
  }).paymentState, "waiting");
  for (const patch of [
    { privatePaymentId: undefined }, { privatePaymentId: "66b222222222222222222222" },
    { mongoOrderId: "66b222222222222222222222" }, { flowType: "checkout_order" },
    { paymentKey: "other-tid" }, { niceOrderId: "other-order" }, { amount: 15001 }, { provider: "toss" },
  ]) assert.equal(read({ ...input, session: { ...linked, ...patch } }).paymentState, "checking");
  assert.equal(read({ ...input, record: { ...personal, paymentInfo: { ...personal.paymentInfo, niceOrderId: "other-order" } } }).paymentState, "checking");
  assert.equal(read({ ...input, record: { ...personal, cancellationInfo: { status: "processing" } } }).paymentState, "checking");
});

test("PG 동기화의 결제 취소는 업무 취소 완료까지 확인 필요로 표시한다", () => {
  const synced = {
    ...record, paymentStatus: "결제취소",
    paymentInfo: { ...record.paymentInfo, status: "canceled", niceSync: { pgStatus: "canceled" } },
  };
  for (const [kind, completedStatus] of [
    ["product_order", "취소완료"], ["product_stringing_order", "취소완료"],
    ["racket_stringing_order", "취소완료"], ["rental", "canceled"],
  ]) {
    for (const status of [record.status, "취소처리중"]) {
      const view = read({ kind, record: { ...synced, status } });
      assert.deepEqual([view.paymentState, view.needsPaymentCheck, view.adminCategory, view.businessStatus, view.refundStatus],
        ["checking", true, "review", status, "canceled"]);
    }
    const done = read({ kind, record: { ...synced, status: completedStatus } });
    assert.deepEqual([done.paymentState, done.needsPaymentCheck, done.adminCategory, done.businessStatus, done.refundStatus],
      ["canceled", false, "ended", completedStatus, "canceled"]);
  }
  const privateCanceled = read({ kind: "private_payment", record: {
    status: "active", amount: 15000, paymentStatus: "결제취소", paymentInfo: synced.paymentInfo,
    cancellationInfo: { status: "completed", canceledAt: "2026-12-13T02:30:00Z" },
  } });
  assert.deepEqual([privateCanceled.paymentState, privateCanceled.businessStatus], ["canceled", "active"]);
});

test("취소 대사 상태와 확정된 취소 이력을 구분한다", () => {
  for (const patch of [
    { status: "취소처리중" },
    { cancelRequest: { status: "approved_pending_finalization", pgCancelClaim: { status: "pg_canceled" } } },
    { paymentNiceSync: { pgStatus: "canceled" } },
  ]) {
    const view = read({ kind: "product_order", record: { ...record, ...patch } });
    assert.deepEqual([view.paymentState, view.adminCategory], ["checking", "review"]);
  }
  for (const status of ["partial_canceled", "partial_cancelled", "PARTIALCANCELLED"]) {
    assert.equal(read({ kind: "product_order", record: { ...record, paymentStatus: status } }).paymentState, "partial_cancel");
  }
  const canceled = { ...record, status: "취소완료", paymentStatus: "결제취소",
    cancelRequest: { pgCancelClaim: { status: "pg_canceled" } } };
  assert.equal(read({ kind: "product_order", record: canceled }).paymentState, "canceled");
  assert.equal(read({ kind: "product_order", record: { ...canceled, paymentStatus: "환불완료" } }).paymentState, "refunded");
  assert.equal(read({ kind: "product_order", record: {
    ...canceled, paymentInfo: { ...canceled.paymentInfo, status: "partialCanceled" },
  } }).paymentState, "checking");
});

test("보증금 부분취소는 대여 결제 및 반납 이력과 별도로 표시한다", () => {
  const rental = { ...record, status: "returned", paymentStatus: "부분취소", amount: { total: 15000, deposit: 5000 } };
  const refund = { provider: "nicepay", status: "completed", amount: 5000, tid: "fixture-tid", pgStatus: "partialcanceled" };
  const done = read({ kind: "rental", record: { ...rental, depositRefundedAt: "2026-12-13T02:30:00Z",
    paymentInfo: { ...record.paymentInfo, status: "partialCanceled", depositRefund: refund } } });
  assert.deepEqual([done.paymentState, done.businessStatus, done.refundStatus, done.rentalDepositRefundStatus],
    ["paid", "returned", "partial_cancel", "completed"]);
  for (const status of ["processing", "needs_reconciliation"]) {
    const pending = read({ kind: "rental", record: { ...rental, paymentStatus: "결제완료",
      paymentInfo: { ...record.paymentInfo, depositRefund: { ...refund, status } } } });
    assert.deepEqual([pending.paymentState, pending.businessStatus, pending.rentalDepositRefundStatus], ["checking", "returned", "checking"]);
  }
});

test("승인 거절과 상태 충돌은 검증 완료 근거로 노출하지 않는다", () => {
  const input = { kind: "product_order", record, session };
  assert.equal(read(input).paymentState, "paid");
  for (const patch of [
    { record: { ...record, paymentInfo: { ...record.paymentInfo,
      rawSummary: { ...record.paymentInfo.rawSummary, resultCode: "9999" } } } },
    { session: { ...session, niceApprovalEvidence: { resultCode: "9999" } } },
    { record: { ...record, paymentInfo: { ...record.paymentInfo, status: "pending" } } },
  ]) {
    const view = read({ ...input, ...patch });
    assert.deepEqual([view.paymentState, view.needsPaymentCheck, view.evidence.approval, view.evidence.internalApplication],
      ["checking", true, "unconfirmed", "unconfirmed"]);
  }
  const legacy = { ...record, paymentInfo: { ...record.paymentInfo, total: 15000, rawSummary: { orderId: "fixture-pg" } } };
  assert.equal(read({ ...input, record: legacy }).paymentState, "paid");
  assert.equal(read({ ...input, record: { ...legacy, totalPrice: undefined } }).paymentState, "checking");
  assert.equal(read({ ...input, record: { ...legacy, paymentInfo: { ...legacy.paymentInfo, total: 15001 } } }).paymentState, "checking");
});

const { paymentLifecycleLabel, paymentLifecycleBucket } = compileTsModule("lib/payments/payment-lifecycle-presentation.ts");

test("서비스에 표시하는 무통장 결제 상태와 결제수단을 각각 보존한다", () => {
  const record = { totalPrice: 12000, paymentStatus: "입금완료", paymentInfo: { method: "무통장입금" } };
  const paid = resolveOrderPaymentLifecycle(record, new Date());
  const pending = resolveOrderPaymentLifecycle({ ...record, paymentStatus: "입금대기" }, new Date());
  assert.equal(paid.method, "무통장입금");
  assert.equal(paymentLifecycleLabel(paid), "결제 완료");
  assert.equal(paymentLifecycleBucket(pending), "transfer");
  assert.equal(resolveOrderPaymentLifecycle({ totalPrice: 0 }, new Date()).paymentState, "not_applicable");
});

test("확인 중 결제와 완료 후 취소·환불은 종료된 미결제 신청으로 묶지 않는다", () => {
  const now = new Date();
  const base = resolve({ kind: "rental", lookupFailed: true }, now);
  assert.equal(paymentLifecycleLabel(base), "결제 결과 확인 중");
  assert.equal(paymentLifecycleBucket(base), "review");
  for (const paymentState of ["canceled", "refunded", "partial_cancel"]) {
    assert.equal(paymentLifecycleBucket({ ...base, paymentState }), "work");
  }
  assert.equal(paymentLifecycleBucket({ ...base, paymentState: "expired" }), "ended");
});

test("목록과 주문 상세는 공용 서버 표시 모델을 사용하고 원본 세션을 DTO에 추가하지 않는다", () => {
  const activity = readFileSync(new URL("../app/api/mypage/activity/route.ts", import.meta.url), "utf8");
  const order = readFileSync(new URL("../app/api/orders/[id]/route.ts", import.meta.url), "utf8");
  const policy = readFileSync(new URL("../lib/admin/linked-order-stage-policy.ts", import.meta.url), "utf8");
  assert.match(activity, /paymentLifecycle: resolveOrderPaymentLifecycle\(/);
  assert.match(order, /paymentLifecycle: stagePayment\?\.view \?\? generalPaymentView \?\? resolveOrderPaymentLifecycle\(/);
  assert.match(policy, /resolveOrderPaymentLifecycle\(order, now, paymentSession/);
  assert.doesNotMatch(order, /\bpaymentSession\b/);
});

test("결제 진행 UI는 기존 NICEPAY 버튼과 확정된 액션을 유지한다", () => {
  const callers = [
    ["app/checkout/page.tsx", "NiceCheckoutButton"],
    ["app/rackets/[id]/_components/RacketPurchaseCheckoutClient.tsx", "RacketNiceCheckoutButton"],
    ["app/rentals/[id]/checkout/_components/RentalsCheckoutClient.tsx", "RentalNiceCheckoutButton"],
    ["app/services/packages/checkout/PackageCheckoutClient.tsx", "PackageNiceCheckoutButton"],
  ];
  for (const [path, action] of callers) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.ok(source.includes("<PaymentActionPanel"));
    assert.ok(source.includes(`<${action}`));
  }
  const failure = readFileSync(new URL("../app/checkout/nice/fail/NiceCheckoutFailResult.tsx", import.meta.url), "utf8");
  assert.match(failure, /requiresPaymentCheck\s*\? paymentCheckAction/);
});

test("NICE 결과 제목과 재결제 방지는 서버 확인 분류를 공유한다", () => {
  const page = readFileSync(new URL("../app/checkout/nice/fail/page.tsx", import.meta.url), "utf8");
  const client = readFileSync(new URL("../app/checkout/nice/fail/NiceCheckoutFailResult.tsx", import.meta.url), "utf8");
  assert.match(page, /async function generateMetadata[\s\S]*getFailureGuide[\s\S]*requiresPaymentCheck \? "결제 결과 확인" : "결제 실패"/);
  assert.match(page, /function NiceCheckoutFailPage[\s\S]*requiresPaymentCheck \} = getFailureGuide\(sp\.code\)/);
  assert.match(page, /requiresPaymentCheck: guide\.accent === "warning"/);
  assert.match(client, /warningMessage="[^"]*반복 결제하지 마시고[^"]*고객센터/);
});
