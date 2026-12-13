import assert from "node:assert/strict";
import test from "node:test";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server.js";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const intent = compileTsModule("lib/payments/nice/purchase-intent.ts");

function fixture() {
  const rows = new Map();
  let loseClaim = false;
  function match(row, filter) {
    return row && Object.entries(filter).every(([path, expected]) => {
      const actual = path.split(".").reduce((value, field) => value?.[field], row);
      return expected instanceof ObjectId ? expected.equals(actual) : actual === expected;
    });
  }
  const db = { collection: (name) => {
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
        Object.assign(row, update.$set);
        for (const key of Object.keys(update.$unset ?? {})) delete row[key];
        if (update.$set?.state === "claimed" && loseClaim) throw Error("선점 응답 유실");
        return { acknowledged: true, matchedCount: 1 };
      },
    };
  } };
  return { db, loseClaimResponse: () => { loseClaim = true; } };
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
    for (const purchase of [input, { ...input, userId: null, guestProof: proof, flow: "racket_order" }]) {
      const { db } = fixture();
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
      let cookie;
      await intent.completeNicePurchase(db, sessions[winner], "tid-" + winner, "stored-order",
        { cookies: { set: (_name, value) => { cookie = value; } } });
      assert.ok(cookie);
      assert.equal(await intent.prepareNicePurchase(db, purchase), null);
      assert.equal(await intent.prepareNicePurchase(db, { ...purchase, completionReceipt: cookie, previousRevision: a.revision }), null);
      const next = await intent.prepareNicePurchase(db, { ...purchase, completionReceipt: cookie });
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
    for (const [path, userId] of [["", "member"], ["racket/", null]]) {
      const { db } = fixture();
      const sessions = new Map();
      let approvals = 0;
      const col = {
        insertOne: async (row) => sessions.set(row.niceOrderId, { ...row, _id: new ObjectId() }),
        findOne: async ({ niceOrderId }) => sessions.get(niceOrderId) ?? null,
        findOneAndUpdate: async (filter, { $set }) => {
          const row = [...sessions.values()].find((item) => filter._id.equals(item._id) && item.status === filter.status);
          if (!row) return null;
          Object.assign(row, $set);
          return { ...row };
        },
        updateOne: async (filter, { $set }) => {
          const row = [...sessions.values()].find((item) => filter._id.equals(item._id) && item.status === filter.status);
          if (!row) return { acknowledged: true, matchedCount: 0 };
          Object.assign(row, $set);
          return { acknowledged: true, matchedCount: 1 };
        },
      };
      const stubs = {
        "next/server": { NextResponse },
        "next/headers": { cookies: async () => ({ get: () => userId ? { value: "member-token" } : undefined }) },
        "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: userId }) },
        "@/lib/mongodb": { __esModule: true, default: Promise.resolve({ db: () => db }) },
        "@/lib/getBaseUrl": { getBaseUrl: () => "https://example.invalid" },
        "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => true },
        "@/lib/payments/toss/checkout-quote": { calculateCheckoutPayableAmount: async () => ({ payableTotalPrice: 15000, itemsWithSnapshot: [] }) },
        "@/lib/payments/toss/session": { ensureTossPaymentSessionIndexes: async () => {}, tossPaymentSessions: () => col },
        "@/lib/payments/nice/purchase-intent": intent,
        "@/lib/payments/nice/server": {
          createNiceOrderId: () => new ObjectId().toHexString(), buildNiceOrderName: () => "테스트 상품",
          approveNicePaymentByTid: async () => { approvals++; throw Error("승인 응답 유실"); },
          cancelNicePaymentByTid: () => assert.fail("자동 취소"),
        },
        "@/lib/payments/nice/stringing-attempt": { verifyStringingNiceSignature: () => true },
        "@/lib/payments/nice/session-evidence": { hasNiceSessionApprovalEvidence: () => false },
        "@/lib/payments/nice/order-return-recovery": { niceOrderReturnProof: () => "fixture-proof" },
        "@/lib/payments/nice/order-write-guard": {},
        "@/app/features/orders/api/handlers": { createOrder: () => assert.fail("결과 불명 주문 생성") },
        "@/app/features/orders/api/order-recovery": { orderPaymentContext: () => ({}) },
        "@/lib/public-visibility": { racketVisibilityFilterFor: () => ({}) },
        "@/lib/public-visibility-viewer": { getVisibilityViewerFromCookies: async () => ({}) },
        "@/lib/shipping-fee": { normalizeItemShippingFee: () => 0 },
        "@/lib/orders/racket-standalone-policy": { ENABLE_RACKET_STANDALONE_ORDER: true },
      };
      const { POST } = compileTsModule(`app/api/payments/nice/${path}prepare/route.ts`, stubs);
      const { GET } = compileTsModule(`app/api/payments/nice/${path}return/route.ts`, stubs);
      const prepare = () => POST(new Request("https://example.invalid/prepare", {
        method: "POST", headers: { "Nice-Purchase-Proof": proof },
        body: JSON.stringify({ ...payload, racketId: "66b111111111111111111111",
          shippingInfo: { name: "구매자", phone: "01012345678", shippingMethod: "visit" },
          guestInfo: { name: "구매자", email: "guest@example.invalid" } }),
      }));
      const opened = await Promise.all([prepare(), prepare()]);
      assert.ok(opened.every((response) => response.status === 200), path);
      const [left, right] = await Promise.all(opened.map((response) => response.json()));
      assert.equal(left.purchaseRevision, right.purchaseRevision);
      assert.notEqual(left.nice.orderId, right.nice.orderId);
      await Promise.all([left, right].map(({ nice }) => GET(new Request(
        "https://example.invalid/return?" + new URLSearchParams({
          authResultCode: "0000", tid: "tid-" + nice.orderId, clientId: keys.NICEPAY_CLIENT_KEY,
          orderId: nice.orderId, amount: String(nice.amount), authToken: "fixture", signature: "fixture",
        }),
      ))));
      assert.equal(approvals, 1, path);
      assert.equal((await prepare()).status, 409);
    }
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
