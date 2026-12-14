import assert from "node:assert/strict";
import test from "node:test";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server.js";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const orderRecovery = compileTsModule("app/features/orders/api/order-recovery.ts");
const date = compileTsModule("lib/date/payment-event-date.ts");
const evidence = compileTsModule("lib/payments/nice/session-evidence.ts", { "@/lib/date/payment-event-date": date });
const finalization = compileTsModule("lib/orders/cancel-finalization.ts");
const cancelEvents = compileTsModule("lib/payments/nice/cancel-events.ts", { "@/lib/date/payment-event-date": date });
const writeGuard = compileTsModule("lib/payments/nice/order-write-guard.ts", {
  "@/lib/orders/cancel-finalization": finalization,
  "@/lib/status/flow-status": compileTsModule("lib/status/flow-status.ts"),
});
const intent = compileTsModule("lib/payments/nice/purchase-intent.ts", {
  "@/app/features/orders/api/order-recovery": orderRecovery,
  "@/lib/date/payment-event-date": date,
  "@/lib/orders/cancel-finalization": finalization,
  "@/lib/payments/nice/cancel-events": cancelEvents,
  "@/lib/payments/nice/order-write-guard": writeGuard,
  "@/lib/payments/nice/session-evidence": evidence,
  "@/lib/payments/toss/session": { tossPaymentSessions: (db) => db.collection("toss_payment_sessions") },
});

function fixture() {
  const rows = new Map();
  let loseClaim = false;
  let completeError;
  const extra = {};
  function match(row, filter) {
    return row && Object.entries(filter).every(([path, expected]) => {
      const actual = path.split(".").reduce((value, field) => value?.[field], row);
      return expected instanceof ObjectId ? expected.equals(actual) : actual === expected;
    });
  }
  const db = { collection: (name) => {
    if (extra[name]) return extra[name];
    if (name === "used_rackets") return { findOne: async () => ({ status: "available", price: 15000, shippingFee: 0 }) };
    assert.equal(name, "nice_purchase_intents");
    return {
      findOne: async (filter) => {
        const row = rows.get(filter._id);
        return match(row, filter) ? { ...row } : null;
      },
      updateOne: async (filter, update, options) => {
        assert.equal(options.writeConcern.w, "majority");
        const row = rows.get(filter._id);
        if (!row && options.upsert) {
          rows.set(filter._id, { ...update.$setOnInsert });
          return { acknowledged: true, upsertedCount: 1 };
        }
        if (!match(row, filter)) return { acknowledged: true, matchedCount: 0 };
        if (update.$set?.state === "completed" && completeError === "before") throw Error("완료 저장 실패");
        Object.assign(row, update.$set);
        if (update.$set?.state === "completed" && completeError === "after") throw Error("완료 응답 유실");
        for (const key of Object.keys(update.$unset ?? {})) delete row[key];
        if (update.$set?.state === "claimed" && loseClaim) throw Error("선점 응답 유실");
        return { acknowledged: true, matchedCount: 1 };
      },
    };
  } };
  return { db, extra, match, rows, loseClaimResponse: () => { loseClaim = true; },
    setCompleteError: (mode) => { completeError = mode; } };
}

const proof = "ab".repeat(32);
const payload = { items: [{ productId: "product", quantity: 1 }], shippingInfo: { name: "고객", deliveryMethod: "방문수령" } };
const input = { flow: "checkout_order", userId: "member", guestProof: null, amount: 15000, payload };
function sessionFor(binding, purchase = input) {
  return {
    _id: new ObjectId(), niceOrderId: new ObjectId().toHexString(),
    provider: "nicepay", nicePurchaseIntent: binding, flowType: purchase.flow, amount: purchase.amount,
    userId: purchase.userId,
    ...(purchase.flow === "checkout_order" ? { checkoutPayload: purchase.payload } : { racketPayload: purchase.payload }),
  };
}

test("동시 Prepare 및 두 세션의 승인 선점, 완료 후 재구매를 제한한다", async () => {
  const saved = process.env.ORDER_ACCESS_TOKEN_SECRET;
  process.env.ORDER_ACCESS_TOKEN_SECRET = "fixture-secret";
  try {
    for (const purchase of [{ ...input, userId: null, guestProof: proof }, { ...input, userId: null, guestProof: proof, flow: "racket_order" }]) {
      const { db, extra, match } = fixture();
      const [a, b] = await Promise.all([intent.prepareNicePurchase(db, purchase), intent.prepareNicePurchase(db, purchase)]);
      assert.ok(a);
      assert.deepEqual(a, b);
      const sessions = [sessionFor(a, purchase), sessionFor(b, purchase)];
      const outcomes = await Promise.all(sessions.map((session, index) => intent.claimNicePurchase(db, session, "tid-" + index)));
      assert.equal(outcomes.filter(Boolean).length, 1);
      const winner = outcomes.indexOf(true);
      const loser = 1 - winner;
      assert.equal(await intent.releaseDeclinedNicePurchase(db, sessions[loser], "tid-" + loser), false);
      assert.equal(await intent.prepareNicePurchase(db, { ...purchase, amount: 16000 }), null);
      assert.equal(await intent.prepareNicePurchase(db, purchase), null);
      const stored = sessions[winner];
      const orderId = new ObjectId().toHexString();
      const tid = "tid-" + winner;
      Object.assign(stored, {
        status: "approved", paymentKey: tid, mongoOrderId: orderId, niceApprovalEvidence: { resultCode: "0000" },
        confirmedPaymentSummary: { orderId: stored.niceOrderId, totalAmount: stored.amount },
      });
      const payment = orderRecovery.orderPaymentContext(stored, "nicepay", tid);
      const order = {
        _id: orderId, guestInfo: { name: "구매자" }, totalPrice: stored.amount, paymentStatus: "결제완료",
        idemKey: orderRecovery.orderPaymentKey(payment),
        idemRecovery: orderRecovery.createOrderRecovery(orderRecovery.orderPaymentKey(payment), {}, null, payment),
        paymentInfo: { provider: "nicepay", tid, rawSummary: { orderId: stored.niceOrderId, totalAmount: stored.amount } },
      };
      extra.orders = { findOne: async (filter) => match(order, filter) ? order : null };
      extra.toss_payment_sessions = { findOne: async (filter) => match(stored, filter) ? stored : null };
      let cookie;
      await intent.completeNicePurchase(db, stored, tid, orderId,
        { cookies: { set: (_name, value) => { cookie = value; } } });
      assert.ok(cookie);
      assert.equal(await intent.prepareNicePurchase(db, purchase), null);
      assert.equal(await intent.prepareNicePurchase(db, { ...purchase, completionReceipt: cookie, startNew: true, previousRevision: a.revision }), null);
      const next = await intent.prepareNicePurchase(db, { ...purchase, completionReceipt: cookie, startNew: true });
      assert.notEqual(next.revision, a.revision);
      assert.equal(await intent.claimNicePurchase(db, sessions[loser], "tid-" + loser), false);
      assert.equal(await intent.claimNicePurchase(db, sessionFor(next, purchase), "new-tid"), true);
    }
  } finally {
    if (saved === undefined) delete process.env.ORDER_ACCESS_TOKEN_SECRET;
    else process.env.ORDER_ACCESS_TOKEN_SECRET = saved;
  }
});

test("소유권·내용 변경과 선점 응답 유실에서 승인 가능 상태를 보존한다", async () => {
  const saved = process.env.ORDER_ACCESS_TOKEN_SECRET;
  process.env.ORDER_ACCESS_TOKEN_SECRET = "fixture-secret";
  try {
    const store = fixture();
    const guest = { ...input, userId: null, guestProof: proof };
    assert.equal(await intent.prepareNicePurchase(store.db, { ...guest, guestProof: null }), null);
    const first = await intent.prepareNicePurchase(store.db, guest);
    const other = await intent.prepareNicePurchase(store.db, { ...guest, guestProof: "cd".repeat(32) });
    assert.notEqual(first.scope, other.scope);
    const modified = { ...guest, amount: 16000, payload: { ...payload, pointsToUse: 1000 } };
    const revision = await intent.prepareNicePurchase(store.db, modified);
    assert.notEqual(revision.revision, first.revision);
    assert.equal(await intent.claimNicePurchase(store.db, sessionFor(first, guest), "old"), false);
    assert.equal(await intent.claimNicePurchase(store.db, sessionFor(revision, { ...modified, userId: "other" }), "wrong"), false);
    store.loseClaimResponse();
    await assert.rejects(intent.claimNicePurchase(store.db, sessionFor(revision, modified), "lost"), /선점 응답 유실/);
    assert.equal(await intent.prepareNicePurchase(store.db, modified), null);
    assert.equal(await intent.claimNicePurchase(store.db, sessionFor(revision, modified), "retry"), false);
    assert.equal(await intent.claimNicePurchase(store.db, sessionFor(undefined, modified), "legacy"), false);
  } finally {
    if (saved === undefined) delete process.env.ORDER_ACCESS_TOKEN_SECRET;
    else process.env.ORDER_ACCESS_TOKEN_SECRET = saved;
  }
});

test("일반·라켓 Prepare와 Return의 동시 호출에서 PG 승인 요청은 한 번이다", async () => {
  const keys = { NICEPAY_CLIENT_KEY: "fixture-client", NICEPAY_SECRET_KEY: "fixture-secret",
    ORDER_ACCESS_TOKEN_SECRET: "fixture-order-secret", GUEST_ORDER_MODE: "on" };
  const saved = Object.fromEntries(Object.keys(keys).map((key) => [key, process.env[key]]));
  Object.assign(process.env, keys);
  try {
    for (const [path, mode] of [
      ["", "normal"], ["racket/", "normal"], ["", "decline"], ["", "mismatch"],
      ["racket/", "pg-lost"], ["", "completion-before"], ["racket/", "completion-after"],
      ["", "partial-cancel"], ["racket/", "full-refund"], ["", "full-cancel"], ["", "pending-cancel"], ["", "wrong-cancel"],
      ["", "admin-paid-cancel"], ["", "admin-partial-cancel"], ["", "admin-unverified-cancel"],
      ["", "admin-invalid-balance-cancel"], ["", "admin-wrong-amount-cancel"], ["", "admin-pending-cancel"],
    ]) {
      const userId = "66b222222222222222222222";
      let currentUser = userId;
      const store = fixture();
      const { db, extra, match } = store;
      if (mode.startsWith("completion-")) store.setCompleteError(mode.split("-")[1]);
      const sessions = new Map();
      let approvals = 0;
      let applications = 0;
      const orders = [];
      function apply(doc, { $set, $unset }) {
        for (const [path, value] of Object.entries($set ?? {})) {
          const fields = path.split(".");
          const last = fields.pop();
          const target = fields.reduce((parent, key) => (parent[key] ??= {}), doc);
          target[last] = value;
        }
        for (const key of Object.keys($unset ?? {})) delete doc[key];
      }
      extra.orders = {
        findOne: async (filter) => orders.find((row) => match(row, filter)) ?? null,
        updateOne: async (filter, update) => {
          const row = orders.find((item) => match(item, filter));
          if (!row) return { acknowledged: true, matchedCount: 0 };
          apply(row, update);
          return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
        },
      };
      const col = extra.toss_payment_sessions = {
        insertOne: async (row) => sessions.set(row.niceOrderId, { ...row, _id: new ObjectId() }),
        findOne: async (filter) => [...sessions.values()].find((row) => match(row, filter)) ?? null,
        findOneAndUpdate: async (filter, { $set }) => {
          const row = [...sessions.values()].find((item) => filter._id.equals(item._id) && item.status === filter.status);
          if (!row) return null;
          Object.assign(row, $set);
          return { ...row };
        },
        updateOne: async (filter, update) => {
          const row = [...sessions.values()].find((item) => match(item, filter));
          if (!row) return { acknowledged: true, matchedCount: 0 };
          apply(row, update);
          return { acknowledged: true, matchedCount: 1 };
        },
      };
      const stubs = {
        "next/server": { NextResponse },
        "next/headers": { cookies: async () => ({ get: () => userId ? { value: "member-token" } : undefined }) },
        "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: currentUser }) },
        "@/lib/auth/guest-resource-access.server": { hasGuestOrderRecoveryCookieAccess: () => false },
        "@/lib/mongodb": { __esModule: true, default: Promise.resolve({ db: () => db }) },
        "@/lib/getBaseUrl": { getBaseUrl: () => "https://example.invalid" },
        "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => true },
        "@/lib/payments/toss/checkout-quote": { calculateCheckoutPayableAmount: async () => ({ payableTotalPrice: 15000, itemsWithSnapshot: [] }) },
        "@/lib/payments/toss/session": { ensureTossPaymentSessionIndexes: async () => {}, tossPaymentSessions: () => col },
        "@/lib/payments/nice/purchase-intent": intent,
        "@/lib/payments/nice/server": {
          createNiceOrderId: () => new ObjectId().toHexString(), buildNiceOrderName: () => "테스트 상품",
          approveNicePaymentByTid: async ({ tid, amount }) => {
            approvals++;
            if (mode === "pg-lost") throw Error("승인 응답 유실");
            if (mode === "decline" && approvals === 1) return { resultCode: "9999" };
            return { resultCode: "0000", tid, orderId: mode === "mismatch" ? "other" : tid.slice(4), amount: String(amount) };
          },
          summarizeNiceCardRaw: () => ({}), extractNiceCardInfo: () => null, extractNiceEasyPayProvider: () => null,
          cancelNicePaymentByTid: () => assert.fail("자동 취소"),
        },
        "@/lib/payments/nice/stringing-attempt": { verifyStringingNiceSignature: () => true,
          verifiedStringingNiceResult: () => ({ code: "9999", status: "failed", failedAt: new Date() }),
        },
        "@/lib/payments/nice/session-evidence": evidence,
        "@/lib/payments/nice/order-return-recovery": compileTsModule("lib/payments/nice/order-return-recovery.ts", {
          "next/headers": { cookies: async () => ({ get: () => ({ value: "member-token" }) }) },
          "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: currentUser }) },
          "@/lib/auth/guest-resource-access.server": {},
          "@/app/features/orders/api/order-recovery": orderRecovery,
          "@/lib/payments/nice/session-evidence": evidence,
        }),
        "@/lib/payments/nice/order-write-guard": {
          niceOrderWriteFilter: (order) => ({ _id: order._id }),
          nicePaymentUpdatePipeline: (fields) => ({ $set: fields }),
        },
        "@/app/features/orders/api/handlers": { createOrder: async (_req, payment) => {
          applications++;
          const order = { _id: new ObjectId(), idemKey: orderRecovery.orderPaymentKey(payment),
            userId: payment.userId, paymentStatus: "결제대기", totalPrice: payment.amount,
            idemRecovery: orderRecovery.createOrderRecovery(orderRecovery.orderPaymentKey(payment), {}, null, payment) };
          orders.push(order);
          return Response.json({ orderId: String(order._id) });
        } },
        "@/app/features/orders/api/order-recovery": orderRecovery,
        "@/lib/public-visibility": { racketVisibilityFilterFor: () => ({}) },
        "@/lib/public-visibility-viewer": { getVisibilityViewerFromCookies: async () => ({}) },
        "@/lib/shipping-fee": { normalizeItemShippingFee: () => 0 },
        "@/lib/orders/racket-standalone-policy": { ENABLE_RACKET_STANDALONE_ORDER: true },
      };
      const { POST } = compileTsModule(`app/api/payments/nice/${path}prepare/route.ts`, stubs);
      const { GET } = compileTsModule(`app/api/payments/nice/${path}return/route.ts`, stubs);
      const prepare = (headers = {}) => POST(new Request("https://example.invalid/prepare", {
        method: "POST", headers: { "Nice-Purchase-Proof": proof, "Nice-Purchase-Start": "1", ...headers },
        body: JSON.stringify({ ...payload, racketId: "66b111111111111111111111",
          shippingInfo: { name: "구매자", phone: "01012345678", shippingMethod: "visit" },
          guestInfo: { name: "구매자", email: "guest@example.invalid" } }),
      }));
      const opened = await Promise.all([prepare(), prepare()]);
      assert.ok(opened.every((response) => response.status === 200), path);
      const [left, right] = await Promise.all(opened.map((response) => response.json()));
      assert.equal(left.purchaseRevision, right.purchaseRevision);
      assert.notEqual(left.nice.orderId, right.nice.orderId);
      const callback = ({ nice }) => GET(new Request(
        "https://example.invalid/return?" + new URLSearchParams({
          authResultCode: "0000", tid: "tid-" + nice.orderId, clientId: keys.NICEPAY_CLIENT_KEY,
          orderId: nice.orderId, amount: String(nice.amount), authToken: "fixture", signature: "fixture",
        }),
      ));
      if (mode === "decline") {
        assert.equal(new URL((await callback(left)).headers.get("location")).searchParams.get("code"), "APPROVE_FAILED");
        assert.equal(store.rows.get(left.purchaseScope).state, "ready");
        await callback(right);
        assert.equal(approvals, 2);
      } else {
        await Promise.all([left, right].map(callback));
        assert.equal(approvals, 1, path + mode);
      }

      if (mode === "pg-lost" || mode === "mismatch") {
        assert.equal(applications, 0);
        assert.equal(store.rows.get(left.purchaseScope).state, "claimed");
        assert.equal((await prepare()).status, 409);
        continue;
      }

      assert.equal(applications, 1);
      const winner = [left, right].find((item) => sessions.get(item.nice.orderId).status === "approved");
      assert.ok(winner);
      if (mode === "completion-before") {
        assert.equal(store.rows.get(left.purchaseScope).state, "claimed");
        assert.equal((await prepare()).status, 409);
      }
      store.setCompleteError(undefined);
      if (mode !== "completion-before") {
        await callback(winner);
        assert.equal(store.rows.get(left.purchaseScope).state, "completed");
      }
      assert.equal(applications, 1);
      const inspected = await intent.verifiedNicePurchaseForOrder(db, {
        flow: path ? "racket_order" : "checkout_order", userId,
        orderId: String(orders[0]._id), pgOrderId: winner.nice.orderId,
      });
      assert.equal(inspected.nicePurchaseIntent.revision, left.purchaseRevision);
      assert.notEqual(left.nice.orderId, right.nice.orderId);

      currentUser = "66b333333333333333333333";
      assert.equal(await intent.verifiedNicePurchaseForOrder(db, {
        flow: path ? "racket_order" : "checkout_order", userId: currentUser,
        orderId: String(orders[0]._id), pgOrderId: winner.nice.orderId,
      }), null);
      currentUser = userId;
      for (const stale of [left.purchaseRevision, new ObjectId().toHexString()]) {
        assert.equal((await prepare({ "Nice-Purchase-Revision": stale, "Nice-Purchase-Scope": left.purchaseScope })).status, 409);
      }
      if (mode.endsWith("cancel") || mode === "full-refund") {
        const order = orders[0];
        const partial = mode === "partial-cancel";
        const canceledAt = "2026-12-13T04:00:00Z";
        order.paymentStatus = partial ? "부분취소" : "결제취소";
        order.status = mode === "full-refund" ? "환불완료" : mode === "pending-cancel" ? "취소처리중"
          : partial ? "대기중" : "취소";
        order.paymentInfo.status = partial ? "partialcanceled" : "canceled";
        order.paymentInfo.niceSync = {
          pgStatus: order.paymentInfo.status,
          originalOrderId: mode === "wrong-cancel" ? "other" : winner.nice.orderId,
          cancelHistory: {
            version: 1, verified: true, originalAmount: 15000, balanceAmount: partial ? 10000 : 0,
            events: [{ id: "ab".repeat(32), amount: partial ? 5000 : 15000, canceledAt }],
          },
        };
        if (mode === "full-cancel" || mode.startsWith("admin-")) {
          const sync = order.paymentInfo.niceSync;
          const earlierPartial = mode === "admin-partial-cancel";
          if (mode === "full-cancel") delete sync.cancelHistory;
          else {
            sync.cancelHistory = {
              version: 1, verified: mode !== "admin-unverified-cancel", originalAmount: 15000,
              balanceAmount: earlierPartial ? 10000 : mode === "admin-invalid-balance-cancel" ? 14000 : 15000,
              events: earlierPartial ? [{ id: "ab".repeat(32), amount: 5000, canceledAt: "2026-12-13T03:00:00Z" }] : [],
            };
          }
          Object.assign(sync, {
            canceledAt, cancelAmount: earlierPartial || mode === "admin-wrong-amount-cancel" ? 10000 : 15000,
            cancelOrderId: "fixture-cancel-order",
          });
          order.cancelRequest = { status: "approved", processedAt: canceledAt, pgCancelClaim: { status: "pg_canceled" } };
          if (mode === "admin-pending-cancel") {
            order.status = "취소처리중";
            order.cancelRequest.status = "approved_pending_finalization";
          }
        }
        if (["pending-cancel", "wrong-cancel", "admin-unverified-cancel", "admin-invalid-balance-cancel",
          "admin-wrong-amount-cancel", "admin-pending-cancel"].includes(mode)) {
          assert.equal((await prepare()).status, 409);
          assert.equal(store.rows.get(left.purchaseScope).revision, left.purchaseRevision);
          assert.equal(applications, 1);
          assert.equal(approvals, 1);
          continue;
        }
      }
      if (mode === "completion-before") {
        const slot = store.rows.get(left.purchaseScope);
        const claim = slot.claim;
        slot.claim = { ...claim, sessionId: new ObjectId() };
        assert.equal((await prepare()).status, 409);
        assert.equal(slot.state, "claimed");
        slot.claim = claim;
      }
      const next = await (await prepare()).json();
      assert.notEqual(next.purchaseRevision, left.purchaseRevision);
      assert.equal(store.rows.get(left.purchaseScope).state, "ready");
      assert.equal(applications, 1);
      assert.equal(approvals, mode === "decline" ? 2 : 1);

    }
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("성공 화면은 같은 의도 revision의 탭 기록만 정리한다", (t) => {
  const data = new Map();
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    sessionStorage: {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
      removeItem: (key) => data.delete(key),
    },
  } });
  t.after(() => {
    if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
    else delete globalThis.window;
  });
  const browser = compileTsModule("lib/payments/nice/purchase-browser-proof.ts", {
    react: { useEffect: (effect) => effect() },
  });
  const flow = "checkout_order";
  const key = "nice.purchase-attempt.v1.checkout_order";
  data.set(key, JSON.stringify({ orderId: "different-pg-session", revision: "r1" }));
  browser.ClearNicePurchaseOnSuccess({ flow, intent: { scope: "scope", revision: "r1" } });
  assert.equal(data.has(key), false);

  browser.rememberNicePurchase(flow, "scope", "r2");
  browser.ClearNicePurchaseOnSuccess({ flow, intent: { scope: "scope", revision: "r1" } });
  browser.ClearNicePurchaseOnSuccess({ flow, intent: { scope: "other", revision: "r2" } });
  assert.equal(browser.getNicePurchaseAttemptHeaders(flow)["Nice-Purchase-Revision"], "r2");
  browser.ClearNicePurchaseOnSuccess({ flow, intent: { scope: "scope", revision: "r2" } });
  assert.equal(data.has(key), false);
});
