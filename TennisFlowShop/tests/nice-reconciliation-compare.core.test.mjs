import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const compile = compileTsModule;
const date = compile("lib/date/payment-event-date.ts");
const orderRecovery = compile("app/features/orders/api/order-recovery.ts");
const recoveryPolicy = compile("lib/payments/nice/reconciliation-recovery-policy.ts", {
  "@/app/features/orders/api/order-recovery": orderRecovery,
});
const reconciliation = compile("lib/payments/nice/reconciliation.ts", {
  "@/app/features/orders/api/order-recovery": orderRecovery,
  "@/lib/orders/cancel-finalization": compile("lib/orders/cancel-finalization.ts"),
  "@/lib/payments/nice/session-evidence": compile("lib/payments/nice/session-evidence.ts", { "@/lib/date/payment-event-date": date }),
  "@/lib/payments/nice/cancel-events": compile("lib/payments/nice/cancel-events.ts", { "@/lib/date/payment-event-date": date }),
  "@/lib/payments/nice/server": { NICE_PAYMENT_CLAIM_LEASE_MS: 300_000 },
});
const now = new Date("2026-07-24T10:00:00Z");
const orderId = `nicepay_${now.getTime()}_fixture`;
const tid = "original-tid";
const total = 15000;
const owner = new ObjectId();
const workId = new ObjectId();
const sessionId = new ObjectId();
const scope = "fixture-scope";
const revision = "fixture-revision";
const rawPaid = { resultCode: "0000", tid, orderId, amount: String(total), balanceAmt: String(total), status: "paid", paidAt: now.toISOString(), secret: "must-not-leak" };
const rawCanceled = ({ full = true } = {}) => ({
  ...rawPaid, status: full ? "canceled" : "partialcanceled", balanceAmt: full ? "0" : "10000",
  cancels: "[array]", "cancels.0.tid": "cancel-id", "cancels.0.amount": full ? "15000" : "5000",
  "cancels.0.cancelledAt": now.toISOString(),
});

function fixture(t, { flowType = "checkout_order", raw = rawPaid, sessionFields = {}, workFields = {},
  workMissing = false, slotFields = {}, extra = {}, onLookup, lookupError, demo = false } = {}) {
  const defaults = { NICEPAY_CLIENT_KEY: "fixture-client", NICEPAY_SECRET_KEY: "fixture-secret", PORTFOLIO_DEMO_MODE: demo ? "true" : "false" };
  const previous = Object.fromEntries(Object.keys(defaults).map((name) => [name, process.env[name]]));
  Object.assign(process.env, defaults);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const session = {
    _id: sessionId, provider: "nicepay", flowType, amount: total, userId: String(owner), niceOrderId: orderId,
    status: "processing", processingStartedAt: now, createdAt: now, updatedAt: now,
    paymentKey: tid, nicePrepared: { orderId }, nicePurchaseIntent: { scope, revision }, ...sessionFields,
  };
  const slot = { _id: scope, revision, amount: total, state: "claimed",
    claim: { sessionId, orderId, tid }, ...slotFields };
  const work = {
    _id: workId, userId: owner, idemKey: flowType === "rental_order" ? `nice:rental:${orderId}` : `nice:${orderId}`,
    status: flowType === "rental_order" ? "paid" : "결제완료", paymentStatus: "결제완료", pointsUsed: 0,
    packageInfo: { id: "pack", sessions: 3 }, meta: { niceOrderId: orderId },
    paymentInfo: { provider: "nicepay", status: "paid", tid, total,
      rawSummary: { orderId, totalAmount: total }, secret: "must-not-leak" }, ...workFields,
  };
  const collection = { rental_order: "rental_orders", package_order: "packageOrders", private_payment: "privatePayments" }[flowType] ?? "orders";
  const rows = {
    toss_payment_sessions: [session], nice_purchase_intents: [slot], [collection]: workMissing ? [] : [work], ...extra,
  };
  const matches = (doc, filter) => Object.entries(filter).every(([key, value]) => {
    const current = key.split(".").reduce((data, prop) => data?.[prop], doc);
    if (value instanceof ObjectId) return value.equals(current);
    if (value?.$elemMatch) return current?.some((item) => matches(item, value.$elemMatch));
    if (Array.isArray(doc.history) && key === "history.status") return doc.history.some((item) => item.status === value);
    return current === value;
  });
  let reads = 0;
  const db = { collection(name) {
    return new Proxy({ find(filter, options) {
      assert.ok(options.projection && options.maxTimeMS === 200);
      assert.ok(!Object.keys(options.projection).some((key) => ["checkoutPayload", "niceApprovedRaw", "paymentInfo", "history"].includes(key)));
      return { limit(number) {
        assert.ok(number <= 2);
        return { async toArray() {
          reads++;
          return (rows[name] ?? []).filter((doc) => matches(doc, filter)).slice(0, number);
        } };
      } };
    } }, { get(target, key) {
      assert.ok(key in target, "Unexpected DB method " + String(key));
      return target[key];
    } });
  } };
  const calls = [];
  const lookup = (kind) => async (params) => {
    calls.push({ kind, params });
    assert.equal(params.apiBaseUrl, undefined);
    onLookup?.(session, work, slot);
    if (lookupError) throw lookupError;
    return raw;
  };
  const pg = new Proxy({ getNicePaymentByTid: lookup("tid"), getNicePaymentByOrderId: lookup("order") },
    { get(target, key) { assert.ok(key in target, "Unexpected PG method " + String(key)); return target[key]; } });
  const comparison = compile("lib/payments/nice/reconciliation-compare.ts", {
    "@/lib/date/kst": compile("lib/date/kst.ts"), "@/lib/date/payment-event-date": date,
    "@/lib/payments/nice/reconciliation": reconciliation, "@/lib/payments/nice/server": pg,
    "@/lib/payments/nice/reconciliation-recovery-policy": recoveryPolicy,
    "@/lib/payments/nice/stringing-attempt": compile("lib/payments/nice/stringing-attempt.ts", {
      "@/app/features/stringing-applications/lib/collection": {},
      "@/app/features/stringing-applications/lib/visitReservationGuard": {},
      "@/lib/date/payment-event-date": date,
      "@/lib/payments/toss/session": {},
    }),
    "@/lib/payments/nice/cancel-events": compile("lib/payments/nice/cancel-events.ts", { "@/lib/date/payment-event-date": date }),
  });
  const run = (selection = { sessionId: String(sessionId) }) => comparison.compareNiceReconciliation(db, selection);
  return { run, comparison, calls, db, work, session, get reads() { return reads; } };
}

test("승인·주문·재고 감사·포인트 기록을 정확히 대조하고 PG 원문을 반환하지 않는다", async (t) => {
  const product = new ObjectId();
  const f = fixture(t, {
    workFields: { pointsUsed: 500, comparisonItems: [{ kind: "product", id: product, quantity: 1 }] },
    extra: {
      product_stock_events: [{ orderId: String(workId), productId: product, reason: "order_created", changes: [{ axis: "total", delta: -1 }] }],
      points_transactions: [{ userId: owner, refKey: `order:${workId}:spend`, type: "spend_on_order", status: "confirmed", amount: -500 }],
    },
  });
  const res = await f.run();
  assert.equal(res.result, "approved_work_matched");
  assert.equal(res.work.points, "recorded");
  assert.equal(res.work.stock, "recorded");
  assert.equal(res.adminReviewRequired, false);
  assert.deepEqual(f.calls.map((call) => call.kind), ["tid"]);
  assert.doesNotMatch(JSON.stringify(res), /must-not-leak|fixture-secret|original-tid|cancel-id/);
});

test("승인됐지만 주문이 없거나 패키지 이용권·대여 교체 신청이 빠진 경우를 구분한다", async (t) => {
  await t.test("주문 미생성", async (sub) => {
    const f = fixture(sub, { workMissing: true });
    assert.equal((await f.run()).result, "approved_work_missing");
    assert.equal(f.calls.length, 1);
  });
  await t.test("패키지 이용권", async (sub) => {
    const f = fixture(sub, { flowType: "package_order" });
    assert.equal((await f.run()).result, "approved_work_partial");
  });
  await t.test("대여 연결 신청", async (sub) => {
    const f = fixture(sub, { flowType: "rental_order", sessionFields: { rentalPayload: { stringing: { requested: true } } } });
    assert.equal((await f.run()).result, "approved_work_partial");
  });
});

test("개인결제 완료 이력과 대상 단위 승인 선점을 대조한다", async (t) => {
  const testPayment = fixture(t, {
    flowType: "private_payment",
    sessionFields: { privatePaymentId: String(workId), nicePurchaseIntent: undefined },
    workFields: { history: [{ status: "결제완료", description: "must-not-leak" }], amount: total },
  });
  const matched = await testPayment.run();
  assert.equal(matched.result, "approved_work_matched");
  assert.equal(matched.work.completionHistory, "recorded");
  assert.doesNotMatch(JSON.stringify(matched), /must-not-leak/);
  testPayment.work.approvalClaim = { sessionId: new ObjectId(), orderId, tid, amount: total };
  assert.equal((await testPayment.run()).result, "claim_owner_mismatch");
  assert.equal(testPayment.calls.length, 1);
});

test("전체 취소, 부분 취소, 보증금 부분 반환 및 과거 전체 취소 오표기를 구분한다", async (t) => {
  const canceledLocal = { status: "canceled", paymentStatus: "결제취소", cancelRequest: { status: "approved" } };
  await t.test("잔액 0원", async (sub) => {
    const f = fixture(sub, { flowType: "rental_order", raw: rawCanceled(), workFields: canceledLocal });
    f.work.paymentInfo.status = "canceled";
    const result = await f.run();
    assert.equal(result.result, "full_cancel_work_matched");
    assert.equal(result.pg.balance, 0);
    assert.equal(result.pg.canceledTotal, total);
  });
  await t.test("PG 전체 취소, 내부 예약은 결제 완료", async (sub) => {
    assert.equal((await fixture(sub, { flowType: "rental_order", raw: rawCanceled() }).run()).result, "full_cancel_work_mismatch");
  });
  await t.test("이력 없는 전체 취소", async (sub) => {
    assert.equal((await fixture(sub, { raw: { ...rawCanceled(), cancels: undefined } }).run()).result, "pg_unconfirmed");
  });
  await t.test("보증금 부분 반환", async (sub) => {
    const f = fixture(sub, { flowType: "rental_order", raw: rawCanceled({ full: false }),
      workFields: { status: "returned", paymentStatus: "부분취소", depositRefundedAt: now, amount: { deposit: 5000 } } });
    f.work.paymentInfo.depositRefund = { status: "completed", provider: "nicepay", pgStatus: "partialcanceled",
      pgBalanceAmount: 10000, tid, amount: 5000 };
    const result = await f.run();
    assert.equal(result.result, "partial_cancel_matched");
    assert.equal(result.work.deposit, "matched");
    assert.equal(result.pg.balance, 10000);
  });
  await t.test("부분 취소를 전체 취소로 기록한 거래", async (sub) => {
    const f = fixture(sub, { flowType: "rental_order", raw: rawCanceled({ full: false }), workFields: canceledLocal });
    assert.equal((await f.run()).result, "partial_cancel_work_mismatch");
  });
});

test("거래 식별자·원금 불일치 및 내부 선점 충돌을 차단한다", async (t) => {
  for (const wrong of [{ tid: "other" }, { orderId: "other" }, { amount: "9999" }]) {
    await t.test(Object.keys(wrong)[0], async (sub) => {
      const f = fixture(sub, { raw: { ...rawPaid, ...wrong } });
      assert.equal((await f.run()).result, "transaction_mismatch");
      assert.equal(f.calls.length, 1);
    });
  }
  await t.test("선점 불일치", async (sub) => {
    const f = fixture(sub, { slotFields: { claim: { sessionId: new ObjectId(), orderId, tid } } });
    assert.equal((await f.run()).result, "claim_owner_mismatch");
    assert.equal(f.calls.length, 0);
  });
  await t.test("요청 이후 기록 변경", async (sub) => {
    const f = fixture(sub, { onLookup: (session) => { session.updatedAt = new Date(now.getTime() + 1000); } });
    assert.deepEqual((await f.run()).reasons, ["selection_changed"]);
    assert.equal(f.calls.length, 1);
  });
  await t.test("업무 ID로 저장된 세션 연결", async (sub) => {
    const f = fixture(sub, { workFields: { comparisonItems: [] } });
    const result = await f.run({ workId: String(workId), flow: "checkout_order" });
    assert.equal(result.result, "approved_work_matched");
    assert.equal(result.work.stock, "unconfirmed");
    assert.equal(result.adminReviewRequired, true);
    assert.equal(f.calls.length, 1);
  });
});

test("불명확한 ready 거래와 TID 없는 주문번호 조회를 보수적으로 처리한다", async (t) => {
  await t.test("승인 불명확 ready 거래", async (sub) => {
    const f = fixture(sub, { flowType: "rental_order", sessionFields: { status: "ready" }, workMissing: true });
    assert.equal((await f.run()).result, "approved_work_missing");
    assert.deepEqual(f.calls.map((call) => call.kind), ["tid"]);
  });
  await t.test("서버에 준비 주문일이 없음", async (sub) => {
    const f = fixture(sub, { sessionFields: { paymentKey: undefined, nicePrepared: undefined }, workMissing: true, slotFields: { state: "ready", claim: undefined } });
    assert.deepEqual((await f.run()).reasons, ["order_date_unconfirmed"]);
    assert.equal(f.calls.length, 0);
  });
  await t.test("검증된 준비일", async (sub) => {
    const f = fixture(sub, { sessionFields: { paymentKey: undefined }, workMissing: true, slotFields: { state: "ready", claim: undefined } });
    assert.equal((await f.run()).result, "approved_work_missing");
    assert.equal(f.calls[0].kind, "order");
    assert.equal(f.calls[0].params.orderDate, "20260724");
  });
  await t.test("저장된 확정 거절과 서명된 PG 실패 기록이 함께 확인됨", async (sub) => {
    const ediDate = now.toISOString();
    const signature = createHash("sha256").update(tid + total + ediDate + "fixture-secret").digest("hex");
    const f = fixture(sub, { raw: { ...rawPaid, status: "failed", ediDate, failedAt: ediDate, signature },
      sessionFields: { status: "failed", failureCode: "APPROVE_FAILED", failureStage: "approve_payment",
        niceApprovalEvidence: { resultCode: "9999" } },
      workMissing: true, slotFields: { state: "ready", claim: undefined } });
    const result = await f.run();
    assert.equal(result.result, "verified_declined");
    assert.equal(result.pg.failedAt, ediDate);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(signature));
  });
  await t.test("근거 없는 실패 상태", async (sub) => {
    const result = await fixture(sub, { raw: { ...rawPaid, status: "failed" } }).run();
    assert.deepEqual(result.reasons, ["decline_evidence_unavailable"]);
  });
});

test("PG 타임아웃과 오류는 미확정 상태로 남긴다", async (t) => {
  for (const kind of ["timeout", "provider_business"]) {
    await t.test(kind, async (sub) => {
      const f = fixture(sub, { lookupError: Object.assign(new Error("must-not-leak"), { operation: "lookup", kind }) });
      const result = await f.run();
      assert.equal(result.result, "pg_unconfirmed");
      assert.deepEqual(result.reasons, [`pg_${kind}`]);
      assert.equal(f.calls.length, 1);
      assert.doesNotMatch(JSON.stringify(result), /must-not-leak/);
    });
  }
});

test("관리자 인증·CSRF·요청 입력·Demo 차단과 응답 캐시 방지를 검증한다", async (t) => {
  const f = fixture(t, { demo: true });
  let role = 401;
  let csrf = false;
  const { POST } = compile("app/api/admin/payments/nice/reconciliation/compare/route.ts", {
    "next/server": { NextResponse: Response },
    "../read-json": compile("app/api/admin/payments/nice/reconciliation/read-json.ts"),
    "@/lib/admin.guard": { requireAdmin: async (_req, options) => {
      assert.equal(options.readOnly, true);
      return role === 200 ? { ok: true, db: f.db } : { ok: false, res: new Response(null, { status: role }) };
    } },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => csrf ? { ok: true } : { ok: false, res: new Response(null, { status: 403 }) } },
    "@/lib/payments/nice/reconciliation": reconciliation,
    "@/lib/payments/nice/reconciliation-compare": f.comparison,
  });
  const request = (data) => POST(new Request("https://example.invalid/compare", { method: "POST", body: JSON.stringify(data) }));
  const input = { sessionId: String(sessionId) };
  assert.equal((await request(input)).status, 401);
  role = 403;
  assert.equal((await request(input)).status, 403);
  role = 200;
  assert.equal((await request(input)).status, 403);
  csrf = true;
  assert.equal((await request({ ...input, tid, orderId, amount: total, apiBaseUrl: "https://example.invalid" })).status, 400);
  assert.equal((await request({ sessionId: "x".repeat(2048) })).status, 400);
  const response = await request(input);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual((await response.json()).reasons, ["demo_lookup_disabled"]);
  assert.deepEqual([f.reads, f.calls.length], [0, 0]);
});

test("현재 PG 전체 취소와 저장된 재승인 차단 근거가 함께 확인될 때만 복구를 제시한다", async (t) => {
  const sessionFields = {
    status: "approve_succeeded_auto_cancel_succeeded", failureStage: "create_order_after_approve",
    failureCode: "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
    niceAutoCancel: { status: "succeeded", resultCode: "0000", attemptedAt: now },
    confirmedPaymentSummary: { orderId, totalAmount: total }, niceApprovalEvidence: { resultCode: "0000" },
  };
  for (const [name, raw, expected, flowType] of [
    ["전체 취소", rawCanceled(), "release_full_cancel_claim", "checkout_order"],
    ["부분 취소", rawCanceled({ full: false }), undefined, "checkout_order"],
    ["대여 전체 취소", rawCanceled(), undefined, "rental_order"],
    ["TID 불일치", { ...rawCanceled(), tid: "other" }, undefined, "checkout_order"],
  ]) {
    await t.test(name, async (sub) => {
      const f = fixture(sub, { raw, workMissing: true, sessionFields, flowType });
      assert.equal((await f.run()).recovery?.action, expected);
    });
  }
});
