import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const sessionPath = "lib/payments/toss/session.ts";
const { ensureTossPaymentSessionIndexes, tossPaymentSessions } = compileTsModule(sessionPath);
const { STRINGING_NICE_HOLD_MS } = compileTsModule("app/features/stringing-applications/lib/slotEngine.ts");
const expectedIndexes = [
  [{ tossOrderId: 1 }, { unique: true, sparse: true }],
  [{ niceOrderId: 1 }, { unique: true, sparse: true }],
];

function fixture(t) {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected live fetch"); });
  const collection = {
    createIndex: t.mock.fn(async () => "mock-index"),
    dropIndex: t.mock.fn(),
    dropIndexes: t.mock.fn(),
  };
  const db = {
    collection: t.mock.fn(() => collection),
    command: t.mock.fn(),
    dropCollection: t.mock.fn(),
  };
  return { db, collection };
}

for (const repetitions of [1, 3]) {
  test(`index ensure called ${repetitions} time(s) preserves only the two unique sparse indexes`, async (t) => {
    const { db, collection } = fixture(t);
    for (let i = 0; i < repetitions; i++) await ensureTossPaymentSessionIndexes(db);
    const requests = collection.createIndex.mock.calls.map(({ arguments: args }) => args);
    assert.deepEqual(requests, Array.from({ length: repetitions }, () => expectedIndexes).flat());
    assert.equal(requests.filter(([keys, options]) => "expiresAt" in keys || "expireAfterSeconds" in options).length, 0);
    assert.equal(collection.dropIndex.mock.callCount(), 0);
    assert.equal(collection.dropIndexes.mock.callCount(), 0);
    assert.equal(db.command.mock.callCount(), 0);
    assert.equal(db.dropCollection.mock.callCount(), 0);
    for (const call of db.collection.mock.calls) assert.deepEqual(call.arguments, ["toss_payment_sessions"]);
  });
}

test("tossPaymentSessions returns the existing shared collection", (t) => {
  const { db, collection } = fixture(t);
  assert.equal(tossPaymentSessions(db), collection);
  assert.deepEqual(db.collection.mock.calls[0].arguments, ["toss_payment_sessions"]);
  assert.equal(collection.createIndex.mock.callCount(), 0);
});

function sourceFile(path) {
  return ts.createSourceFile(path, readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
}

test("shared session expiresAt remains a required Date", () => {
  const source = sourceFile(sessionPath);
  const session = source.statements.find((node) => ts.isTypeAliasDeclaration(node) && node.name.text === "TossPaymentSession");
  const expiresAt = session.type.members.find((node) => node.name?.getText(source) === "expiresAt");
  assert.equal(expiresAt.questionToken, undefined);
  assert.equal(expiresAt.type.getText(source), "Date");
});

for (const flow of ["", "package/", "racket/", "rental/", "stringing/", "private-payment/"]) {
  test(`NICE ${flow || "checkout/"}prepare retains a 30-minute payment window`, () => {
    const source = sourceFile(`app/api/payments/nice/${flow}prepare/route.ts`);
    const initializers = [];
    function visit(node) {
      if (ts.isPropertyAssignment(node) && node.name.getText(source) === "expiresAt") initializers.push(node.initializer);
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === "expiresAt" && node.initializer) initializers.push(node.initializer);
      ts.forEachChild(node, visit);
    }
    visit(source);
    assert.equal(initializers.length, 1);
    // Evaluate only the expiry expression; no route, provider or database is executed.
    const now = new Date("2026-01-01T00:00:00Z");
    const expiresAt = runInNewContext(initializers[0].getText(source), { now, STRINGING_NICE_HOLD_MS });
    assert.equal(expiresAt.getTime() - now.getTime(), 30 * 60 * 1000);
  });
}

test("NICE 세션에는 복구에 필요한 승인 결과와 시각만 저장한다", () => {
  const { niceSessionApprovalEvidence, hasNiceSessionApprovalEvidence } = compileTsModule(
    "lib/payments/nice/session-evidence.ts",
    { "@/lib/date/payment-event-date": compileTsModule("lib/date/payment-event-date.ts") },
  );
  const evidence = niceSessionApprovalEvidence({
    ResultCode: "0000", paidAt: "2026-01-01T09:00:00+0900",
    authToken: "synthetic-token", signature: "synthetic-signature",
    cardNumber: "synthetic-card", buyerEmail: "fixture@example.invalid",
  });
  assert.deepEqual(Object.keys(evidence), ["resultCode", "approvedAt"]);
  assert.equal(evidence.approvedAt.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(hasNiceSessionApprovalEvidence({ niceApprovalEvidence: evidence, paymentKey: "fixture-tid" }), true);
  assert.equal(hasNiceSessionApprovalEvidence({ niceApprovalEvidence: evidence }), false);
  assert.equal(hasNiceSessionApprovalEvidence({ niceApprovedRaw: { ResultCode: "0000" } }), true);
  assert.equal(hasNiceSessionApprovalEvidence({
    niceApprovalEvidence: { resultCode: null }, niceApprovedRaw: { resultCode: "0000" },
  }), false);
  assert.equal(niceSessionApprovalEvidence({ resultCode: "unknown result", paidAt: "2026-01-01" }).approvedAt, undefined);
});

test("NICE Return은 원본을 쓰지 않으며 상품 복구는 기존 주문을 조회한다", () => {
  for (const flow of ["", "package/", "racket/", "rental/", "stringing/", "private-payment/"]) {
    const source = sourceFile(`app/api/payments/nice/${flow}return/route.ts`).text;
    assert.doesNotMatch(source, /nice(?:Auth|Approved)Raw\s*:/);
    if (flow !== "stringing/") {
      assert.match(source, /status: "processing"[^\n]*\n[^\n]*paymentKey: tid/);
      assert.match(source, /niceApprovalEvidence: niceSessionApprovalEvidence/);
    }
    if (!flow) {
      assert.match(source, /hasNiceSessionApprovalEvidence\(latest\)/);
      assert.match(source, /recoverApprovedNiceOrder\(db, session, returnProof\)/);
      assert.match(source, /let approvedRaw = session\.niceApprovedRaw/);
    }
  }
});

test("상품 Return은 승인 근거·소유자·거래가 일치할 때만 복구하고 새 승인을 요청하지 않는다", async () => {
  const mongoOrderId = "66b111111111111111111111";
  const userId = "66b222222222222222222222";
  const paymentKey = "fixture-tid";
  const order = {
    _id: mongoOrderId, userId, paymentStatus: "결제완료",
    paymentInfo: { provider: "nicepay", tid: paymentKey, rawSummary: { orderId: "fixture", totalAmount: 12000 } },
  };
  const legacyOrder = {
    ...order, totalPrice: 12000,
    paymentInfo: { provider: "nicepay", tid: paymentKey, total: 12000, rawSummary: { orderId: "fixture" } },
  };
  const approved = { status: "approved", mongoOrderId, niceApprovalEvidence: { resultCode: "0000" } };
  const evidenceModule = compileTsModule("lib/payments/nice/session-evidence.ts", {
    "@/lib/date/payment-event-date": compileTsModule("lib/date/payment-event-date.ts"),
  });
  const recoveryPath = "app/features/orders/api/order-recovery";
  const recoveryModule = compileTsModule(`${recoveryPath}.ts`);
  for (const [evidence, savedOrder, cookieUser, expected] of [
    [{ status: "processing", niceApprovalEvidence: { resultCode: "0000" } }, order, userId, "success"],
    [{ status: "processing", niceApprovedRaw: { resultCode: "0000" } }, order, userId, "success"],
    [{ status: "approved", mongoOrderId, niceApprovalEvidence: { resultCode: "0000" } },
      { ...order, userId: mongoOrderId }, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [{ status: "approved", mongoOrderId, niceApprovalEvidence: { resultCode: "0000" } },
      { ...order, paymentInfo: { ...order.paymentInfo, tid: "different-tid" } }, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [{ status: "approved", mongoOrderId, niceApprovalEvidence: { resultCode: "0000" } },
      order, mongoOrderId, "NICE_PAYMENT_STATE_CONFLICT"],
    [approved, legacyOrder, userId, "success"],
    [approved, { ...legacyOrder, userId: null }, "guest-access", "success"],
    [approved, { ...legacyOrder, userId: null }, "other-guest", "NICE_PAYMENT_STATE_CONFLICT"],
    [approved, { ...legacyOrder, _id: userId }, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [approved, { ...legacyOrder, totalPrice: undefined }, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [approved, { ...legacyOrder, totalPrice: 13000 }, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [approved, { ...order, totalPrice: 13000 }, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [approved, { ...legacyOrder, paymentInfo: { ...legacyOrder.paymentInfo, rawSummary: { orderId: "fixture", totalAmount: null } } }, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [approved, { ...legacyOrder, paymentInfo: { ...legacyOrder.paymentInfo, rawSummary: { orderId: "another-order" } } }, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [{ ...approved, niceApprovalEvidence: undefined }, legacyOrder, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [{ ...approved, confirmedPaymentSummary: { orderId: "fixture", totalAmount: 13000 } }, legacyOrder, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [approved, { ...legacyOrder, paymentStatus: "부분취소" }, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [approved, { ...legacyOrder, paymentStatus: "환불완료" }, userId, "NICE_PAYMENT_STATE_CONFLICT"],
    [{ status: "ready", expiresAt: new Date(0) }, order, userId, "SESSION_EXPIRED"],
  ]) {
    const updates = [];
    const col = {
      findOne: async () => ({
        _id: mongoOrderId, provider: "nicepay", flowType: "checkout_order",
        niceOrderId: "fixture", userId: cookieUser.endsWith("guest") || cookieUser === "guest-access" ? null : userId, paymentKey, amount: 12000, ...evidence,
      }),
      updateOne: async (...args) => { updates.push(args); return { matchedCount: 1 }; },
      findOneAndUpdate: () => assert.fail("만료나 기존 승인에서 새 승인을 선점할 수 없습니다."),
    };
    const db = { collection: () => ({
      findOne: async (filter) => {
        assert.deepEqual(filter, { idemKey: "nice:fixture" });
        return savedOrder;
      },
    }) };
    const auth = { verifyAccessToken: (token) => ({ sub: token }), signOrderAccessToken: () => "guest-token" };
    const headers = { cookies: async () => ({ get: () => ({ value: cookieUser }) }) };
    const returnModule = compileTsModule("lib/payments/nice/order-return-recovery.ts", {
      [`@/${recoveryPath}`]: recoveryModule,
      "@/lib/auth.utils": auth,
      "@/lib/auth/guest-resource-access.server": { hasGuestOrderRecoveryCookieAccess: (_cookies, id) => cookieUser === "guest-access" && id === mongoOrderId },
      "@/lib/payments/nice/session-evidence": evidenceModule,
      "next/headers": headers,
    });
    const { GET } = compileTsModule("app/api/payments/nice/return/route.ts", {
      [`@/${recoveryPath}`]: recoveryModule,
      "@/lib/payments/nice/order-return-recovery": returnModule,
      "@/lib/payments/nice/stringing-attempt": {},
      "@/lib/payments/nice/session-evidence": evidenceModule,
      "@/app/features/orders/api/handlers": { createOrder: () => assert.fail("새 주문 생성") },
      "@/lib/mongodb": { __esModule: true, default: Promise.resolve({ db: () => db }) },
      "@/lib/payments/nice/order-write-guard": { niceOrderWriteFilter: () => ({}) },
      "@/lib/payments/nice/server": { approveNicePaymentByTid: () => assert.fail("새 PG 승인") },
      "@/lib/payments/toss/session": {
        ensureTossPaymentSessionIndexes: async () => {},
        tossPaymentSessions: () => col,
      },
      "next/headers": headers,
      "next/server": { NextResponse: { redirect: (url, options) => Object.assign(Response.redirect(url, options.status), { cookies: { set() {} } }) } },
      "@/lib/auth.utils": auth,
    });
    const result = await GET(new Request("https://example.invalid/api/payments/nice/return?orderId=fixture"));
    const destination = new URL(result.headers.get("location"));
    if (expected === "success") {
      assert.equal(destination.pathname, "/checkout/success");
      assert.equal(destination.searchParams.get("orderId"), mongoOrderId);
    } else {
      assert.equal(destination.searchParams.get("code"), expected);
    }
    assert.equal(updates.length, expected === "SESSION_EXPIRED" ? 1 : 0);
    if (expected === "SESSION_EXPIRED") assert.equal(updates[0][0].status, "ready");
  }
});
