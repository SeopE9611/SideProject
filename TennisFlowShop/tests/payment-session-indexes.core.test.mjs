import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
    if (flow === "private-payment/") {
      assert.match(source, /status: "processing", failureCode: PRIVATE_APPROVAL_PRECLAIM/);
      assert.match(source, /paymentKey: tid/);
      assert.match(source, /const evidence = niceSessionApprovalEvidence\(approved\)/);
      assert.match(source, /niceApprovalEvidence: evidence/);
    } else if (flow !== "stringing/") {
      const claim = flow === "" || flow === "rental/" ? sourceFile("lib/payments/nice/product-approval.ts").text : source;
      if (claim !== source) {
        assert.match(source, /await claimProductApproval\(db, session, tid\)/);
        assert.match(claim, /await claimNicePurchase\(db, claimed, tid, tx\)/);
        assert.doesNotMatch(claim, /nice(?:Auth|Approved)Raw\s*:(?!\s*\{ \$exists: false \})/);
      }
      assert.match(claim, /status: "processing"[^\n]*\n[^\n]*paymentKey: tid/);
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
      "@/lib/payments/nice/product-approval": compileTsModule("lib/payments/nice/product-approval.ts", {
        "./purchase-intent": {}, "./product-prepare": {}, "@/lib/public-visibility": {},
        "@/lib/public-visibility-viewer": {}, "@/app/features/rentals/api/rental-stringing-options": {},
        "@/lib/payments/toss/session": { tossPaymentSessions: () => col },
      }),
      [`@/${recoveryPath}`]: recoveryModule,
      "@/lib/payments/nice/purchase-intent": {
        completeNicePurchase: async (_db, _session, _tid, _id, response) => response,
      },
      "@/lib/payments/nice/order-return-recovery": returnModule,
      "@/lib/payments/nice/cancel-events": compileTsModule("lib/payments/nice/cancel-events.ts", {
        "@/lib/date/payment-event-date": compileTsModule("lib/date/payment-event-date.ts"),
      }),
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

function findPackageFixture(doc, filter) {
  return doc && Object.entries(filter).every(([key, value]) => {
    const actual = key.split(".").reduce((entry, field) => entry?.[field], doc);
    return typeof value === "object" ? value.equals(actual) : actual === value;
  }) ? doc : null;
}

test("패키지 Return은 승인 후 쓰기 결과가 불명확하면 대사 상태를 보존한다", async () => {
  const signing = compileTsModule("lib/payments/nice/stringing-attempt.ts", {
    "@/app/features/stringing-applications/lib/collection": {},
    "@/app/features/stringing-applications/lib/visitReservationGuard": {},
    "@/lib/date/payment-event-date": compileTsModule("lib/date/payment-event-date.ts"),
    "@/lib/payments/toss/session": {},
  });
  const signature = (material) => createHash("sha256").update(material).digest("hex");
  const evidence = compileTsModule("lib/payments/nice/session-evidence.ts", {
    "@/lib/date/payment-event-date": compileTsModule("lib/date/payment-event-date.ts"),
  });
  const userId = "66b222222222222222222222";
  const keys = { NICEPAY_CLIENT_KEY: "fixture-client", NICEPAY_SECRET_KEY: "fixture-secret" };
  const savedKeys = Object.fromEntries(Object.keys(keys).map((key) => [key, process.env[key]]));
  Object.assign(process.env, keys);
  try {
    for (const scenario of [
      "success", "auth", "declined", "approval-lost", "approval-evidence", "wrong-transaction",
      "pricing-read", "insert-fail", "insert-lost", "paid-write", "pass-fail", "pass-lost",
      "final-write", "final-lost", "cancel-success", "cancel-failed",
      "db-error", "index-error", "lookup-error", "missing-session",
    ]) {
      const session = {
        _id: userId, userId, status: "ready", provider: "nicepay", flowType: "package_order",
        amount: 12000, niceOrderId: "package-fixture",
        nicePrepared: { clientId: keys.NICEPAY_CLIENT_KEY, orderId: "package-fixture" },
        packagePayload: { packageId: "fixture", serviceInfo: { name: "고객", email: "order@example.invalid", phone: "01000000000" } },
      };
      const calls = { approve: 0, cancel: 0, insert: 0, pass: 0 };
      let order;
      let pass;
      let failed = false;
      let lookupUnavailable = scenario === "lookup-error";
      const col = {
        findOne: async () => {
          if (lookupUnavailable) throw Error("private database error");
          return scenario === "missing-session" ? null : { ...session };
        },
        findOneAndUpdate: async (_filter, { $set }) => Object.assign(session, $set),
        updateOne: async (filter, { $set, $unset }) => {
          if (filter.status && filter.status !== session.status) return { acknowledged: true, matchedCount: 0 };
          if (!failed && (
            (scenario === "approval-evidence" && $set.niceApprovalEvidence) ||
            (scenario === "final-write" && $set.status === "approved")
          )) {
            failed = true;
            throw Error("write failed");
          }
          Object.assign(session, $set);
          for (const key of Object.keys($unset ?? {})) delete session[key];
          if (scenario === "final-lost" && $set.status === "approved") throw Error("result lost");
          return { acknowledged: true, matchedCount: 1 };
        },
      };
      const db = { collection: (name) => name === "service_passes" ? { findOne: async (filter) => findPackageFixture(pass, filter) } : {
        insertOne: async (doc) => {
          calls.insert++;
          if (scenario === "insert-fail") throw Error("insert failed");
          order = doc;
          if (scenario === "insert-lost") throw Error("insert response lost");
          return { acknowledged: true, insertedId: doc._id };
        },
        findOne: async (filter) => findPackageFixture(order, filter),
      } };
      const { GET } = compileTsModule("app/api/payments/nice/package/return/route.ts", {
        "@/lib/mongodb": { __esModule: true, default: { then(resolve, reject) {
          return scenario === "db-error" ? reject(Error("private database error")) : resolve({ db: () => db });
        } } },
        "@/lib/payments/nice/session-evidence": evidence,
        "@/lib/payments/nice/cancel-events": compileTsModule("lib/payments/nice/cancel-events.ts", {
          "@/lib/date/payment-event-date": compileTsModule("lib/date/payment-event-date.ts"),
        }),
        "@/lib/payments/nice/stringing-attempt": signing,
        "@/lib/package-order-ownership": { findBlockingPackageOrderByUserId: async () => null },
        "@/lib/payments/nice/purchase-intent": {
          claimNicePurchase: async () => true,
          releaseDeclinedNicePurchase: async () => true,
          releaseNicePurchaseClaim: async () => true,
          completeNicePurchase: async (_db, _session, _tid, _orderId, response) => response,
        },
        "@/lib/payments/nice/order-return-recovery": {
          niceOrderReturnProof: ({ signature }) => signature,
          matchesNiceOrderApproval: (result, tid, id, amount) =>
            result.tid === tid && result.orderId === id && Number(result.amount) === amount,
        },
        "@/lib/payments/toss/session": { ensureTossPaymentSessionIndexes: async () => {
          if (scenario === "index-error") throw Error("private database error");
        }, tossPaymentSessions: () => col },
        "@/app/features/packages/api/db": { getPackagePricingInfo: async () => {
          if (scenario === "pricing-read") throw Error("private database error");
          return { configById: scenario.startsWith("cancel-") ? {} : {
            fixture: { id: "fixture", name: "패키지", sessions: 3, price: 12000, isActive: true },
          } };
        } },
        "@/lib/package-orders/mark-paid": { markPackageOrderPaid: async () => {
          if (scenario === "paid-write") throw Error("paid write failed");
          order.status = order.paymentStatus = "결제완료";
          calls.pass++;
          if (scenario === "pass-fail") throw Error("pass write failed");
          pass = { orderId: order._id, userId: order.userId, orderItemId: "package:fixture:3", status: "expired", remainingCount: 0 };
          if (scenario === "pass-lost") throw Error("pass response lost");
        } },
        "@/lib/payments/nice/server": {
          approveNicePaymentByTid: async () => {
            calls.approve++;
            if (scenario === "approval-lost") throw Error("approval response lost");
            const ediDate = "2026-12-14T12:00:00.000Z";
            return {
              ...(scenario === "declined" ? {
                ediDate, failedAt: ediDate, status: "failed",
                signature: signature("fixture-tid" + "12000" + ediDate + keys.NICEPAY_SECRET_KEY),
              } : {}),
              resultCode: scenario === "declined" ? "9999" : "0000", tid: "fixture-tid",
              orderId: scenario === "wrong-transaction" ? "other" : "package-fixture", amount: "12000",
            };
          },
          cancelNicePaymentByTid: async () => {
            calls.cancel++;
            return {
              resultCode: scenario === "cancel-success" ? "0000" : "9999", tid: "fixture-tid",
              orderId: "package-fixture", amount: "12000", balanceAmt: "0", status: "canceled",
              cancels: "[array]", "cancels.0.tid": "fixture-cancel", "cancels.0.amount": "12000",
              "cancels.0.cancelledAt": "2026-12-14T12:00:00Z",
            };
          },
          extractNiceCardInfo: () => null,
          extractNiceEasyPayProvider: () => null,
        },
        "next/server": { NextResponse: { redirect: (url, { status }) => Response.redirect(url, status) } },
      });
      const callback = async () => new URL((await GET(new Request("https://example.invalid/return?" +
        new URLSearchParams({
          authResultCode: scenario === "auth" ? "9999" : "0000", orderId: "package-fixture",
          tid: "fixture-tid", clientId: keys.NICEPAY_CLIENT_KEY, amount: "12000",
          authToken: "fixture-token", signature: signature("fixture-token" + keys.NICEPAY_CLIENT_KEY + "12000" + keys.NICEPAY_SECRET_KEY),
        })))).headers.get("location"));
      const first = await callback();
      const snapshot = { ...calls };
      const repeated = await callback();
      if (["db-error", "index-error", "lookup-error", "missing-session"].includes(scenario)) {
        const expected = scenario === "missing-session" ? "SESSION_NOT_FOUND" : "PAYMENT_PROCESSING_FAILED";
        for (const response of [first, repeated]) {
          assert.equal(response.searchParams.get("code"), expected, scenario);
          assert.equal(response.href.includes("private database error"), false);
        }
        assert.deepEqual(calls, { approve: 0, cancel: 0, insert: 0, pass: 0 });
        assert.equal(session.status, "ready");
        continue;
      }
      if (scenario === "success") {
        lookupUnavailable = true;
        assert.equal((await callback()).searchParams.get("code"), "PAYMENT_PROCESSING_FAILED");
        lookupUnavailable = false;
        assert.equal((await callback()).searchParams.get("packageOrderId"), String(order._id));
        const linkedPass = pass;
        for (const replacement of [
          undefined, { ...pass, orderId: order.userId }, { ...pass, userId: order._id },
          { ...pass, orderItemId: "package:other:3" },
        ]) {
          pass = replacement;
          assert.equal((await callback()).searchParams.get("code"), "PAYMENT_PROCESSING_FAILED");
        }
        pass = linkedPass;
        order.paymentInfo.tid = "other-tid";
        assert.equal((await callback()).searchParams.get("code"), "PAYMENT_PROCESSING_FAILED");
        order.paymentInfo.tid = "fixture-tid";
        order.paymentStatus = "결제대기";
        assert.equal((await callback()).searchParams.get("code"), "PAYMENT_PROCESSING_FAILED");
        order.paymentStatus = "결제완료";
        assert.equal((await callback()).searchParams.get("packageOrderId"), String(order._id));
      }
      assert.deepEqual(calls, snapshot, scenario);
      assert.equal(calls.approve, scenario === "auth" ? 0 : 1, scenario);
      assert.equal(calls.cancel, Number(scenario.startsWith("cancel-")), scenario);
      if (scenario === "success" || scenario === "final-lost") {
        assert.equal(repeated.searchParams.get("packageOrderId"), String(order._id));
        assert.equal(first.searchParams.get("code"), scenario === "final-lost" ? "PAYMENT_PROCESSING_FAILED" : null);
      } else {
        const expected = { auth: "AUTH_FAILED", declined: "APPROVE_FAILED", "cancel-success": "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE" }[scenario] ?? "PAYMENT_PROCESSING_FAILED";
        assert.equal(first.searchParams.get("code"), expected, scenario);
        assert.equal(repeated.searchParams.get("code"), expected, scenario);
      }
      assert.equal(first.href.includes("private database error"), false);
      if (order) assert.equal(session.mongoOrderId, String(order._id), scenario);
      if (["insert-fail", "insert-lost", "paid-write", "pass-fail", "pass-lost", "final-write", "final-lost", "success"].includes(scenario)) {
        assert.equal(calls.insert, 1, scenario);
        assert.equal(session.niceApprovalEvidence.resultCode, "0000", scenario);
      }
    }
  } finally {
    for (const [key, value] of Object.entries(savedKeys)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
