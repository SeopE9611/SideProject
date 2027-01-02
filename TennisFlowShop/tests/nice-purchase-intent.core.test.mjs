import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server.js";
import ts from "typescript";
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

const preview = compileTsModule("lib/checkout-preview.ts", {
  "@/app/store/cartCheckoutSelection": compileTsModule("app/store/cartCheckoutSelection.ts", {
    "@/app/store/checkoutIntentPersistence": {},
  }),
  "@/lib/product-pricing": compileTsModule("lib/product-pricing.ts"),
});

const preparation = compileTsModule("lib/payments/nice/product-prepare.ts", {
  "./purchase-intent": intent,
  "@/lib/payments/toss/session": { tossPaymentSessions: db => db.collection("toss_payment_sessions") },
});

const approval = compileTsModule("lib/payments/nice/product-approval.ts", {
  "./purchase-intent": intent, "./product-prepare": preparation,
  "@/lib/payments/toss/session": { tossPaymentSessions: db => db.collection("toss_payment_sessions") },
  "@/lib/public-visibility": compileTsModule("lib/public-visibility.ts"),
  "@/lib/public-visibility-viewer": { getVisibilityViewerFromUserId: async () => ({ isAdmin: false }) },
  "@/app/features/rentals/api/rental-stringing-options": compileTsModule("app/features/rentals/api/rental-stringing-options.ts"),
});

function fixture() {
  const rows = new Map();
  let loseClaim = false;
  let claims = 0;
  let completeError;
  let releaseError;
  const extra = {};
  function match(row, filter) {
    return row && Object.entries(filter).every(([path, expected]) => {
      const actual = path.split(".").reduce((value, field) => value?.[field], row);
      if (path === "$expr") {
        assert.deepEqual(expected, { $gt: ["$expiresAt", "$$NOW"] });
        return row.expiresAt > new Date();
      }
      if (expected === null) return actual == null;
      if (expected?.$gt) return actual > expected.$gt;
      if (expected?.$lte) return actual <= expected.$lte;
      if (expected && typeof expected === "object" && "$exists" in expected) {
        return (actual !== undefined) === expected.$exists;
      }
      return expected instanceof ObjectId ? expected.equals(actual) : actual === expected;
    });
  }
  // 이 하네스는 세션 전달 및 승인 계약만 검증한다. 롤백은 별도 원자성 모델에서 확인한다.
  const product = { _id: new ObjectId("66b111111111111111111112"), price: 15000 };
  const db = { client: { startSession: () => ({
    async withTransaction(fn, options) {
      assert.equal(options.writeConcern.w, "majority");
      this.active = true;
      try { return await fn(); } finally { this.active = false; }
    },
    async endSession() { assert.equal(this.active, false); },
  }) }, collection: (name) => {
    if (extra[name]) return extra[name];
    if (name === "products") return {
      findOne: async ({ _id }) => _id.equals(product._id) ? { ...product } : null,
      updateOne: async ({ _id }, update, options) => {
        assert.ok(options.session.active && _id.equals(product._id));
        product.paymentGuardRevision = (product.paymentGuardRevision ?? 0) + update.$inc.paymentGuardRevision;
        return { acknowledged: true, modifiedCount: 1 };
      },
    };
    if (name === "used_rackets") return { findOne: async () => ({ status: "available", price: 15000, shippingFee: 0 }) };
    assert.equal(name, "nice_purchase_intents");
    return {
      findOne: async (filter) => {
        const row = rows.get(filter._id);
        return match(row, filter) ? { ...row } : null;
      },
      updateOne: async (filter, update, options) => {
        if (options.session) assert.ok(options.session.active && !options.writeConcern);
        else assert.equal(options.writeConcern.w, "majority");
        const row = rows.get(filter._id);
        if (!row && options.upsert) {
          rows.set(filter._id, { ...update.$setOnInsert });
          return { acknowledged: true, upsertedCount: 1 };
        }
        if (!match(row, filter)) return { acknowledged: true, matchedCount: 0 };
        if (update.$set?.state === "completed" && completeError === "before") throw Error("완료 저장 실패");
        if (update.$unset?.claim !== undefined && releaseError) throw Error("선점 해제 실패");
        if (update.$set?.state === "claimed") claims++;
        Object.assign(row, update.$set);
        if (update.$set?.state === "completed" && completeError === "after") throw Error("완료 응답 유실");
        for (const key of Object.keys(update.$unset ?? {})) delete row[key];
        if (update.$set?.state === "claimed" && loseClaim) throw Error("선점 응답 유실");
        return { acknowledged: true, matchedCount: 1 };
      },
    };
  } };
  return { db, extra, match, rows, get claims() { return claims; }, loseClaimResponse: () => { loseClaim = true; },
    failRelease: () => { releaseError = true; },
    setCompleteError: (mode) => { completeError = mode; } };
}

const proof = "ab".repeat(32);
const proofKey = "nice.purchase-browser-proof.v1";
const browserSource = ts.transpileModule(
  readFileSync(new URL("../lib/payments/nice/purchase-browser-proof.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

function browserFixture({ legacy = null, stored, fault, beforeCommit } = {}) {
  let initialized = stored !== undefined;
  let draws = 0;
  let writes = 0;
  let successfulWrites = 0;
  let queue = Promise.resolve();
  const indexedDB = {
    open(name, version) {
      assert.equal(name, proofKey);
      assert.equal(version, 1);
      const open = {};
      const db = {
        createObjectStore(name) {
          assert.equal(name, "browser-proof");
          if (fault === "upgrade") throw Error("초기화 실패");
          initialized = true;
        },
        close() {},
        transaction(name, mode) {
          assert.equal(name, "browser-proof");
          assert.equal(mode, "readwrite");
          let aborted = false;
          let pending;
          let read;
          let write;
          const tx = {
            abort() { aborted = true; },
            objectStore(store) {
              assert.equal(store, name);
              return {
                get(key) {
                  assert.equal(key, proofKey);
                  read = {};
                  return read;
                },
                put(value, key) {
                  assert.equal(key, proofKey);
                  pending = value;
                  write = {};
                  return write;
                },
              };
            },
          };
          // 요청 콜백과 트랜잭션 완료를 분리하고 공유 저장소의 쓰기를 직렬화한다.
          queue = queue.then(async () => {
            if (fault === "read") read.onerror();
            if (!aborted) {
              read.result = stored;
              read.onsuccess();
            }
            if (write && fault === "write") write.onerror();
            if (write && !aborted) {
              successfulWrites++;
              write.onsuccess?.();
            }
            if (fault === "timeout") return;
            if (!aborted && beforeCommit) await beforeCommit();
            if (fault === "abort") tx.abort();
            if (aborted) {
              tx.onabort();
              return;
            }
            if (pending !== undefined) {
              stored = pending;
              writes++;
            }
            tx.oncomplete();
          });
          return tx;
        },
      };
      queueMicrotask(() => {
        if (fault === "open") return open.onerror();
        if (fault === "blocked") return open.onblocked();
        open.result = db;
        let aborted = false;
        open.transaction = { abort() { aborted = true; } };
        if (!initialized) open.onupgradeneeded();
        if (aborted) open.onerror();
        else open.onsuccess();
      });
      return open;
    },
  };

  function tab({ locks = false, active = false } = {}) {
    const api = {};
    const data = new Map();
    if (active) data.set("nice.purchase-attempt.v1.rental_order", '{"revision":"active"}');
    runInNewContext(browserSource, {
      exports: api,
      require: () => ({ useEffect: (effect) => effect() }),
      setTimeout: fault === "timeout" ? (fn) => setTimeout(fn, 0) : setTimeout,
      clearTimeout,
      navigator: locks ? { locks: { request: () => assert.fail("Web Locks 분기") } } : {},
      crypto: { getRandomValues: (bytes) => bytes.fill(++draws) },
      window: {
        indexedDB: fault === "unsupported" ? undefined : indexedDB,
        localStorage: {
          getItem: () => {
            if (fault === "local-read") throw Error("기존 저장소 읽기 실패");
            return legacy;
          },
          setItem: (_key, value) => {
            if (fault === "local-write") throw Error("기존 저장소 쓰기 실패");
            legacy = value;
          },
        },
        sessionStorage: { getItem: (key) => data.get(key) ?? null },
      },
    });
    return api;
  }
  return { tab, get stored() { return stored; }, get legacy() { return legacy; },
    replaceLegacy: (value) => { legacy = value; },
    get draws() { return draws; }, get writes() { return writes; }, get successfulWrites() { return successfulWrites; } };
}

async function guestTabProofs() {
  const browser = browserFixture();
  const pair = await Promise.all([
    browser.tab().getNicePurchaseBrowserProof(),
    browser.tab().getNicePurchaseBrowserProof(),
  ]);
  assert.match(pair[0], /^[a-f0-9]{64}$/);
  assert.equal(pair[0], pair[1]);
  assert.equal(browser.draws, 1);
  assert.equal(browser.writes, 1);
  assert.equal(await browser.tab().getNicePurchaseBrowserProof(), pair[0]);
  return pair;
}

test("두 탭은 트랜잭션이 완료된 하나의 증명만 사용한다", async () => {
  await guestTabProofs();
  let release;
  let entered;
  const waiting = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const browser = browserFixture({ beforeCommit: () => { entered(); return gate; } });
  let returned = false;
  const result = browser.tab().getNicePurchaseBrowserProof().then((value) => { returned = true; return value; });
  await waiting;
  assert.equal(returned, false);
  assert.equal(browser.legacy, null);
  release();
  assert.equal(await result, browser.stored);
  assert.equal(browser.legacy, browser.stored);

  const oldTabValue = "cd".repeat(32);
  const mixed = browserFixture({ beforeCommit: () => mixed.replaceLegacy(oldTabValue) });
  assert.equal(await mixed.tab().getNicePurchaseBrowserProof(), "");
  assert.equal(mixed.legacy, oldTabValue);
  assert.notEqual(mixed.stored, oldTabValue);
});

test("기존 증명을 이관·복구하며 충돌과 저장소 실패 시 증명을 반환하지 않는다", async () => {
  const existing = browserFixture({ legacy: proof });
  assert.deepEqual(await Promise.all([existing.tab(), existing.tab({ locks: true })]
    .map((tab) => tab.getNicePurchaseBrowserProof())), [proof, proof]);
  assert.equal(existing.stored, proof);
  assert.equal(existing.draws, 0);
  assert.equal(existing.writes, 1);
  assert.equal(await existing.tab().getNicePurchaseBrowserProof(), proof);

  for (const browser of [
    browserFixture({ legacy: "corrupt", stored: proof }),
    browserFixture({ stored: proof }),
    browserFixture({ legacy: proof, stored: "corrupt" }),
  ]) {
    assert.equal(await browser.tab({ active: true }).getNicePurchaseBrowserProof(), proof);
    assert.equal(browser.stored, proof);
    assert.equal(browser.legacy, proof);
    assert.equal(browser.draws, 0);
  }

  const conflict = browserFixture({ legacy: "cd".repeat(32), stored: proof });
  assert.equal(await conflict.tab().getNicePurchaseBrowserProof(), "");
  assert.equal(conflict.legacy, "cd".repeat(32));
  assert.equal(conflict.stored, proof);
  assert.equal(conflict.writes, 0);
  assert.equal(await browserFixture().tab({ active: true }).getNicePurchaseBrowserProof(), "");
  assert.equal(await browserFixture({ legacy: "corrupt" }).tab().getNicePurchaseBrowserProof(), "");
  for (const fault of ["unsupported", "open", "blocked", "upgrade", "read", "write", "abort", "timeout", "local-read", "local-write"]) {
    const browser = browserFixture({ fault });
    assert.equal(await browser.tab().getNicePurchaseBrowserProof(), "", fault);
    assert.equal(browser.legacy, null, fault);
    if (fault !== "local-write") assert.equal(browser.writes, 0, fault);
    if (fault === "abort" || fault === "timeout") assert.equal(browser.successfulWrites, 1, fault);
  }
});

test("비회원의 이전 scope와 revision을 기존 의도에서만 확인한다", async (t) => {
  const saved = process.env.ORDER_ACCESS_TOKEN_SECRET;
  process.env.ORDER_ACCESS_TOKEN_SECRET = "fixture-secret";
  t.after(() => {
    if (saved === undefined) delete process.env.ORDER_ACCESS_TOKEN_SECRET;
    else process.env.ORDER_ACCESS_TOKEN_SECRET = saved;
  });
  const { db, rows } = fixture();
  const guest = { ...input, userId: null, guestProof: proof };
  const original = await intent.prepareNicePurchase(db, guest);
  const migratedProof = await browserFixture({ legacy: proof }).tab({ active: true }).getNicePurchaseBrowserProof();
  const previous = { previousScope: original.scope, previousRevision: original.revision };
  assert.deepEqual(await intent.prepareNicePurchase(db, { ...guest, guestProof: migratedProof, ...previous }), original);
  assert.deepEqual(await intent.prepareNicePurchase(db, { ...guest, previousRevision: original.revision }), original);
  const otherGuest = { ...guest, guestProof: "cd".repeat(32) };
  assert.equal(await intent.prepareNicePurchase(db, { ...otherGuest, ...previous }), null);
  assert.equal(await intent.prepareNicePurchase(db, { ...otherGuest, previousRevision: original.revision }), null);
  assert.equal(rows.size, 1);
  const independent = await intent.prepareNicePurchase(db, otherGuest);
  assert.notEqual(independent.scope, original.scope);
  assert.equal(await intent.prepareNicePurchase(db, { ...otherGuest, ...previous }), null);
  assert.equal(await intent.prepareNicePurchase(db, { ...otherGuest, previousRevision: original.revision }), null);

  const member = await intent.prepareNicePurchase(db, { ...guest, userId: "member", guestProof: "", ...previous });
  assert.ok(member);
  assert.notEqual(member.scope, original.scope);
  assert.deepEqual(await intent.prepareNicePurchase(db, { ...otherGuest, userId: "member" }), member);
  assert.notEqual((await intent.prepareNicePurchase(db, { ...guest, userId: "other-member" })).scope, member.scope);
  assert.equal(await intent.prepareNicePurchase(db, { ...guest, previousScope: member.scope, previousRevision: member.revision }), null);
  assert.equal(await intent.prepareNicePurchase(db, { ...guest, flow: "package_order" }), null);
});

const payload = { items: [{ productId: "66b111111111111111111112", quantity: 1 }], shippingInfo: { name: "고객", deliveryMethod: "방문수령" } };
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

const autoCancelModes = [
  "verified", "code-only", "wrong-tid", "wrong-order", "wrong-amount", "partial", "wrong-total",
  "response-lost", "stage-failure", "stage-response-lost", "save-failure", "save-response-lost",
  "save-no-match", "wrong-owner", "release-failure", "existing-order", "unknown",
  "unknown-4xx", "idempotency-conflict", "lookup-failure", "invalid-json",
];

test("일반·라켓 Prepare와 Return의 승인 경합, 주문 복구 및 자동 취소를 계약대로 처리한다", async () => {
  const keys = { NICEPAY_CLIENT_KEY: "fixture-client", NICEPAY_SECRET_KEY: "fixture-secret",
    ORDER_ACCESS_TOKEN_SECRET: "fixture-order-secret", GUEST_ORDER_MODE: "on" };
  const saved = Object.fromEntries(Object.keys(keys).map((key) => [key, process.env[key]]));
  Object.assign(process.env, keys);
  try {
    for (const [path, mode] of [
      ["", "auto:amount-change"], ["", "normal"], ["racket/", "normal"], ["", "guest-tabs"], ["racket/", "guest-tabs"], ["", "decline"], ["", "mismatch"],
      ["racket/", "pg-lost"], ["", "completion-before"], ["racket/", "completion-after"],
      ["", "partial-cancel"], ["racket/", "full-refund"], ["", "full-cancel"], ["", "pending-cancel"], ["", "wrong-cancel"],
      ["", "admin-paid-cancel"], ["", "admin-partial-cancel"], ["", "admin-unverified-cancel"],
      ["", "admin-invalid-balance-cancel"], ["", "admin-wrong-amount-cancel"], ["", "admin-pending-cancel"],
      ...["", "racket/"].flatMap((path) => autoCancelModes.map((mode) => [path, "auto:" + mode])),
    ]) {
      const autoMode = mode.startsWith("auto:") ? mode.slice(5) : null;
      const userId = mode === "guest-tabs" ? null : "66b222222222222222222222";
      let currentUser = userId;
      const store = fixture();
      const { db, extra, match } = store;
      if (mode.startsWith("completion-")) store.setCompleteError(mode.split("-")[1]);
      const sessions = new Map();
      let approvals = 0;
      let applications = 0;
      let creates = 0;
      let cancellations = 0;
      if (autoMode === "release-failure") store.failRelease();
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
        findOne: async (filter) => {
          if (autoMode === "lookup-failure") throw Error("주문 조회 실패");
          return orders.find((row) => match(row, filter)) ?? null;
        },
        updateOne: async (filter, update) => {
          const row = orders.find((item) => match(item, filter));
          if (!row) return { acknowledged: true, matchedCount: 0 };
          apply(row, update);
          return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
        },
      };
      const col = extra.toss_payment_sessions = {
        insertOne: async (row, options) => {
          if (!path) assert.ok(options.session.active);
          sessions.set(row.niceOrderId, { ...row, _id: row._id ?? new ObjectId() });
          return { acknowledged: true };
        },
        findOne: async (filter) => [...sessions.values()].find((row) => match(row, filter)) ?? null,
        findOneAndUpdate: async (filter, { $set }) => {
          const row = [...sessions.values()].find((item) => match(item, filter));
          if (!row) return null;
          Object.assign(row, $set);
          return { ...row };
        },
        updateOne: async (filter, update, options) => {
          const status = update.$set?.status;
          const stage = status === "approve_succeeded_order_failed";
          const result = status?.startsWith("approve_succeeded_auto_cancel_");
          if (autoMode && (stage || result)) {
            assert.equal(options?.writeConcern?.w, "majority");
            assert.equal(filter.status, stage ? "processing" : "approve_succeeded_order_failed");
            assert.equal(filter.paymentKey, "tid-" + filter.niceOrderId);
            assert.equal(filter.amount, 15000);
            if ((stage && autoMode === "stage-failure") || (result && autoMode === "save-failure")) {
              throw Error("자동 취소 상태 저장 실패");
            }
            if (result && autoMode === "save-no-match") return { acknowledged: true, matchedCount: 0 };
          }
          const row = [...sessions.values()].find((item) => match(item, filter));
          if (!row) return { acknowledged: true, matchedCount: 0 };
          apply(row, update);
          if ((stage && autoMode === "stage-response-lost") || (result && autoMode === "save-response-lost")) {
            throw Error("자동 취소 상태 저장 응답 유실");
          }
          return { acknowledged: true, matchedCount: 1 };
        },
      };
      const stubs = {
        "next/server": { NextResponse },
        "next/headers": { cookies: async () => ({ get: () => userId ? { value: "member-token" } : undefined }) },
        "@/lib/auth.utils": { verifyAccessToken: () => currentUser ? { sub: currentUser } : null, signOrderAccessToken: () => "fixture" },
        "@/lib/auth/guest-resource-access.server": { hasGuestOrderRecoveryCookieAccess: () => false },
        "@/lib/mongodb": { __esModule: true, default: Promise.resolve({ db: () => db }) },
        "@/lib/getBaseUrl": { getBaseUrl: () => "https://example.invalid" },
        "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => true },
        "@/lib/checkout-preview": preview,
        "@/lib/products/cart-snapshot": { readCartSnapshot: async (_, items) => ({
          items: items.map(item => ({ ...item, status: "available", stock: 5, pricing: { regularPrice: 15000, price: 15000 } })),
          productById: new Map(),
        }) },
        "@/lib/payments/toss/checkout-quote": { calculateCheckoutPayableAmount: async ({ onProduct }) => {
          onProduct(await db.collection("products").findOne({ _id: new ObjectId(payload.items[0].productId) }));
          return { payableTotalPrice: 15000, originalTotalPrice: 15000, subtotal: 15000, shippingFee: 0,
            serviceFeeBeforePackage: 0, serviceFee: 0, pointsUsed: 0, packageApplied: false, requiredPassCount: 0,
            itemsWithSnapshot: [{ kind: "product", quantity: 1, price: 15000 }] };
        } },
        "@/lib/payments/toss/session": { ensureTossPaymentSessionIndexes: async () => {}, tossPaymentSessions: () => col },
        "@/lib/payments/nice/purchase-intent": intent,
        "@/lib/payments/nice/product-prepare": preparation,
        "@/lib/payments/nice/product-approval": approval,
        "@/lib/payments/nice/cancel-events": cancelEvents,
        "@/lib/payments/nice/server": {
          createNiceOrderId: () => new ObjectId().toHexString(), buildNiceOrderName: () => "테스트 상품",
          approveNicePaymentByTid: async ({ tid, amount }) => {
            approvals++;
            if (mode === "pg-lost") throw Error("승인 응답 유실");
            if (mode === "decline" && approvals === 1) return { resultCode: "9999" };
            return { resultCode: "0000", tid, orderId: mode === "mismatch" ? "other" : tid.slice(4), amount: String(amount) };
          },
          summarizeNiceCardRaw: () => ({}), extractNiceCardInfo: () => null, extractNiceEasyPayProvider: () => null,
          cancelNicePaymentByTid: async ({ tid, orderId }) => {
            assert.ok(autoMode, "예상하지 않은 자동 취소");
            cancellations++;
            const session = sessions.get(orderId);
            assert.equal(session.status, "approve_succeeded_order_failed");
            assert.equal(session.paymentKey, tid);
            const slot = store.rows.get(session.nicePurchaseIntent.scope);
            assert.equal(slot.state, "claimed");
            if (autoMode === "wrong-owner") slot.claim = { ...slot.claim, sessionId: new ObjectId() };
            if (autoMode === "response-lost") throw Error("자동 취소 응답 유실");
            if (autoMode === "code-only") return { resultCode: "0000" };
            return {
              resultCode: "0000",
              tid: autoMode === "wrong-tid" ? "other" : tid,
              orderId: autoMode === "wrong-order" ? "other" : orderId,
              amount: autoMode === "wrong-amount" ? "16000" : "15000",
              status: autoMode === "partial" ? "partialcanceled" : "canceled",
              balanceAmt: autoMode === "partial" ? "5000" : "0",
              cancels: "[array]",
              "cancels.0.tid": "cancel-" + tid,
              "cancels.0.amount": ["partial", "wrong-total"].includes(autoMode) ? "10000" : "15000",
              "cancels.0.cancelledAt": "2026-12-13T04:00:00Z",
            };
          },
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
          creates++;
          if (autoMode && creates === 1 && autoMode !== "existing-order") {
            if (autoMode === "amount-change") {
              assert.equal((await _req.json()).expectedPayableAmount, 15000);
              return Response.json({ code: "PAYMENT_AMOUNT_MISMATCH" }, { status: 409 });
            }
            if (autoMode === "unknown") throw Error("커밋 결과 불명");
            if (autoMode === "invalid-json") return new Response("{", { status: 400 });
            const code = autoMode === "unknown-4xx" ? "ORDER_CREATE_FAILED"
              : autoMode === "idempotency-conflict" ? orderRecovery.ORDER_IDEMPOTENCY_CONFLICT
              : "INSUFFICIENT_STOCK";
            return Response.json({ code }, { status: 400 });
          }
          applications++;
          const order = { _id: new ObjectId(), idemKey: orderRecovery.orderPaymentKey(payment),
            userId: payment.userId, paymentStatus: "결제대기", totalPrice: payment.amount,
            idemRecovery: orderRecovery.createOrderRecovery(orderRecovery.orderPaymentKey(payment), {}, null, payment) };
          orders.push(order);
          if (autoMode === "existing-order") {
            Object.assign(order, { paymentStatus: "결제완료", paymentInfo: {
              provider: "nicepay", tid: payment.paymentKey,
              rawSummary: { orderId: payment.orderId, totalAmount: payment.amount },
            } });
            return Response.json({ code: "INSUFFICIENT_STOCK" }, { status: 400 });
          }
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
      const prepare = (headers = {}, price = 15000) => POST(new Request("https://example.invalid/prepare", {
        method: "POST", headers: { "Nice-Purchase-Proof": proof, "Nice-Purchase-Start": "1", ...headers },
        body: JSON.stringify({ ...payload, expectedQuote: path ? undefined : {
          member: !!userId, subtotal: price, payable: price, total: price, required: 0, points: 0,
          shippingFee: 0, serviceFee: 0, baseServiceFee: 0, packageApplied: false,
          lines: [{ id: payload.items[0].productId, kind: "product", quantity: 1, price, total: price, mountingFee: 0, mountable: false }],
        }, racketId: "66b111111111111111111111",
          shippingInfo: { name: "구매자", phone: "01012345678", shippingMethod: "visit" },
          guestInfo: { name: "구매자", email: "guest@example.invalid" } }),
      }));
      const opened = await Promise.all((mode === "guest-tabs" ? await guestTabProofs() : [proof, proof])
        .map((tabProof) => prepare({ "Nice-Purchase-Proof": tabProof })));
      assert.ok(opened.every((response) => response.status === 200), path);
      const [left, right] = await Promise.all(opened.map((response) => response.json()));
      assert.equal(left.purchaseRevision, right.purchaseRevision);
      assert.notEqual(left.nice.orderId, right.nice.orderId);
      const checkStale = async (code, headers) => {
        const state = () => JSON.stringify([[...store.rows.values()], [...sessions.values()], approvals, creates, cancellations]);
        const before = state();
        const res = await prepare(headers, 14000);
        assert.equal(res.status, 409);
        assert.equal((await res.json()).code, code);
        assert.equal(state(), before);
      };
      if (!path) {
        assert.ok(!("expectedQuote" in sessions.get(left.nice.orderId).checkoutPayload));
        await checkStale("CHECKOUT_QUOTE_CHANGED");
        await checkStale("PAYMENT_PROCESSING_FAILED", { "Nice-Purchase-Revision": "stale" });
        if (!userId) await checkStale("PAYMENT_PROCESSING_FAILED", { "Nice-Purchase-Proof": "" });
      }
      const callback = ({ nice }) => GET(new Request(
        "https://example.invalid/return?" + new URLSearchParams({
          authResultCode: "0000", tid: "tid-" + nice.orderId, clientId: keys.NICEPAY_CLIENT_KEY,
          orderId: nice.orderId, amount: String(nice.amount), authToken: "fixture", signature: "fixture",
        }),
      ));
      if (autoMode) {
        const response = await callback(left);
        const code = new URL(response.headers.get("location")).searchParams.get("code");
        const released = ["verified", "amount-change"].includes(autoMode);
        const recovered = autoMode === "existing-order";
        const noCancel = ["stage-failure", "stage-response-lost", "existing-order", "unknown",
          "unknown-4xx", "idempotency-conflict", "lookup-failure", "invalid-json"].includes(autoMode);
        const verified = ["verified", "amount-change", "save-response-lost", "wrong-owner", "release-failure"].includes(autoMode);
        const expectedStatus = verified ? "approve_succeeded_auto_cancel_succeeded"
          : ["stage-response-lost", "save-failure", "save-no-match"].includes(autoMode) ? "approve_succeeded_order_failed"
          : noCancel ? "processing" : "approve_succeeded_auto_cancel_failed";
        const slot = store.rows.get(left.purchaseScope);
        if (!path && !released) await checkStale("PAYMENT_PROCESSING_FAILED");
        assert.equal(sessions.get(left.nice.orderId).status, expectedStatus, path + mode);
        assert.equal(code, recovered ? null : released ? "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE" : "NICE_PAYMENT_STATE_CONFLICT");
        assert.equal(slot.state, released ? "ready" : recovered ? "completed" : "claimed");
        if (!released && !recovered) {
          const ownerId = sessions.get(left.nice.orderId)._id;
          assert.equal(slot.claim.sessionId.equals(ownerId), autoMode !== "wrong-owner");
        }
        if (released) assert.equal(slot.claim, undefined);

        await callback(left);
        if (!released && !recovered) await callback(right);
        assert.equal(approvals, 1);
        assert.equal(cancellations, noCancel ? 0 : 1);
        assert.equal(creates, 1);
        assert.equal(applications, recovered ? 1 : 0);
        if (released) {
          const openedAgain = await prepare();
          assert.equal(openedAgain.status, 200);
          const next = await openedAgain.json();
          assert.notEqual(next.nice.orderId, left.nice.orderId);
          const nextResponse = await callback(next);
          assert.equal(new URL(nextResponse.headers.get("location")).searchParams.get("code"), null);
          assert.equal(approvals, 2);
          assert.equal(creates, 2);
          assert.equal(applications, 1);
          assert.equal(cancellations, 1);
          assert.equal(slot.state, "completed");
        } else if (!recovered) {
          assert.equal((await prepare()).status, 409);
        }
        continue;
      }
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
      if (mode === "guest-tabs") {
        assert.equal(left.purchaseScope, right.purchaseScope);
        assert.deepEqual([store.rows.size, store.claims, approvals, creates, orders.length], [1, 1, 1, 1, 1]);
        assert.equal(store.rows.get(left.purchaseScope).state, "completed");
        continue;
      }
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

test("대여·패키지 Prepare와 Return에서 주문 및 이용권을 한 번 반영하고 완료 기록을 복구한다", async (t) => {
  const keys = {
    ORDER_ACCESS_TOKEN_SECRET: "fixture-intent-secret", NICEPAY_CLIENT_KEY: "fixture-client",
    NICEPAY_SECRET_KEY: "fixture-pg-secret", GUEST_ORDER_MODE: "on",
  };
  const previous = Object.fromEntries(Object.keys(keys).map((name) => [name, process.env[name]]));
  Object.assign(process.env, keys);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const signing = compileTsModule("lib/payments/nice/stringing-attempt.ts", {
    "@/app/features/stringing-applications/lib/collection": {},
    "@/app/features/stringing-applications/lib/visitReservationGuard": {},
    "@/lib/date/payment-event-date": date,
    "@/lib/payments/toss/session": {},
  });
  const signature = (material) => createHash("sha256").update(material).digest("hex");
  const member = new ObjectId();
  const racket = new ObjectId();
  const config = { id: "fixture", name: "패키지", sessions: 3, price: 15000, isActive: true };

  for (const flow of ["rental", "package"]) {
    for (const mode of ["normal", "decline", "unsigned-decline", "pg-lost", "mismatch", "claim-lost",
      "internal-lost", "completion-lost", "session-lost", "reversal", "legacy-ready", "bad-signature",
      ...(flow === "rental" ? ["stringing-options"] : []),
      ...(flow === "package" ? ["cancel-full", "cancel-lost", "cancel-wrong-order", "cancel-wrong-amount",
        "cancel-balance", "cancel-no-history", "cancel-save-lost", "cancel-other-claim"] : [])]) {
      const context = flow + "/" + mode;
      const store = fixture();
      const { db, extra, match, rows, loseClaimResponse, setCompleteError } = store;
      let user = member;
      let order;
      let pass;
      let blocking = null;
      let approvals = 0;
      let cancels = 0;
      let priceChanged = false;
      let orderWrites = 0;
      let passWrites = 0;
      const sessions = [];
      extra.toss_payment_sessions = {
        insertOne: async (row, options) => {
          if (flow === "rental") assert.ok(options.session.active);
          sessions.push({ ...row, _id: row._id ?? new ObjectId() });
          return { acknowledged: true };
        },
        findOne: async (filter) => sessions.find((row) => match(row, filter)) ?? null,
        findOneAndUpdate: async (filter, update) => {
          const row = sessions.find((item) => match(item, filter));
          return row ? { ...Object.assign(row, update.$set) } : null;
        },
        updateOne: async (filter, update) => {
          const row = sessions.find((item) => match(item, filter));
          if (!row) return { acknowledged: true, matchedCount: 0 };
          if (mode === "session-lost" && update.$set.status === "approved") throw Error("세션 저장 실패");
          if (mode === "cancel-save-lost" && update.$set.niceAutoCancel) throw Error("취소 저장 응답 유실");
          Object.assign(row, update.$set);
          for (const key of Object.keys(update.$unset ?? {})) delete row[key];
          return { acknowledged: true, matchedCount: 1 };
        },
      };
      extra.used_rackets = { findOne: async () => ({ quantity: 1, rental: { fee: { d7: 10000 }, deposit: 5000 } }) };
      const findOrder = async (filter) => match(order, filter) ? order : null;
      extra.rental_orders = { findOne: findOrder, countDocuments: async () => 0 };
      extra.packageOrders = {
        findOne: findOrder, insertOne: async (doc) => {
          orderWrites++;
          order = doc;
          return { acknowledged: true, insertedId: doc._id };
        },
      };
      extra.service_passes = { findOne: async (filter) => match(pass, filter) ? pass : null };
      const cookieStore = { get: (name) => name === "accessToken" && user ? { value: String(user) } : undefined,
        has: (name) => name === "accessToken" && Boolean(user) };
      const auth = { verifyAccessToken: (token) => ({ sub: token }) };
      const dependencies = {
        "@/app/features/rentals/api/rental-stringing-options": compileTsModule("app/features/rentals/api/rental-stringing-options.ts"),
        "next/server": { NextResponse },
        "next/headers": { cookies: async () => cookieStore },
        "@/lib/auth.utils": auth,
        "@/lib/auth/guest-resource-access.server": {
          hasGuestRentalCookieAccess: () => false,
          setGuestRentalAccessCookie: (response, id) => response.cookies.set("fixtureGuestRental", id),
        },
        "@/lib/mongodb": { __esModule: true, default: Promise.resolve({ db: () => db }) },
        "@/lib/getBaseUrl": { getBaseUrl: () => "https://example.invalid" },
        "@/lib/cancel-request/refund-account": { RefundAccountSchema: compileTsModule(
          "lib/cancel-request/refund-account.ts", {
            "../refund-bank-catalog": { getRefundBankCatalogLabel: () => "테스트 은행", isRefundBankCode: () => true },
          }).RefundAccountSchema },
        "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => true },
        "@/lib/public-visibility": { racketVisibilityFilterFor: () => ({}), productVisibilityFilterFor: () => ({}) },
        "@/lib/public-visibility-viewer": {
          getVisibilityViewerFromCookies: async () => ({}), getVisibilityViewerFromUserId: async () => ({}),
        },
        "@/lib/points.service": {},
        "@/lib/payments/toss/session": { ensureTossPaymentSessionIndexes: async () => {}, tossPaymentSessions: () => extra.toss_payment_sessions },
        "@/lib/payments/nice/purchase-intent": intent,
        "@/lib/payments/nice/product-prepare": preparation,
        "@/lib/payments/nice/product-approval": approval,
        "@/lib/payments/nice/session-evidence": evidence,
        "@/lib/payments/nice/cancel-events": cancelEvents,
        "@/lib/payments/nice/stringing-attempt": signing,
        "@/lib/payments/nice/order-return-recovery": compileTsModule("lib/payments/nice/order-return-recovery.ts", {
          "next/headers": { cookies: async () => cookieStore },
          "@/lib/auth.utils": auth, "@/lib/auth/guest-resource-access.server": {},
          "@/app/features/orders/api/order-recovery": orderRecovery, "@/lib/payments/nice/session-evidence": evidence,
        }),
        "@/lib/payments/nice/server": {
          createNiceOrderId: () => new ObjectId().toHexString(), buildNiceOrderName: () => "결제",
          extractNiceCardInfo: () => null, extractNiceEasyPayProvider: () => null,
          cancelNicePaymentByTid: async ({ tid, orderId }) => {
            cancels++;
            assert.ok(mode.startsWith("cancel-"), context);
            assert.equal(orderWrites + passWrites, 0, context);
            if (mode === "cancel-lost") throw Error("취소 응답 유실");
            if (mode === "cancel-other-claim") rows.values().next().value.claim.sessionId = new ObjectId();
            return {
              resultCode: "0000", tid, orderId: mode === "cancel-wrong-order" ? "other" : orderId,
              amount: mode === "cancel-wrong-amount" ? "14000" : "15000",
              status: "canceled", balanceAmt: mode === "cancel-balance" ? "1000" : "0",
              ...(mode === "cancel-no-history" ? {} : {
                cancels: "[array]", "cancels.0.tid": "fixture-cancel", "cancels.0.amount": "15000",
                "cancels.0.cancelledAt": "2026-12-14T12:00:00Z",
              }),
            };
          },
          approveNicePaymentByTid: async ({ tid, amount }) => {
            approvals++;
            if (mode === "pg-lost") throw Error("승인 응답 유실");
            const orderId = tid.slice(4);
            if (mode.endsWith("decline") && approvals === 1) {
              const ediDate = "2026-12-14T12:00:00Z";
              return { resultCode: "9999", status: "failed", tid, orderId, amount: String(amount), ediDate,
                failedAt: ediDate, signature: mode === "decline" ? signature(tid + amount + ediDate + keys.NICEPAY_SECRET_KEY) : "" };
            }
            return { resultCode: "0000", tid, orderId: mode === "mismatch" ? "different" : orderId, amount: String(amount) };
          },
        },
        "@/lib/package-order-ownership": { findBlockingPackageOrderByUserId: async () => blocking },
        "@/app/features/packages/api/db": { getPackagePricingInfo: async () => ({ configById: { fixture: priceChanged ? { ...config, price: 16000 } : config, alternate: { ...config, id: "alternate" } } }) },
        "@/lib/package-orders/mark-paid": { markPackageOrderPaid: async () => {
          order.status = order.paymentStatus = "결제완료";
          if (mode === "internal-lost") throw Error("이용권 쓰기 실패");
          passWrites++;
          pass = { orderId: order._id, userId: order.userId, orderItemId: "package:fixture:3", status: "active" };
        } },
        "@/app/features/rentals/api/create-rental-order-core": {
          createRentalOrderCore: async ({ userObjectId, idemKey, paidMetadata }) => {
            orderWrites++;
            order = { _id: new ObjectId(), userId: userObjectId, idemKey, racketId: racket, days: 7,
              status: "paid", pointsUsed: 0, amount: { total: 15000, deposit: 5000 }, ...paidMetadata };
            if (mode === "internal-lost") throw Error("대여 주문 저장 응답 유실");
            return { id: String(order._id) };
          },
        },
      };
      const { POST } = compileTsModule(`app/api/payments/nice/${flow}/prepare/route.ts`, dependencies);
      const { GET } = compileTsModule(`app/api/payments/nice/${flow}/return/route.ts`, dependencies);
      const prepare = (headers = {}, packageId = "fixture", stringing) => POST(new Request("https://example.invalid/prepare", {
        method: "POST", headers: { "Nice-Purchase-Start": "1", "Nice-Purchase-Proof": proof, ...headers },
        body: JSON.stringify(flow === "rental" ? { racketId: String(racket), days: 7, stringing,
          refundAccount: { bank: "fixture", holder: "예금주", account: "1234567890" } }
          : { packageId, serviceInfo: { name: "구매자", phone: "01012345678", email: "buyer@example.invalid" } }),
      }));
      const callback = async ({ nice }) => {
        const response = await GET(new Request("https://example.invalid/return?" + new URLSearchParams({
          authResultCode: "0000", orderId: nice.orderId, tid: "tid-" + nice.orderId, clientId: nice.clientId,
          amount: String(nice.amount), authToken: "auth",
          signature: mode === "bad-signature" ? "bad" : signature("auth" + nice.clientId + nice.amount + keys.NICEPAY_SECRET_KEY),
        })));
        return { response, url: new URL(response.headers.get("location")) };
      };
      if (mode === "stringing-options") {
        const selected = { requested: true, stringId: String(new ObjectId()) };
        const product = { price: 1000, mountingFee: 1000, inventory: { stock: 5 }, gaugeInventories: [] };
        extra.products = {
          findOne: async () => ({ ...product, _id: new ObjectId(selected.stringId) }),
          updateOne: async ({ _id }, update, options) => {
            assert.ok(options.session.active && _id.equals(selected.stringId));
            product.paymentGuardRevision = (product.paymentGuardRevision ?? 0) + update.$inc.paymentGuardRevision;
            return { acknowledged: true, modifiedCount: 1 };
          },
        };
        const before = await prepare({}, undefined, selected);
        assert.equal(before.status, 200);
        const legacy = await before.json();
        product.gaugeInventories = [{ value: "1.25", stock: 5 }, { value: "1.30", stock: 5 }];
        assert.equal((await callback(legacy)).url.searchParams.get("code"), "PAYMENT_PROCESSING_FAILED");
        assert.equal(store.claims, 0);
        assert.equal(approvals, 0);
        assert.equal((await prepare({}, undefined, selected)).status, 400);
        assert.equal((await prepare({}, undefined, { ...selected, selectedGauge: "missing" })).status, 400);

        const first = await prepare({}, undefined, { ...selected, selectedGauge: " 1.25 " });
        assert.equal(first.status, 200);
        const left = await first.json();
        const row = sessions.find((session) => session.niceOrderId === left.nice.orderId);
        assert.equal(row.rentalPayload.stringing.selectedGauge, "1.25");
        assert.deepEqual(row.nicePurchaseIntent, { scope: left.purchaseScope, revision: left.purchaseRevision });
        const oldFingerprint = rows.get(left.purchaseScope).fingerprint;
        const second = await prepare({}, undefined, { ...selected, selectedGauge: "1.30" });
        assert.equal(second.status, 200);
        const right = await second.json();
        assert.equal(right.purchaseScope, left.purchaseScope);
        assert.notEqual(right.purchaseRevision, left.purchaseRevision);
        assert.notEqual(rows.get(right.purchaseScope).fingerprint, oldFingerprint);
        continue;
      }
      if (mode === "normal") {
        user = null;
        if (flow === "package") assert.equal((await prepare()).status, 401);
        else assert.equal((await prepare({ "Nice-Purchase-Proof": "" })).status, 409);
        user = flow === "rental" ? null : member;
      }
      const tabProofs = mode === "normal" && flow === "rental" ? await guestTabProofs() : [proof, proof];
      const [left, right] = await Promise.all(tabProofs.map(async (tabProof) => {
        const response = await prepare({ "Nice-Purchase-Proof": tabProof });
        const json = await response.json();
        assert.equal(response.status, 200, context + JSON.stringify(json));
        return json;
      }));
      assert.equal(left.purchaseRevision, right.purchaseRevision, context);
      assert.notEqual(left.nice.orderId, right.nice.orderId, context);

      if (mode === "claim-lost") loseClaimResponse();
      if (mode === "completion-lost") setCompleteError("before");
      if (mode === "legacy-ready") sessions.forEach((session) => delete session.nicePurchaseIntent);

      if (mode.startsWith("cancel-")) {
        priceChanged = true;
        const canceled = await callback(left);
        const released = mode === "cancel-full";
        assert.equal(canceled.url.searchParams.get("code"), released
          ? "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE" : "PAYMENT_PROCESSING_FAILED", context);
        await callback(left);
        assert.deepEqual([approvals, cancels, orderWrites, passWrites], [1, 1, 0, 0], context);
        assert.equal(rows.get(left.purchaseScope).state, released ? "ready" : "claimed", context);
        const next = await prepare();
        assert.equal(next.status, released ? 200 : 409, context);
        if (released) {
          const purchase = await next.json();
          assert.notEqual(purchase.purchaseRevision, left.purchaseRevision, context);
          await callback(right);
          assert.equal(approvals, 1, context);
          await callback(purchase);
          assert.deepEqual([approvals, cancels, orderWrites, passWrites], [2, 1, 1, 1], context);
        }
        continue;
      }

      if (mode === "decline") {
        assert.equal((await callback(left)).url.searchParams.get("code"), "APPROVE_FAILED", context);
        assert.equal(rows.get(left.purchaseScope).state, "ready");
        await callback(right);
      } else {
        await Promise.all([callback(left), callback(right)]);
      }
      const noApproval = ["bad-signature", "legacy-ready", "claim-lost"].includes(mode);
      assert.equal(approvals, noApproval ? 0 : mode === "decline" ? 2 : 1, context);
      const noOrder = noApproval || ["pg-lost", "mismatch", "unsigned-decline"].includes(mode);
      assert.equal(cancels, 0, context);
      assert.equal(orderWrites, noOrder ? 0 : 1, context);
      assert.equal(passWrites, flow === "package" && !noOrder && mode !== "internal-lost" ? 1 : 0, context);
      if (noOrder || mode === "internal-lost" && flow === "package") {
        if (!["bad-signature", "legacy-ready"].includes(mode)) {
          assert.equal(rows.get(left.purchaseScope).state, "claimed", context);
          assert.equal((await prepare()).status, 409, context);
          if (flow === "package") assert.equal((await prepare({}, "alternate")).status, 409, context);
        }
        continue;
      }

      const saved = sessions.find((session) => session.niceOrderId === order.paymentInfo.rawSummary.orderId);
      if (mode === "normal" && flow === "rental") {
        assert.equal(left.purchaseScope, right.purchaseScope);
        assert.deepEqual([rows.size, store.claims, approvals, orderWrites], [1, 1, 1, 1]);
        const payment = saved.niceOrderId === left.nice.orderId ? left : right;
        assert.equal((await callback(payment)).response.cookies.get("fixtureGuestRental")?.value, String(order._id));
        user = member;
        assert.equal((await callback(payment)).response.cookies.has("fixtureGuestRental"), false);
        continue;
      }
      if (mode === "normal") {
        for (const kind of ["pending_order", "active_pass"]) {
          blocking = { kind };
          assert.equal((await prepare()).status, 409, context);
        }
        blocking = null;
      }
      if (mode === "reversal") {
        order.status = flow === "rental" ? "canceled" : "취소";
        order.paymentStatus = "결제취소";
        order.paymentInfo.status = "canceled";
        order.paymentInfo.niceSync = { pgStatus: "canceled", originalOrderId: saved.niceOrderId,
          canceledAt: new Date(), cancelAmount: 15000, cancelOrderId: "reversal" };
        order.cancelRequest = { status: "approved_pending_finalization" };
        assert.equal((await prepare()).status, 409, context);
        order.cancelRequest = { status: "approved", processedAt: new Date() };
        if (pass) pass.status = "cancelled";
      } else if (flow === "rental") {
        order.status = "returned";
        order.paymentStatus = "부분취소";
        order.depositRefundedAt = new Date();
        order.paymentInfo.depositRefund = { status: "completed", provider: "nicepay",
          tid: saved.paymentKey, pgStatus: "partialcanceled", amount: 5000 };
      } else {
        pass.status = "expired";
        pass.remainingCount = 0;
      }
      assert.equal((await prepare({ "Nice-Purchase-Revision": left.purchaseRevision,
        "Nice-Purchase-Scope": left.purchaseScope })).status, 409, context);
      setCompleteError(undefined);
      const next = await prepare();
      assert.equal(next.status, 200, context + await next.clone().text());
      assert.notEqual((await next.json()).purchaseRevision, left.purchaseRevision, context);
      assert.equal(orderWrites, 1, context);
    }
  }
});
