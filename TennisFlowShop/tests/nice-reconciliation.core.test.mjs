import assert from "node:assert/strict";
import test from "node:test";
import { ObjectId } from "mongodb";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const now = new Date("2026-07-24T12:00:00Z");
const earlier = new Date("2026-07-24T10:00:00Z");
const later = new Date("2026-07-24T11:59:30Z");
const date = compileTsModule("lib/date/payment-event-date.ts");
const orderRecovery = compileTsModule("app/features/orders/api/order-recovery.ts");
const reconciliationPath = "lib/payments/nice/reconciliation.ts";
const reconciliation = compileTsModule(reconciliationPath, {
  "@/app/features/orders/api/order-recovery": orderRecovery,
  "@/lib/orders/cancel-finalization": compileTsModule("lib/orders/cancel-finalization.ts"),
  "@/lib/payments/nice/cancel-events": compileTsModule("lib/payments/nice/cancel-events.ts", { "@/lib/date/payment-event-date": date }),
  "@/lib/payments/nice/server": new Proxy({ NICE_PAYMENT_CLAIM_LEASE_MS: 300_000 }, {
    get: (target, name) => {
      if (!(name in target)) assert.fail("PG 함수 사용");
      return target[name];
    },
  }),
  "@/lib/payments/nice/session-evidence": compileTsModule("lib/payments/nice/session-evidence.ts", { "@/lib/date/payment-event-date": date }),
});
const list = (db, query = "") => reconciliation.listNiceReconciliation(
  db, reconciliation.parseNiceReconciliationQuery(new URLSearchParams(query), now),
);
const userId = new ObjectId();
const workId = new ObjectId();
const evidence = { resultCode: "0000" };
const binding = { scope: "fixture-scope", revision: new ObjectId("688230000000000000000001").toHexString() };

function session(fields = {}) {
  return {
    _id: new ObjectId(), provider: "nicepay", flowType: "checkout_order", amount: 10000, niceOrderId: "pg-order",
    userId: String(userId), paymentKey: "pg-tid", status: "processing", processingStartedAt: earlier,
    createdAt: earlier, updatedAt: earlier, nicePurchaseIntent: binding, ...fields,
  };
}
function work(fields = {}) {
  return {
    _id: workId, userId, idemKey: "nice:pg-order", createdAt: earlier, updatedAt: earlier,
    paymentStatus: "결제완료", paymentInfo: {
      provider: "nicepay", tid: "pg-tid", total: 10000,
      rawSummary: { orderId: "pg-order", totalAmount: 10000 },
    }, ...fields,
  };
}
const claimFor = (session) => ({ sessionId: session._id, orderId: session.niceOrderId, tid: session.paymentKey });
const intentFor = (session, fields = {}) => ({
  _id: binding.scope, revision: binding.revision, amount: session.amount, state: "claimed", claim: claimFor(session), ...fields,
});

function fixture(collections = {}, timeouts = []) {
  const reads = [];
  const valueAt = (doc, field) => field.split(".").reduce((value, segment) => value?.[segment], doc);
  const matches = (doc, filter) => Object.entries(filter).every(([field, want]) => {
    const got = valueAt(doc, field);
    if (want instanceof ObjectId) return want.equals(got);
    if (want && typeof want === "object") return Object.entries(want).every(([op, value]) =>
      op === "$lt" ? String(got) < String(value) : op === "$lte" ? String(got) <= String(value)
        : op === "$gte" ? String(got) >= String(value) : assert.fail(op));
    return got === want;
  });
  const db = { collection(name) {
    return new Proxy({
      find(filter, options) {
        assert.ok(options.projection && options.maxTimeMS <= 200);
        assert.ok(!Object.keys(options.projection).some((key) => ["niceApprovedRaw", "checkoutPayload", "paymentInfo", "fingerprint", "refundAccount"].includes(key)));
        const rows = (collections[name] ?? []).filter((doc) => matches(doc, filter));
        let maximum = Infinity;
        const cursor = {
          sort(spec) {
            assert.deepEqual(spec, { _id: -1 });
            assert.equal(options.hint, "_id_");
            rows.sort((a, b) => String(b._id).localeCompare(String(a._id)));
            return cursor;
          },
          limit(limit) {
            assert.ok(limit <= 30);
            maximum = limit;
            return cursor;
          },
          async toArray() {
            assert.ok(maximum <= 30);
            reads.push(name);
            if (timeouts.includes(name) && !options.hint) throw Object.assign(new Error("lookup timed out"), { code: 50 });
            // Intentionally return extra fields to exercise the DTO boundary as well as the projection.
            return rows.slice(0, maximum);
          },
        };
        return cursor;
      },
      async findOne(filter, { projection }) {
        assert.equal(name, "users");
        assert.ok(projection.role);
        reads.push(name);
        return (collections.users ?? []).find((doc) => matches(doc, filter)) ?? null;
      },
    }, {
      get(target, name) {
        if (!(name in target)) assert.fail("Unexpected DB method: " + String(name));
        return target[name];
      },
    });
  } };
  return { db, reads };
}

test("승인 결과 불명과 잔존 선점을 거래 한 건으로 반환하고 민감정보를 제외한다", async () => {
  const row = session({ checkoutPayload: { refundAccount: "SECRET", email: "SECRET" }, niceOrderReturnProof: "SECRET" });
  const slot = intentFor(row, { fingerprint: "SECRET" });
  const { db } = fixture({ toss_payment_sessions: [row], nice_purchase_intents: [slot] });
  const page = await list(db);
  assert.equal(page.items.length, 1);
  assert.deepEqual(page.items[0].reasons, ["approval_unknown", "claim_stale"]);
  assert.equal(page.items[0].claim, "matched");
  assert.equal(page.items[0].pgLookupRequired, true);
  assert.doesNotMatch(JSON.stringify(page), /SECRET|fixture-scope/);
});

test("업무 미반영, 업무 기록만 존재, 선점 소유권 불일치를 별도로 식별한다", async () => {
  const approved = session({ niceApprovalEvidence: evidence });
  const slot = intentFor(approved, { claim: { ...claimFor(approved), amount: 10000, tid: "wrong-tid" } });
  let page = await list(fixture({ toss_payment_sessions: [approved], nice_purchase_intents: [slot] }).db);
  assert.deepEqual(page.items[0].reasons, ["approved_work_missing", "claim_owner_mismatch", "claim_stale"]);
  page = await list(fixture({ toss_payment_sessions: [approved], orders: [work()], nice_purchase_intents: [intentFor(approved, { state: "completed" })] }).db);
  assert.equal(page.items.length, 1);
  assert.deepEqual(page.items[0].reasons, ["session_completion_pending"]);
  assert.equal(page.items[0].workId, String(workId));
  assert.equal(page.items[0].pgLookupRequired, false);
});

test("패키지 이용권 누락과 대여 교체 신청 불일치를 실제 연결 키로 확인한다", async () => {
  for (const [flow, collection, extra, reason] of [
    ["package_order", "packageOrders", { packageInfo: { id: "pack", sessions: 3 }, meta: { niceOrderId: "pg-order" } }, "package_pass_missing"],
    ["rental_order", "rental_orders", { stringing: { requested: true }, isStringServiceApplied: true, stringingApplicationId: new ObjectId().toHexString() }, "rental_application_mismatch"],
  ]) {
    const row = session({ flowType: flow, mongoOrderId: String(workId), status: "approved", niceApprovalEvidence: evidence });
    const result = await list(fixture({ toss_payment_sessions: [row], [collection]: [work(extra)] }).db);
    assert.equal(result.items.length, 1);
    assert.deepEqual(result.items[0].reasons, [reason]);
  }
});

test("과거 대여 옵션 누락은 승인과 주문 미생성 증거가 있는 대사 후보로만 표시한다", async () => {
  const product = new ObjectId();
  const row = session({ flowType: "rental_order", niceApprovalEvidence: evidence,
    rentalPayload: { stringing: { requested: true, stringId: String(product) } } });
  const result = await list(fixture({ toss_payment_sessions: [row], nice_purchase_intents: [intentFor(row)],
    products: [{ _id: product, gaugeInventories: [{ value: "1.25" }] }] }).db);
  assert.equal(result.items.length, 1);
  assert.ok(result.items[0].reasons.includes("rental_stringing_selection_unconfirmed"));
  assert.ok(result.items[0].reasons.includes("approved_work_missing"));
  assert.equal(result.items[0].pgLookupRequired, true);
  assert.doesNotMatch(JSON.stringify(result.items), /1\.25/);
});

test("정상 준비, 진행 중, 승인 없이 종료된 시도, 확정 거절 및 이전 revision 완료를 제외한다", async () => {
  const rows = [
    session({ status: "ready", paymentKey: undefined, processingStartedAt: undefined, niceOrderId: "ready" }), session({ status: "failed", niceOrderId: "failed", paymentKey: undefined }),
    session({ status: "declined", niceOrderId: "declined" }), session({ processingStartedAt: later, niceOrderId: "processing" }),
    session({ status: "approved", mongoOrderId: String(workId), niceApprovalEvidence: evidence }),
  ];
  const slot = intentFor(rows.at(-1), { state: "completed", revision: "new-revision" });
  const result = await list(fixture({ toss_payment_sessions: rows, orders: [work()], nice_purchase_intents: [slot] }).db);
  assert.deepEqual(result.items, []);
});

test("대여·패키지 ready 세션의 거래 근거가 있으면 승인 확인 대상으로 분류한다", async () => {
  for (const flowType of ["rental_order", "package_order"]) {
    for (const approvalFields of [{ paymentKey: "pg-tid" }, { niceApprovalEvidence: evidence }]) {
      const row = session({ flowType, status: "ready", createdAt: later, updatedAt: later,
        paymentKey: undefined, processingStartedAt: undefined, ...approvalFields });
      const slot = intentFor(row, { state: "ready" });
      const result = await list(fixture({ toss_payment_sessions: [row], nice_purchase_intents: [slot] }).db);
      assert.equal(result.items.length, 1);
      assert.equal(result.items[0].sessionId, String(row._id));
      assert.equal(result.items[0].sessionStatus, "ready");
      assert.equal(result.items[0].approval, "unconfirmed");
      assert.deepEqual(result.items[0].reasons, ["approval_unknown"]);
      assert.equal(result.items[0].pgLookupRequired, true);
    }
  }
});

test("자동 취소 불확실성과 취소 결과 저장 후 잔존 선점을 구분한다", async () => {
  const bad = session({ status: "approve_succeeded_auto_cancel_failed", niceAutoCancel: { status: "failed" } });
  assert.ok((await list(fixture({ toss_payment_sessions: [bad] }).db)).items[0].reasons.includes("cancel_unknown"));

  const done = session({ status: "approve_succeeded_auto_cancel_succeeded", niceAutoCancel: { status: "succeeded" } });
  assert.deepEqual((await list(fixture({ toss_payment_sessions: [done], nice_purchase_intents: [intentFor(done)] }).db)).items[0].reasons, ["claim_remaining_after_cancel"]);
  assert.deepEqual((await list(fixture({ toss_payment_sessions: [done], nice_purchase_intents: [intentFor(done, { state: "ready" })] }).db)).items, []);
});

test("검증된 전체 취소와 정상 보증금 반환은 제외하고 과거 근거 부족과 업무 불일치를 표시한다", async () => {
  const row = session({ flowType: "rental_order", mongoOrderId: String(workId), status: "approved", niceApprovalEvidence: evidence });
  const order = work({ status: "canceled", paymentStatus: "결제취소", cancelRequest: { status: "approved" } });
  order.paymentInfo.status = "canceled";
  order.paymentInfo.niceSync = {
    pgStatus: "canceled", originalOrderId: "pg-order", originalTid: "pg-tid",
    cancelHistory: { version: 1, verified: true, originalAmount: 10000, balanceAmount: 0,
      events: [{ id: "a".repeat(64), amount: 10000, canceledAt: earlier.toISOString() }] },
  };
  const get = () => list(fixture({ toss_payment_sessions: [row], rental_orders: [order] }).db);
  assert.deepEqual((await get()).items, []);
  order.status = "paid";
  assert.deepEqual((await get()).items[0].reasons, ["cancel_work_mismatch"]);
  delete order.paymentInfo.niceSync.cancelHistory;
  assert.deepEqual((await get()).items[0].reasons, ["cancel_evidence_missing"]);

  order.status = "returned";
  order.paymentStatus = "부분취소";
  order.amount = { deposit: 5000 };
  order.depositRefundedAt = earlier.toISOString();
  order.paymentInfo.status = "partialcanceled";
  delete order.paymentInfo.niceSync;
  order.paymentInfo.depositRefund = { provider: "nicepay", tid: "pg-tid", status: "completed",
    pgStatus: "partialcanceled", amount: 5000, pgBalanceAmount: 5000 };
  assert.deepEqual((await get()).items, []);
  order.paymentInfo.depositRefund.pgBalanceAmount = 0;
  assert.deepEqual((await get()).items[0].reasons, ["deposit_mismatch"]);
});

test("근거가 부족한 개인결제 선점과 소유자가 다른 업무 기록을 합치지 않는다", async () => {
  const row = session({ mongoOrderId: String(workId), niceApprovalEvidence: evidence });
  const differentOwner = work({ userId: new ObjectId() });
  const payment = work({ _id: new ObjectId(), paymentStatus: "결제대기",
    approvalClaim: { ...claimFor(row), sessionId: new ObjectId(), amount: 10000, claimedAt: earlier } });
  const result = await list(fixture({ toss_payment_sessions: [row], orders: [differentOwner], privatePayments: [payment] }).db);
  const candidate = result.items.find((item) => item.sessionId === String(row._id));
  assert.equal(candidate.workId, null);
  assert.ok(candidate.reasons.includes("identity_unconfirmed"));
  const orphan = result.items.find((item) => item.flow === "private_payment");
  assert.equal(orphan.sessionId, null);
  assert.ok(orphan.reasons.includes("private_claim_conflict"));
});

test("필터와 불투명 커서, 빈 페이지의 조회 한도, 조회 시간 초과 범위를 표시한다", async (t) => {
  t.mock.method(Date, "now", () => now.getTime());
  const old = process.env.ORDER_ACCESS_TOKEN_SECRET;
  process.env.ORDER_ACCESS_TOKEN_SECRET = "fixture-cursor-secret";
  t.after(() => {
    if (old === undefined) delete process.env.ORDER_ACCESS_TOKEN_SECRET;
    else process.env.ORDER_ACCESS_TOKEN_SECRET = old;
  });
  const rows = Array.from({ length: 32 }, () => session({ status: "ready", paymentKey: undefined, processingStartedAt: undefined, _id: new ObjectId("7a000000" + new ObjectId().toHexString().slice(8)) }));
  const first = session({ _id: new ObjectId("690000000000000000000001"), niceOrderId: "first", flowType: "racket_order" });
  const second = session({ _id: new ObjectId("690000000000000000000002"), niceOrderId: "second", flowType: "racket_order" });
  const { db } = fixture({ toss_payment_sessions: [first, second, ...rows] });
  const q = "flow=racket_order&reason=approval_unknown&from=2026-07-24&to=2026-07-24&limit=1";
  const blocked = await list(db, q);
  assert.deepEqual(blocked.items, []);
  assert.equal(blocked.coverage.scanned, 30);
  assert.equal(blocked.coverage.hasMoreToScan, true);
  const a = await list(db, q + "&cursor=" + blocked.nextCursor);
  const b = await list(db, q + "&cursor=" + a.nextCursor);
  assert.notEqual(a.items[0].id, b.items[0].id);
  assert.throws(() => reconciliation.parseNiceReconciliationQuery(new URLSearchParams("limit=999")), /INVALID_QUERY/);
  assert.throws(() => reconciliation.parseNiceReconciliationQuery(new URLSearchParams("limit=2&cursor=" + a.nextCursor)), /INVALID_QUERY/);
  const slow = session({ flowType: "package_order", niceApprovalEvidence: evidence });
  const timeout = await list(fixture({ toss_payment_sessions: [slow] }, ["packageOrders"]).db, "reason=cancel_unknown");
  assert.equal(timeout.coverage.lookupLimited, true);
});

test("실제 관리자 가드는 인증·권한을 확인하고 인덱스 초기화가 없는 읽기 연결을 사용한다", async () => {
  const admin = { _id: userId, role: "admin" };
  const other = { _id: new ObjectId(), role: "user" };
  const { db, reads } = fixture({ users: [admin, other] });
  let token;
  const guard = compileTsModule("lib/admin.guard.ts", {
    "next/server": { NextResponse: Response },
    "next/headers": { cookies: async () => ({ get: () => token ? { value: token } : undefined }) },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => db }), getDb: () => assert.fail("인덱스 초기화 호출") },
    "@/lib/auth.utils": { verifyAccessToken: (sub) => ({ sub }) },
    "@/lib/admin/roles": compileTsModule("lib/admin/roles.ts"),
  });
  const { GET } = compileTsModule("app/api/admin/payments/nice/reconciliation/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/admin.guard": guard,
    ["@/" + reconciliationPath.slice(0, -3)]: reconciliation,
  });
  const call = (query = "") => GET(new Request("https://example.invalid/reconciliation" + query));
  assert.equal((await call()).status, 401);
  assert.deepEqual(reads, []);
  token = String(other._id);
  assert.equal((await call()).status, 403);
  assert.deepEqual(reads, ["users"]);
  token = String(admin._id);
  assert.equal((await call("?reason=invalid")).status, 400);
  const response = await call();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual((await response.json()).items, []);
});
