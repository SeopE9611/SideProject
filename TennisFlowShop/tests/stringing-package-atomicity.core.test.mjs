import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { Socket } from "node:net";
import vm from "node:vm";
import ts from "typescript";
import { ObjectId } from "mongodb";
import { z } from "zod";

// This is an optimistic, synthetic transaction model, NOT a MongoDB test.
// Every TS import is explicit; unknown dependencies and live I/O fail closed.
let liveAttempts = 0;
const blockLive = () => { liveAttempts++; throw new Error("LIVE_IO_FORBIDDEN"); };
test.mock.method(globalThis, "fetch", blockLive);
test.mock.method(Socket.prototype, "connect", blockLive);
test.after(() => assert.equal(liveAttempts, 0));
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
function load(path, stubs = {}, env = {}) {
  const { outputText } = ts.transpileModule(read(path), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const compiledModule = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports){${outputText}\n})`, {
    // 모듈 간에 전달되는 오류는 같은 Error 생성자로 판별한다.
    Response, Request, URL, URLSearchParams, Date, Error, console: { error() {}, warn() {}, log() {} },
    process: { env: { NICEPAY_CLIENT_KEY: "synthetic", NICEPAY_SECRET_KEY: "synthetic", ...env } },
  })((id) => {
    assert.ok(Object.hasOwn(stubs, id), `unstubbed dependency: ${id}`);
    return stubs[id];
  }, compiledModule, compiledModule.exports);
  return compiledModule.exports;
}
const clone = (v) => v instanceof ObjectId ? new ObjectId(v.toHexString())
  : v instanceof Date ? new Date(v) : Array.isArray(v) ? v.map(clone)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) : v;
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const get = (o, p) => p.split(".").reduce((v, k) => Array.isArray(v) && !/^\d+$/.test(k) ? v.map((x) => x?.[k]) : v?.[k], o);
function matches(doc, filter) {
  return Object.entries(filter).every(([key, value]) => {
    if (key === "$expr") {
      assert.equal(JSON.stringify(value), JSON.stringify({ $gt: ["$expiresAt", "$$NOW"] }));
      return doc.expiresAt > new Date();
    }
    if (key === "$or") return value.some((f) => matches(doc, f));
    if (key === "$and") return value.every((f) => matches(doc, f));
    const actual = get(doc, key);
    if (value && typeof value === "object" && Object.keys(value).some((k) => k.startsWith("$"))) {
      return Object.entries(value).every(([op, expected]) => {
        if (op === "$exists") return (actual !== undefined) === expected;
        if (op === "$gte") return actual >= expected;
        if (op === "$lte") return actual <= expected;
        if (op === "$gt") return actual > expected;
        if (op === "$in") return expected.some((v) =>
          Array.isArray(actual) ? actual.some((element) => equal(element, v)) : equal(actual, v));
        if (op === "$nin") return expected.every((v) => !equal(actual, v));
        if (op === "$ne") return !equal(actual, expected);
        if (op === "$elemMatch") return actual?.some((v) => matches(v, expected));
        assert.fail(`unsupported filter ${op}`);
      });
    }
    return value === null ? actual == null : Array.isArray(actual) && !Array.isArray(value) ? actual.some((v) => equal(v, value)) : equal(actual, value);
  });
}
function mutate(doc, path, value, kind, filter, options) {
  const parts = path.split(".");
  function visit(target, index) {
    const key = parts[index];
    if (key === "$" || key.startsWith("$[")) {
      const arrayName = parts[index - 1];
      const identifier = key.slice(2, -1);
      const candidateFilter = key === "$"
        ? filter[arrayName]?.$elemMatch ?? { applicationId: filter[`${arrayName}.applicationId`] }
        : Object.fromEntries((options.arrayFilters ?? []).flatMap((f) => Object.entries(f))
          .filter(([k]) => k.startsWith(`${identifier}.`)).map(([k, v]) => [k.slice(identifier.length + 1), v]));
      const elements = target.filter((item) => matches(item, candidateFilter));
      for (const item of key === "$" ? elements.slice(0, 1) : elements) visit(item, index + 1);
      return;
    }
    if (index < parts.length - 1) { target[key] ??= {}; visit(target[key], index + 1); return; }
    if (kind === "$inc") target[key] = (target[key] ?? 0) + value;
    else if (kind === "$push") { target[key] ??= []; target[key].push(...clone(value.$each ?? [value])); }
    else if (kind === "$unset") delete target[key];
    else target[key] = clone(value);
  }
  visit(doc, 0);
}
function model(seed) {
  const m = { data: clone(seed), version: 0, retries: 0, commits: 0, rollbacks: 0, effects: 0, pg: 0, slots: [], fail: null, hook: null };
  const table = (name, options) => (options?.session?.local ?? m.data)[name] ??= [];
  const collection = (name) => ({
    async findOne(filter, options) {
      await m.hook?.({ name, filter, read: true, options });
      return clone(table(name, options).find((d) => matches(d, filter)) ?? null);
    },
    find(filter, options) {
      m.onFind?.(name, options);
      const cursor = { sort() { return cursor; }, limit() { return cursor; },
        async next() { return clone(table(name, options).find((d) => matches(d, filter)) ?? null); },
        async toArray() { return clone(table(name, options).filter((d) => matches(d, filter))); } };
      return cursor;
    },
    async insertOne(doc, options) {
      if (m.fail?.(name, doc)) throw new Error("SYNTHETIC_WRITE_FAILURE");
      if (name === "service_pass_consumptions" && table(name, options).some((d) => equal(d.passId, doc.passId) && equal(d.applicationId, doc.applicationId))) {
        throw Object.assign(new Error("duplicate consumption"), { code: 11000 });
      }
      const insertedId = doc._id ?? new ObjectId();
      table(name, options).push(clone({ ...doc, _id: insertedId }));
      if (!options?.session) m.version++;
      return { insertedId, acknowledged: true };
    },
    async deleteOne(filter, options) {
      const docs = table(name, options), i = docs.findIndex((d) => matches(d, filter));
      if (i >= 0) docs.splice(i, 1);
      return { deletedCount: i >= 0 ? 1 : 0 };
    },
    async countDocuments(filter, options) {
      return table(name, options).filter((doc) => matches(doc, filter)).length;
    },
    async deleteMany(filter, options) {
      await m.beforeDelete?.(filter, options);
      const docs = table(name, options);
      const remaining = docs.filter((doc) => !matches(doc, filter));
      const deletedCount = docs.length - remaining.length;
      docs.splice(0, docs.length, ...remaining);
      return { deletedCount };
    },
    async updateMany(filter, update, options) {
      const matching = table(name, options).filter((doc) => matches(doc, filter));
      for (const doc of matching) await collection(name).updateOne({ _id: doc._id }, update, options);
      return { matchedCount: matching.length };
    },
    async updateOne(filter, update, options = {}) {
      assert.ok(arguments.length <= 3, "MongoDB updateOne accepts one options argument");
      await m.hook?.({ name, filter, update, options });
      if (m.fail?.(name, update)) throw new Error("SYNTHETIC_WRITE_FAILURE");
      const docs = table(name, options);
      let doc = docs.find((d) => matches(d, filter));
      const existed = !!doc;
      if (!doc && options.upsert) { doc = { _id: filter._id }; docs.push(doc); }
      if (!doc) return { matchedCount: 0, modifiedCount: 0, acknowledged: true };
      const before = clone(doc);
      for (const [kind, fields] of Object.entries(update)) {
        if (kind === "$setOnInsert" && existed) continue;
        for (const [path, value] of Object.entries(fields)) mutate(doc, path, value, kind, filter, options);
      }
      if (!options.session) m.version++;
      return { matchedCount: existed ? 1 : 0, modifiedCount: existed && !equal(before, doc) ? 1 : 0, acknowledged: true };
    },
    async findOneAndUpdate(filter, update, options) {
      const result = await collection(name).updateOne(filter, update, options);
      return result.matchedCount ? collection(name).findOne({ _id: filter._id }, options) : null;
    },
  });
  const client = { startSession() {
    const session = { local: null, inTransaction() { return session.local !== null; },
      async withTransaction(fn) {
        assert.equal(session.inTransaction(), false, "no nested transaction");
        for (let attempt = 0; attempt < 5; attempt++) {
          const version = m.version; session.local = clone(m.data);
          try {
            const result = await fn();
            await m.beforeCommit?.(session);
            if (version !== m.version) { m.retries++; continue; }
            m.data = session.local; m.version++; m.commits++;
            return result;
          } catch (error) { m.rollbacks++; throw error; }
          finally { session.local = null; }
        }
        throw new Error("SYNTHETIC_RETRY_EXHAUSTED");
      }, async endSession() { assert.equal(session.local, null); session.ended = true; } };
    (m.sessions ??= []).push(session);
    return session;
  } };
  m.db = { client, collection }; client.db = () => m.db;
  return m;
}
const userId = new ObjectId("507f1f77bcf86cd799439001");
const passId = new ObjectId("507f1f77bcf86cd799439002");
const appId = new ObjectId("507f1f77bcf86cd799439003");
const orderId = new ObjectId("507f1f77bcf86cd799439004");
const productId = new ObjectId("507f1f77bcf86cd799439005");
const requestedId = new ObjectId("507f1f77bcf86cd799439006");
function seed(consumed = true) {
  return {
    users: [{ _id: userId, role: "admin" }],
    service_passes: [{ _id: passId, userId, orderId, status: "active", usedCount: consumed ? 1 : 0,
      remainingCount: consumed ? 2 : 3, expiresAt: new Date("2099-01-01"), redemptions: consumed ? [{ applicationId: appId }] : [] }],
    service_pass_consumptions: consumed ? [{ _id: new ObjectId(), passId, applicationId: appId, count: 1 }] : [],
    packageOrders: [{ _id: orderId, paymentStatus: "결제완료" }],
    orders: [{ _id: orderId, userId, status: "결제완료", items: [] }],
    stringing_applications: [{ _id: appId, userId, status: consumed ? "검토 중" : "draft", cancelRequest: { status: consumed ? "requested" : "none" },
      packageApplied: consumed, packagePassId: consumed ? passId : null, paymentStatus: "결제완료", paymentInfo: { provider: "bank_transfer" },
      stringDetails: { stringTypes: [String(productId)] }, meta: { selectedGauge: "1.25", gaugeStockDeductedAt: new Date(0), unrelated: "keep" } }],
    products: [{ _id: productId, sold: 5, inventory: { stock: 10 }, gaugeInventories: [{ value: "1.25", stock: 10 }],
      colorInventories: [{ value: "red", stock: 10 }], variantInventories: [{ colorValue: "red", gaugeValue: "1.25", stock: 10 }] }],
  };
}
const stockAudit = load("lib/product-stock-audit.ts", { mongodb: { ObjectId } });
const slotEngine = load("app/features/stringing-applications/lib/slotEngine.ts");
const stringingPaymentPolicy = load("lib/payments/nice/stringing-payment-policy.ts", {
  "@/lib/date/payment-event-date": load("lib/date/payment-event-date.ts"),
});
const passes = load("lib/passes.service.ts", { mongodb: { ObjectId }, "@/lib/pass-status": load("lib/pass-status.ts") });
function stubImports(path, overrides) {
  const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.ES2022, true);
  const stubs = {};
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) stubs[statement.moduleSpecifier.text] = new Proxy({}, {
      get: (_, key) => () => { throw new Error(`unused dependency called: ${statement.moduleSpecifier.text}.${String(key)}`); },
    });
  }
  return { ...stubs, ...overrides };
}
const dateEvidence = load("lib/date/payment-event-date.ts");
const statusEvidence = load("lib/status/flow-status.ts");
const adminShipping = load("app/features/stringing-applications/lib/admin-shipping.ts", {
  "@/app/features/stringing-applications/lib/collection": load("app/features/stringing-applications/lib/collection.ts"),
  "@/lib/order-shipping": load("lib/order-shipping.ts"),
  "@/lib/status/flow-status": statusEvidence,
});
const statusCsrf = load("lib/admin/adminCsrf.ts");
const paymentLifecycle = load("lib/payments/payment-lifecycle-view.ts", {
  "@/lib/date/payment-event-date": dateEvidence,
  "@/lib/orders/cancel-finalization": load("lib/orders/cancel-finalization.ts"),
  "@/lib/status/flow-status": statusEvidence,
  "@/lib/payments/nice/session-evidence": load("lib/payments/nice/session-evidence.ts", {
    "@/lib/date/payment-event-date": dateEvidence,
  }),
  "@/lib/payments/nice/stringing-payment-policy": stringingPaymentPolicy,
});
const attemptPath = "lib/payments/nice/stringing-attempt.ts";
const stringingAttempt = load(attemptPath, stubImports(attemptPath, {
  mongodb: { ObjectId }, "node:crypto": { createHash, timingSafeEqual }, "node:buffer": { Buffer },
  "@/lib/date/payment-event-date": dateEvidence,
}));
const demoBlock = (m) => () => m.demo ? Response.json({ error: "Demo" }, { status: 403 }) : null;
function handlers(m) {
  const path = "app/features/stringing-applications/api/handlers.ts";
  return load(path, stubImports(path, {
    mongodb: { ObjectId }, "next/server": { NextResponse: Response },
    "@/lib/orders/cancel-write-guard": load("lib/orders/cancel-write-guard.ts", {
      "@/lib/orders/cancel-finalization": load("lib/orders/cancel-finalization.ts"),
      "@/lib/status/flow-status": load("lib/status/flow-status.ts"),
    }),
    "@/app/features/stringing-applications/lib/collection": { normalizeCollection: (v) => v },
    "@/lib/payments/nice/stringing-payment-policy": stringingPaymentPolicy,
    "@/lib/payments/nice/stringing-attempt": stringingAttempt,
    "@/lib/payments/payment-lifecycle-view": paymentLifecycle,
    "@/app/features/stringing-applications/lib/admin-shipping": adminShipping,
    "@/lib/application-status": load("lib/application-status.ts"),
    "@/app/features/stringing-applications/lib/package-pricing": load("app/features/stringing-applications/lib/package-pricing.ts"),
    "@/lib/admin/verifyAdminCsrf": load("lib/admin/verifyAdminCsrf.ts", {
      "next/server": { NextResponse: Response },
      "@/lib/admin/adminCsrf": statusCsrf,
      "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: demoBlock(m) },
    }),
    "@/lib/search-email": { normalizeEmailForSearch: (v) => v?.toLowerCase() ?? "" },
    "@/app/features/stringing-applications/lib/visitReservationGuard": { guardVisitReservation: async (p) => {
      assert.ok(p.session.inTransaction()); assert.equal(String(p.excludeApplicationId), String(appId));
      m.slots.push(p); return { durationMinutes: 30 * p.slotCount };
    } },
    "next/headers": { cookies: async () => ({ get: () => ({ value: "synthetic" }) }) },
    "@/lib/mongodb": { getDb: async () => m.db, default: Promise.resolve(m.db.client) },
    "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: String(userId), role: "admin" }) },
    "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: demoBlock(m) },
    "@/lib/status/flow-status": load("lib/status/flow-status.ts"),
    "@/lib/passes.service": passes,
    "node:crypto": { createHash, randomUUID: () => "synthetic-cancel-token" },
    "@/lib/audit": { appendAudit: async () => {} },
    "@/lib/admin-alerts/sendAdminOperationalAlert": { sendAdminOperationalAlert: async () => {} },
    "@/lib/admin-alerts/formatters": load("lib/admin-alerts/formatters.ts"),
    "@/lib/payments/toss/session": { tossPaymentSessions: (db) => db.collection("toss_payment_sessions") },
    "@/lib/admin/appendAdminAudit": { appendAdminAudit: async () => { m.effects++; } },
    "@/lib/risk/recordCancelRefundSignal": { buildCancelRefundSubject: () => ({}), recordCancelRefundSignal: async () => { m.effects++; } },
    "@/lib/payments/nice/server": {
      getNicePaymentByTid: async ({ tid }) => {
        assert.equal(tid, "synthetic-tid");
        return { resultCode: "0000", status: "paid", tid, orderId: "synthetic-order", amount: "10000", balanceAmt: "10000" };
      },
      cancelNicePaymentByTid: async ({ tid, orderId }) => {
        assert.equal(tid, "synthetic-tid"); assert.equal(orderId, "synthetic-order");
        assert.equal(m.sessions?.some((session) => session.inTransaction()) ?? false, false);
        assert.equal(m.data.stringing_applications[0].cancelRequest.pgCancelClaim.status, "processing");
        assert.ok(m.data.stringing_applications[0].cancelRequest.pgCancelClaim.postAttemptedAt);
        m.pg++;
        return { resultCode: "0000", status: "canceled", tid: "synthetic-tid", balanceAmt: "0" };
      },
    },
  }));
}
const memberIntentPath = "app/features/stringing-applications/api/member-submission-intent.ts";
const memberIntentImport = "@/app/features/stringing-applications/api/member-submission-intent";
const loadMemberIntent = (enabled = false, cardPaymentsEnabled = true) => load(memberIntentPath, {
  mongodb: { ObjectId }, "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => cardPaymentsEnabled },
},
  { STRINGING_MEMBER_INTENTS_ENABLED: String(enabled), STRINGING_MEMBER_INTENTS_ORIGIN: "https://synthetic.invalid" });

function submit(m, memberIntents = loadMemberIntent(), cardPaymentsEnabled = true) {
  const path = "app/features/stringing-applications/api/submit-core.ts";
  return load(path, stubImports(path, {
    mongodb: { ObjectId }, "node:crypto": { createHash },
    [memberIntentImport]: memberIntents,
    "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => cardPaymentsEnabled },
    "@/lib/orders/cancel-write-guard": load("lib/orders/cancel-write-guard.ts", {
      "@/lib/orders/cancel-finalization": load("lib/orders/cancel-finalization.ts"),
      "@/lib/status/flow-status": load("lib/status/flow-status.ts"),
    }),
    "@/app/features/stringing-applications/lib/collection": { normalizeCollection: (v) => v },
    "@/app/features/stringing-applications/lib/package-pricing": load("app/features/stringing-applications/lib/package-pricing.ts"),
    "@/app/features/stringing-applications/lib/slotEngine": { ...slotEngine, loadStringingSettings: async () => ({}), resolveDaySchedule: () => ({ interval: 30 }) },
    "@/app/features/stringing-applications/lib/visitReservationGuard": { guardVisitReservation: async (p) => {
      assert.ok(p.session.inTransaction());
      if (m.slotUnavailable) throw Object.assign(new Error("VISIT_SLOT_UNAVAILABLE"), { status: 409, code: "VISIT_SLOT_UNAVAILABLE" });
      m.slots.push(p);
    } },
    "@/lib/passes.service": passes,
    "@/lib/pricing": { calcStringingTotal: async () => 10000, calcStringingMountingFeeByProductId: async () => 10000 },
    "@/lib/portfolio-demo/interactive.server": { shouldPreservePortfolioDemoInventory: () => false },
    "@/lib/claims": { normalizeEmail: (v) => v ?? "" },
    "@/lib/search-email": { normalizeEmailForSearch: (v) => v ?? "" },
    "@/lib/public-visibility": { productVisibilityFilterFor: () => ({}) },
    "@/lib/public-visibility-viewer": { getVisibilityViewerFromCookies: async () => ({}) },
  })).submitStringingApplicationCore;
}
const request = (body = {}) => new Request("https://synthetic.invalid/cancel", { method: "POST", body: JSON.stringify(body) });
const statusRequest = (body, headers = {
  origin: "http://localhost:3000",
  cookie: `${statusCsrf.ADMIN_CSRF_COOKIE_KEY}=synthetic`,
  [statusCsrf.ADMIN_CSRF_HEADER_KEY]: "synthetic",
}) => new Request("http://localhost:3000/status", { method: "PATCH", headers, body: JSON.stringify(body) });
const workflowPayload = (h, app, body) => ({
  expectedRevision: h.getStringingWorkflowRevision(app), ...body,
});
const context = { params: { id: String(appId) } };
const input = { applicationId: String(appId), name: "synthetic", phone: "000", stringTypes: ["custom"] };

test("consume then revert once, including legacy missing reverted and active caller session", async () => {
  const m = model(seed(false));
  const session = m.db.client.startSession();
  await session.withTransaction(async () => {
    await passes.consumePass(m.db, passId, appId, 1, { session });
    await passes.revertConsumption(m.db, passId, appId, { session });
  });
  assert.equal(m.commits, 1);
  assert.equal(m.data.service_passes[0].remainingCount, 3);
  assert.equal(m.data.service_passes[0].usedCount, 0);
  assert.equal(m.data.service_passes[0].redemptions[0].reverted, true);
});
test("repeated and simultaneous restoration increments only once", async () => {
  const m = model(seed()); m.data.service_pass_consumptions[0].reverted = false;
  await Promise.all([passes.revertConsumption(m.db, passId, appId), passes.revertConsumption(m.db, passId, appId)]);
  await passes.revertConsumption(m.db, passId, appId);
  assert.equal(m.data.service_passes[0].remainingCount, 3);
  assert.equal(m.data.service_passes[0].usedCount, 0);
  assert.ok(m.retries > 0);
});
for (const mismatch of ["write failure", "missing redemption", "insufficient used count"]) {
  test(`restore rolls back log on ${mismatch}`, async () => {
    const m = model(seed());
    if (mismatch === "write failure") m.fail = (name) => name === "service_passes";
    if (mismatch === "missing redemption") m.data.service_passes[0].redemptions = [];
    if (mismatch === "insufficient used count") m.data.service_passes[0].usedCount = 0;
    const before = clone(m.data);
    await assert.rejects(passes.revertConsumption(m.db, passId, appId));
    assert.deepEqual(m.data, before);
  });
}
test("insufficient balance consumes nothing in caller transaction", async () => {
  const m = model(seed(false)); m.data.service_passes[0].remainingCount = 0;
  const session = m.db.client.startSession(); const before = clone(m.data);
  await assert.rejects(session.withTransaction(() => passes.consumePass(m.db, passId, appId, 1, { session })));
  assert.deepEqual(m.data, before);
});
for (const name of ["handleStringingCancelApprove", "handleStringingAdminCancel", "handleApplicationCancelApprove", "handleUpdateApplicationStatus"]) {
  test(`${name}: resources, history and cancellation commit together`, async () => {
    const m = model(seed());
    const h = handlers(m);
    const req = name === "handleUpdateApplicationStatus"
      ? statusRequest(workflowPayload(h, m.data.stringing_applications[0], { status: "취소", expectedStatus: "검토 중" }))
      : request({ reason: "synthetic", status: "취소" });
    const response = await h[name](req, context);
    assert.equal(response.status, 200, await response.text());
    assert.equal(m.data.stringing_applications[0].status, "취소");
    assert.equal(m.data.products[0].inventory.stock, 11);
    assert.equal(m.data.products[0].productRevision, 1);
    assert.equal(m.data.service_passes[0].remainingCount, 3);
    assert.equal(m.data.stringing_applications[0].meta.unrelated, "keep");
    assert.equal(m.data.stringing_applications[0].history.length, 1);
    assert.equal(m.pg, 0);
  });
}
for (const failure of ["products", "service_passes", "final application"]) {
  test(`cancel rolls back everything and emits no success audit on ${failure} failure`, async () => {
    const m = model(seed()); const before = clone(m.data);
    m.fail = (name, update) => name === failure || (failure === "final application" && name === "stringing_applications" && !!update.$push);
    const response = await handlers(m).handleStringingCancelApprove(request(), context);
    assert.equal(response.status, 500);
    assert.deepEqual(m.data, before);
    assert.equal(m.effects, 0);
  });
}
test("restore matchedCount=0 aborts all cancellation writes", async () => {
  const m = model(seed()); m.data.products[0].sold = 0; const before = clone(m.data);
  assert.equal((await handlers(m).handleStringingCancelApprove(request(), context)).status, 409);
  assert.deepEqual(m.data, before); assert.equal(m.effects, 0);
});
test("request approval vs direct cancellation restores once", async () => {
  const m = model(seed()); const h = handlers(m);
  const responses = await Promise.all([h.handleStringingCancelApprove(request(), context), h.handleStringingAdminCancel(request({ reason: "synthetic" }), context)]);
  assert.equal(responses.filter((r) => r.status === 200).length, 1);
  assert.equal(m.data.products[0].inventory.stock, 11);
  assert.equal(m.data.service_passes[0].remainingCount, 3);
  assert.equal(m.data.stringing_applications[0].history.length, 1);
});
for (const field of ["orderId", "rentalId", "paymentSource"]) {
  test(`stale independent cancel rejects newly linked ${field}`, async () => {
    const m = model(seed()); let changed = false;
    m.hook = ({ name, update }) => {
      if (!changed && name === "stringing_applications" && update) {
        changed = true; m.data.stringing_applications[0][field] = field === "paymentSource" ? `order:${orderId}` : orderId; m.version++;
      }
    };
    assert.equal((await handlers(m).handleStringingCancelApprove(request(), context)).status, 409);
    assert.equal(m.data.products[0].inventory.stock, 10);
    assert.equal(m.data.service_passes[0].remainingCount, 2);
    assert.equal(m.effects, 0);
  });
}
for (const variant of [false, true]) {
  test(`color${variant ? "+variant" : " only"} restore preserves existing markers`, async () => {
    const m = model(seed()); const app = m.data.stringing_applications[0];
    app.meta.selectedColor = "red"; app.meta.colorStockDeductedAt = new Date(0);
    if (variant) app.stockDeduction = { mode: "variant", colorValue: "red", gaugeValue: "1.25" };
    else delete app.meta.gaugeStockDeductedAt;
    assert.equal((await handlers(m).handleStringingCancelApprove(request(), context)).status, 200);
    assert.equal(m.data.products[0].inventory.stock, 11);
    assert.equal(m.data.products[0].colorInventories[0].stock, 11);
    if (variant) {
      assert.equal(m.data.products[0].variantInventories[0].stock, 11);
      assert.ok(m.data.stringing_applications[0].stockRestore.variantStockRestoredAt);
    } else assert.ok(m.data.stringing_applications[0].meta.colorStockRestoredAt);
  });
}
for (const representation of ["ObjectId", "string"]) {
  test(`canonical draft ${representation} ID is used for consumption, persistence and visit exclusion`, async () => {
    const m = model(seed(false)); const app = m.data.stringing_applications[0];
    app.orderId = representation === "string" ? String(orderId) : orderId;
    m.data.stringing_applications.push({ ...clone(app), _id: requestedId });
    const result = await submit(m)({ db: m.db, userId, input: { ...input, applicationId: String(requestedId), orderId: String(orderId), shippingInfo: { collectionMethod: "visit" } } });
    assert.equal(String(result.applicationId), String(appId));
    assert.equal(String(m.data.service_pass_consumptions[0].applicationId), String(appId));
    assert.equal(String(m.slots[0].excludeApplicationId), String(appId));
    assert.equal(m.data.stringing_applications[0].status, "검토 중");
    assert.equal(m.data.service_passes[0].remainingCount, 2);
  });
}
test("non-visit submission storage failure rolls back consumption", async () => {
  const m = model(seed(false)); const before = clone(m.data);
  m.fail = (name, update) => name === "stringing_applications" && !!update.$set?.submittedAt;
  await assert.rejects(submit(m)({ db: m.db, userId, input }));
  assert.deepEqual(m.data, before);
});
test("concurrent submissions of one draft consume once and reject stale retry", async () => {
  const m = model(seed(false)); const core = submit(m);
  const results = await Promise.allSettled([core({ db: m.db, userId, input }), core({ db: m.db, userId, input })]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.status, 409);
  assert.equal(m.data.service_pass_consumptions.length, 1);
  assert.equal(m.data.service_passes[0].remainingCount, 2);
});
test("explicit application cannot move to another parent", async () => {
  const m = model(seed(false)); m.data.stringing_applications[0].orderId = requestedId;
  await assert.rejects(submit(m)({ db: m.db, userId, input: { ...input, orderId: String(orderId) } }), (e) => e.status === 409);
  assert.equal(m.data.service_pass_consumptions.length, 0);
});
test("offline package use and revert routes retain caller-owned transactions and reject a second revert", async () => {
  const m = model(seed(false));
  m.data.offline_customers = [{ _id: productId, linkedUserId: userId }];
  m.data.offline_service_records = [{ _id: appId, offlineCustomerId: productId }];
  const shared = {
    mongodb: { ObjectId }, zod: { z }, "next/server": { NextResponse: Response },
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, db: m.db, admin: { _id: userId } }) },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => ({ ok: true }) },
    "@/lib/audit": { appendAudit: async () => { m.effects++; } },
    "@/lib/passes.service": passes, "@/lib/pass-status": load("lib/pass-status.ts"),
  };
  const usePath = "app/api/admin/offline/records/[id]/package/use/route.ts";
  const revertPath = "app/api/admin/offline/records/[id]/package/revert/route.ts";
  const use = load(usePath, stubImports(usePath, shared)).POST;
  const revert = load(revertPath, stubImports(revertPath, shared)).POST;
  const ctx = { params: Promise.resolve({ id: String(appId) }) };
  const used = await use(request({ passId: String(passId), usedCount: 1 }), ctx);
  assert.equal(used.status, 200, await used.text());
  assert.equal(m.data.offline_service_records[0].workRevision, 1);
  assert.equal(m.data.service_passes[0].remainingCount, 2);
  const restored = await revert(request({ reason: "synthetic" }), ctx);
  assert.equal(restored.status, 200, await restored.text());
  assert.equal(m.data.service_passes[0].remainingCount, 3);
  assert.equal((await revert(request({ reason: "synthetic" }), ctx)).status, 409);
  assert.equal(m.data.offline_service_records[0].workRevision, 2);
  assert.equal(m.data.service_passes[0].remainingCount, 3);
  assert.equal(m.effects, 2);
});
for (const representation of ["ObjectId", "string"]) {
  for (const provider of ["bank_transfer", "nicepay"]) {
    for (const failure of [null, "products", "service_passes", "stringing_applications", "orders"]) {
      test(`order finalization: ${representation}, ${provider}, failure=${failure}`, async () => {
        const m = model(seed());
        m.data.orders[0].paymentStatus = provider === "nicepay" ? "결제취소" : "결제완료";
        m.data.orders[0].paymentInfo = { provider, status: provider === "nicepay" ? "canceled" : "paid" };
        m.data.orders[0].shippingInfo = { shippingMethod: "visit" };
        m.data.users[0].pointsBalance = 50;
        m.data.points_transactions = [
          { refKey: `order:${orderId}:spend`, status: "confirmed", amount: -100 },
          { refKey: `order_reward:${orderId}`, status: "confirmed", amount: 50 },
        ];
        m.data.orders[0].cancelRequest = { status: "requested" };
        m.data.stringing_applications[0].orderId = representation === "string" ? String(orderId) : orderId;
        const finalization = load("lib/orders/cancel-finalization.ts");
        const guard = load("lib/orders/cancel-write-guard.ts", {
          "@/lib/orders/cancel-finalization": finalization,
          "@/lib/status/flow-status": load("lib/status/flow-status.ts"),
        });
        const path = "app/api/orders/[id]/cancel-approve/route.ts";
        let uuidSequence = 0;
        const route = load(path, stubImports(path, {
          "node:crypto": { randomUUID: () => `00000000-0000-4000-8000-${String(++uuidSequence).padStart(12, "0")}` },
          "@/lib/product-stock-audit": stockAudit,
          mongodb: { ObjectId }, "next/server": { NextResponse: Response },
          "next/headers": { cookies: async () => ({ get: () => ({ value: "synthetic" }) }) },
          "@/lib/mongodb": { default: Promise.resolve(m.db.client) },
          "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: String(userId), role: "admin" }) },
          "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => ({ ok: true }) },
          "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: () => null },
          "@/lib/orders/cancel-write-guard": guard,
          "@/lib/orders/cancel-finalization": finalization,
          "@/lib/orders/cancel-refund-policy": load("lib/orders/cancel-refund-policy.ts"),
          "@/lib/passes.service": passes,
          // Model ledger/balance writes to verify route ownership of the transaction
          // and refKey guards; this does not exercise points.service internals.
          "@/lib/points.service": Object.fromEntries(["grantPoints", "deductPoints"].map((name) => [name, async (db, params, options) => {
            assert.ok(options.session.inTransaction());
            await db.collection("points_transactions").insertOne(params, options);
            await db.collection("users").updateOne({ _id: userId }, { $inc: { pointsBalance: name === "grantPoints" ? params.amount : -params.amount } }, options);
          }])),
          "@/lib/admin/appendAdminAudit": { appendAdminAudit: async () => { m.effects++; } },
          "@/lib/risk/recordCancelRefundSignal": { buildCancelRefundSubject: () => ({}), recordCancelRefundSignal: async () => { m.effects++; } },
        }));
        const before = clone(m.data);
        m.fail = (name) => name === failure;
        const response = await route.POST(request(), { params: Promise.resolve({ id: String(orderId) }) });
        if (failure) {
          assert.ok(response.status >= 400);
          assert.deepEqual(m.data, before);
          assert.equal(m.effects, 0);
          m.fail = null;
          const retry = await route.POST(request(), { params: Promise.resolve({ id: String(orderId) }) });
          assert.equal(retry.status, 200, await retry.text());
        } else {
          assert.equal(response.status, 200, await response.text());
        }
        assert.equal(m.commits, 1);
        assert.equal(m.data.orders[0].status, "취소");
        assert.equal(m.data.stringing_applications[0].status, "취소");
        assert.equal(m.data.service_passes[0].remainingCount, 3);
        assert.equal(m.data.products[0].inventory.stock, 11);
        assert.equal(m.data.users[0].pointsBalance, 100);
        assert.equal(m.data.points_transactions.length, 4);
        const finalized = clone(m.data);
        assert.equal((await route.POST(request(), { params: Promise.resolve({ id: String(orderId) }) })).status, 400);
        assert.deepEqual(m.data, finalized);
        assert.equal(m.pg, 0);
      });
    }
  }
}
test("simultaneous approvals of one independent application restore once", async () => {
  const m = model(seed()); const h = handlers(m);
  const responses = await Promise.all([h.handleStringingCancelApprove(request(), context), h.handleStringingCancelApprove(request(), context)]);
  assert.equal(responses.filter((r) => r.status === 200).length, 1);
  assert.equal(m.data.products[0].inventory.stock, 11);
  assert.equal(m.data.service_passes[0].remainingCount, 3);
});
test("stale generic status change cannot overwrite a committed independent cancellation", async () => {
  const m = model(seed()); const h = handlers(m);
  m.data.stringing_applications[0].cancelRequest = { status: "none" };
  let release, arrived;
  const paused = new Promise((resolve) => { arrived = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  m.hook = async ({ name, update }) => {
    if (name === "stringing_applications" && update?.$set?.status === "접수완료") { arrived(); await gate; }
  };
  const payload = workflowPayload(h, m.data.stringing_applications[0], { status: "접수완료", expectedStatus: "검토 중" });
  const stale = h.handleUpdateApplicationStatus(statusRequest(payload), context);
  const first = await Promise.race([paused.then(() => null), stale]);
  assert.equal(first, null, first ? await first.text() : undefined);
  const canceled = await h.handleStringingAdminCancel(request({ reason: "synthetic" }), context);
  release();
  assert.equal(canceled.status, 200, await canceled.text());
  assert.equal((await stale).status, 409);
  assert.equal(m.data.stringing_applications[0].status, "취소");
  assert.equal(m.data.stringing_applications[0].history.length, 1);
});
test("order-linked non-visit product deduction rolls back when application persistence fails", async () => {
  const m = model(seed(false)); const app = m.data.stringing_applications[0];
  app.orderId = orderId; app.meta = {};
  const before = clone(m.data); let deducted = false;
  m.hook = ({ name, update }) => { if (name === "products" && update?.$inc?.["inventory.stock"] < 0) deducted = true; };
  m.fail = (name, update) => name === "stringing_applications" && !!update.$set?.submittedAt;
  await assert.rejects(submit(m)({ db: m.db, userId, input: { ...input, orderId: String(orderId), stringTypes: [String(productId)], selectedGauge: "1.25", selectedColor: "red" } }), /SYNTHETIC_WRITE_FAILURE/);
  assert.ok(deducted);
  assert.deepEqual(m.data, before);
});
test("already restored stock markers are preserved without increasing inventory", async () => {
  const m = model(seed()); m.data.stringing_applications[0].meta.gaugeStockRestoredAt = new Date(0);
  assert.equal((await handlers(m).handleStringingCancelApprove(request(), context)).status, 200);
  assert.equal(m.data.products[0].inventory.stock, 10);
  assert.equal(m.data.stringing_applications[0].meta.gaugeStockRestoredAt.getTime(), 0);
});
test("required stock metadata missing aborts instead of recording a successful cancellation", async () => {
  const m = model(seed()); delete m.data.stringing_applications[0].meta.selectedGauge;
  const before = clone(m.data);
  assert.equal((await handlers(m).handleStringingCancelApprove(request(), context)).status, 409);
  assert.deepEqual(m.data, before); assert.equal(m.effects, 0);
});
test("NICE cancellation still occurs outside a transaction, once before DB finalization", async () => {
  for (const failFinalization of [false, true]) {
    const m = model(seed()); const app = m.data.stringing_applications[0];
    app.servicePaid = true; app.totalPrice = 10000;
    app.packageApplied = false; app.packagePassId = null;
    app.paymentInfo = { provider: "nicepay", tid: "synthetic-tid", orderId: "synthetic-order" };
    m.data.toss_payment_sessions = [{
      provider: "nicepay", flowType: "stringing_application", status: "approved",
      niceOrderId: "synthetic-order", applicationId: String(appId), mongoOrderId: String(appId),
      paymentKey: "synthetic-tid", amount: 10000,
    }];
    let evidenceSaved = false;
    m.hook = ({ name, update, options }) => {
      if (name !== "stringing_applications" || !update) return;
      if (options.session) {
        assert.equal(options.session.inTransaction(), true);
        assert.equal(evidenceSaved, true);
        assert.equal(m.data.stringing_applications[0].cancelRequest.pgCancelClaim.status, "pg_canceled");
        assert.equal(m.pg, 1);
      } else if (update.$set?.["cancelRequest.pgCancelClaim.status"] === "pg_canceled") {
        assert.equal(m.pg, 1); assert.equal(m.commits, 0); evidenceSaved = true;
      } else {
        assert.equal(m.pg, 0);
        if (update.$set?.cancelRequest) assert.equal(update.$set.cancelRequest.pgCancelClaim.token, "synthetic-cancel-token");
      }
    };
    m.fail = (name, update) => failFinalization && name === "stringing_applications" && !!update.$push;
    const response = await handlers(m).handleStringingCancelApprove(request(), context);
    assert.equal(response.status, failFinalization ? 500 : 200);
    assert.equal(m.pg, 1); assert.equal(evidenceSaved, true);
    if (failFinalization) {
      assert.equal((await response.json()).errorCode, "NICE_CANCEL_FINALIZATION_PENDING");
      assert.equal(m.rollbacks, 1);
      assert.equal(m.data.stringing_applications[0].status, "검토 중");
      assert.equal(m.data.stringing_applications[0].paymentStatus, "결제취소");
      assert.equal(m.data.stringing_applications[0].cancelRequest.pgCancelClaim.status, "pg_canceled");
      m.fail = null;
      assert.equal((await handlers(m).handleStringingCancelApprove(request(), context)).status, 200);
      assert.equal(m.pg, 1, "finalization retry must reuse persisted PG evidence");
    }
  }
});

// PATCH policy: execute the real handler with the existing offline model.
function patchModel() {
  const data = seed(false);
  Object.assign(data.stringing_applications[0], {
    status: "접수완료", collectionMethod: "visit", visitSlotCount: 1,
    totalPrice: 10000, stringItems: [{ productId: String(productId), quantity: 1 }],
    stringDetails: { preferredDate: "2099-01-01", preferredTime: "10:00", stringItems: [{ id: String(productId) }] },
  });
  return model(data);
}
const patchRequest = (body) => new Request("https://synthetic.invalid/application", { method: "PATCH", body: JSON.stringify(body) });
const forbiddenPatches = [
  { stringDetails: { stringTypes: [String(productId)] } },
  { stringDetails: { stringTypes: [] } },
  { stringDetails: { customStringName: null } },
  { stringDetails: { racketType: "changed" } },
  { stringItems: [] }, { totalPrice: 1 },
  { stringDetails: { stringItems: [] } },
  { stringDetails: { totalPrice: 1 } },
];
for (const [index, body] of forbiddenPatches.entries()) {
  for (const isAdmin of [false, true]) test(`PATCH forbidden field ${index}, admin=${isAdmin}`, async () => {
    const m = patchModel(), before = clone(m.data);
    const response = await handlers(m).handlePatchStringingApplication(patchRequest(body), String(appId), { isAdmin });
    assert.equal(response.status, isAdmin ? 409 : 403);
    assert.deepEqual(m.data, before); assert.equal(m.commits, 0); assert.equal(m.pg, 0);
  });
}
for (const body of [{ name: "changed", totalPrice: 1 }, { stringDetails: { requirements: "changed", unknown: true } }]) {
  test(`PATCH mixed or unknown fields reject atomically: ${JSON.stringify(body)}`, async () => {
    const m = patchModel(), before = clone(m.data);
    const response = await handlers(m).handlePatchStringingApplication(patchRequest(body), String(appId), { isAdmin: false });
    assert.equal(response.status, 403); assert.deepEqual(m.data, before); assert.equal(m.commits, 0);
  });
}
for (const isAdmin of [false, true]) test(`PATCH ordinary fields preserved, admin=${isAdmin}`, async () => {
  const m = patchModel(), before = clone(m.data);
  const response = await handlers(m).handlePatchStringingApplication(patchRequest({ name: "changed", depositor: "payer", stringDetails: { requirements: "note" } }), String(appId), { isAdmin });
  assert.equal(response.status, 200);
  const app = m.data.stringing_applications[0];
  assert.equal(app.customer.name, "changed"); assert.equal(app.shippingInfo.depositor, "payer"); assert.equal(app.stringDetails.requirements, "note");
  assert.equal(app.history.length, 3); assert.equal(app.totalPrice, before.stringing_applications[0].totalPrice);
  assert.deepEqual(m.data.products, before.products); assert.deepEqual(m.data.service_passes, before.service_passes);
});
test("PATCH time-only preserves financial and stock evidence", async () => {
  const m = patchModel(), before = clone(m.data);
  const response = await handlers(m).handlePatchStringingApplication(patchRequest({ stringDetails: { desiredDateTime: "2099-01-02T11:00" } }), String(appId), { isAdmin: false });
  assert.equal(response.status, 200); assert.equal(m.slots.length, 1);
  const app = m.data.stringing_applications[0], old = before.stringing_applications[0];
  assert.equal(app.stringDetails.preferredTime, "11:00");
  for (const key of ["totalPrice", "stringItems", "meta", "packageApplied", "packagePassId", "paymentInfo", "paymentStatus"]) assert.deepEqual(app[key], old[key]);
  assert.deepEqual(app.stringDetails.stringItems, old.stringDetails.stringItems);
  for (const key of ["products", "service_passes", "service_pass_consumptions", "orders"]) assert.deepEqual(m.data[key], before[key]);
});
for (const state of [
  { status: "취소" }, { status: "교체완료" }, { paymentStatus: "refunded" },
  { cancelRequest: { status: "requested" } },
  { cancelRequest: { status: "none", pgCancelClaim: { status: "processing" } } },
  { orderId, parentCancel: true },
]) test(`PATCH rejects terminal or cancellation state: ${JSON.stringify(state)}`, async () => {
  const m = patchModel(); const { parentCancel, ...fields } = state;
  Object.assign(m.data.stringing_applications[0], fields);
  if (parentCancel) m.data.orders[0].cancelRequest = { status: "requested" };
  const before = clone(m.data);
  const response = await handlers(m).handlePatchStringingApplication(patchRequest({ name: "changed" }), String(appId), { isAdmin: false });
  assert.equal(response.status, 409); assert.deepEqual(m.data, before);
});

// 실제 감사 기록 도우미를 기존 합성 트랜잭션 모델에서 검증한다.
test("재고 차감·복원은 전후 수량을 기록하고 같은 작업의 옵션 변경을 합친다", async () => {
  const m = model(seed());
  const session = m.db.client.startSession();
  const context = { operationId: "synthetic-stock", reason: "order_created", mode: "automatic", orderId: String(orderId) };
  await session.withTransaction(async () => {
    await stockAudit.updateProductStockWithAudit(m.db, context, { _id: productId, "gaugeInventories.value": "1.25" }, { $inc: { "inventory.stock": -1, "gaugeInventories.$.stock": -1 } }, { session });
    await stockAudit.updateProductStockWithAudit(m.db, context, { _id: productId, "colorInventories.value": "red" }, { $inc: { "colorInventories.$.stock": -1 } }, { session });
  });
  assert.equal(m.data.products[0].inventory.stock, 9);
  assert.equal(m.data.product_stock_events.length, 1);
  const total = m.data.product_stock_events[0].changes.find((row) => row.axis === "total");
  assert.equal(total.before, 10);
  assert.equal(total.delta, -1);
  assert.equal(total.after, 9);
  for (const [axis, option, value] of [["gauge", "gauge", "1.25"], ["color", "color", "red"]]) {
    const change = m.data.product_stock_events[0].changes.find((row) => row.axis === axis);
    assert.equal(change[option], value);
    assert.equal(change.before, 10);
    assert.equal(change.delta, -1);
    assert.equal(change.after, 9);
  }
  await session.withTransaction(async () => {
    await stockAudit.updateProductStockWithAudit(m.db, { ...context, operationId: "synthetic-restore", reason: "order_canceled" }, { _id: productId }, { $inc: { "inventory.stock": 1 } }, { session });
  });
  assert.equal(m.data.product_stock_events[1].changes[0].after, 10);
});
test("감사 저장 실패 시 재고와 기록이 모두 롤백된다", async () => {
  const m = model(seed());
  const session = m.db.client.startSession();
  const originalCollection = m.db.collection;
  let attemptedLog = false;
  m.db.collection = (name) => name === "product_stock_events"
    ? { ...originalCollection(name), insertOne: async (_doc, options) => {
      assert.ok(options.session.inTransaction());
      assert.equal(options.session.local.products[0].inventory.stock, 9);
      attemptedLog = true;
      throw new Error("SYNTHETIC_LOG_FAILURE");
    } }
    : originalCollection(name);
  const before = clone(m.data);
  await assert.rejects(session.withTransaction(() => stockAudit.updateProductStockWithAudit(m.db, { operationId: "synthetic-failure", reason: "order_created", mode: "automatic" }, { _id: productId }, { $inc: { "inventory.stock": -1 } }, { session })), /SYNTHETIC_LOG_FAILURE/);
  assert.equal(attemptedLog, true);
  assert.equal(m.rollbacks, 1);
  assert.deepEqual(m.data, before);
});
test("변경 실패와 동일 수량 저장은 성공 감사 기록을 생성하지 않는다", async () => {
  const m = model(seed());
  const session = m.db.client.startSession();
  await session.withTransaction(async () => {
    const context = { operationId: "synthetic-noop", reason: "admin_product_updated", mode: "admin" };
    await stockAudit.updateProductStockWithAudit(m.db, context, { _id: new ObjectId() }, { $inc: { "inventory.stock": 1 } }, { session });
    await stockAudit.updateProductStockWithAudit(m.db, context, { _id: productId }, { $set: { "inventory.stock": 10 } }, { session });
  });
  assert.equal(m.data.product_stock_events?.length ?? 0, 0);
});
test("관리자 재고 이력 조회는 인증·페이지 제한·최신순을 유지한다", () => {
  const route = read("app/api/admin/products/[id]/stock-history/route.ts");
  assert.match(route, /requireAdmin\(req\)/);
  assert.match(route, /page > 10000/);
  assert.match(route, /occurredAt: -1, _id: -1/);
  assert.match(route, /skip\(\(page - 1\) \* limit\)/);
  assert.doesNotMatch(route, /beforeStock: 1/);
});

test("동시 차감은 재시도 후 직전 확정 수량을 before로 기록한다", async () => {
  const m = model(seed());
  await Promise.all(["first", "second"].map(async (operationId) => {
    const session = m.db.client.startSession();
    await session.withTransaction(() => stockAudit.updateProductStockWithAudit(m.db, { operationId, reason: "order_created", mode: "automatic" }, { _id: productId }, { $inc: { "inventory.stock": -1 } }, { session }));
  }));
  assert.equal(m.data.products[0].inventory.stock, 8);
  assert.equal(m.data.product_stock_events.length, 2);
  const changes = m.data.product_stock_events.map((event) => event.changes.find((row) => row.axis === "total")).sort((a, b) => b.before - a.before);
  assert.equal(changes[0].before, 10);
  assert.equal(changes[0].after, 9);
  assert.equal(changes[1].before, 9);
  assert.equal(changes[1].after, 8);
});
test("관리자 수동 재고 수정은 저장된 최신 값과 비교한다", async () => {
  const m = model(seed());
  await stockAudit.updateProductStockWithAudit(m.db, { operationId: "manual", reason: "admin_product_updated", mode: "admin", actorId: String(userId) }, { _id: productId }, { $set: { "inventory.stock": 7 } });
  const row = m.data.product_stock_events[0].changes.find((change) => change.axis === "total");
  assert.equal(row.before, 10);
  assert.equal(row.after, 7);
  assert.equal(row.delta, -3);
  assert.equal(m.data.product_stock_events[0].actorId, String(userId));
});

const offlineKst = load("lib/date/kst.ts");

const nicePending = {
  paymentMethod: "nicepay", paymentStatus: "결제대기", servicePaid: false, totalPrice: 12000,
  paymentInfo: { provider: "nicepay", status: "결제대기" }, packageApplied: false,
  nicePaymentAttempt: { status: "unstarted" },
};

const forward = { status: "접수완료", expectedStatus: "검토 중", requestId: "synthetic-status-request-1" };
function standaloneWork(payment = "package") {
  const data = seed();
  const app = data.stringing_applications[0];
  app.cancelRequest = { status: "none" };
  data.toss_payment_sessions = [];
  if (payment === "bank") {
    Object.assign(app, {
      packageApplied: false, paymentMethod: "bank_transfer", totalPrice: 12000, servicePaid: true,
      paymentInfo: { provider: "bank", method: "무통장입금", status: "결제완료" },
    });
  } else if (payment === "card") {
    const approvedAt = new Date("2026-01-01T00:00:00Z");
    const expiresAt = new Date("2026-01-01T00:30:00Z");
    const sessionId = new ObjectId();
    Object.assign(app, {
      ...nicePending, servicePaid: true, paymentStatus: "결제완료",
      paymentInfo: { provider: "nicepay", method: "card", status: "결제완료",
        tid: "synthetic-tid", approvedAt, rawSummary: { orderId: "synthetic-order", totalAmount: 12000 } },
      nicePaymentAttempt: { id: String(sessionId), status: "approved", orderId: "synthetic-order",
        tid: "synthetic-tid", resultCode: "0000", amount: 12000, approvedAt, expiresAt },
    });
    data.toss_payment_sessions.push({
      _id: sessionId, stringingAttemptId: String(sessionId), applicationId: String(appId), userId: String(userId),
      provider: "nicepay", flowType: "stringing_application", status: "approved", niceOrderId: "synthetic-order",
      paymentKey: "synthetic-tid", amount: 12000, expiresAt, confirmedPaymentSummary: { orderId: "synthetic-order", totalAmount: 12000 },
    });
  }
  return data;
}
async function assertStatusDenied(data, expected = 409, body = forward) {
  const m = model(data);
  const h = handlers(m);
  const response = await h.handleUpdateApplicationStatus(statusRequest(workflowPayload(h, m.data.stringing_applications[0], body)), context);
  assert.equal(response.status, expected, await response.text());
  assert.deepEqual(m.data, data);
  assert.equal(m.effects, 0);
  assert.equal(m.pg, 0);
}

for (const [caseName, change] of [
  ["승인 미확정", (d) => { d.stringing_applications[0].nicePaymentAttempt.status = "approval_unknown"; }],
  ["승인 금액 불일치", (d) => { d.toss_payment_sessions[0].amount = 12001; }],
  ["업무 반영 근거 없음", (d) => { d.stringing_applications[0].servicePaid = false; }],
  ["승인 세션 누락", (d) => { d.toss_payment_sessions = []; }],
  ["PG 취소 후처리", (d) => { d.stringing_applications[0].cancelRequest = { status: "approved_pending_finalization" }; }],
  ["환불 완료", (d) => { d.stringing_applications[0].paymentStatus = "환불완료"; }],
  ["연결 주문", (d) => { d.stringing_applications[0].orderId = orderId; }],
  ["연결 대여", (d) => { d.stringing_applications[0].rentalId = orderId; }],
]) {
  test(`단독 신청 전이 거부 · ${caseName}`, async () => {
    const data = standaloneWork("card");
    change(data);
    await assertStatusDenied(data);
  });
}

test("입금 확인 전에는 차단하고, 저장된 입금 완료와 정상 패키지 차감은 작업을 허용한다", async () => {
  const unpaid = standaloneWork("bank");
  Object.assign(unpaid.stringing_applications[0], { paymentStatus: "결제대기", servicePaid: false });
  unpaid.stringing_applications[0].paymentInfo.status = "결제대기";
  await assertStatusDenied(unpaid);
  const missingPackage = standaloneWork();
  missingPackage.service_pass_consumptions = [];
  await assertStatusDenied(missingPackage);
  const wrongCount = standaloneWork();
  wrongCount.service_pass_consumptions[0].count = 2;
  await assertStatusDenied(wrongCount);
  for (const method of ["bank", "package", "card"]) {
    const data = standaloneWork(method), m = model(data);
    const h = handlers(m);
    const response = await h.handleUpdateApplicationStatus(statusRequest(workflowPayload(h, m.data.stringing_applications[0], forward)), context);
    assert.equal(response.status, 200, await response.text());
    assert.equal(m.data.stringing_applications[0].status, "접수완료");
    assert.equal(m.data.stringing_applications[0].paymentStatus, data.stringing_applications[0].paymentStatus);
    assert.deepEqual(m.data.service_pass_consumptions, data.service_pass_consumptions);
    assert.deepEqual(m.data.service_passes, data.service_passes);
  }
});

test("방문·자가발송·픽업·퀵의 배송 정보는 작업 완료와 분리하고 방문 정보 충돌은 차단한다", async () => {
  for (const [collectionMethod, shippingInfo] of [
    ["visit", undefined], ["self_ship", undefined], ["courier_pickup", undefined],
    ["self_ship", { shippingMethod: "quick" }],
  ]) {
    const data = standaloneWork("bank");
    Object.assign(data.stringing_applications[0], { status: "작업 중", collectionMethod, shippingInfo });
    const m = model(data);
    const h = handlers(m);
    const response = await h.handleUpdateApplicationStatus(statusRequest(workflowPayload(h, m.data.stringing_applications[0], {
      ...forward, status: "교체완료", expectedStatus: "작업 중",
    })), context);
    assert.equal(response.status, 200, await response.text());
    const after = m.data.stringing_applications[0];
    assert.equal(after.status, "교체완료");
    assert.equal(after.collectionMethod, collectionMethod);
    assert.deepEqual(after.shippingInfo, shippingInfo);
  }
  const conflicting = standaloneWork("bank");
  Object.assign(conflicting.stringing_applications[0], {
    collectionMethod: "visit", shippingInfo: { shippingMethod: "courier", invoice: { trackingNumber: "synthetic" } },
  });
  await assertStatusDenied(conflicting);
});

test("이전 상태 필수, 타 요청 충돌, 동일 상태 및 동일 요청 재전송의 무변경을 검증한다", async () => {
  await assertStatusDenied(standaloneWork(), 400, { status: "접수완료" });
  const m = model(standaloneWork()), h = handlers(m);
  const update = (body) => h.handleUpdateApplicationStatus(statusRequest(body), context);
  await assertStatusDenied(standaloneWork(), 400, { ...forward, expectedRevision: undefined });
  const payload = workflowPayload(h, m.data.stringing_applications[0], forward);
  const responses = await Promise.all([update(payload), update({ ...payload, requestId: "synthetic-status-request-2" })]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  const latest = m.data.stringing_applications[0];
  const receiptId = latest.history[0].adminStatusChange.requestId;
  const stored = clone(m.data);
  const replay = await update({ ...payload, requestId: receiptId });
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { success: true, noop: true });
  assert.equal((await update(workflowPayload(h, latest, { ...forward, expectedStatus: "접수완료", requestId: undefined }))).status, 200);
  assert.equal((await update({ ...payload, requestId: undefined })).status, 409);
  assert.deepEqual(m.data, stored);
  assert.equal(latest.history.length, 1);
  assert.equal(m.effects, 1);
  assert.equal(m.pg, 0);
  const history = await h.handleGetApplicationHistory(new Request("http://localhost:3000/history"), context);
  assert.deepEqual(Object.keys((await history.json()).history[0]), ["status", "date", "description"]);
});

test("상태 API는 관리자 인증, Demo 및 CSRF 보호를 적용한다", async () => {
  const data = standaloneWork();
  const m = model(data), h = handlers(m);
  assert.equal((await h.handleUpdateApplicationStatus(statusRequest(forward, {}), context)).status, 403);
  m.demo = true;
  assert.equal((await h.handleUpdateApplicationStatus(statusRequest(forward), context)).status, 403);
  m.demo = false;
  m.data.users[0].role = "user";
  assert.equal((await h.handleUpdateApplicationStatus(statusRequest(forward), context)).status, 403);
  assert.deepEqual(m.data.stringing_applications, data.stringing_applications);
  assert.equal(m.effects, 0);
});

test("레거시 상태 경로도 DB 쓰기 전에 같은 이전 상태·결제 정책을 적용한다", async () => {
  const data = standaloneWork("bank");
  data.stringing_applications[0].paymentStatus = "결제대기";
  data.stringing_applications[0].paymentInfo.status = "결제대기";
  const m = model(data);
  let session = { user: { role: "admin", id: String(userId) } };
  const h = handlers(m);
  const legacy = load("app/api/applications/[id]/status/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/auth": { auth: async () => session },
    "@/lib/mongodb": { default: Promise.resolve(m.db.client) },
    "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: demoBlock(m) },
    "@/app/features/stringing-applications/api/handlers": h,
  });
  const submit = (body, headers) => legacy.PATCH(statusRequest(body, headers), { params: Promise.resolve(context.params) });
  assert.equal((await submit({ status: "접수완료" })).status, 400);
  assert.equal((await submit(workflowPayload(h, m.data.stringing_applications[0], forward))).status, 409);
  assert.equal((await submit(forward, {})).status, 403);
  m.demo = true;
  assert.equal((await submit(forward)).status, 403);
  m.demo = false;
  session = { user: { role: "user", id: String(userId) } };
  assert.equal((await submit(forward)).status, 401);
  assert.deepEqual(m.data, data);
  assert.equal(m.effects, 0);
});

const bankConfirmation = {
  action: "confirm_bank_transfer", expectedStatus: "검토 중", expectedAmount: 12000,
  depositVerified: true, requestId: "synthetic-deposit-request",
};
function pendingBank() {
  const data = standaloneWork("bank");
  Object.assign(data.stringing_applications[0], {
    paymentStatus: "결제대기", servicePaid: false, packagePassId: null,
    paymentInfo: { provider: "bank", method: "무통장입금", status: "결제대기" },
  });
  return data;
}

const eventsPath = "app/api/settlements/_lib/paymentEvents.ts";
const { paymentEventsForDocument } = load(eventsPath, stubImports(eventsPath, {
  "@/lib/date/payment-event-date": dateEvidence,
  "./settlementPolicy": load("app/api/settlements/_lib/settlementPolicy.ts"),
}));

test("실제 단독 입금 신청 생성부터 입금 확정, 정산 및 작업 진행까지 이어진다", async () => {
  const m = model(seed(false));
  await submit(m)({
    db: m.db, userId, input: { ...input, applicationId: undefined, paymentMethod: "bank_transfer", packageOptOut: true },
  });
  const app = m.data.stringing_applications.find((doc) => doc.status === "검토 중");
  assert.ok(app);
  const h = handlers(m), ctx = { params: { id: String(app._id) } };
  const update = (payload) => h.handleUpdateApplicationStatus(statusRequest(payload), ctx);
  const initial = (body) => workflowPayload(h, app, body);
  assert.equal(paymentLifecycle.resolvePaymentLifecycle({ kind: "stringing", record: app }, new Date()).paymentState, "transfer");
  assert.equal(paymentEventsForDocument("applications", app).length, 0);
  assert.equal((await update(initial(forward))).status, 409);
  const response = await update(initial({ ...bankConfirmation, expectedAmount: app.totalPrice }));
  assert.equal(response.status, 200, await response.text());
  assert.equal(app.status, "검토 중");
  assert.equal(app.paymentInfo.approvedAt, undefined);
  assert.equal(app.paymentInfo.total, app.totalPrice);
  assert.equal(app.paymentInfo.status, "paid");
  assert.equal(app.servicePaid, true);
  assert.equal(paymentLifecycle.resolvePaymentLifecycle({ kind: "stringing", record: app }, new Date()).paymentState, "paid");
  const rows = paymentEventsForDocument("applications", app);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].at.getTime(), app.paidAt.getTime());
  assert.equal(rows[0].amount, app.totalPrice);
  assert.equal((await update(initial(forward))).status, 200);
  assert.equal((await update(initial({
    status: "작업 중", expectedStatus: "접수완료", requestId: "synthetic-status-request-3",
  }))).status, 200);
  assert.equal(app.status, "작업 중");
  assert.equal(paymentEventsForDocument("applications", app).length, 1);
  assert.equal(m.pg, 0);
});

test("입금 확정은 명시 확인·서버 금액·소유 문맥·결제수단·종료·연결 제한을 검증한다", async () => {
  for (const m of ["card", "package", "bank"]) await assertStatusDenied(standaloneWork(m), 409, bankConfirmation);
  for (const fields of [
    { cancelRequest: { status: "requested" } }, { paymentStatus: "환불완료" }, { status: "취소" },
    { status: "교체완료" }, { userConfirmedAt: new Date() }, { orderId }, { rentalId: orderId },
    { paymentSource: "rental:synthetic" }, { userId: null }, { paidAt: new Date() },
  ]) {
    const data = pendingBank();
    Object.assign(data.stringing_applications[0], fields);
    await assertStatusDenied(data, 409, { ...bankConfirmation, expectedStatus: data.stringing_applications[0].status });
  }
  await assertStatusDenied(pendingBank(), 400, { ...bankConfirmation, depositVerified: false });
  await assertStatusDenied(pendingBank(), 400, { ...bankConfirmation, expectedRevision: undefined });
  await assertStatusDenied(pendingBank(), 409, { ...bankConfirmation, expectedAmount: 11999 });
  const m = model(pendingBank()), h = handlers(m);
  const payload = workflowPayload(h, m.data.stringing_applications[0], bankConfirmation);
  const update = (headers) => h.handleUpdateApplicationStatus(statusRequest(payload, headers), context);
  assert.equal((await update({})).status, 403);
  m.demo = true;
  assert.equal((await update()).status, 403);
  m.demo = false;
  m.data.users[0].role = "user";
  assert.equal((await update()).status, 403);
  assert.equal(m.data.stringing_applications[0].paidAt, undefined);
});

test("동시 입금 확정은 한 건만 기록하고 동일 요청은 재전송 성공으로 응답한다", async () => {
  const m = model(pendingBank()), h = handlers(m);
  const payload = workflowPayload(h, m.data.stringing_applications[0], bankConfirmation);
  const update = (body) => h.handleUpdateApplicationStatus(statusRequest(body), context);
  const [first, competing, repeated] = await Promise.all([
    update(payload), update({ ...payload, requestId: "synthetic-other-deposit" }), update(payload),
  ]);
  assert.equal(first.status, 200);
  assert.equal(competing.status, 409);
  assert.equal(repeated.status, 200);
  assert.deepEqual(await repeated.json(), { success: true, noop: true });
  assert.equal(m.data.stringing_applications[0].history.length, 1);
  assert.equal(m.effects, 1);
});

test("입금 확인과 고객 취소 요청 사이에서 먼저 저장된 결제·취소 계약을 보호한다", async () => {
  for (const winner of ["bank", "cancel"]) {
    const m = model(pendingBank()), h = handlers(m);
    const app = m.data.stringing_applications[0];
    const payload = workflowPayload(h, app, bankConfirmation);
    const bank = () => h.handleUpdateApplicationStatus(statusRequest(payload), context);
    const cancel = () => h.handleStringingCancelRequest(request({ reasonCode: "OTHER" }), context);
    let release, arrived;
    const paused = new Promise((resolve) => { arrived = resolve; });
    const gate = new Promise((resolve) => { release = resolve; });
    m.hook = async ({ name, update }) => {
      if (name !== "stringing_applications") return;
      const lose = winner === "bank" ? update?.$set?.cancelRequest?.status === "requested"
        : update?.$set?.paymentStatus === "결제완료";
      if (lose) { arrived(); await gate; }
    };
    const loser = winner === "bank" ? cancel() : bank();
    const first = await Promise.race([paused.then(() => null), loser]);
    assert.equal(first, null, first ? await first.text() : undefined);
    const saved = await (winner === "bank" ? bank() : cancel());
    release();
    assert.equal(saved.status, 200, await saved.text());
    assert.equal((await loser).status, 409);
    assert.equal(app.history.length, 1);
    assert.equal(app.paymentStatus, winner === "bank" ? "결제완료" : "결제대기");
    assert.equal(app.cancelRequest.status, winner === "cancel" ? "requested" : "none");
  }
});

test("A→B→A 복귀 후에는 이전 확인창의 전이를 거부한다", async () => {
  const m = model(standaloneWork()), h = handlers(m);
  const app = m.data.stringing_applications[0];
  const initial = workflowPayload(h, app, forward);
  const update = (body) => h.handleUpdateApplicationStatus(statusRequest(body), context);
  assert.equal((await update(initial)).status, 200);
  assert.equal((await update(workflowPayload(h, app, {
    status: "검토 중", expectedStatus: "접수완료", requestId: "synthetic-status-return",
  }))).status, 200);
  assert.equal(app.status, initial.expectedStatus);
  assert.equal((await update({ ...initial, requestId: "synthetic-old-dialog" })).status, 409);
  assert.equal((await update(initial)).status, 409);
  assert.equal(app.history.length, 2);
});

test("NICE 방문 슬롯은 증거가 있는 보류 만료만 해제하고 다중 슬롯 정원을 유지한다", async () => {
  const now = new Date();
  const expiresAt = new Date(now.getTime() - 1);
  const visit = {
    ...nicePending, collectionMethod: "visit", visitSlotCount: 2,
    stringDetails: { preferredTime: "10:00" }, niceVisitHoldUntil: expiresAt,
  };
  const attempt = { id: String(appId), orderId: "previous", amount: 12000, expiresAt };
  const times = ["10:00", "10:30", "11:00"];
  const count = async (docs, capacity = 1) => {
    const db = { collection: () => ({ find: () => ({ toArray: async () => docs }) }) };
    return Array.from(await slotEngine.findFullyBookedTimesWithSpan(db, "2026-12-14", capacity, times));
  };
  const knownExpired = { ...visit, nicePaymentAttempt: { ...attempt, status: "expired" } };
  const unknown = { ...visit, nicePaymentAttempt: { ...attempt, status: "approval_unknown" } };
  const ready = { ...visit, nicePaymentAttempt: { ...attempt, status: "ready", resultCode: "P091" } };
  const legacy = { ...visit, nicePaymentAttempt: null };
  const paid = { ...visit, paymentStatus: "결제완료", servicePaid: true };
  const explicitlyReleased = { ...visit, nicePaymentAttempt: {
    ...attempt, status: "expired", expiresAt: new Date(now.getTime() + 60000), releasedAt: now,
  } };
  assert.deepEqual(await count([visit, knownExpired, explicitlyReleased]), []);
  for (const active of [ready, unknown, legacy, paid, { ...visit, niceVisitHoldUntil: new Date(now.getTime() + 60000) },
    { ...knownExpired, nicePaymentAttempt: { ...knownExpired.nicePaymentAttempt, approvalStartedAt: now } }]) {
    assert.deepEqual(await count([active]), ["10:00", "10:30"]);
  }
  assert.deepEqual(await count([ready, unknown, visit], 2), ["10:00", "10:30"]);
});

test("미결제 NICE 신청은 관리자 작업 전이·PATCH 우회를 차단하고 일반 수정은 유지한다", async () => {
  const m = model(seed(false));
  Object.assign(m.data.stringing_applications[0], nicePending, { status: "검토 중" });
  const route = handlers(m);
  for (const status of ["접수완료", "작업 중", "교체완료", "draft"]) {
    assert.equal((await route.handleUpdateApplicationStatus(statusRequest(workflowPayload(route, m.data.stringing_applications[0], {
      status, expectedStatus: "검토 중",
    })), context)).status, 409);
  }
  assert.equal((await route.handlePatchStringingApplication(patchRequest({
    status: "교체완료", servicePaid: true,
  }), String(appId), { isAdmin: true })).status, 403);
  assert.equal((await route.handlePatchStringingApplication(patchRequest({
    stringDetails: { requirements: "작업 요청" },
  }), String(appId), { isAdmin: true })).status, 200);
});

test("신규·레거시 승인 증거만 작업을 허용하며 다른 결제 흐름은 건드리지 않는다", () => {
  const approvedAt = new Date();
  const info = { provider: "nicepay", status: "결제완료", tid: "verifiedTid", approvedAt,
    rawSummary: { orderId: "verified-order", totalAmount: 12000 } };
  const paid = { ...nicePending, nicePaymentAttempt: null, paymentStatus: "결제완료", servicePaid: true, paymentInfo: info };
  const current = { ...paid, nicePaymentAttempt: {
    status: "approved", resultCode: "0000", tid: info.tid, orderId: info.rawSummary.orderId, amount: 12000, approvedAt,
  } };
  const blocked = stringingPaymentPolicy.needsStringingNicePaymentCheck;
  for (const app of [paid, current, { ...nicePending, orderId }, { ...nicePending, rentalId: orderId },
    { ...nicePending, packageApplied: true },
    { ...nicePending, paymentMethod: "bank_transfer", paymentInfo: { provider: "bank" }, nicePaymentAttempt: null }]) {
    assert.equal(blocked(app), false);
  }
  for (const app of [nicePending, { ...nicePending, paymentMethod: undefined, paymentInfo: undefined },
    { ...current, paymentStatus: "결제취소" },
    { ...current, paymentInfo: { ...info, niceSync: { pgStatus: "partialCancelled" } } },
    { ...current, cancelRequest: { pgCancelClaim: { status: "processing" } } },
    { ...current, nicePaymentAttempt: { ...current.nicePaymentAttempt, status: "approval_unknown" } },
    { ...paid, paymentInfo: { ...info, approvedAt: "2026-12-14T10:00:00" } },
    { ...paid, paymentInfo: { ...info, rawSummary: { ...info.rawSummary, totalAmount: 1 } } }]) {
    assert.equal(blocked(app), true);
  }
});

test("미결제·취소·승인 불명 NICE는 고객 확정·포인트 적립을 하지 않는다", async () => {
  for (const payment of [nicePending, { ...nicePending, paymentStatus: "결제취소" },
    { ...nicePending, nicePaymentAttempt: { status: "approval_unknown" } }]) {
    const m = model(seed(false));
    Object.assign(m.data.stringing_applications[0], payment, { status: "교체완료" });
    const path = "app/api/applications/stringing/[id]/confirm/route.ts";
    const route = load(path, stubImports(path, {
      mongodb: { ObjectId }, "next/server": { NextResponse: Response },
      "next/headers": { cookies: async () => new Map([["accessToken", { value: "synthetic" }]]) },
      "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: String(userId) }) },
      "@/lib/mongodb": { default: Promise.resolve(m.db.client) },
      "@/lib/status/flow-status": load("lib/status/flow-status.ts"),
      "@/lib/points.policy": { calcOrderEarnPoints: () => 100 },
      "@/lib/payments/nice/stringing-payment-policy": stringingPaymentPolicy,
    }));
    const before = clone(m.data);
    assert.equal((await route.POST(request(), { params: Promise.resolve({ id: String(appId) }) })).status, 409);
    assert.deepEqual(m.data, before);
  }
});

function stringingNiceFixture(overrides = {}) {
  const routeRoot = "app/api/payments/nice/stringing";
  const amount = 12000;
  const tid = "syntheticApprovalTid";
  const authToken = "syntheticAuthentication";
  const clientId = "synthetic";
  const sign = (material) => createHash("sha256").update(material + "synthetic").digest("hex");
  const m = model({
    stringing_applications: [{
      _id: appId, userId, status: "검토 중", totalPrice: amount, servicePaid: false,
      paymentStatus: "결제대기", paymentMethod: "nicepay", paymentInfo: { provider: "nicepay", status: "결제대기" },
      nicePaymentAttempt: { status: "unstarted" }, ...overrides,
    }],
    toss_payment_sessions: [],
  });
  const collection = (name) => m.db.collection(name);
  const sessions = { tossPaymentSessions: () => collection("toss_payment_sessions"), ensureTossPaymentSessionIndexes: async () => {} };
  const app = () => m.data.stringing_applications[0];
  const response = (orderId, data = {}) => {
    const raw = {
      resultCode: "0000", tid, orderId, amount: String(amount), balanceAmt: String(amount), status: "paid",
      ediDate: "2026-11-30T15:01:00+09:00", paidAt: "2026-11-30T15:00:00+09:00", ...data,
    };
    return { ...raw, signature: sign(raw.tid + raw.amount + raw.ediDate) };
  };
  const state = {
    approve: async () => response(app().nicePaymentAttempt.orderId),
    cancel: async () => response(app().nicePaymentAttempt.orderId, {
      status: "cancelled", balanceAmt: "0", cancelledAt: "2026-11-30T15:01:00+09:00",
    }),
    allowAccess: true,
    allowCsrf: true,
    lookups: [],
  };
  const nice = {
    createNiceOrderId: () => String(new ObjectId()),
    buildNiceOrderName: () => "스트링 장착 서비스",
    approveNicePaymentByTid: async () => {
      m.pg++;
      assert.equal(app().nicePaymentAttempt.status, "approving");
      assert.equal(app().nicePaymentAttempt.tid, tid);
      assert.ok(app().nicePaymentAttempt.approvalStartedAt instanceof Date);
      assert.equal(m.data.toss_payment_sessions.at(-1).paymentKey, tid);
      return state.approve();
    },
    cancelNicePaymentByTid: async () => {
      m.effects++;
      assert.equal(app().nicePaymentAttempt.status, "cancel_pending");
      return state.cancel();
    },
    extractNiceCardInfo: () => null,
    extractNiceEasyPayProvider: () => "",
    getNicePaymentByOrderId: async ({ orderId, orderDate }) => {
      state.lookups.push({ orderId, orderDate });
      return response(orderId);
    },
    getNicePaymentByTid: async ({ tid }) => {
      state.lookups.push({ tid });
      return response(app().nicePaymentAttempt.orderId);
    },
  };
  const attempt = load("lib/payments/nice/stringing-attempt.ts", {
    "node:crypto": { createHash, timingSafeEqual }, "node:buffer": { Buffer }, mongodb: { ObjectId },
    "@/app/features/stringing-applications/lib/collection": load("app/features/stringing-applications/lib/collection.ts"),
    "@/app/features/stringing-applications/lib/visitReservationGuard": { guardVisitReservation: async ({ session }) => assert.ok(session.inTransaction()) },
    "@/lib/date/payment-event-date": load("lib/date/payment-event-date.ts"),
    "@/lib/payments/toss/session": sessions,
  });
  const dependencies = {
    "@/lib/mongodb": { default: Promise.resolve(m.db.client) },
    "@/lib/payments/nice/server": nice,
    "@/lib/payments/nice/stringing-attempt": attempt,
    "@/lib/payments/toss/session": sessions,
    "next/server": { NextResponse: { json: Response.json, redirect: (url, options) => Response.redirect(url, options.status) } },
    mongodb: { ObjectId },
  };
  const prepareRoute = load(`${routeRoot}/prepare/route.ts`, {
    ...dependencies,
    "@/app/api/applications/stringing/_helpers/access-gate": {
      canAccessStringingApplicationById: async () => state.allowAccess
        ? { ok: true, ownerUserId: String(userId) } : { ok: false, response: Response.json({}, { status: 403 }) },
    },
    "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => true },
    "@/app/features/stringing-applications/lib/slotEngine": slotEngine,
    "@/lib/getBaseUrl": { getBaseUrl: () => "https://synthetic.invalid" },
  }).POST;
  const returnRoute = load(`${routeRoot}/return/route.ts`, {
    ...dependencies, "@/lib/status/flow-status": load("lib/status/flow-status.ts"),
  }).POST;
  const syncRoute = load("app/api/applications/stringing/[id]/payment-sync/route.ts", {
    ...dependencies,
    "next/headers": { cookies: async () => new Map([["accessToken", { value: "test-access" }]]) },
    "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: String(userId), role: "admin" }) },
    "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: () => null },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => state.allowCsrf
      ? { ok: true } : { ok: false, res: Response.json({}, { status: 403 }) } },
    "@/lib/date/kst": offlineKst,
    "@/lib/date/payment-event-date": load("lib/date/payment-event-date.ts"),
    "@/lib/payments/nice/cancel-events": load("lib/payments/nice/cancel-events.ts", {
      "node:crypto": { createHash }, "@/lib/date/payment-event-date": load("lib/date/payment-event-date.ts"),
    }),
  }).POST;
  const post = (body) => new Request("https://synthetic.invalid/payment", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const prepare = (fields = {}) => prepareRoute(post({ applicationId: String(appId), ...fields }));
  const returned = (orderId, fields = {}) => returnRoute(post({
    authResultCode: "0000", clientId, tid, orderId, amount, authToken,
    signature: sign(authToken + clientId + amount), ...fields,
  }));
  const expire = () => {
    const expired = new Date(Date.now() - 1000);
    app().nicePaymentAttempt.expiresAt = expired;
    m.data.toss_payment_sessions.at(-1).expiresAt = expired;
  };
  const sync = () => syncRoute(post({}), { params: Promise.resolve({ id: String(appId) }) });
  return { m, app, prepare, returned, expire, state, response, sync };
}

const returnCode = (res) => new URL(res.headers.get("location")).searchParams.get("paymentError");

test("동시 Prepare는 한 세션만 만들고 응답 유실이나 결제창 종료로 새 시도를 발급하지 않는다", async () => {
  const { m, prepare, app } = stringingNiceFixture();
  const responses = await Promise.all([prepare(), prepare()]);
  assert.deepEqual(responses.map((res) => res.status).sort(), [200, 409]);
  assert.equal((await responses.find((res) => res.status === 409).json()).code, "PAYMENT_ATTEMPT_ACTIVE");
  assert.equal((await (await prepare()).json()).code, "PAYMENT_ATTEMPT_ACTIVE");
  assert.equal(m.data.toss_payment_sessions.length, 1);
  assert.equal(app().nicePaymentAttempt.status, "ready");
  assert.equal(m.pg, 0);
});

test("결제 세션 삽입 실패 시 신청서 선점도 롤백된다", async () => {
  const { m, app, prepare } = stringingNiceFixture();
  m.fail = (name) => name === "toss_payment_sessions";
  assert.equal((await prepare()).status, 500);
  assert.equal(app().nicePaymentAttempt.status, "unstarted");
  assert.equal(m.data.toss_payment_sessions.length, 0);
  m.fail = null;
  assert.equal((await prepare()).status, 200);
});

test("승인 전 증거 저장 실패와 인증 가맹점·주문·금액·서명 불일치는 PG에 도달하지 않는다", async () => {
  const { m, app, prepare, returned } = stringingNiceFixture();
  const { nice } = await (await prepare()).json();
  for (const fields of [{ clientId: "other" }, { orderId: "other" }, { amount: 12000.1 }, { signature: "wrong" }]) {
    assert.ok(returnCode(await returned(nice.orderId, fields)));
    assert.equal(app().nicePaymentAttempt.status, "ready");
  }
  m.fail = (name, update) => name === "toss_payment_sessions" && update.$set?.status === "approving";
  assert.equal(returnCode(await returned(nice.orderId)), "PAYMENT_CHECK_REQUIRED");
  assert.equal(app().nicePaymentAttempt.status, "ready");
  assert.equal(m.pg, 0);
});

test("검증된 승인 거절과 응답 유실·불일치를 구분해 결과 불명은 재결제를 막는다", async () => {
  for (const scenario of ["declined", "network", "identity", "amount", "missing"]) {
    const { m, app, prepare, returned, state, response } = stringingNiceFixture();
    const { nice } = await (await prepare()).json();
    state.approve = async () => {
      if (scenario === "network") throw new Error("network");
      if (scenario === "declined") return response(nice.orderId, {
        resultCode: "3001", status: "failed", failedAt: "2026-11-30T15:00:00+09:00",
      });
      if (scenario === "identity") return response("other-order");
      if (scenario === "amount") return response(nice.orderId, { amount: "12001" });
      return { resultCode: "0000" };
    };
    assert.equal(returnCode(await returned(nice.orderId)), scenario === "declined" ? "APPROVAL_DECLINED" : "APPROVAL_RESULT_UNKNOWN");
    assert.equal(app().nicePaymentAttempt.status, scenario === "declined" ? "declined" : "approval_unknown");
    assert.equal(app().servicePaid, false);
    assert.equal((await prepare()).status, scenario === "declined" ? 200 : 409);
    assert.equal(m.pg, 1);
  }
});

test("승인 후 내부 반영 오류는 승인 증거를 유지하며 재승인과 자동 취소를 막는다", async () => {
  const { m, app, prepare, returned } = stringingNiceFixture();
  const { nice } = await (await prepare()).json();
  m.fail = (name, update) => name === "toss_payment_sessions" && update.$set?.status === "approved";
  assert.equal(returnCode(await returned(nice.orderId)), "PAYMENT_CHECK_REQUIRED");
  assert.equal(app().nicePaymentAttempt.status, "approved_unapplied");
  assert.ok(app().nicePaymentAttempt.approvedAt instanceof Date);
  assert.equal(app().servicePaid, false);
  assert.equal((await prepare()).status, 409);
  assert.equal(returnCode(await returned(nice.orderId)), "PAYMENT_CHECK_REQUIRED");
  assert.equal(m.pg, 1);
  assert.equal(m.effects, 0);
});

test("자동 취소는 승인 증거와 전체 취소 확인을 요구하며 결과 불명 시 재시도를 막는다", async () => {
  for (const scenario of ["success", "declined", "network"]) {
    const { m, app, prepare, returned, state, response } = stringingNiceFixture();
    const { nice } = await (await prepare()).json();
    state.approve = async () => {
      app().totalPrice += 1;
      return response(nice.orderId);
    };
    if (scenario === "declined") state.cancel = async () => response(nice.orderId, { resultCode: "9999" });
    if (scenario === "network") state.cancel = async () => { throw new Error("network"); };
    const expected = { success: ["AUTO_CANCEL_CONFIRMED", "canceled"], declined: ["AUTO_CANCEL_FAILED", "cancel_failed"], network: ["AUTO_CANCEL_RESULT_UNKNOWN", "cancel_unknown"] }[scenario];
    assert.equal(returnCode(await returned(nice.orderId)), expected[0]);
    assert.equal(app().nicePaymentAttempt.status, expected[1]);
    assert.equal(app().servicePaid, false);
    assert.equal((await prepare()).status, scenario === "success" ? 200 : 409);
    assert.equal(m.pg, 1);
    assert.equal(m.effects, 1);
  }
});

test("현재 ready만 교체하며 동시와 오래된 요청은 새 시도를 종료하지 못한다", async () => {
  const { m, app, prepare, returned } = stringingNiceFixture();
  const first = (await (await prepare()).json()).nice;
  const active = await (await prepare()).json();
  assert.equal(active.attemptId, first.attemptId);
  app().totalPrice++;
  assert.equal((await (await prepare({ expectedAttemptId: first.attemptId })).json()).code, "PAYMENT_CHECK_REQUIRED");
  assert.equal(app().nicePaymentAttempt.id, first.attemptId);
  app().totalPrice--;
  const requests = await Promise.all([
    prepare({ expectedAttemptId: first.attemptId }), prepare({ expectedAttemptId: first.attemptId }),
  ]);
  assert.deepEqual(requests.map((response) => response.status).sort(), [200, 409]);
  const next = (await requests.find((response) => response.ok).json()).nice;
  assert.notEqual(next.orderId, first.orderId);
  assert.equal(m.data.toss_payment_sessions[0].status, "expired");
  assert.equal((await (await prepare({ expectedAttemptId: first.attemptId, releaseOnly: true })).json()).code, "PAYMENT_CHECK_REQUIRED");
  assert.equal(app().nicePaymentAttempt.id, next.attemptId);
  await returned(first.orderId);
  assert.equal(m.pg, 0);
});

test("재요청 키는 저장된 카드 신청을 재사용하고 다른 계정으로 복구할 수 없다", async () => {
  const m = model(seed(false));
  const run = submit(m);
  const key = "47e38152-f836-4b15-a4d7-62477be81232";
  const fields = { ...input, applicationId: undefined, niceSubmissionKey: key, paymentMethod: "nicepay", packageOptOut: true };
  const first = await run({ db: m.db, userId, input: fields });
  const repeated = await run({ db: m.db, userId, input: fields });
  assert.equal(String(repeated.applicationId), String(first.applicationId));
  await assert.rejects(run({ db: m.db, userId, input: { ...fields, preferredTime: "18:00" } }), { status: 409 });
  const replay = await run({ db: m.db, userId, input: { ...fields, preferredTime: "18:00", recoverNiceSubmission: true } });
  assert.equal(String(replay.applicationId), String(first.applicationId));
  assert.equal(replay.replayed, true);
  assert.equal(m.data.stringing_applications.length, 2);
  assert.notEqual(m.data.stringing_applications.find((app) => String(app._id) === String(first.applicationId)).stringDetails.preferredTime, "18:00");
  await assert.rejects(run({ db: m.db, userId: null, input: fields }), { status: 403 });
  await assert.rejects(run({ db: m.db, userId, input: { ...fields, niceSubmissionOwner: "guest" } }), { status: 403 });
  const other = await run({ db: m.db, userId: null, input: {
    ...fields, niceSubmissionKey: "47e38152-f836-4b15-a4d7-62477be81233", niceSubmissionOwner: "guest",
  } });
  assert.notEqual(String(other.applicationId), String(first.applicationId));
  const guestReplay = await run({ db: m.db, userId: null, input: {
    paymentMethod: "nicepay", niceSubmissionKey: "47e38152-f836-4b15-a4d7-62477be81233", recoverNiceSubmission: true,
  } });
  assert.equal(String(guestReplay.applicationId), String(other.applicationId));
});

test("단독 신청의 확인된 신청자가 다른 세션으로 바뀌면 저장하지 않는다", async () => {
  const m = model(seed(false));
  const run = submit(m);
  const before = JSON.stringify(m.data);
  const fields = { ...input, applicationId: undefined, paymentMethod: "bank_transfer", packageOptOut: true };
  for (const [sessionUser, expectedApplicantOwner] of [
    [new ObjectId(), `member:${userId}`],
    [null, `member:${userId}`],
    [userId, "guest"],
  ]) {
    await assert.rejects(run({ db: m.db, userId: sessionUser, input: {
      ...fields, expectedApplicantOwner,
    } }), { status: 403, code: "OWNER_CHANGED" });
  }
  assert.equal(JSON.stringify(m.data), before);
});

test("회원 신청 의도 API는 인증·출처·계정 전환을 검증하고 조회 중 생성하지 않는다", async () => {
  const m = model({ stringing_nice_intent_heads: [{ _id: "policy", version: 1 }] });
  const intents = loadMemberIntent(true);
  let currentUser = null;
  const endpoint = load("app/api/applications/stringing/intents/route.ts", {
    [memberIntentImport]: intents,
    "@/app/features/stringing-applications/api/member-card-recovery": { readMemberCardRecovery: async (_db, member) => {
      assert.equal(String(member), String(userId));
      return { applications: [{ id: String(appId), intentId: null, state: "check_required" }], hasMore: false };
    } },
    "@/lib/auth.utils": { verifyAccessToken: () => currentUser ? { sub: String(currentUser) } : null },
    "@/lib/mongodb": { getDb: async () => m.db },
    mongodb: { ObjectId }, "next/headers": { cookies: async () => ({ get: () => ({ value: "fixture" }) }) },
    "next/server": { NextResponse: Response },
  });
  const url = "https://synthetic.invalid/api/applications/stringing/intents";
  const owner = `member:${userId}`;
  const post = (data, origin = "https://synthetic.invalid", headers = {}) => endpoint.POST(new Request(url, {
    method: "POST", headers: { Origin: origin, Host: "synthetic.invalid", "Content-Type": "application/json", ...headers }, body: JSON.stringify(data),
  }));
  const expectError = async (response, status, code) => {
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, code);
  };
  await expectError(await post({ owner, expectedVersion: 0 }), 401, "MEMBER_REQUIRED");
  currentUser = userId;
  await expectError(await post({ owner, expectedVersion: 0 }, "https://other.invalid"), 403, "INVALID_ORIGIN");
  await expectError(await post({ owner, expectedVersion: 0 }, "https://other.invalid", {
    Host: "other.invalid", "X-Forwarded-Host": "other.invalid", "X-Forwarded-Proto": "https",
  }), 403, "INVALID_ORIGIN");
  await expectError(await post({ owner, expectedVersion: -1 }), 400, "INVALID_INTENT");
  const initial = await (await endpoint.GET(new Request(url))).json();
  assert.equal(initial.version, 0);
  assert.equal(initial.intent, null);
  const recovery = await (await endpoint.GET(new Request(`${url}?recovery=1`))).json();
  assert.deepEqual(recovery.applications.map((app) => app.id), [String(appId)]);
  assert.equal(m.data.stringing_nice_intent_heads.length, 1);
  assert.equal(m.data.stringing_nice_submission_intents?.length ?? 0, 0);
  const created = await post({ owner, expectedVersion: 0 });
  assert.equal(created.status, 201);
  const first = await created.json();
  assert.equal(first.started, true);
  const beforeReplay = JSON.stringify(m.data);
  const duplicate = await post({ owner, expectedVersion: 0 });
  assert.equal(duplicate.status, 200);
  const replayed = await duplicate.json();
  assert.equal(replayed.started, false);
  assert.equal(replayed.version, first.version);
  assert.equal(replayed.intent.id, first.intent.id);
  currentUser = new ObjectId();
  await expectError(await endpoint.GET(new Request(`${url}?intentId=${first.intent.id}`)), 404, "INTENT_NOT_FOUND");
  await expectError(await post({ owner, expectedVersion: first.version }), 403, "OWNER_CHANGED");
  assert.equal(JSON.stringify(m.data), beforeReplay);
});

test("회원 카드 복구 목록은 소유자를 제한하고 저장처와 결제 상태만 반환한다", async () => {
  const recovery = load("app/features/stringing-applications/api/member-card-recovery.ts", {
    "@/lib/payments/nice/stringing-payment-policy": { stringingNeedsNicePaymentCheckFilter: { orderId: null } },
    "@/lib/payments/nice/stringing-checkout-view": { getStringingNiceCheckoutViews: async (_db, apps) =>
      apps.map(() => ({ state: "check_required", amount: 10000, preferredDate: null, preferredTime: null })) },
  });
  const legacy = { _id: appId, name: "private", niceSubmissionRequestHash: "private" };
  const modern = { _id: requestedId, niceSubmissionIntentId: requestedId };
  const db = { collection(name) {
    assert.equal(name, "stringing_applications");
    return { find(query) {
      assert.equal(String(query.userId), String(userId));
      assert.equal(query.orderId, null);
      return { sort: () => ({ limit: (limit) => {
        assert.equal(limit, 9);
        return { toArray: async () => [legacy, modern] };
      } }) };
    } };
  } };
  const result = await recovery.readMemberCardRecovery(db, userId);
  assert.equal(result.applications.length, 2);
  assert.equal(result.applications[0].intentId, null);
  assert.equal(result.applications[0].state, "check_required");
  assert.equal(result.applications[1].intentId, String(requestedId));
  assert.doesNotMatch(JSON.stringify(result), /private|niceSubmissionRequestHash/);
});

test("회원 카드 의도는 다른 기기의 시작 경쟁과 제출 재전송을 한 신청으로 수렴시킨다", async () => {
  const m = model(seed(false));
  const service = loadMemberIntent(true);
  const run = submit(m, service);
  const card = { ...input, applicationId: undefined, paymentMethod: "nicepay", packageOptOut: true };
  const legacyKey = "47e38152-f836-4b15-a4d7-62477be81234";
  const legacy = await submit(m)({ db: m.db, userId, input: { ...card, niceSubmissionKey: legacyKey } });
  m.data.stringing_nice_intent_heads = [{ _id: "policy", version: 1 }];
  await assert.rejects(run({ db: m.db, userId, input: card }), { code: "INTENT_REQUIRED" });
  await assert.rejects(run({ db: m.db, userId, input: {
    ...card, niceSubmissionKey: "47e38152-f836-4b15-a4d7-62477be81235",
  } }), { code: "INTENT_REQUIRED" });
  await assert.rejects(run({ db: m.db, userId, input: {
    ...card, applicationId: String(appId),
  } }), { status: 409 });
  assert.equal(String((await run({ db: m.db, userId, input: { ...card, niceSubmissionKey: legacyKey } })).applicationId),
    String(legacy.applicationId));
  assert.equal(String((await run({ db: m.db, userId, input: {
    ...card, niceSubmissionKey: legacyKey, recoverNiceSubmission: true,
  } })).applicationId), String(legacy.applicationId));

  const [first, rival] = await Promise.all([
    service.startMemberIntent(m.db, userId, 0), service.startMemberIntent(m.db, userId, 0),
  ]);
  assert.equal(first.intent.id, rival.intent.id);
  assert.equal(Number(first.started) + Number(rival.started), 1);
  assert.equal((await service.startMemberIntent(m.db, userId, 0)).intent.id, first.intent.id);
  const fields = { ...card, niceSubmissionIntentId: first.intent.id, niceSubmissionOwner: `member:${userId}` };
  await assert.rejects(run({ db: m.db, userId: null, input: fields }), { status: 401 });
  const otherUser = new ObjectId();
  await assert.rejects(run({ db: m.db, userId: otherUser, input: {
    ...fields, niceSubmissionOwner: `member:${otherUser}`,
  } }), { status: 404 });
  const [saved, replayed] = await Promise.all([
    run({ db: m.db, userId, input: fields }), run({ db: m.db, userId, input: fields }),
  ]);
  assert.equal(String(saved.applicationId), String(replayed.applicationId));
  assert.equal(Number(Boolean(saved.replayed)) + Number(Boolean(replayed.replayed)), 1);
  await assert.rejects(run({ db: m.db, userId, input: { ...fields, requirements: "changed" } }), { status: 409 });
  const stale = await service.startMemberIntent(m.db, userId, first.version);
  assert.equal(stale.started, false);
  assert.equal(stale.intent.status, "submitted");
  const next = await service.startMemberIntent(m.db, userId, stale.version);
  const nextFields = { ...fields, niceSubmissionIntentId: next.intent.id };

  const disabledService = loadMemberIntent(true, false);
  const disabledSubmit = submit(m, disabledService, false);
  const beforeDisabled = clone(m.data);
  const slotsBeforeDisabled = m.slots.length;
  await assert.rejects(disabledService.startMemberIntent(m.db, otherUser, 0), { code: "PAYMENT_DISABLED" });
  await assert.rejects(disabledSubmit({ db: m.db, userId, input: {
    ...nextFields, shippingInfo: { collectionMethod: "visit" }, preferredDate: "2099-04-01", preferredTime: "11:00",
  } }), { code: "PAYMENT_DISABLED" });
  await assert.rejects(submit(m, loadMemberIntent(false, false), false)({ db: m.db, userId, input: card }), { code: "PAYMENT_DISABLED" });
  assert.equal((await disabledSubmit({ db: m.db, userId, input: fields })).replayed, true);
  assert.equal((await disabledSubmit({ db: m.db, userId, input: { ...card, niceSubmissionKey: legacyKey } })).replayed, true);
  assert.deepEqual(m.data, beforeDisabled);
  assert.equal(m.slots.length, slotsBeforeDisabled);

  const appA = m.data.stringing_applications.find((record) => record._id.equals(saved.applicationId));
  appA.nicePaymentAttempt = { status: "approval_unknown" };
  const appB = await run({ db: m.db, userId, input: nextFields });
  assert.notEqual(String(appB.applicationId), String(saved.applicationId));
  assert.equal(m.data.stringing_applications.find((record) => record._id.equals(saved.applicationId)).nicePaymentAttempt.status, "approval_unknown");
  assert.equal((await service.readMemberIntentState(m.db, userId, new ObjectId(first.intent.id))).intent.applicationId, String(saved.applicationId));

  const paused = loadMemberIntent();
  assert.equal(await paused.getMemberIntentMode(m.db), "paused");
  await assert.rejects(submit(m, paused)({ db: m.db, userId, input: card }), { code: "INTENT_REQUIRED" });
  assert.equal((await submit(m, paused)({ db: m.db, userId, input: fields })).replayed, true);
  assert.ok(await run({ db: m.db, userId: null, input: card }));
  assert.ok(await run({ db: m.db, userId, input: { ...card, paymentMethod: "bank_transfer" } }));
  assert.ok(await run({ db: m.db, userId, input: { ...card, packageOptOut: false } }));

  const latest = await service.readMemberIntentState(m.db, userId);
  const draft = await service.startMemberIntent(m.db, userId, latest.version);
  m.data.stringing_nice_submission_intents.find((intent) => String(intent._id) === draft.intent.id).status = "discarded";
  await assert.rejects(run({ db: m.db, userId, input: {
    ...fields, niceSubmissionIntentId: draft.intent.id,
  } }), { code: "INTENT_CONFLICT" });
});

test("방문 슬롯과 신청서 저장 실패에서 회원 의도 확정이 함께 롤백된다", async () => {
  const m = model({ stringing_nice_intent_heads: [{ _id: "policy", version: 1 }] });
  const service = loadMemberIntent(true);
  const run = submit(m, service);
  const current = await service.startMemberIntent(m.db, userId, 0);
  const fields = { ...input, applicationId: undefined, paymentMethod: "nicepay", packageOptOut: true,
    niceSubmissionIntentId: current.intent.id, niceSubmissionOwner: `member:${userId}`,
    shippingInfo: { collectionMethod: "visit" }, preferredDate: "2099-04-01", preferredTime: "11:00" };
  m.slotUnavailable = true;
  await assert.rejects(run({ db: m.db, userId, input: fields }), { code: "VISIT_SLOT_UNAVAILABLE" });
  m.slotUnavailable = false;
  m.fail = (name) => name === "stringing_applications";
  await assert.rejects(run({ db: m.db, userId, input: fields }), /SYNTHETIC_WRITE_FAILURE/);
  const state = await service.readMemberIntentState(m.db, userId);
  assert.equal(state.intent.status, "editing");
  assert.equal(state.intent.applicationId, null);
  assert.equal(state.version, current.version);
  assert.equal(m.data.stringing_applications?.length ?? 0, 0);
  m.fail = null;
  const saved = await run({ db: m.db, userId, input: fields });
  assert.equal((await service.readMemberIntentState(m.db, userId)).intent.applicationId, String(saved.applicationId));
});

test("만료·Prepare·늦은 Return 경합에서 이전 결제 시도는 승인되지 않는다", async () => {
  const { m, app, prepare, returned, expire } = stringingNiceFixture();
  const { nice } = await (await prepare()).json();
  expire();
  const [oldReturn, replacement] = await Promise.all([returned(nice.orderId), prepare()]);
  assert.ok(["SESSION_EXPIRED", "PAYMENT_CHECK_REQUIRED"].includes(returnCode(oldReturn)));
  assert.equal(replacement.status, 200);
  assert.equal(m.data.toss_payment_sessions[0].status, "expired");
  assert.equal(app().nicePaymentAttempt.status, "ready");
  assert.notEqual(app().nicePaymentAttempt.orderId, nice.orderId);
  assert.equal(returnCode(await returned(nice.orderId)), "PAYMENT_CHECK_REQUIRED");
  assert.equal(m.pg, 0);
});

test("승인·취소 요청·새 시도가 경합해도 오래된 결과가 신청서를 덮어쓰지 않는다", async () => {
  const { m, app, prepare, returned, state, response } = stringingNiceFixture();
  const { nice } = await (await prepare()).json();
  state.approve = async () => {
    assert.equal((await prepare()).status, 409);
    assert.equal(returnCode(await returned(nice.orderId)), "PAYMENT_CHECK_REQUIRED");
    app().cancelRequest = { status: "requested" };
    return response(nice.orderId);
  };
  assert.equal(returnCode(await returned(nice.orderId)), "PAYMENT_CHECK_REQUIRED");
  assert.equal(app().nicePaymentAttempt.status, "approved_unapplied");
  assert.equal(app().cancelRequest.status, "requested");
  assert.equal(app().servicePaid, false);
  assert.equal(m.pg, 1);
  assert.equal(m.effects, 0);
});

test("정상 승인은 한 번만 반영하고 레거시·세션 유실·권한 없음은 새 시도를 막는다", async () => {
  const { m, app, prepare, returned, state } = stringingNiceFixture();
  state.allowAccess = false;
  assert.equal((await prepare()).status, 403);
  state.allowAccess = true;
  const { nice } = await (await prepare()).json();
  const results = await Promise.all([returned(nice.orderId), returned(nice.orderId)]);
  assert.ok(results.some((res) => new URL(res.headers.get("location")).pathname === "/services/success"));
  assert.equal(new URL((await returned(nice.orderId)).headers.get("location")).pathname, "/services/success");
  assert.equal(m.pg, 1);
  assert.equal(app().servicePaid, true);
  assert.equal(app().paymentInfo.approvedAt.toISOString(), "2026-11-30T06:00:00.000Z");
  assert.equal(m.data.toss_payment_sessions[0].niceAuthRaw, undefined);
  assert.equal((await prepare()).status, 409);

  const legacy = stringingNiceFixture({ nicePaymentAttempt: undefined });
  assert.equal((await legacy.prepare()).status, 409);
  const missing = stringingNiceFixture();
  assert.equal((await missing.prepare()).status, 200);
  missing.m.data.toss_payment_sessions = [];
  assert.equal((await missing.prepare()).status, 409);
});

test("단독 신청 PG 대사는 주문번호 또는 승인 식별자로 조회하되 불명 상태의 결제를 반영하지 않는다", async () => {
  const { app, prepare, returned, state, sync } = stringingNiceFixture();
  const { nice } = await (await prepare()).json();
  state.allowCsrf = false;
  assert.equal((await sync()).status, 403);
  assert.equal(state.lookups.length, 0);
  state.allowCsrf = true;
  const lookup = await (await sync()).json();
  assert.equal(lookup.code, "PAYMENT_LOOKUP_ONLY");
  assert.equal(lookup.pgStatus, "paid");
  assert.equal(lookup.tid, undefined);
  assert.deepEqual(state.lookups, [{
    orderId: nice.orderId, orderDate: offlineKst.toKstYmd(app().nicePaymentAttempt.createdAt).replace(/-/g, ""),
  }]);
  state.approve = async () => { throw new Error("network"); };
  assert.equal(returnCode(await returned(nice.orderId)), "APPROVAL_RESULT_UNKNOWN");
  assert.equal((await (await sync()).json()).code, "PAYMENT_LOOKUP_ONLY");
  assert.deepEqual(state.lookups.at(-1), { tid: app().nicePaymentAttempt.tid });
  assert.equal(app().nicePaymentAttempt.status, "approval_unknown");
  assert.equal(app().servicePaid, false);
  assert.equal(app().paymentStatus, "결제대기");

  const legacy = stringingNiceFixture({ nicePaymentAttempt: undefined });
  assert.equal((await legacy.sync()).status, 400);
  assert.equal(legacy.state.lookups.length, 0);
});

const offlineAccounting = load("lib/offline/payment-accounting.ts", {
  "@/lib/date/kst": offlineKst,
  "@/lib/date/payment-event-date": load("lib/date/payment-event-date.ts"),
});
const offlineValidators = load("lib/offline/validators.ts", {
  zod: { z }, mongodb: { ObjectId },
  "@/lib/offline/normalizers": load("lib/offline/normalizers.ts"),
});
const offlinePackage = load("app/api/admin/offline/_lib/packageOrderOffline.ts");
const offlineAudit = load("lib/audit.ts", { mongodb: { ObjectId } });
const saleDate = "2026-01-02T00:00:00.000Z";
const refundDate = "2026-01-03T00:00:00.000Z";
const confirmMoney = { action: "confirm", revision: 0, amount: 35000, method: "cash", paidAt: saleDate };
const refundMoney = { action: "refund", revision: 1, amount: 35000, refundedAt: refundDate, reason: "매장 환불" };

function offlineMoneyFixture(payment = { status: "pending", amount: 35000, method: "cash" }, fields = {}, role = "superadmin") {
  const m = model({
    offline_service_records: [{ _id: appId, offlineCustomerId: userId, payment, occurredAt: new Date(saleDate), ...fields }],
    offline_customers: [{ _id: userId, stats: { totalPaid: payment.status === "paid" ? payment.amount : 0 } }],
    audits: [],
  });
  const stubs = {
    "node:util": { isDeepStrictEqual }, "@/lib/offline/work": load("lib/offline/work.ts"),
    "node:crypto": { createHash }, mongodb: { ObjectId }, zod: { z }, "next/server": { NextResponse: Response },
    "@/lib/mongodb": { default: Promise.resolve(m.db.client) },
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, db: m.db, admin: { _id: userId, role } }) },
    "@/lib/admin/roles": load("lib/admin/roles.ts"),
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => ({ ok: true }) },
    "@/lib/audit": offlineAudit,
    "@/lib/admin/appendAdminAudit": { appendAdminAudit: async () => { m.effects++; } },
    "@/lib/date/kst": offlineKst,
    "@/lib/offline/payment-accounting": offlineAccounting,
    "@/lib/offline/validators": offlineValidators,
    "@/app/api/admin/offline/_lib/packageOrderOffline": offlinePackage,
  };
  const route = (path, overrides = {}) => load(path, stubImports(path, { ...stubs, ...overrides }));
  const call = (handler, body, key = "synthetic-money", id = appId, workRevision = m.data.offline_service_records[0]?.workRevision ?? 0) => handler(
    new Request("https://synthetic.invalid/offline", { method: "POST", headers: { "Idempotency-Key": key, "X-Offline-Work-Revision": String(workRevision) }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: String(id) }) },
  );
  const post = route("app/api/admin/offline/records/[id]/payment/route.ts").POST;
  return { m, route, call, money: (body, key, revision) => call(post, body, key, appId, revision) };
}

test("오프라인 결제·환불 재시도는 원결제와 고객 통계를 보존하고 같은 키의 다른 내용을 거절한다", async () => {
  const { m, money } = offlineMoneyFixture();
  assert.equal((await money({ ...refundMoney, revision: 0 }, "early")).status, 409);
  assert.equal((await money(confirmMoney, "paid")).status, 200);
  assert.equal(m.data.offline_customers[0].stats.totalPaid, 35000);
  assert.equal((await money(confirmMoney, "paid")).status, 200);
  assert.equal((await money({ ...refundMoney, amount: 1000 }, "partial")).status, 409);
  const statuses = await Promise.all([money(refundMoney, "refund-a"), money(refundMoney, "refund-b")]);
  assert.deepEqual(statuses.map((response) => response.status).sort(), [200, 409]);
  assert.ok(m.retries > 0);
  const key = m.data.offline_service_records[0].paymentAccounting.refund.key;
  assert.equal((await money(refundMoney, key)).status, 200);
  assert.equal((await money({ ...refundMoney, reason: "다른 사유" }, key)).status, 409);
  assert.equal((await money(confirmMoney, "paid")).status, 200);
  assert.equal(m.data.audits.length, 2);
  const record = m.data.offline_service_records[0];
  assert.equal(record.payment.status, "refunded");
  assert.equal(record.paymentAccounting.paid.amount, 35000);
  assert.equal(record.paymentAccounting.refund.paidKey, record.paymentAccounting.paid.key);
  assert.equal(m.data.offline_customers[0].stats.totalPaid, 0);
});

test("오프라인 정정은 원본을 보존하며 미승인 권한과 환불액 불일치를 거절한다", async () => {
  const { m, money } = offlineMoneyFixture();
  await money(confirmMoney, "paid");
  await money(refundMoney, "refund");
  const correction = { ...confirmMoney, action: "correct", correction: "payment", revision: 2, amount: 49000, reason: "금액 오입력" };
  assert.equal((await money(correction, "invalid")).status, 409);
  assert.equal((await money({ action: "correct", correction: "void_refund", revision: 2, reason: "실제 환불 없음" }, "void-refund")).status, 200);
  assert.equal((await money({ ...correction, revision: 3 }, "fix")).status, 200);
  assert.equal(m.data.offline_service_records[0].paymentAccounting.paid.amount, 35000);
  assert.equal(m.data.offline_service_records[0].paymentAccounting.refund.amount, 35000);
  assert.equal(m.data.audits.at(-1).diff.before.effective.paid.amount, 35000);
  assert.equal(m.data.audits.at(-1).diff.after.accounting.corrected.paid.amount, 49000);
  assert.equal((await money({ action: "correct", correction: "void_payment", revision: 4, reason: "거래 자체가 오입력" }, "void-paid")).status, 200);
  assert.equal(m.data.offline_customers[0].stats.totalPaid, 0);
  assert.equal(offlineAccounting.protectsOfflinePayment(m.data.offline_service_records[0]), true);
  const staff = offlineMoneyFixture({ status: "paid", amount: 35000, method: "cash" }, {}, "admin");
  assert.equal((await staff.money({ ...correction, revision: 0 })).status, 403);
});

for (const collection of ["audits", "offline_customers"]) {
  test(`오프라인 금전 처리에서 ${collection} 쓰기 실패 시 트랜잭션을 롤백한다`, async () => {
    const { m, money } = offlineMoneyFixture();
    m.fail = (name) => name === collection;
    assert.equal((await money(confirmMoney)).status, 500);
    assert.equal(m.data.offline_service_records[0].payment.status, "pending");
    assert.equal(m.data.offline_service_records[0].paymentAccounting, undefined);
    assert.equal(m.data.offline_customers[0].stats.totalPaid, 0);
    assert.equal(m.data.audits.length, 0);
  });
}

test("기존 결제의 집계용 날짜와 작업 수정·선택 삭제 보호를 유지한다", async () => {
  const { m, money, route, call } = offlineMoneyFixture({ status: "paid", method: "cash", amount: 94000 });
  const patch = route("app/api/admin/offline/records/[id]/route.ts").PATCH;
  const bulk = route("app/api/admin/offline/records/bulk/route.ts").DELETE;
  assert.equal((await call(patch, { mode: "edit", expectedRevision: 0, payment: { amount: 1 } })).status, 409);
  assert.equal((await call(patch, { mode: "edit", expectedRevision: 0, memo: "일반 수정", payment: { status: "paid", method: "cash", amount: 94000 }, occurredAt: refundDate })).status, 200);
  assert.equal(m.data.offline_service_records[0].payment.paidAt, undefined);
  assert.equal(m.data.offline_service_records[0].paymentAccounting.paid.occurredAt.toISOString(), saleDate);
  assert.equal((await money({ ...refundMoney, revision: 0, amount: 94000 }, "legacy-refund")).status, 200);
  assert.equal(m.data.offline_service_records[0].paymentAccounting.paid.dateBasis, "legacy_record_date");
  assert.equal(offlineAccounting.legacyOfflinePayment({ payment: { status: "refunded", amount: 1 } }), undefined);
  for (const marker of [{ source: "private_payment" }, { revenueExcluded: true }, { privatePaymentId: null }]) {
    const excluded = offlineMoneyFixture(undefined, marker);
    assert.equal((await excluded.money(confirmMoney)).status, 409);
    const remove = excluded.route("app/api/admin/offline/records/bulk/route.ts").DELETE;
    assert.equal((await excluded.call(remove, { targets: [target(appId)] })).status, 409);
  }
  m.data.offline_service_records.push({ _id: requestedId, offlineCustomerId: userId, payment: { status: "pending", amount: 0 } });
  assert.equal((await call(bulk, { targets: [target(appId, 2), target(requestedId)] })).status, 409);
  assert.equal(m.data.offline_service_records.length, 2);
  assert.equal((await call(bulk, { targets: [target(requestedId)] })).status, 200);
  assert.equal(m.data.offline_service_records.length, 1);
});

test("일반 작업 등록은 미결제·결제완료를 받고 최초 환불과 결제일 누락을 거절한다", async () => {
  const { m, route, call } = offlineMoneyFixture();
  const post = route("app/api/admin/offline/records/route.ts").POST;
  const record = { offlineCustomerId: String(userId), kind: "etc", status: "completed" };
  const payment = { method: "cash", amount: 35000 };
  assert.equal((await call(post, { ...record, payment: { ...payment, status: "refunded" } }, "refunded")).status, 400);
  assert.equal((await call(post, { ...record, payment: { ...payment, status: "paid" } }, "missing")).status, 400);
  assert.equal((await call(post, { ...record, payment: { ...payment, status: "pending" } }, "pending")).status, 201);
  const paid = { ...record, payment: { ...payment, status: "paid", paidAt: saleDate } };
  assert.equal((await call(post, paid, "paid-create")).status, 201);
  assert.equal((await call(post, paid, "paid-create")).status, 201);
  assert.equal(m.data.offline_service_records.at(-1).paymentAccounting.paid.amount, 35000);
  assert.equal(m.data.offline_service_records.at(-1).workRevision, 0);
  assert.equal(m.data.offline_customers[0].stats.totalPaid, 35000);
});

test("기존 원결제일이 없거나 시간대가 불명확해도 날짜를 만들지 않고 전액 환불을 보존한다", async () => {
  for (const dateFields of [{}, { paidAt: "2026-01-02T00:00:00" }]) {
    const { m, money } = offlineMoneyFixture(
      { status: "paid", method: "cash", amount: 30000, ...dateFields }, { occurredAt: undefined },
    );
    assert.equal((await money({ ...refundMoney, revision: 0, amount: 30000 })).status, 200);
    const saved = m.data.offline_service_records[0];
    assert.equal(saved.payment.status, "refunded");
    assert.equal(saved.payment.paidAt, undefined);
    assert.equal(saved.paymentAccounting.paid.dateBasis, "legacy_record_date");
    assert.equal(saved.paymentAccounting.paid.occurredAt, null);
    assert.equal(saved.paymentAccounting.paid.amount, 30000);
    assert.equal(saved.paymentAccounting.refund.paidKey, saved.paymentAccounting.paid.key);
    assert.equal(saved.paymentAccounting.refund.occurredAt.toISOString(), refundDate);
  }
});

test("오프라인 패키지 환불은 확인된 결제와 미사용 패스를 요구하며 원금·승인일을 보존한다", async () => {
  const { m, route, call } = offlineMoneyFixture();
  const order = { _id: orderId, status: "주문접수", paymentStatus: "결제대기", totalPrice: 35000,
    paymentInfo: { status: "paid", approvedAt: new Date(saleDate) }, meta: { source: "offline_admin", requiresOfflineIssueReconcile: true } };
  m.data.packageOrders = [order];
  m.data.service_passes = [{ _id: passId, orderId, usedCount: 1 }];
  const refund = route("app/api/admin/offline/package-orders/[id]/refund/route.ts").POST;
  const body = { reason: "매장 환불", refundedAt: refundDate, refundAmount: 35000 };
  assert.equal((await call(refund, body, "package", orderId)).status, 409);
  const commonPatch = route("app/api/admin/package-orders/[id]/route.ts").PATCH;
  assert.equal((await commonPatch(request({ status: "결제완료" }), { params: Promise.resolve({ id: String(orderId) }) })).status, 409);
  order.paymentStatus = "결제완료";
  assert.equal((await call(refund, body, "package", orderId)).status, 409);
  m.data.service_passes[0].usedCount = 0;
  assert.equal((await call(refund, body, "package", orderId)).status, 200);
  assert.equal((await call(refund, body, "package", orderId)).status, 409);
  assert.equal(m.data.packageOrders[0].totalPrice, 35000);
  assert.equal(m.data.packageOrders[0].paymentInfo.approvedAt.toISOString(), saleDate);
  assert.equal(m.data.packageOrders[0].refundedAt.toISOString(), refundDate);
  assert.equal(m.data.packageOrders[0].meta.requiresOfflineIssueReconcile, true);
  assert.equal(m.data.service_passes[0].status, "cancelled");
});

test("고객 상세와 오프라인 패키지 환불 API의 자격 조건 및 소수 금액이 일치한다", async () => {
  const { m, route, call } = offlineMoneyFixture();
  const price = 35000.01234;
  m.data.offline_customers[0].linkedUserId = userId;
  m.data.users = [{ _id: userId }];
  m.data.packageOrders = [{
    _id: orderId, userId, status: "결제완료", paymentStatus: "결제완료", totalPrice: price,
    paymentInfo: { status: "paid", approvedAt: new Date(saleDate) }, meta: { source: "offline_admin" },
  }];
  m.data.service_passes = [{ _id: passId, userId, orderId, status: "active", usedCount: 0, remainingCount: 3 }];
  const path = "app/api/admin/offline/customers/[id]/route.ts";
  const normalizers = load("lib/offline/normalizers.ts");
  const customer = load(path, stubImports(path, {
    mongodb: { ObjectId }, "next/server": { NextResponse: Response },
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, db: m.db }) },
    "@/lib/offline/normalizers": normalizers,
    "@/lib/offline/offline.repository": load("lib/offline/offline.repository.ts", {
      mongodb: { ObjectId }, "@/lib/offline/normalizers": normalizers,
    }),
    "@/lib/offline/validators": offlineValidators,
    "@/lib/pass-status": load("lib/pass-status.ts"),
    "@/lib/points.service": { getPointsBalance: async () => 0 },
    "@/app/api/admin/offline/_lib/packageOrderOffline": offlinePackage,
  })).GET;
  const getSale = async () => {
    const res = await customer(new Request("https://synthetic.invalid/customer"), { params: Promise.resolve({ id: String(userId) }) });
    assert.equal(res.status, 200);
    return (await res.json()).packageSales[0];
  };
  const refund = route("app/api/admin/offline/package-orders/[id]/refund/route.ts").POST;
  const refundPackage = (refundAmount = price) => call(refund, { reason: "매장 환불", refundedAt: refundDate, refundAmount }, "package", orderId);
  for (const invalidPrice of [0, -1, Infinity]) {
    m.data.packageOrders[0].totalPrice = invalidPrice;
    assert.equal((await getSale()).canRefund, false);
    assert.equal((await refundPackage()).status, 409);
  }
  m.data.packageOrders[0].totalPrice = price;
  m.data.service_pass_consumptions = [{ _id: requestedId, passId, reverted: false }];
  assert.equal((await getSale()).canRefund, false);
  assert.equal((await refundPackage()).status, 409);
  m.data.service_pass_consumptions[0].reverted = true;

  const sale = await getSale();
  assert.equal(sale.canRefund, true);
  assert.equal(sale.price, price);
  assert.equal((await refundPackage(35000)).status, 400);
  const refunded = await refundPackage(sale.price);
  assert.equal(refunded.status, 200);
  assert.equal((await refunded.json()).item.refundAmount, price);
  assert.equal(m.data.packageOrders[0].totalPrice, price);
  assert.equal(m.data.packageOrders[0].paymentInfo.approvedAt.toISOString(), saleDate);
  assert.equal(m.data.packageOrders[0].refundAmount, price);
  assert.equal(m.data.service_passes[0].status, "cancelled");
  const after = await getSale();
  assert.equal(after.canRefund, false);
  assert.equal(after.refundAmount, price);
  assert.equal((await refundPackage()).status, 409);
});

test("발생일 집계는 결제일 근거가 없는 기존 작업 기록 4건의 94,000원을 유지한다", async () => {
  const summary = load("app/api/admin/offline/_lib/revenueSummary.ts", {
    "./packageOrderOffline": offlinePackage,
    "@/app/api/settlements/_lib/settlementPolicy": load("app/api/settlements/_lib/settlementPolicy.ts"),
    "@/lib/date/kst": offlineKst,
    "@/lib/date/payment-event-date": load("lib/date/payment-event-date.ts"),
    "@/lib/offline/payment-accounting": offlineAccounting,
  });
  const records = [10000, 19000, 25000, 40000].map((amount) => ({
    occurredAt: new Date(saleDate), payment: { status: "paid", method: "cash", amount },
  }));
  const db = { collection(name) {
    assert.equal(name, "offline_service_records");
    return { find: () => ({ toArray: async () => records }) };
  } };
  const result = await summary.buildOfflineRevenueSummary(db, { from: null, to: null, includePackageSales: false });
  assert.equal(result.total.paidCount, 4);
  assert.equal(result.total.netAmount, 94000);
  assert.ok(records.every((record) => record.payment.paidAt === undefined));
});

const workPath = "app/api/admin/offline/records/[id]/route.ts";
const advance = (expectedRevision, status) => ({ mode: "advance", expectedRevision, status });
const editWork = (expectedRevision, changes) => ({ mode: "edit", expectedRevision, ...changes });

function workFixture(fields = {}) {
  const fixture = offlineMoneyFixture(undefined, {
    kind: "stringing", status: "received", memo: "기존", updatedAt: new Date(saleDate),
    lines: [{ racketName: "테스트", tensionMain: "48", mountingFee: 1000 }],
    points: { earn: 100 }, packageUsage: { passId: "pass", consumptionId: "use" }, ...fields,
  });
  const patch = fixture.route(workPath).PATCH;
  return { ...fixture, update: (body, key) => fixture.call(patch, body, key) };
}

test("오프라인 작업 진행은 미결제 완료를 허용하고 결제 후에만 수령 처리한다", async () => {
  const { m, update, money } = workFixture();
  const initial = clone(m.data.offline_service_records[0]);
  for (const bad of [undefined, null, -1, "0", 0.5, Number.MAX_SAFE_INTEGER]) {
    assert.equal((await update(advance(bad, "in_progress"))).status, 400);
  }
  assert.equal((await update({ ...advance(0, "in_progress"), memo: "덮어쓰기" })).status, 400);
  assert.equal((await update({ ...advance(0, "in_progress"), workRevision: 9 })).status, 400);
  assert.equal((await update(advance(0, "completed"))).status, 409);
  assert.equal(m.effects, 0);
  assert.equal((await update(advance(0, "in_progress"), "start")).status, 200);
  assert.equal((await update(advance(0, "in_progress"), "start")).status, 200);
  assert.equal((await update(advance(0, "in_progress"), "other")).status, 409);
  assert.equal((await update(advance(1, "completed"), "finish")).status, 200);
  assert.equal((await update(advance(2, "picked_up"))).status, 409);
  const completed = m.data.offline_service_records[0];
  assert.equal(completed.workRevision, 2);
  for (const key of Object.keys(initial).filter(k => !["status", "updatedAt"].includes(k))) {
    assert.deepEqual(completed[key], initial[key]);
  }
  assert.equal((await money(confirmMoney, "confirm", 2)).status, 200);
  assert.equal((await money(confirmMoney, "confirm", 2)).status, 200);
  assert.equal((await update(advance(3, "picked_up"))).status, 200);
  assert.equal(m.data.offline_service_records[0].workRevision, 4);
  assert.equal(m.data.offline_service_records[0].paymentAccounting.revision, 1);
  assert.equal(m.effects, 3);
  assert.equal(m.data.audits.length, 1);
  for (const fields of [{ kind: "etc" }, { kind: "package_sale" }, { status: "canceled" },
    { payment: { status: "refunded" } }, { privatePaymentSync: { paymentStatus: "결제취소" } },
    { packageUsage: { passId: "pass" } }]) {
    assert.equal((await workFixture(fields).update(advance(0, "in_progress"))).status, 409);
  }
});

test("오프라인 작업 최초 동시 수정 및 트랜잭션 재시도는 원래 버전만 허용한다", async () => {
  for (const fields of [{}, { workRevision: 0 }]) {
    const { m, update } = workFixture(fields);
    const result = await Promise.all([update(advance(0, "in_progress"), "A"), update(editWork(0, { status: "canceled" }), "B")]);
    assert.deepEqual(result.map(r => r.status).sort(), [200, 409]);
    assert.ok(m.retries > 0);
    assert.equal(m.effects, 1);
    assert.equal(m.data.offline_service_records[0].workRevision, 1);
  }
});

test("오프라인 보정은 같은 시각의 A→B→A와 같은 목표 상태도 구분하고 무변경 저장은 건너뛴다", async () => {
  const { m, update } = workFixture();
  const change = editWork(0, { status: "completed", memo: "수정" });
  assert.equal((await update(change, "edit")).status, 200);
  assert.equal((await update(change, "different")).status, 409);
  assert.equal((await update(editWork(1, { status: "received", memo: "기존" }))).status, 200);
  m.data.offline_service_records[0].updatedAt = new Date(saleDate);
  assert.equal((await update(change, "edit")).status, 409);
  assert.equal((await update(editWork(2, { memo: "기존" }))).status, 200);
  assert.equal(m.effects, 2);
  assert.equal(m.data.offline_service_records[0].workRevision, 2);
});

test("오프라인 최종 갱신 직전 버전 충돌과 삭제를 구별하고 잘못된 감사 로그를 남기지 않는다", async () => {
  for (const removed of [false, true]) {
    const { m, update } = workFixture({ workRevision: 4 });
    m.hook = ({ name, options, update: write }) => {
      if (name !== "offline_service_records" || !write) return;
      const rows = options.session.local.offline_service_records;
      if (removed) rows.pop();
      else rows[0].workRevision++;
    };
    const result = await update(editWork(4, { memo: "저장 금지" }));
    assert.equal(result.status, removed ? 404 : 409);
    if (!removed) {
      assert.equal((await result.json()).code, "OFFLINE_WORK_CONFLICT");
      assert.equal(m.data.offline_service_records[0].memo, "기존");
    }
    assert.equal(m.effects, 0);
    assert.equal(m.data.audits.length, 0);
  }
});

test("오프라인 작업과 결제 경합은 양방향으로 차단하고 환불·무효화 이후에도 이전 보정을 거절한다", async () => {
  const { m, update, money } = workFixture();
  assert.equal((await money(confirmMoney, "pay", 0)).status, 200);
  assert.equal((await update(editWork(0, { payment: { amount: 10 } }))).status, 409);
  assert.equal((await update(advance(0, "in_progress"))).status, 409);
  assert.equal((await money(refundMoney, "refund", 1)).status, 200);
  assert.equal((await update(editWork(1, { memo: "환불 전" }))).status, 409);
  assert.equal((await money({ action: "correct", correction: "void_refund", revision: 2, reason: "기록 오류" }, "void", 2)).status, 200);
  assert.equal((await update(editWork(2, { memo: "무효화 전" }))).status, 409);
  assert.equal(m.effects, 0);
  assert.equal(m.data.audits.length, 3);
  assert.equal(m.data.offline_service_records[0].payment.amount, 35000);
  for (const patch of [{ status: "canceled" }, { payment: { amount: 10 } }]) {
    const other = workFixture();
    assert.equal((await other.update(editWork(0, patch))).status, 200);
    assert.equal((await other.money(confirmMoney, "old", 0)).status, 409);
    assert.equal(other.m.data.audits.length, 0);
    assert.equal(other.m.data.offline_customers[0].stats.totalPaid, 0);
    assert.equal(other.m.data.offline_service_records[0].paymentAccounting, undefined);
  }
});

test("오프라인 작업 PATCH 인증 및 CSRF 거부는 세션과 쓰기를 시작하지 않는다", async () => {
  const { m, route, call } = workFixture();
  for (const status of [401, 403]) {
    const reject = () => ({ ok: false, res: new Response(null, { status }) });
    const handler = route(workPath, status === 401 ? { "@/lib/admin.guard": { requireAdmin: reject } }
      : { "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: reject } }).PATCH;
    assert.equal((await call(handler, advance(0, "in_progress"))).status, status);
  }
  assert.equal(m.sessions?.length ?? 0, 0);
  assert.equal(m.effects, 0);
});

test("오프라인 작업 개인결제·패키지·포인트 변경 뒤 이전 요청과 버전 없는 신규 결제를 거절한다", async () => {
  for (const changes of [
    { source: "private_payment", revenueExcluded: true, privatePaymentSync: { paymentStatus: "결제취소" } },
    { packageUsage: { passId: "pass", revertedAt: new Date() } },
    { points: { earn: 200 } },
  ]) {
    const { m, update } = workFixture();
    await m.db.collection("offline_service_records").updateOne({ _id: appId }, { $set: changes, $inc: { workRevision: 1 } });
    assert.equal((await update(editWork(0, { memo: "오래된 내용" }))).status, 409);
    assert.equal(m.effects, 0);
    if (changes.revenueExcluded) {
      assert.equal((await update(editWork(1, { payment: { amount: 1 } }))).status, 409);
    }
  }
  const { route, m } = workFixture();
  const pay = route("app/api/admin/offline/records/[id]/payment/route.ts").POST;
  const result = await pay(new Request("https://synthetic.invalid/offline", {
    method: "POST", headers: { "Idempotency-Key": "old-client" }, body: JSON.stringify(confirmMoney),
  }), { params: Promise.resolve({ id: String(appId) }) });
  assert.equal(result.status, 400);
  assert.equal(m.data.audits.length, 0);
});

test("오프라인 작업 Demo는 실제 CSRF 공통 경계에서 PATCH와 금전 처리를 거부한다", async () => {
  const { route, m } = workFixture();
  const server = { "next/server": { NextResponse: Response } };
  const demo = load("lib/admin/portfolio-demo-readonly.server.ts", { ...server, "server-only": {} }, { PORTFOLIO_DEMO_MODE: "true" });
  const csrf = load("lib/admin/verifyAdminCsrf.ts", {
    ...server, "@/lib/admin/adminCsrf": {}, "@/lib/admin/portfolio-demo-readonly.server": demo,
  });
  for (const [path, method] of [[workPath, "PATCH"], ["app/api/admin/offline/records/[id]/payment/route.ts", "POST"], [bulkPath, "DELETE"]]) {
    const handler = route(path, { "@/lib/admin/verifyAdminCsrf": csrf })[method];
    const result = await handler(new Request("https://synthetic.invalid/offline", { method }), { params: Promise.resolve({ id: String(appId) }) });
    assert.equal(result.status, 403);
    assert.equal((await result.json()).code, "PORTFOLIO_DEMO_READ_ONLY");
  }
  assert.equal(m.sessions?.length ?? 0, 0);
});

const bulkPath = "app/api/admin/offline/records/bulk/route.ts";
function target(id, expectedRevision = 0) {
  return { id: String(id), expectedRevision };
}
function bulkFixture(fields = {}) {
  const { m, route, money, update } = workFixture({ points: {}, packageUsage: {}, ...fields });
  const logs = [];
  const handler = route(bulkPath, {
    "@/lib/admin/appendAdminAudit": { appendAdminAudit: async (_, log) => logs.push(log) },
  }).DELETE;
  const row = m.data.offline_service_records[0];
  m.data.offline_service_records.push({ ...row, _id: requestedId, workRevision: 3 }, { ...row, _id: userId, workRevision: 2 });
  const remove = (targets, fn = handler) => fn(new Request("https://synthetic.invalid/bulk", {
    method: "DELETE", body: JSON.stringify({ targets }),
  }));
  return { m, logs, remove, route, money, update, handler };
}
const pair = [target(appId), target(requestedId, 3)];

test("오프라인 삭제는 레거시·다른 버전을 함께 삭제하고 통계·감사를 한 번만 반영한다", async () => {
  const { m, logs, remove } = bulkFixture();
  const untouched = clone(m.data.offline_service_records[2]);
  const result = await remove(pair);
  assert.equal(result.status, 200);
  assert.equal((await result.json()).deletedCount, 2);
  assert.deepEqual(m.data.offline_service_records, [untouched]);
  assert.equal(m.data.offline_customers[0].stats.visitCount, 1);
  assert.equal((await remove(pair)).status, 404);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].diff.deletedCount, 2);
  assert.equal(logs[0].diff.ids.length, 2);
});

test("오프라인 삭제는 잘못된 대상, 중복, 버전 누락, 구버전, 초과 및 권한 오류를 쓰기 전에 거절한다", async () => {
  const { m, remove, handler, route } = bulkFixture();
  for (const invalid of [[], undefined, [target("bad")], [target(appId), target(appId)],
    [target(appId), target(String(appId).toUpperCase(), 3)], [{ id: String(appId) }],
    ...[-1, 1.5, "0", null, Number.MAX_SAFE_INTEGER + 1].map(v => [target(appId, v)]),
    Array.from({ length: 101 }, () => target(new ObjectId()))]) {
    assert.equal((await remove(invalid)).status, 400);
  }
  assert.equal((await handler(new Request("https://synthetic.invalid/bulk", {
    method: "DELETE", body: JSON.stringify({ ids: [String(appId)] }),
  }))).status, 400);
  for (const status of [401, 403]) {
    const reject = () => ({ ok: false, res: new Response(null, { status }) });
    const denied = route(bulkPath, status === 401 ? { "@/lib/admin.guard": { requireAdmin: reject } }
      : { "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: reject } }).DELETE;
    assert.equal((await remove(pair, denied)).status, status);
  }
  assert.equal(m.sessions?.length ?? 0, 0);
});

test("오프라인 삭제는 선택 뒤 보정·상태 복귀·결제 시 전체를 거부한다", async () => {
  for (const change of [{ memo: "변경" }, { lines: [{ racketName: "수정" }] }, { payment: { amount: 5 } },
    { status: "completed" }, { occurredAt: refundDate }, null]) {
    const { m, remove, logs, update, money } = bulkFixture();
    if (change) assert.equal((await update(editWork(0, change))).status, 200);
    else assert.equal((await money(confirmMoney, "after-select", 0)).status, 200);
    if (change?.status) assert.equal((await update(editWork(1, { status: "received" }))).status, 200);
    const before = clone(m.data);
    const response = await remove(pair);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "OFFLINE_WORK_CONFLICT");
    assert.deepEqual(m.data, before);
    assert.equal(logs.length, 0);
  }
});

test("오프라인 삭제는 원장·개인결제·포인트·패키지 혼합 대상과 일부 누락을 보호한다", async () => {
  for (const fields of [{ paymentAccounting: { revision: 3, corrected: { refund: null } } },
    { payment: { status: "refunded" } }, { privatePaymentSync: {} }, { source: "private_payment" },
    { revenueExcluded: true }, { points: { grantTxId: "grant" } }, { points: { deductTxId: "use" } },
    { packageUsage: { consumptionId: "use" } }]) {
    const { remove, logs, m } = bulkFixture(fields);
    assert.equal((await (await remove(pair)).json()).code, "DELETE_PROTECTED");
    assert.equal(logs.length, 0);
    assert.equal(m.data.offline_service_records.length, 3);
  }
  const { remove, m, logs } = bulkFixture();
  assert.equal((await remove([target(appId), target(new ObjectId())])).status, 404);
  assert.equal((await remove([target(appId, 3), target(requestedId)])).status, 409);
  assert.equal(m.data.offline_service_records.length, 3);
  assert.equal(logs.length, 0);
});

test("오프라인 삭제는 최종 버전 교차·부분 삭제·통계 오류를 트랜잭션 안에서 롤백한다", async () => {
  for (const scenario of ["swap", "partial", "stats"]) {
    const { m, remove, logs } = bulkFixture();
    const before = clone(m.data);
    m.beforeDelete = (_, { session }) => {
      const rows = session.local.offline_service_records;
      if (scenario === "stats") m.fail = name => name === "offline_customers";
      else {
        rows[0].workRevision = 3;
        if (scenario === "swap") rows[1].workRevision = 0;
      }
    };
    assert.equal((await remove(pair)).status, scenario === "stats" ? 500 : 409);
    assert.equal(m.rollbacks, 1);
    assert.deepEqual(m.data, before);
    assert.equal(logs.length, 0);
  }
});

test("오프라인 삭제 경합은 동일·부분 중복 요청 중 하나만 커밋하고 재시도에서 최초 버전을 유지한다", async () => {
  for (const other of [pair, [target(requestedId, 3), target(userId, 2)]]) {
    const { m, remove, logs } = bulkFixture();
    const results = await Promise.all([remove(pair), remove(other)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 404]);
    assert.ok(m.retries > 0);
    assert.equal(logs.length, 1);
    assert.equal(m.data.offline_service_records.length, 1);
  }
  const { m, remove, logs } = bulkFixture();
  m.beforeDelete = () => {
    m.beforeDelete = null;
    m.data.offline_service_records[0].workRevision = 1;
    m.version++;
  };
  assert.equal((await remove(pair)).status, 409);
  assert.equal(m.retries, 1);
  assert.equal(logs.length, 0);
  assert.equal(m.data.offline_service_records.length, 3);
});

// 관리자·고객 상품 GET이 생성한 파이프라인에서 사용한 연산자만 해석하는 합성 모델.
function productExpr(expr, doc, vars = {}) {
  const run = (value) => productExpr(value, doc, vars);
  if (typeof expr === "string" && expr.startsWith("$$")) return vars[expr.slice(2)];
  if (typeof expr === "string" && expr.startsWith("$")) return get(doc, expr.slice(1));
  if (expr === null || typeof expr !== "object") return expr;
  const [[op, args]] = Object.entries(expr);
  switch (op) {
    case "$let": return productExpr(args.in, doc, { ...vars,
      ...Object.fromEntries(Object.entries(args.vars).map(([k, v]) => [k, run(v)])) });
    case "$cond": return run(args[0]) ? run(args[1]) : run(args[2]);
    case "$type": return typeof run(args);
    case "$isNumber": return typeof run(args) === "number";
    case "$trim": return run(args.input).trim();
    case "$convert": {
      assert.equal(args.to, "double");
      const input = run(args.input);
      if (input == null) return args.onNull;
      return Number.isFinite(Number(input)) ? Number(input) : args.onError;
    }
    case "$and": return args.every(run);
    case "$in": return args[1].includes(run(args[0]));
    case "$eq": return run(args[0]) === run(args[1]);
    case "$gt": return run(args[0]) > run(args[1]);
    case "$lt": return run(args[0]) < run(args[1]);
    case "$gte": return run(args[0]) >= run(args[1]);
    case "$lte": return run(args[0]) <= run(args[1]);
    default: assert.fail(op);
  }
}

const mongoPricing = load("lib/product-pricing.server.ts", { "server-only": {} });
function productQuery(docs, viewer) {
  function match(doc, filter) {
    return Object.entries(filter).every(([key, value]) => {
      if (key === "$expr") return productExpr(value, doc);
      if (key === "$or") return value.some((part) => match(doc, part));
      if (key === "$and") return value.every((part) => match(doc, part));
      if (value?.$regex) return new RegExp(value.$regex, value.$options).test(get(doc, key));
      if (value?.$type === "number") return typeof get(doc, key) === "number" && get(doc, key) >= value.$gte;
      if (typeof value?.test === "function") return value.test(get(doc, key));
      return matches(doc, { [key]: value });
    });
  }
  const collection = {
    countDocuments: (filter) => docs.filter((doc) => match(doc, filter)).length,
    find(filter, { projection } = {}) {
      const stages = [{ $match: filter }];
      return {
        project(fields) { projection = fields; return this; },
        sort($sort) { stages.push({ $sort }); return this; },
        skip($skip) { stages.push({ $skip }); return this; },
        limit($limit) { stages.push({ $limit }); return this; },
        toArray: () => collection.aggregate([...stages, { $project: projection }]).toArray(),
      };
    },
    aggregate: (stages) => ({ toArray() {
      let rows = clone(docs);
      for (const stage of stages) {
        if (stage.$match) rows = rows.filter((doc) => match(doc, stage.$match));
        else if (stage.$addFields?.computedStatus) {
          // 전역 KPI의 입력 범위만 확인한다. 상태별 분류 자체는 재현하지 않는다.
          return [{ _id: "active", count: rows.length }];
        } else if (stage.$addFields) {
          for (const doc of rows) for (const [k, v] of Object.entries(stage.$addFields)) doc[k] = productExpr(v, doc);
        } else if (stage.$sort) rows.sort((a, b) => {
          for (const [key, dir] of Object.entries(stage.$sort)) {
            if (get(a, key) !== get(b, key)) return get(a, key) > get(b, key) ? dir : -dir;
          }
          return 0;
        });
        else if ("$skip" in stage) rows = rows.slice(stage.$skip);
        else if (stage.$limit) rows = rows.slice(0, stage.$limit);
        else if (stage.$project) {
          const include = Object.values(stage.$project).includes(1);
          for (const doc of rows) for (const key of Object.keys(doc)) {
            if (include ? key !== "_id" && !stage.$project[key] : stage.$project[key] === 0) delete doc[key];
          }
        } else assert.fail(JSON.stringify(stage));
      }
      return rows;
    } }),
  };
  const path = viewer ? "app/api/products/route.ts" : "app/api/admin/products/route.ts";
  const { GET } = load(path, stubImports(path, {
    "@/lib/product-pricing.server": mongoPricing,
    "./revision": load("app/api/admin/products/revision.ts"),
    "@/app/api/admin/products/route": {},
    "@/lib/apps-in-toss": { applyAppsInTossCors: response => response },
    "@/lib/api/perf": { createApiPerfLogger: () => ({
      measure: (_, work) => typeof work === "function" ? work() : work, log() {},
    }) },
    "@/lib/public-visibility": load("lib/public-visibility.ts"),
    "@/lib/public-visibility-viewer": { getVisibilityViewerFromCookies: () => viewer },
    "@/lib/benefit-labels": load("lib/benefit-labels.ts"),
    mongodb: { ObjectId },
    "next/server": { NextResponse: Response },
    "@/lib/admin.guard": { requireAdmin: () => ({ ok: true }) },
    "@/lib/mongodb": { getDb: () => ({ collection: () => collection }),
      default: Promise.resolve({ db: () => ({ collection: () => collection }) }) },
  }));
  return async (query) => {
    const response = await GET(new Request("https://synthetic.invalid/products?" + query));
    assert.equal(response.status, 200);
    return response.json();
  };
}

const listProducts = [
  { _id: "A", price: 20000, inventory: { isSale: false } },
  { _id: "B", price: 25000, inventory: { isSale: true, salePrice: 15000 } },
  { _id: "C", price: 30000, inventory: { isSale: true, salePrice: 22000 } },
  { _id: "D", price: 18000, inventory: { isSale: true, salePrice: 0 } },
];
const productIds = (result) => result.items.map((item) => item._id).join("");

const catalog = [
  ["A", 20000, false], ["B", 25000, "true", 15000], ["C", 30000, 1, 22000],
  ["D", 18000, false], ["E", 40000, true, 12000], ["F", 28000, "false", 10000],
  ["G", 27000, true, 27000], ["H", 35000, true, 0],
].map(([_id, price, isSale, salePrice]) => ({
  _id, name: "String " + _id, price, brand: _id === "C" ? "other" : "brand", material: "poly",
  ratingCount: _id === "A" ? 2 : 1, ratingAvg: _id === "B" ? 5 : 4,
  inventory: { isSale, salePrice, isFeatured: _id === "A", isNew: _id === "D" },
}));
const catalogIds = result => result.products.map(p => p._id).join("");

// 실제 검색 컴포넌트의 이벤트와 JSX를 실행한다. DOM의 기본 포커스 이동은 모의하지 않는다.
let searchBoxId = 0;
function mountSearchBox() {
  const hooks = [], requests = [], timers = new Map(), listeners = new Map();
  let cursor, effects, tree, selected = 0, focusCount = 0, updates = 0;
  const hook = init => hooks[cursor++] ??= init();
  const useEffect = (run, deps) => {
    const slot = hook(() => ({}));
    if (!slot.deps || deps.some((dep, i) => dep !== slot.deps[i])) {
      effects.push(() => { slot.cleanup?.(); slot.run = run; slot.cleanup = run(); slot.deps = deps; });
    }
  };
  const react = {
    useId: () => hook(() => "search-" + ++searchBoxId),
    useRef: current => hook(() => ({ current })),
    useState(initial) {
      const slot = hook(() => ({ value: initial }));
      return [slot.value, next => { updates++; slot.value = typeof next === "function" ? next(slot.value) : next; }];
    },
    useCallback: fn => hook(() => fn), useLayoutEffect: useEffect,
  };
  const node = (type, props) => ({ type, props });
  const imports = {
    react, "react/jsx-runtime": { jsx: node, jsxs: node },
    "lucide-react": { Search: "icon", SearchX: "icon" },
    "@/components/ui/input": { Input: "input" }, "@/components/ui/button": { Button: "button" },
    "next/link": { default: "link" },
  };
  const input = { focus() { focusCount++; document.activeElement = input; find("input")[0].onFocus(); } };
  let anchors = [];
  const panel = {
    scrollTop: 0, clientTop: 1, clientHeight: 100,
    getBoundingClientRect: () => ({ top: 19, bottom: 121 }),
    contains: element => element === link || element === retry || anchors.includes(element),
    querySelectorAll(selector) {
      assert.equal(selector, "a[data-search-result]");
      return anchors.filter(a => a.isConnected && a.marked);
    },
  };
  const link = {}, retry = {};
  const root = { contains: element => element === input || panel.contains(element) };
  const document = {
    activeElement: input,
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: type => listeners.delete(type),
  };
  const { outputText } = ts.transpileModule(read("components/SearchPreview.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, require(name) { assert.ok(Object.hasOwn(imports, name), name); return imports[name]; },
    document, AbortController, console: { error() {} },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout: fn => timers.delete(fn),
    fetch: (url, init) => new Promise((resolve, reject) => {
      requests.push({ url, signal: init?.signal, resolve, reject,
        respond(data, status = 200) { resolve({ ok: status === 200, status, json: async () => data }); } });
    }),
  });
  function nodes(child) {
    if (Array.isArray(child)) return child.flatMap(nodes);
    return child?.props ? [child, ...nodes(child.props.children)] : [];
  }
  const find = type => nodes(tree).filter(n => n.type === type).map(n => n.props);
  const textOf = child => Array.isArray(child) ? child.map(textOf).join("") :
    child?.props ? textOf(child.props.children) : typeof child === "string" || typeof child === "number" ? String(child) : "";
  function render() {
    cursor = 0; effects = [];
    tree = exports.default({ onSelect: () => selected++ });
    for (const { type, props } of nodes(tree)) {
      if (props.ref) props.ref.current = type === "input" ? input : props === tree.props ? root : panel;
    }
    const previous = anchors;
    anchors = find("link").map((p, i) =>
      previous.find(a => a.href === p.href) ?? {
        href: p.href, isConnected: true, marked: p["data-search-result"] !== undefined,
        focus(options) {
          assert.equal(options.preventScroll, true);
          document.activeElement = this;
        },
        getBoundingClientRect() {
          const top = 20 + i * 50 - panel.scrollTop;
          return { top, bottom: top + (i % 2 ? 48 : 42) };
        },
      });
    for (const a of previous) if (!anchors.includes(a)) a.isConnected = false;
    effects.forEach(run => run());
  }
  render();
  return {
    requests, timers, document, link, input, retry, find, render, panel, nodes, textOf,
    get anchors() { return anchors; },
    key(key, options = {}) {
      const event = { key, target: document.activeElement, nativeEvent: {}, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }, ...options };
      tree.props.onKeyDown(event);
      return event.defaultPrevented;
    },
    get root() { return tree.props; }, get field() { return find("input")[0]; },
    get links() { return find("link").map(p => p.href); }, get text() { return textOf(tree); },
    get selected() { return selected; }, get focusCount() { return focusCount; },
    change(value) { this.field.onChange({ currentTarget: { value } }); render(); },
    fire() {
      assert.deepEqual([...timers.values()], [300]);
      const [run] = timers.keys(); timers.delete(run); run(); render();
      return requests.at(-1);
    },
    async settle() { await new Promise(resolve => setImmediate(resolve)); render(); },
    pointer(target) { listeners.get("pointerdown")({ target }); render(); },
    get updates() { return updates; },
    replayEffects() { this.unmount(); for (const slot of hooks) if (slot.run) slot.cleanup = slot.run(); },
    blur(relatedTarget) { document.activeElement = relatedTarget; tree.props.onBlur({ currentTarget: root, relatedTarget }); render(); },
    escape(isComposing = false) {
      tree.props.onKeyDown({ key: "Escape", target: document.activeElement, nativeEvent: { isComposing }, preventDefault() {} }); render();
    },
    unmount() { for (const slot of hooks) slot.cleanup?.(); },
  };
}

const spinString = { _id: "1".repeat(24), type: "product", name: "포트폴리오 데모 스핀 1.25",
  price: 23000, salePrice: 19000, image: "/spin.png" };
const spinRacket = { _id: "racket-2", type: "racket", name: "포트폴리오 데모 스핀 라켓", price: 125000 };

test("검색창 방향키는 열 건의 링크와 입력창 사이에서 패널만 스크롤하고 재조회하지 않는다", async () => {
  const box = mountSearchBox();
  box.change("ㅎ");
  box.fire().respond(Array.from({ length: 10 }, (_, i) => ({ ...spinRacket, _id: "r" + i })));
  await box.settle();
  const { panel, document, anchors, input } = box;
  assert.equal(document.activeElement, input);
  for (const [i, anchor] of anchors.entries()) {
    assert.equal(box.key("ArrowDown", { repeat: i > 0 }), true);
    assert.equal(document.activeElement, anchor);
    assert.ok(anchor.getBoundingClientRect().bottom <= 120);
    if (i < 2) assert.equal(panel.scrollTop, 0);
  }
  assert.equal(panel.scrollTop, 398);
  assert.equal(box.key("ArrowDown"), true);
  assert.equal(document.activeElement, anchors[9]);
  for (let i = 8; i >= 0; i--) {
    box.key("ArrowUp");
    assert.equal(document.activeElement, anchors[i]);
    assert.ok(anchors[i].getBoundingClientRect().top >= 20);
  }
  box.key("ArrowUp");
  assert.equal(document.activeElement, input);
  assert.equal(box.field.value, "ㅎ");
  assert.equal(panel.scrollTop, 0);
  box.key("ArrowUp");
  assert.equal(document.activeElement, anchors[9]);
  assert.equal(panel.scrollTop, 398);
  assert.equal(box.requests.length, 1);
  assert.equal(box.timers.size, 0);
  const removed = anchors[9];
  box.change("스핀");
  assert.equal(removed.isConnected, false);
  assert.equal(document.activeElement, input);
  assert.equal(box.key("ArrowDown"), false);
  box.fire().respond([spinString]);
  await box.settle();
  assert.equal(panel.scrollTop, 0);
  assert.equal(box.key("ArrowUp", { target: removed }), false);
  for (const key of ["ArrowDown", "ArrowUp"]) {
    box.key(key);
    box.key("ArrowDown");
    assert.equal(document.activeElement, box.anchors[0]);
    box.key("ArrowUp");
    assert.equal(document.activeElement, input);
  }
});

test("검색창 방향키는 비활성 상태와 조합·수정키·편집·기본 링크 동작을 보존한다", async () => {
  const box = mountSearchBox();
  for (const key of ["ArrowDown", "ArrowUp", "Enter"]) assert.equal(box.key(key), false);
  for (const status of [200, 500]) {
    box.change("없음");
    assert.equal(box.key("ArrowDown"), false);
    const req = box.fire();
    assert.equal(box.key("ArrowUp"), false);
    assert.equal(box.key("Enter"), false);
    req.respond([], status);
    await box.settle();
    assert.equal(box.key("ArrowDown"), false);
    assert.equal(box.key("Enter"), false);
  }
  box.field.onCompositionStart({ currentTarget: { value: "ㅅ" } });
  assert.equal(box.key("ArrowDown"), false);
  box.field.onCompositionEnd({ currentTarget: { value: "ㅅㅍ" } });
  box.fire().respond([spinString, spinRacket]);
  await box.settle();
  for (const key of ["ArrowDown", "ArrowUp"]) {
    for (const option of ["ctrlKey", "metaKey", "altKey", "shiftKey"]) assert.equal(box.key(key, { [option]: true }), false);
    assert.equal(box.key(key, { nativeEvent: { isComposing: true } }), false);
    assert.equal(box.key(key, { keyCode: 229 }), false);
    box.key(key, { defaultPrevented: true });
  }
  for (const key of ["Home", "End", "ArrowLeft", "ArrowRight", " ", "Delete", "Backspace", "Tab", "Enter"]) {
    assert.equal(box.key(key), false);
  }
  assert.equal(box.key("Enter", { keyCode: 229 }), false);
  assert.equal(box.document.activeElement, box.input);
  const other = mountSearchBox();
  other.change("ㅎ");
  other.fire().respond([spinString]);
  await other.settle();
  const hint = box.field["aria-describedby"];
  assert.ok(hint && box.find("span").some(p => p.id === hint));
  assert.notEqual(hint, other.field["aria-describedby"]);
  box.key("ArrowDown");
  assert.equal(other.document.activeElement, other.input);
  assert.equal(box.key("Tab", { shiftKey: true }), false);
  assert.equal(box.key("Enter", { ctrlKey: true }), false);
  assert.equal(box.selected, 0);
  box.key("Escape", { defaultPrevented: true });
  box.render();
  assert.equal(box.document.activeElement, box.input);
  assert.equal(box.field.value, "");
  assert.equal(box.key("Escape"), false);
  assert.equal(box.key("ArrowDown"), false);
});

test("검색창 방향키는 입력 직후 Tab으로 떠난 외부 포커스를 가져오지 않는다", async () => {
  const box = mountSearchBox();
  box.change("ㅅㅍ");
  box.fire().respond([spinString, spinRacket]);
  await box.settle();
  const stale = box.root;
  box.change("ㅅㅍㄹㅋ");
  assert.equal(box.links.length, 0);
  assert.equal(box.key("Tab"), false);
  const outside = {};
  box.blur(outside);
  await box.settle();
  assert.equal(box.document.activeElement, outside);
  assert.equal(box.timers.size, 0);
  box.input.focus();
  box.fire().respond([spinRacket]);
  await box.settle();
  stale.onKeyDown({ key: "ArrowDown", target: box.input, nativeEvent: {},
    preventDefault() { assert.fail("이전 요청에서 방향키 처리"); } });
  assert.equal(box.document.activeElement, box.input);
  box.key("ArrowDown");
  assert.equal(box.document.activeElement.href, "/rackets/racket-2");
  assert.equal(box.key("Enter"), false);
  const result = box.find("link")[0];
  result.onClick({ preventDefault() { assert.fail("정상 선택 차단"); } });
  result.onClick({ preventDefault() {} });
  assert.equal(box.selected, 1);
});

test("검색창은 마지막 유효 입력만 300ms 후 요청하고 입력 즉시 기존 링크를 없앤다", async () => {
  const box = mountSearchBox();
  box.replayEffects();
  for (const term of ["", "ㅅ", " ", "ㅅㅍ", ""]) box.change(term);
  assert.equal(box.timers.size, 0);
  for (const term of ["ㅅ", "ㅅㅍ"]) box.change(term);
  assert.equal(box.requests.length, 0);
  assert.equal(box.text, "");
  const req = box.fire();
  assert.equal(req.url, "/api/search?query=" + encodeURIComponent("ㅅㅍ"));
  assert.equal(box.field["aria-busy"], true);
  assert.equal(box.text, "검색 중입니다.");
  req.respond([spinString, spinRacket]);
  await box.settle();
  assert.deepEqual(box.links, ["/products/" + spinString._id, "/rackets/racket-2"]);
  assert.match(box.text, /검색 결과 2건/);
  const previous = box.find("link")[0];
  box.change("ㅅㅍㄹㅋ");
  assert.deepEqual(box.links, []);
  assert.equal(box.text, "");
  let blocked = 0;
  for (const event of [previous.onClick, previous.onAuxClick]) event({ preventDefault: () => blocked++ });
  assert.equal(blocked, 2);
  assert.equal(box.selected, 0);
  box.fire().respond([spinRacket]);
  assert.deepEqual(box.links, []);
  await box.settle();
  assert.deepEqual(box.links, ["/rackets/racket-2"]);
  box.change("검색표본없음2979");
  assert.equal(box.text, "");
  box.fire().respond([]);
  await box.settle();
  assert.equal(box.text, "“검색표본없음2979”에 대한 검색 결과가 없습니다.");
  box.change("새 검색");
  assert.equal(box.text, "");
  box.unmount();
  assert.equal(box.timers.size, 0);
});

test("검색창은 취소를 따르는 요청과 무시하는 요청 모두 입력 직후 무효화한다", async () => {
  const box = mountSearchBox();
  box.change("헤드");
  const a = box.fire();
  a.signal.addEventListener("abort", () => a.reject(a.signal.reason));
  box.change("윌슨");
  await box.settle();
  assert.ok(a.signal.aborted);
  assert.equal(box.text, "");
  const b = box.fire();
  box.change("헤드");
  b.respond([spinRacket]);
  await box.settle();
  assert.equal(box.text, "");
  const latest = box.fire();
  assert.notEqual(latest.signal, a.signal);
  assert.equal(latest.signal.aborted, false);
  latest.respond([spinString]);
  await box.settle();
  assert.deepEqual(box.links, ["/products/" + spinString._id]);
});

test("검색창은 A→B→A 역순 성공·실패·빈 결과와 지연된 JSON을 구분한다", async () => {
  const box = mountSearchBox();
  for (const finish of [req => req.respond([spinRacket]), req => req.respond([]), req => req.reject(new Error())]) {
    box.change("헤드");
    const a1 = box.fire();
    box.change("윌슨");
    const b = box.fire();
    box.change("헤드");
    const a2 = box.fire();
    a2.respond([spinString]);
    await box.settle();
    finish(b);
    finish(a1);
    await box.settle();
    assert.deepEqual(box.links, ["/products/" + spinString._id]);
    assert.ok(a1.signal.aborted && b.signal.aborted && !a2.signal.aborted);
  }
  box.change("이전");
  const parsing = box.fire();
  let finishJson;
  parsing.resolve({ ok: true, json: () => new Promise(resolve => { finishJson = resolve; }) });
  await box.settle();
  box.change("최신");
  const current = box.fire();
  finishJson([spinRacket]);
  await box.settle();
  assert.equal(box.text, "검색 중입니다.");
  assert.ok(!current.signal.aborted);
  box.change("다음");
  assert.ok(current.signal.aborted);
});

test("검색창은 삭제·외부 터치·포커스 이탈·Escape·종료 후 늦은 성공과 실패를 무시한다", async () => {
  const box = mountSearchBox();
  for (const close of [() => box.change(""), () => box.change("  "), () => box.pointer({}),
    () => box.blur({}), () => box.blur(null), () => box.escape()]) {
    for (const failed of [false, true]) {
      box.document.activeElement = box.input;
      box.field.onFocus();
      box.change("헐크");
      const req = box.fire();
      close();
      assert.ok(req.signal.aborted);
      assert.equal(box.timers.size, 0);
      if (failed) req.reject(new Error());
      else req.respond([spinString]);
      await box.settle();
      assert.equal(box.text, "");
      assert.equal(box.field["aria-busy"], false);
    }
  }
  box.change("헐크");
  const first = box.fire();
  box.pointer({});
  assert.equal(box.field.value, "헐크");
  box.field.onFocus();
  const next = box.fire();
  first.respond([]);
  await box.settle();
  assert.equal(box.text, "검색 중입니다.");
  const mobile = mountSearchBox();
  mobile.change("ㅅㅍ");
  const closing = mobile.fire();
  mobile.unmount();
  const updates = mobile.updates;
  assert.ok(closing.signal.aborted && !next.signal.aborted);
  closing.respond([spinString]);
  next.respond([spinRacket]);
  await box.settle();
  assert.equal(mobile.updates, updates);
  assert.deepEqual(box.links, ["/rackets/racket-2"]);
});

test("검색창은 HTTP·네트워크·JSON·잘못된 항목을 빈 결과와 구분하며 오류 원문을 숨긴다", async () => {
  const box = mountSearchBox();
  const invalid = [null, undefined, 1, "문자열", {}, { message: "서버 원문" }, [null], [spinRacket, {}],
    ...[{ _id: "" }, { _id: "../other" }, { type: "other" }, { name: 3 }, { price: "100" },
      { salePrice: null }, { image: {} }].map(fields => [{ ...spinString, ...fields }]),
    [{ ...spinRacket, _id: "a/b" }]];
  for (const fail of [
    ...[400, 401, 403, 404, 429, 500, 503].map(status => req => req.respond([], status)),
    req => req.reject(new Error("네트워크 실패")),
    req => req.resolve({ ok: true, json: async () => { throw new SyntaxError(); } }),
    ...invalid.map(data => req => req.respond(data)),
  ]) {
    box.change("헐크");
    assert.equal(box.text, "");
    fail(box.fire());
    await box.settle();
    assert.equal(box.field.value, "헐크");
    assert.match(box.text, /검색 결과를 불러오지 못했습니다/);
    assert.doesNotMatch(box.text, /없습니다|서버 원문|네트워크 실패/);
    assert.deepEqual(box.links, []);
    assert.equal(box.find("button")[0].type, "button");
  }
  const previousRetry = box.find("button")[0];
  box.change("스핀");
  previousRetry.onClick();
  assert.equal(box.find("button").length, 0);
  assert.equal(box.text, "");
  box.fire().respond([{ _id: spinString._id, name: "스핀", type: "product" }]);
  await box.settle();
  assert.equal(box.links.length, 1);
  assert.equal(box.find("img").length, 0);
  box.change("라켓");
  box.fire().respond([{ ...spinRacket, _id: "중고.1", image: "javascript:invalid" }]);
  await box.settle();
  assert.deepEqual(box.links, ["/rackets/" + encodeURIComponent("중고.1")]);
  assert.equal(box.find("img").length, 0);
});

test("검색창 재시도는 포커스를 먼저 복귀시키고 중복 실행과 변경·종료 뒤 응답을 차단한다", async () => {
  const box = mountSearchBox();
  for (const outcome of ["성공", "빈 결과", "실패", "변경", "닫기"]) {
    box.document.activeElement = box.input;
    box.field.onFocus();
    box.change("ㅅ ㅍ");
    const first = box.fire();
    first.respond({ message: "서버 오류" }, 500);
    await box.settle();
    box.blur(box.retry);
    const button = box.find("button")[0];
    const count = box.requests.length;
    button.onClick();
    button.onClick();
    box.render();
    assert.equal(box.requests.length, count + 1);
    assert.equal(box.timers.size, 0);
    assert.equal(box.document.activeElement, box.input);
    assert.equal(box.text, "검색 중입니다.");
    assert.equal(box.find("button").length, 0);
    const retry = box.requests.at(-1);
    assert.equal(retry.url, first.url);
    assert.notEqual(retry.signal, first.signal);
    if (outcome === "변경") box.change("윌슨");
    if (outcome === "닫기") box.pointer({});
    if (outcome === "실패") retry.reject(new Error());
    else retry.respond(outcome === "빈 결과" ? [] : [spinRacket]);
    await box.settle();
    if (outcome === "성공") assert.deepEqual(box.links, ["/rackets/racket-2"]);
    else if (outcome === "빈 결과") assert.match(box.text, /결과가 없습니다/);
    else if (outcome === "실패") assert.equal(box.find("button").length, 1);
    else {
      assert.ok(retry.signal.aborted);
      assert.equal(box.text, "");
    }
  }
});

test("검색창은 제거할 내부 포커스만 복귀시키고 정상 링크 선택과 외부 포커스를 보존한다", async () => {
  const box = mountSearchBox();
  box.change("이전");
  const old = box.fire();
  box.change("ㅅㅍ");
  box.fire().respond([spinString, spinRacket]);
  await box.settle();
  for (const target of [box.link, box.link, box.input, box.link]) box.blur(target);
  assert.equal(box.selected, 0);
  assert.equal(box.links.length, 2);
  box.change("ㅅㅍㄹㅋ");
  assert.equal(box.focusCount, 1);
  assert.equal(box.document.activeElement, box.input);
  box.fire().respond([spinRacket]);
  await box.settle();
  box.blur(box.link);
  assert.equal(box.root["data-search-active"], true);
  box.escape();
  assert.equal(box.root["data-search-active"], false);
  assert.equal(box.field.value, "");
  assert.equal(box.focusCount, 2);
  assert.equal(box.timers.size, 0);
  box.change("ㅅㅍ");
  box.fire().respond([spinString, spinRacket]);
  await box.settle();
  box.pointer(box.link);
  box.blur(null);
  const link = box.find("link")[1];
  const click = { preventDefault() { assert.fail("정상 선택 차단"); } };
  link.onAuxClick(click);
  assert.equal(box.selected, 0);
  link.onClick(click);
  assert.equal(box.selected, 1);
  old.respond([spinString]);
  await box.settle();
  assert.equal(box.text, "");
  box.change("헤드");
  const pending = box.fire();
  const external = {};
  box.blur(external);
  pending.respond([spinString]);
  await box.settle();
  assert.equal(box.document.activeElement, external);
  assert.equal(box.focusCount, 2);
  assert.equal(box.text, "");
});

test("검색창은 한글 조합 중 초기화하지 않고 조합 종료와 마지막 입력을 한 번만 검색한다", async () => {
  const box = mountSearchBox();
  box.change("스핀");
  box.fire().respond([spinString]);
  await box.settle();
  box.field.onCompositionStart({ currentTarget: { value: "스핀" } });
  box.change("ㅎ");
  box.escape(true);
  assert.equal(box.field.value, "ㅎ");
  assert.deepEqual(box.links, []);
  assert.equal(box.timers.size, 0);
  box.field.onCompositionEnd({ currentTarget: { value: "ㅎㅋ" } });
  box.change("ㅎㅋ");
  assert.equal(box.fire().url, "/api/search?query=" + encodeURIComponent("ㅎㅋ"));
  box.field.onCompositionStart({ currentTarget: { value: "ㅎㅋ" } });
  box.pointer({});
  box.field.onCompositionEnd({ currentTarget: { value: "헐" } });
  box.change("헐");
  assert.equal(box.timers.size, 0);
});

test("검색창은 일반·초성 검색어를 그대로 인코딩하고 상품 할인·라켓 단일 가격과 링크를 유지한다", async () => {
  const box = mountSearchBox();
  const hulk = { ...spinString, _id: "3".repeat(24), name: "가연스포츠 헐크", price: 11000, salePrice: 9000 };
  const clash = { ...spinRacket, _id: "4".repeat(24), name: "CLASH 100 V2", price: 139000 };
  for (const term of ["헐크", "ㅎㅋ", "ㅎ ㅋ", "ㄱㅇㅅㅍㅊ", "ㄱㅇㅅㅍㅊㅎㅋ", "ㄱㅇㅅㅍㅊ ㅎㅋ",
    "ㅅㅍ", "ㅅ ㅍ", "ㅅㅍㄹㅋ", "ㅅㅍ ㄹㅋ", "Wilson", "CLASH 100 V2", "1.25", "스핀 1.25", "A+B & #"]) {
    box.change(term);
    const req = box.fire();
    assert.equal(req.url, "/api/search?query=" + encodeURIComponent(term));
    req.respond([hulk, spinString, clash, spinRacket]);
    await box.settle();
  }
  assert.deepEqual(box.links, ["/products/" + hulk._id, "/products/" + spinString._id, "/rackets/" + clash._id, "/rackets/racket-2"]);
  assert.equal(box.find("del").length, 2);
  assert.equal(box.find("img")[0].src, "/spin.png");
  assert.match(box.text, /판매가 9,000원정가 11,000원/);
  assert.match(box.text, /판매가 19,000원정가 23,000원/);
  assert.match(box.text, /중고 라켓139,000원/);
  assert.match(box.text, /중고 라켓125,000원/);

  const regular = { ...spinString, _id: "5".repeat(24), name: "일반 스트링", salePrice: undefined };
  const items = [regular, hulk, spinString, { ...spinRacket, image: "/racket.png" }, clash];
  box.change("상품명");
  box.fire().respond(items);
  await box.settle();
  const links = box.find("link");
  assert.equal(links.length, items.length);
  for (const [i, item] of items.entries()) {
    const link = links[i];
    assert.equal(link.href, (item.type === "product" ? "/products/" : "/rackets/") + item._id);
    assert.ok(Object.hasOwn(link, "data-search-result"));
    assert.equal(link["aria-label"], undefined);
    assert.equal(box.textOf(link.children).split(item.name).length - 1, 1);
    assert.ok(box.textOf(link.children).includes(item.type === "product" ? "스트링" : "중고 라켓"));
    const images = box.nodes(link.children).filter(node => node.type === "img");
    assert.equal(images.length, item.image ? 1 : 0);
    if (item.image) {
      assert.equal(images[0].props.src, item.image);
      assert.ok(Object.hasOwn(images[0].props, "alt"));
      assert.equal(images[0].props.alt, "");
    }
  }
});

function searchGet(db, role) {
  const { GET } = load("app/api/search/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => db }) },
    "@/lib/hangul-utils": load("lib/hangul-utils.ts"),
    "@/lib/product-pricing": load("lib/product-pricing.ts"),
    "@/lib/public-visibility": load("lib/public-visibility.ts"),
    "@/lib/public-visibility-viewer": load("lib/public-visibility-viewer.ts", {
      "server-only": {}, mongodb: { ObjectId },
      "next/headers": { cookies: () => ({ get: key => key === "accessToken" && role ? { value: role } : undefined }) },
      "@/lib/auth.utils": { verifyAccessToken: token => ({ role: token }) },
      "@/lib/admin/roles": load("lib/admin/roles.ts"),
    }),
  });
  return query => GET(new Request("https://synthetic.invalid/api/search?query=" + encodeURIComponent(query)));
}

function searchPreview(products, used_rackets = [], role) {
  const calls = [];
  function match(doc, filter) {
    return Object.entries(filter).every(([key, value]) => {
      if (key === "$and") return value.every(part => match(doc, part));
      if (key === "$or") return value.some(part => match(doc, part));
      if (value?.$regex !== undefined) {
        const regex = new RegExp(value.$regex, value.$options);
        return [doc[key]].flat().some(v => typeof v === "string" && regex.test(v));
      }
      return matches(doc, { [key]: value });
    });
  }
  const db = { collection(name) {
    const docs = { products, used_rackets }[name];
    return { find(filter) {
      const call = { name, filter };
      calls.push(call);
      return {
        project(fields) { call.projection = fields; return this; },
        limit(n) {
          call.n = n;
          return { toArray: () => docs.filter(doc => match(doc, filter)).slice(0, n).map(doc => {
            const row = { _id: doc._id };
            for (const [field, spec] of Object.entries(call.projection)) {
              const value = get(doc, field);
              if (value === undefined) continue;
              if (field.startsWith("inventory.")) (row.inventory ??= {})[field.split(".")[1]] = value;
              else row[field] = spec.$slice ? value.slice(0, spec.$slice) : value;
            }
            return row;
          }) };
        },
      };
    } };
  } };
  const getResponse = searchGet(db, role);
  const isAdmin = role === "admin" || role === "superadmin";
  return async query => {
    calls.length = 0;
    const res = await getResponse(query);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), isAdmin && query.trim() ? "no-store" : "public, s-maxage=15, stale-while-revalidate=30");
    const rows = await res.json();
    assert.ok(Array.isArray(rows));
    return { rows, calls: calls.slice() };
  };
}

test("통합 검색 판매가는 헐크와 스핀의 정가 및 고객 할인 가격을 구분한다", async () => {
  const products = [
    { _id: "L", name: "헐크", price: 11000, inventory: { isSale: true, salePrice: 9000, stock: 5 } },
    { _id: "M", name: "스핀", price: 23000, inventory: { isSale: true, salePrice: 19000 } },
  ].map(p => ({ ...p, brand: "합성", productRevision: 3, paymentGuardRevision: 4, variantInventories: [{}] }));
  const { rows, calls } = await searchPreview(products)("합성");
  const { getEffectiveProductPrice } = load("lib/product-pricing.ts");
  assert.deepEqual(rows.map(r => r.price), [11000, 23000]);
  assert.deepEqual(rows.map(r => r.salePrice ?? r.price), products.map(getEffectiveProductPrice));
  assert.deepEqual(rows.map(r => r.salePrice), [9000, 19000]);
  assert.deepEqual(calls.map(c => c.name), ["products", "used_rackets"]);
  assert.deepEqual(Object.keys(calls[0].projection).filter(k => k.startsWith("inventory")).sort(),
    ["inventory.isSale", "inventory.salePrice"]);
  assert.ok(!Object.keys(calls[1].projection).some(k => k.startsWith("inventory")));
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ["_id", "brand", "image", "name", "price", "salePrice", "type"]);
});

test("통합 검색 할인 활성화와 가격 경계 및 레거시 숫자 문자열", async () => {
  const inputs = [
    ...[true, "true", 1, false, "false", 0, "1", "TRUE", null, undefined, [true], {}]
      .map(isSale => ({ price: 25000, inventory: { isSale, salePrice: 15000 } })),
    ...[0, -1000, 25000, 30000, undefined, "bad"].map(salePrice => ({ price: 25000, inventory: { isSale: true, salePrice } })),
    { price: "25000", inventory: { isSale: true, salePrice: "15000" } },
    { price: " 25000 ", inventory: { isSale: "true", salePrice: " 15000 " } },
    ...[25000, "bad", "", null, undefined, 0, 1234567890].map(price => ({ price })),
  ];
  const { getEffectiveProductPrice, getProductPriceDisplayMeta } = load("lib/product-pricing.ts");
  const query = searchPreview(inputs.map((p, i) => ({ ...p, _id: i, name: "긴 상품명".repeat(15) })));
  for (let i = 0; i < inputs.length; i += 10) {
    const batch = inputs.slice(i, i + 10);
    const search = searchPreview(batch.map((p, j) => ({ ...p, _id: j, name: "가격" })));
    const { rows } = await search("가격");
    assert.deepEqual((await search("ㄱㄱ")).rows, rows);
    assert.equal(rows.length, batch.length);
    for (const [j, row] of rows.entries()) {
      assert.equal(row.salePrice ?? row.price, getEffectiveProductPrice(batch[j]));
      assert.equal(row.salePrice, getProductPriceDisplayMeta(batch[j]).salePrice);
      assert.equal("salePrice" in row, [0, 1, 2, 18, 19].includes(i + j));
    }
  }
  assert.equal((await query("상품명")).rows.length, 10);
});

test("통합 검색 혼합 결과·초성·공개 범위 및 라켓 가격을 보존한다", async () => {
  const product = { _id: "P", name: "헐크", brand: "Wilson", price: 11000, thumbnailUrl: "fallback",
    inventory: { isSale: 1, salePrice: 9000 }, searchKeywords: ["별칭"] };
  const racket = { _id: "R", model: "CLASH 100 V2", brand: "Wilson", price: 139000,
    images: ["first", "second"], inventory: product.inventory };
  const products = [product, { ...product, _id: "H", isVisible: false }, { ...product, _id: "D", isDeleted: true }];
  const rackets = [racket, { ...racket, _id: "I", status: "inactive" }];
  const query = searchPreview(products, rackets);
  const { rows, calls } = await query("wilson");
  assert.deepEqual(rows, [
    { _id: "P", name: "헐크", type: "product", brand: "Wilson", price: 11000, salePrice: 9000, image: "fallback" },
    { _id: "R", name: racket.model, type: "racket", brand: "Wilson", price: 139000, image: "first" },
  ]);
  assert.deepEqual(calls.map(c => c.n), [10, 10]);
  assert.deepEqual((await searchPreview(products, rackets, "admin")("Wilson")).rows.map(r => r._id), ["P", "H", "R", "I"]);
  const initials = await query("ㅎㅋ");
  assert.deepEqual(initials.calls.map(c => [c.name, c.n]), [["products", 10], ["used_rackets", 10]]);
  for (const { name, filter, projection } of initials.calls) {
    const [visibility, search] = filter.$and;
    assert.ok(visibility.isVisible);
    assert.ok(name === "products" ? visibility.isDeleted : visibility.$or);
    const fields = [name === "products" ? "name" : "model", "brand", "searchKeywords"];
    assert.deepEqual(Array.from(search.$or, condition => Object.keys(condition)[0]), fields);
    for (const condition of search.$or) {
      const { $regex, $options } = Object.values(condition)[0];
      const pattern = new RegExp($regex, $options);
      assert.match("헐크", pattern);
      assert.doesNotMatch("헤드 카본", pattern);
    }
    assert.equal(projection.images.$slice, 1);
    assert.ok(!("inventory" in projection) && !("searchKeywords" in projection));
  }
  for (const term of ["헐크", "별칭", "ㅎㅋ"]) assert.deepEqual((await query(term)).rows, [rows[0]]);
  assert.deepEqual((await query("없음")).rows, []);
  assert.deepEqual((await query(" ")).calls, []);
});

test("통합 검색 초성 19종의 양 끝 음절과 쌍자음 경계를 구분한다", () => {
  const { getHangulInitials, getHangulInitialSearch } = load("lib/hangul-utils.ts");
  const initials = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
  for (const [i, initial] of Array.from(initials).entries()) {
    const pattern = new RegExp(getHangulInitialSearch(initial).pattern);
    const start = 0xac00 + i * 588;
    assert.match(initial, pattern);
    for (const code of [start, start + 587]) {
      assert.match(String.fromCharCode(code), pattern);
      assert.equal(getHangulInitials(String.fromCharCode(code)), initial);
    }
    assert.doesNotMatch(String.fromCharCode(start - 1, start + 588), pattern);
  }
  assert.equal(getHangulInitials("가연스포츠 헐크 헤드 호크 힣"), "ㄱㅇㅅㅍㅊ ㅎㅋ ㅎㄷ ㅎㅋ ㅎ");
  assert.equal(getHangulInitials("포트폴리오 데모 스핀 1.25"), "ㅍㅌㅍㄹㅇ ㄷㅁ ㅅㅍ 1.25");
  for (const term of [..."ㄳㄵㄶㄺㄻㄼㄽㄾㄿㅀㅄ", "", " ", "ㅎㄳ", "ㅎ크", "Aㅋ", "1ㅋ", "ㅎ.*ㅋ"]) {
    assert.equal(getHangulInitialSearch(term), null);
  }
});

test("통합 검색은 각 컬렉션에서 500건 중 유일한 초성 일치를 제한 전에 찾는다", async () => {
  for (const position of [1, 10, 49, 50, 51, 100, 500]) {
    for (const type of ["product", "racket"]) {
      const field = type === "product" ? "name" : "model";
      const docs = Array.from({ length: 500 }, (_, i) => ({
        _id: i + 1, [field]: i + 1 === position ? "가연스포츠 헐크" : "테니스",
      }));
      const search = type === "product" ? searchPreview(docs) : searchPreview([], docs);
      const { rows, calls } = await search("ㅎㅋ");
      assert.deepEqual(rows.map(r => [r.type, r._id]), [[type, String(position)]]);
      assert.deepEqual(calls.map(c => c.n), [10, 10]);
    }
  }
  const products = Array.from({ length: 30 }, (_, i) => ({ _id: i, name: "헐크" }));
  const rackets = products.map(p => ({ _id: p._id, model: "호크" }));
  for (const count of [0, 3, 30]) {
    const { rows } = await searchPreview(products.slice(0, count), rackets)("ㅎㅋ");
    assert.equal(rows.length, 10);
    assert.deepEqual(rows.map(r => r.type), rows.map((_, i) => i < count ? "product" : "racket"));
  }
});

test("통합 검색은 초성 사이 일반 공백만 건너뛰며 헐크와 데모 스핀의 판매가를 유지한다", async () => {
  const search = searchPreview([
    { _id: "H", name: "가연스포츠 헐크", price: 11000, inventory: { isSale: true, salePrice: 9000 } },
    { _id: "F", name: "가연스포츠 퍼펙트파이어" }, { _id: "I", name: "가연스포츠 아이스크림" },
    { _id: "A", name: "헤드 호크" }, { _id: "B", name: "헤드  호크터치" },
    ...["헤드 카본", "하이브리드 코어", "하1크", "하A크", "하-크", "하\t크", "스나핀"].map(name => ({ _id: name, name })),
  ]);
  const ids = async term => (await search(term)).rows.map(r => r._id);
  const hulk = (await search("헐크")).rows;
  assert.deepEqual(hulk.map(r => [r._id, r.price, r.salePrice]), [["H", 11000, 9000]]);
  for (const term of ["ㅎㅋ", "ㅎ ㅋ", "ㅎ  ㅋ", "\t ㅎㅋ \n"]) {
    assert.deepEqual(await ids(term), ["H", "A", "B"]);
    assert.deepEqual((await search(term)).rows[0], hulk[0]);
  }
  assert.deepEqual(await ids("ㅎㄷㅎㅋ"), ["A", "B"]);
  for (const term of ["가연스포츠", "ㄱㅇㅅㅍㅊ", "ㅅㅍ"]) assert.deepEqual(await ids(term), ["H", "F", "I"]);
  for (const term of ["가연스포츠 헐크", "ㄱㅇㅅㅍㅊㅎㅋ", "ㄱㅇㅅㅍㅊ ㅎㅋ"]) {
    assert.deepEqual((await search(term)).rows, hulk);
  }
  for (const term of ["ㅎ\tㅋ", "ㅎ-ㅋ", "ㅉㅉ"]) assert.deepEqual(await ids(term), []);

  const demo = searchPreview([
    { _id: "S", name: "포트폴리오 데모 스핀 1.25", price: 23000, inventory: { isSale: "true", salePrice: 19000 } },
  ], [{ _id: "R", model: "포트폴리오 데모 스핀 라켓" }]);
  const spin = (await demo("스핀")).rows;
  assert.deepEqual(spin.map(r => r._id), ["S", "R"]);
  assert.deepEqual([spin[0].price, spin[0].salePrice], [23000, 19000]);
  for (const term of ["ㅅㅍ", "ㅅ ㅍ"]) assert.deepEqual((await demo(term)).rows, spin);
  for (const term of ["ㅅㅍㄹㅋ", "ㅅㅍ ㄹㅋ"]) assert.deepEqual((await demo(term)).rows, [spin[1]]);
});

test("통합 검색 초성은 상품과 라켓의 필드 및 키워드 배열 요소를 연결하지 않는다", async () => {
  const docs = [
    { _id: "필드", name: "헤드", brand: "카본" },
    { _id: "배열", searchKeywords: ["헤드", "카본"] },
    { _id: "이름", name: "헤드 카본" },
    { _id: "브랜드", brand: "헤드 카본" },
    { _id: "키워드", searchKeywords: ["헤드 카본", "가연스포츠 헐크"] },
    { _id: "초성", searchKeywords: ["ㄷㅋ"] },
  ];
  const search = searchPreview(docs, docs.map(({ name, ...doc }) => ({ ...doc, model: name })));
  for (const [term, expected] of [["ㄷㅋ", ["이름", "브랜드", "키워드", "초성"]], ["ㄱㅇㅅㅍㅊㅎㅋ", ["키워드"]]]) {
    const { rows } = await search(term);
    for (const type of ["product", "racket"]) {
      assert.deepEqual(rows.filter(row => row.type === type).map(r => r._id), expected);
    }
  }
});

test("통합 검색 일반 문자열은 내부 공백과 정규식 특수문자 및 혼합 입력을 그대로 찾는다", async () => {
  const literals = ["ㄳ", "ㅎ크", "Aㅋ", "1ㅋ", "ㅎ.*ㅋ", "[]()+?^$|{}\\", "가".repeat(81)];
  const search = searchPreview([
    { _id: "W", name: "Wilson Clash NXT", brand: "Wilson", searchKeywords: ["윌슨", "HEAD HAWK"] },
    { _id: "S", name: "스핀 1.25" },
    { _id: "X", name: "스핀1X25 WilsonClash HEADHAWK 헐크 A크 1크" },
    { _id: "L", name: "문자열", searchKeywords: literals },
  ], [{ _id: "R", model: "CLASH 100 V2", price: 139000 }]);
  for (const [terms, ids] of [
    [["Wilson", "wilson", "WILSON"], ["W", "X"]],
    [["윌슨", "Wilson Clash", "NXT", "HEAD HAWK"], ["W"]],
    [["CLASH"], ["W", "X", "R"]],
    [["CLASH 100 V2", "100"], ["R"]],
    [["1.25", "스핀 1.25"], ["S"]],
    [literals, ["L"]],
  ]) {
    for (const term of terms) assert.deepEqual((await search(term)).rows.map(r => r._id), ids, term);
  }
});

test("통합 검색 일반·초성 모두 역할별 공개 범위, 판매 완료 라켓과 캐시 정책을 유지한다", async () => {
  const products = [{ _id: "P" }, { _id: "H", isVisible: false }, { _id: "D", isDeleted: true }]
    .map(p => ({ ...p, name: "헐크", images: ["first", "second"], thumbnailUrl: "fallback" }));
  const rackets = [{ _id: "R", status: "sold" }, { _id: "I", status: "inactive" },
    { _id: "K", status: "비노출" }, { _id: "V", isVisible: false }]
    .map(r => ({ ...r, model: "CLASH 100 V2", price: 139000, searchKeywords: ["헐크"] }));
  for (const role of [undefined, "user", "admin", "superadmin"]) {
    const search = searchPreview([...products, { _id: "X", name: "테니스" }], [...rackets, { _id: "Y", model: "테니스" }], role);
    const { rows } = await search("헐크");
    assert.deepEqual((await search("ㅎ ㅋ")).rows, rows);
    assert.deepEqual(rows.map(r => r._id), role === "admin" || role === "superadmin"
      ? ["P", "H", "R", "I", "K", "V"] : ["P", "R"]);
    assert.equal(rows[0].image, "first");
    assert.deepEqual(rows.find(r => r._id === "R"),
      { _id: "R", type: "racket", name: "CLASH 100 V2", brand: "", price: 139000, image: null });
  }
});

test("통합 검색은 빈 입력과 초성 80자 초과 시 조회하지 않고 조회 오류는 500을 반환한다", async () => {
  const docs = [{ _id: "P", name: "가".repeat(80) }];
  for (const role of [undefined, "admin"]) {
    const search = searchPreview(docs, [], role);
    assert.equal((await search("ㄱ ".repeat(80))).rows.length, 1);
    for (const term of ["", " \t\n ", "ㄱ".repeat(81), "ㄱ ".repeat(5000)]) {
      assert.deepEqual(await search(term), { rows: [], calls: [] });
    }
  }
  const fail = searchGet({ collection() { throw new Error("합성 조회 오류"); } });
  for (const term of ["헐크", "ㅎㅋ"]) {
    const response = await fail(term);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { message: "서버 오류" });
  }
});

test("고객 상품 GET 원본 가격과 상세 구매 단가 및 관리자 표시 일치", async () => {
  const pricing = load("lib/product-pricing.ts");
  const imports = { "@/lib/product-pricing": pricing };
  const { listPrice } = load("app/admin/products/_lib/listPrice.ts", imports);
  const { buildProductDetailCartItem } = load("app/products/[id]/ProductDetailCartItem.utils.ts", imports);
  const { products } = await productQuery(catalog, {})("sort=price-low");
  const expected = [12000, 15000, 18000, 20000, 22000, 27000, 28000, 35000];
  for (const [i, product] of products.entries()) {
    const meta = pricing.getProductPriceDisplayMeta(product);
    const displayPrice = meta.salePrice ?? product.price;
    const item = buildProductDetailCartItem({ product, displayPrice, quantity: 2 });
    assert.equal(item.price, expected[i]);
    assert.equal(item.quantity, 2);
    assert.equal(listPrice(product).effective, expected[i]);
    assert.equal(pricing.getEffectiveProductPrice(product), expected[i]);
  }
});

test("고객 상품 GET 판매가 정렬과 동일가 페이지 경계", async () => {
  const query = productQuery(catalog, {});
  const all = await query("sort=price-low");
  assert.equal(catalogIds(all), "EBDACGFH");
  assert.equal(catalogIds(await query("sort=price-high")), "HFGCADBE");
  assert.equal(catalogIds(await query("")), "HGFEDCBA");
  assert.equal(catalogIds(await query("sort=reviews-desc")), "ABHGFEDC");
  assert.equal(all.products[0].price, 40000);
  assert.equal(all.products[0].inventory.salePrice, 12000);
  assert.ok(all.products.every(p => !("__listPrice" in p)));
  assert.equal(all.pagination.limit, 12);
  assert.equal((await query("limit=200")).pagination.limit, 100);
  const ties = productQuery(catalog.map(p => ({ _id: p._id, price: 100 })), {});
  for (const [i, ids] of ["EBD", "ACG", "FH", ""].entries()) {
    const params = "sort=price-low&limit=3&page=" + (i + 1);
    const page = await query(params);
    assert.equal(catalogIds(page), ids);
    assert.deepEqual(page.pagination, { page: i + 1, limit: 3, total: 8, hasMore: i < 2 });
    assert.equal(catalogIds(await ties(params)), ["HGF", "EDC", "BA", ""][i]);
  }
});

test("고객 상품 GET 할인과 복합 노출·검색 조건", async () => {
  const query = productQuery(catalog, {});
  for (const [params, ids] of [
    ["sale", "EBC"], ["new", "D"], ["featured", "A"], ["sale,new", "EBDC"],
    ["featured,sale", "EBAC"], ["sale&brand=brand&material=poly", "EB"],
    ["sale&q=string+b", "B"], ["sale&q=absent", ""], ["all", "EBDACGFH"],
  ]) {
    const result = await query("sort=price-low&exposure=" + params);
    assert.equal(catalogIds(result), ids);
    assert.equal(result.pagination.total, ids.length);
  }
  assert.equal(catalogIds(await query("exposure=sale&sort=price-high")), "CBE");
});

test("고객 상품 GET 가격 범위 경계와 할인 교집합", async () => {
  const query = productQuery(catalog, {});
  for (const [params, ids] of [
    ["maxPrice=15000", "EB"], ["maxPrice=20000", "EBDA"], ["minPrice=15000&maxPrice=22000", "BDAC"],
    ["minPrice=22000", "CGFH"], ["minPrice=15000&maxPrice=15000", "B"],
    ["exposure=sale&maxPrice=20000", "EB"], ["exposure=sale&minPrice=15000", "BC"],
    ["exposure=sale&minPrice=22001", ""], ["minPrice=20000&maxPrice=10000", ""],
    ["maxPrice=0", ""], ["minPrice=0", "EBDACGFH"], ["maxPrice=15000&maxPrice=0", "EB"],
    ["minPrice=bad&maxPrice=Infinity", "EBDACGFH"], ["minPrice=-1&maxPrice=%20", ""],
    ["minPrice=NaN&maxPrice=", "EBDACGFH"],
  ]) assert.equal(catalogIds(await query("sort=price-low&" + params)), ids, params);
});

test("고객 상품 GET 공개 범위와 미리보기·교체서비스·제외 조건", async () => {
  const id = String(productId);
  const docs = [
    { ...catalog[1], mountingFee: 0 }, { ...catalog[2], isVisible: false },
    { ...catalog[4], isDeleted: true }, { ...catalog[4], _id: id },
    { ...catalog[4], _id: "X", inventory: { ...catalog[4].inventory, status: "outofstock" } },
  ];
  const params = "sort=price-low&exposure=sale&maxPrice=22000&exclude=" + id;
  for (const viewer of [{}, { isAdmin: false }, { isAdmin: true }]) {
    const query = productQuery(docs, viewer);
    const result = await query(params);
    assert.equal(catalogIds(result), viewer.isAdmin ? "BC" : "B");
    assert.equal(result.pagination.total, viewer.isAdmin ? 2 : 1);
    assert.equal(catalogIds(await query("purpose=stringing&sort=price-high")), "B");
    const preview = await query("preview=1&query=string+b");
    assert.deepEqual(preview, [{ _id: "B", name: "String B", price: 25000, image: null }]);
    assert.equal((await query("preview=1")).length, viewer.isAdmin ? 4 : 3);
  }
});

test("고객 상품 GET 숫자 문자열 및 무효 할인값을 구분한다", async () => {
  const docs = [0, -1, 25000, 30000, null, undefined, "bad", NaN, Infinity, true, [500], {}, "", " "]
    .map((salePrice, i) => ({ _id: String(i), price: 25000, inventory: { isSale: true, salePrice } }));
  for (const isSale of [false, "false", "1", "0", 0, 2, null, undefined, "TRUE", " true ", [true], {}]) {
    docs.push({ _id: String(docs.length), price: 25000, inventory: { isSale, salePrice: 100 } });
  }
  docs.push({ _id: "S", price: " 25000 ", inventory: { isSale: 1, salePrice: " 15000.5 " } });
  const query = productQuery(docs, {});
  assert.equal(catalogIds(await query("exposure=sale&sort=price-low")), "S");
  assert.equal((await query("sort=price-low&limit=100")).products.length, docs.length);
});

test("관리자 상품 레거시 할인 필터와 판매가 페이지는 동일한 조건을 사용한다", async () => {
  const query = productQuery([
    listProducts[0],
    { _id: "B", price: 25000, inventory: { isSale: "true", salePrice: 15000 } },
    { _id: "C", price: 30000, inventory: { isSale: 1, salePrice: 22000 } },
    listProducts[3],
    { _id: "E", price: 40000, inventory: { isSale: true, salePrice: 12000 } },
    { _id: "F", price: 28000, inventory: { isSale: "false", salePrice: 10000 } },
  ]);
  assert.equal(productIds(await query("sort=price:asc")), "EBDACF");
  assert.equal(productIds(await query("sort=price:desc")), "FCADBE");
  const sale = await query("exposure=sale&sort=price:asc");
  assert.equal(sale.total, 3);
  assert.equal(productIds(sale), "EBC");
  for (const [i, ids] of ["EB", "DA", "CF"].entries()) {
    assert.equal(productIds(await query("sort=price:asc&pageSize=2&page=" + (i + 1))), ids);
  }
});

test("관리자 상품 할인 표시와 고객 가격 및 NICEPAY 방문수령 견적이 일치한다", async () => {
  const pricing = load("lib/product-pricing.ts");
  const { listPrice } = load("app/admin/products/_lib/listPrice.ts", { "@/lib/product-pricing": pricing });
  const path = "lib/payments/toss/checkout-quote.ts";
  const { calculateCheckoutPayableAmount } = load(path, stubImports(path, {
    mongodb: { ObjectId },
    "@/lib/product-pricing": pricing,
    "@/lib/public-visibility": { productVisibilityFilterFor: () => ({}) },
    "@/lib/public-visibility-viewer": { getVisibilityViewerFromCookies: () => null },
    "@/lib/orders/string-mounting-policy": { isMountableStringByFee: () => false },
    "@/lib/shipping-fee": { normalizeItemShippingFee: () => 0, calcOrderShippingFeeWithBundlePolicy: () => 0 },
    "@/app/features/stringing-applications/lib/package-pricing": load("app/features/stringing-applications/lib/package-pricing.ts"),
  }));
  for (const isSale of [true, "true", 1, false, "false", 0, "1", "0", "TRUE", "True", " true ", "", null, undefined, 2, -1, [true], {}]) {
    const product = { price: " 25000 ", inventory: { isSale, salePrice: "15000" } };
    const expected = [true, "true", 1].includes(isSale) ? 15000 : 25000;
    const quote = await calculateCheckoutPayableAmount({
      db: { collection: () => ({ findOne: () => product }) }, userId: null,
      items: [{ productId: String(productId), quantity: 1 }], shippingInfo: { shippingMethod: "visit" },
    });
    assert.equal(quote.payableTotalPrice, expected);
    assert.equal(pricing.getEffectiveProductPrice(product), expected);
    assert.equal(listPrice(product).effective, expected);
  }
  for (const price of [null, undefined, "", " ", true, [], {}, NaN, Infinity, "bad"]) {
    assert.equal(listPrice({ price }).effective, null);
  }
});

test("관리자 상품 저장은 명시된 할인 플래그만 boolean으로 정규화한다", async () => {
  for (const isSale of ["false", "true", 1, "1", false, true]) {
    const { send } = adminProductFixture();
    const fields = { inventory: { stock: 10, isSale, salePrice: 500 } };
    const id = (await (await send("POST", undefined, fields)).json()).id;
    for (const key of [id, productId]) {
      if (key === productId) assert.equal((await send("PUT", 0, fields)).status, 200);
      const { product } = await (await send("GET", undefined, {}, key)).json();
      assert.equal(product.inventory.isSale, [true, "true", 1].includes(isSale));
      assert.equal(product.inventory.salePrice, 500);
    }
  }
});

test("관리자 상품 판매가 정렬은 정가 역전과 페이지 경계, 동일가 보조 순서를 보존한다", async () => {
  const query = productQuery(listProducts);
  assert.equal([...listProducts].sort((a, b) => a.price - b.price).map((p) => p._id).join(""), "DABC");
  assert.equal(productIds(await query("sort=price:asc")), "BDAC");
  assert.equal(productIds(await query("sort=price:desc")), "CADB");
  assert.equal(productIds(await query("sort=price:asc&pageSize=2&page=1")), "BD");
  assert.equal(productIds(await query("sort=price:asc&pageSize=2&page=2")), "AC");
  assert.equal(productIds(await query("")), "DCBA");
  const regular = productQuery([{ _id: "A", price: "50" }, { _id: "B", price: 100 }, { _id: "C", price: 50 }]);
  assert.equal(productIds(await regular("sort=price:asc")), "CAB");
  assert.equal(productIds(await regular("sort=price:desc")), "BCA");
});

test("관리자 상품 할인 판정은 표시·정렬·필터·건수와 복합 조건에서 일치한다", async () => {
  const { listPrice } = load("app/admin/products/_lib/listPrice.ts", {
    "@/lib/product-pricing": load("lib/product-pricing.ts"),
  });
  const invalid = [0, -1, 20000, 25000, undefined, null, "bad", true].map((salePrice) =>
    ({ price: 20000, inventory: { isSale: true, salePrice } }));
  invalid.push(...[false, undefined, "false", 0, "1", "0", "TRUE", "True", " true ", "", null, 2, -1, [true], {}].map((isSale) => ({ price: 20000, inventory: { isSale, salePrice: 500 } })),
    { price: 20000, salePrice: 50 }, { price: 0 }, { price: null }, { price: "bad" });
  for (const product of invalid) assert.equal(listPrice(product).discounted, false);
  const docs = [...listProducts, ...invalid, { _id: "E", price: " 20000 ", isVisible: false,
    inventory: { salePrice: "12000", isSale: true, stock: 2, lowStock: 3, isNew: true, isFeatured: true } },
    { ...listProducts[1], _id: "X", isDeleted: true }].map((doc, i) =>
      ({ _id: String(i), brand: "brand", material: "poly", sku: "sku-" + i, ...doc }));
  const query = productQuery(docs);
  const all = await query("sort=price:asc&pageSize=100");
  assert.equal(all.items.length, docs.length - 1);
  assert.ok(all.items.every((item) => item.productRevision === 0));
  assert.ok(all.items.every((item) => !("__listPrice" in item) && !("isDeleted" in item)));
  const values = all.items.map((item) => listPrice(item).effective ?? 0);
  assert.deepEqual(values, [...values].sort((a, b) => a - b));
  assert.deepEqual(all.items.filter((item) => listPrice(item).discounted).map((item) => listPrice(item).effective), [12000, 15000, 22000]);
  const sale = await query("exposure=sale&sort=price:asc&pageSize=2");
  assert.equal(productIds(sale), "EB");
  assert.equal(sale.total, 3);
  assert.equal(productIds(await query("exposure=sale&sort=price:asc&pageSize=2&page=2")), "C");
  assert.deepEqual(sale.totalsByStatus, all.totalsByStatus);
  assert.equal(productIds(await query("exposure=sale&q=SKU&brand=brand&material=poly&status=low_stock")), "E");
  assert.equal((await query("exposure=sale&q=absent")).total, 0);
  for (const exposure of ["new", "featured"]) assert.equal(productIds(await query("exposure=" + exposure)), "E");
});

const deleteGuard = load("lib/admin/product-delete-guard.server.ts", {
  "server-only": {}, mongodb: { ObjectId },
  "@/app/features/stringing-applications/lib/admin-shipping": adminShipping,
  "@/lib/orders/cancel-finalization": load("lib/orders/cancel-finalization.ts"),
  "@/lib/status/flow-status": statusEvidence,
  "@/lib/payments/payment-lifecycle-view": paymentLifecycle,
  "@/lib/payments/nice/stringing-payment-policy": stringingPaymentPolicy,
});

function adminProductFixture(deny = "", related = {}) {
  // 기본 CAS 사례는 연결 거래가 없는 상품에서 최종 쓰기에 도달해야 한다.
  const m = model({ products: seed().products, orders: [], rental_orders: [], stringing_applications: [],
    toss_payment_sessions: [], apps_in_toss_payment_intents: [], nice_purchase_intents: [], ...related });
  const logs = [], tags = [];
  const revision = load("app/api/admin/products/revision.ts");
  const stubs = {
    mongodb: { ObjectId }, "next/server": { NextResponse: Response },
    "next/cache": { revalidateTag: (tag) => tags.push(tag) },
    "@/lib/product-pricing": load("lib/product-pricing.ts"),
    "@/lib/product-pricing.server": mongoPricing,
    "./revision": revision, "../revision": revision,
    "@/lib/admin/product-delete-guard.server": deleteGuard,
    "@/lib/admin.guard": { requireAdmin: () => deny.startsWith("auth")
      ? { ok: false, res: new Response(null, { status: Number(deny.slice(4)) }) }
      : { ok: true, admin: { _id: userId } } },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => deny === "csrf" || deny === "demo"
      ? { ok: false, res: new Response(null, { status: 403 }) } : { ok: true } },
    "@/lib/mongodb": { getDb: () => m.db },
    "@/lib/home/home-preview": { HOME_PRODUCTS_CACHE_TAG: "products" },
    "@/lib/admin/appendAdminAudit": { appendAdminAudit: (_, log) => logs.push(log) },
    "@/lib/product-stock-audit": stockAudit,
    "@/lib/hangul-utils": { getHangulInitials: (v) => v },
    "@/lib/shipping-fee": { normalizeItemShippingFee: () => 3000 },
  };
  const route = load("app/api/admin/products/[id]/route.ts", stubs);
  const create = load("app/api/admin/products/route.ts", stubs).POST;
  const send = (method, expectedRevision, fields = {}, id = productId) => {
    const body = { name: "string", price: 10000, inventory: { stock: 10 }, ...fields, expectedRevision };
    return (method === "POST" ? create : route[method])(new Request("https://synthetic.invalid/product", {
      method, body: method === "GET" ? undefined : JSON.stringify(body),
    }), { params: Promise.resolve({ id: String(id) }) });
  };
  return { m, logs, tags, send };
}

test("상품 CAS 신규·레거시 조회, 수정 후 재수정, 내부 필드 보호와 독립 삭제", async () => {
  const { m, logs, send } = adminProductFixture();
  const created = await send("POST", 55, { productRevision: 55 });
  assert.equal(created.status, 201);
  const id = (await created.json()).id;
  for (const key of [id, productId]) {
    assert.equal((await (await send("GET", undefined, {}, key)).json()).product.productRevision, 0);
    assert.equal((await send("PUT", 0, { inventory: { stock: 7 }, productRevision: 55, isDeleted: true, sold: 99 }, key)).status, 200);
    const updated = (await (await send("GET", undefined, {}, key)).json()).product;
    assert.equal(updated.productRevision, 1);
    assert.notEqual(updated.sold, 99);
    assert.equal(updated.inventory.stock, 7);
    assert.equal((await send("PUT", 1, {}, key)).status, 200);
    assert.equal((await send("PUT", 0, {}, key)).status, 409);
    assert.equal((await send("DELETE", 2, {}, key)).status, 200);
  }
  assert.equal(m.data.product_stock_events.length, 4);
  assert.equal(logs.filter((log) => log.type === "product.delete").length, 2);
  assert.equal((await send("DELETE", 0, {}, requestedId)).status, 404);
});

test("상품 CAS 동시 수정 및 삭제, 재전송, 삭제 시각과 성공 감사 보호", async () => {
  for (const method of ["PUT", "DELETE"]) {
    const { m, logs, tags, send } = adminProductFixture();
    const responses = await Promise.all([send(method, 0, { price: 20000 }), send(method, 0)]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
    const snapshot = clone(m.data);
    for (const action of ["PUT", "DELETE"]) {
      assert.equal((await send(action, 0)).status, 409);
      if (method === "DELETE") assert.equal((await send(action, 1)).status, 409);
    }
    assert.deepEqual(m.data, snapshot);
    assert.equal(logs.length, 1);
    assert.equal(tags.length, 1);
  }
});

test("상품 CAS 최종 쓰기 직전 변경과 트랜잭션 재시도에서도 최초 버전을 사용한다", async () => {
  for (const method of ["PUT", "DELETE"]) {
    const { m, logs, send, tags } = adminProductFixture();
    m.hook = async ({ name, update }) => {
      if (name !== "products" || !update) return;
      m.hook = null;
      await m.db.collection("products").updateOne({ _id: productId }, { $inc: { productRevision: 1 }, $set: { description: "new" } });
    };
    assert.equal((await send(method, 0, { inventory: { stock: 4 } })).status, 409);
    if (method === "PUT") assert.equal(m.retries, 1);
    assert.equal(m.data.products[0].description, "new");
    assert.equal(m.data.products[0].inventory.stock, 10);
    assert.equal(m.data.products[0].isDeleted, undefined);
    assert.equal(m.data.product_stock_events?.length ?? 0, 0);
    assert.equal(logs.length + tags.length, 0);
  }
});

test("상품 CAS 구매·복구·수량 복귀와 옵션별 변경 뒤 수정 및 삭제를 차단한다", async () => {
  for (const changes of [[-2], [2], [-2, 2], ["gaugeInventories"], ["colorInventories"], ["variantInventories"]]) {
    const { m, logs, send } = adminProductFixture();
    const start = changes[0] === 2 ? 8 : 10;
    m.data.products[0].inventory.stock = start;
    for (const change of changes) {
      const option = typeof change === "string";
      const $inc = option ? { [change + ".$[item].stock"]: -1 } : { "inventory.stock": change, sold: -change };
      const axis = change === "variantInventories" ? "item.gaugeValue" : "item.value";
      await stockAudit.updateProductStockWithAudit(m.db, {
        reason: change === 2 ? "order_canceled" : "order_created", mode: "automatic", operationId: String(change),
      }, { _id: productId, "inventory.stock": { $gte: 2 } }, { $inc },
      option ? { arrayFilters: [{ [axis]: change === "colorInventories" ? "red" : "1.25" }] } : {});
    }
    const snapshot = clone(m.data);
    assert.equal(snapshot.products[0].productRevision, changes.length);
    if (typeof changes[0] === "string") assert.equal(snapshot.products[0][changes[0]][0].stock, 9);
    else assert.equal(snapshot.products[0].inventory.stock, start + changes.reduce((a, b) => a + b));
    for (const method of ["PUT", "DELETE"]) assert.equal((await send(method, 0, { inventory: { stock: start } })).status, 409);
    assert.deepEqual(m.data, snapshot);
    assert.equal(logs.length, 0);
  }
});

test("상품 CAS 잘못된 버전·권한·재고 부족은 변경 및 감사 없이 거부한다", async () => {
  const { m, send, logs } = adminProductFixture();
  for (const method of ["PUT", "DELETE"]) {
    for (const value of [undefined, -1, 0.5, "0", null, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal((await send(method, value)).status, 400);
    }
    for (const deny of ["auth401", "auth403", "csrf", "demo"]) {
      assert.equal((await adminProductFixture(deny).send(method)).status, deny === "auth401" ? 401 : 403);
    }
  }
  const result = await stockAudit.updateProductStockWithAudit(m.db, { operationId: "short" },
    { _id: productId, "inventory.stock": { $gte: 11 } }, { $inc: { "inventory.stock": -11 } });
  assert.equal(result.matchedCount, 0);
  assert.equal(m.data.products[0].productRevision, undefined);
  assert.equal(logs.length, 0);
  m.data.products[0].productRevision = null;
  assert.equal((await send("PUT", 0)).status, 409);
});

const activeItem = { productId: String(productId), kind: "product" };
const future = new Date("2099-01-01");
const past = new Date("2020-01-01");
const ready = { _id: appId, provider: "nicepay", flowType: "checkout_order", status: "ready",
  checkoutPayload: { items: [activeItem] }, expiresAt: future };
const rentalReady = { _id: appId, provider: "nicepay", flowType: "rental_order", status: "ready",
  rentalPayload: { stringing: { requested: true, stringId: productId } }, expiresAt: future };
const purchase = { _id: orderId, items: [activeItem], status: "대기중", paymentStatus: "결제대기" };
const work = { _id: appId, stringItems: [activeItem], status: "작업 중" };
const hire = { _id: orderId, stringing: { requested: true, stringId: productId }, status: "paid" };
const mobileIntent = { _id: appId, itemSnapshot: [{ productId }], state: "awaiting_authorization", expiresAt: future };

async function expectDelete(related, reason = null) {
  const { m, send, logs, tags } = adminProductFixture("", related);
  const before = clone(m.data);
  const response = await send("DELETE", 0, { force: true });
  const body = await response.json();
  assert.equal(response.status, reason ? 409 : 200, JSON.stringify({ related, body }));
  if (reason) {
    assert.equal(body.reason, reason, JSON.stringify({ related, body }));
    assert.ok(body.code.startsWith("PRODUCT_DELETE_"));
    assert.ok(Object.keys(body).every(k => ["code", "reason", "title", "message", "relatedId"].includes(k)));
    assert.deepEqual(m.data, before);
    assert.equal(logs.length + tags.length, 0);
  } else {
    assert.equal(m.data.products[0].isDeleted, true);
    assert.equal(logs.length, 1);
    assert.equal(tags.length, 1);
  }
  return body;
}

test("상품 삭제 보호 결제 준비·만료·승인 및 자동 취소 근거와 사유 우선순위", async () => {
  for (const base of [ready, rentalReady]) {
    for (const [changes, reason] of [
      [{}, "payment"], [{ expiresAt: past }, null],
      [{ status: "processing" }, "payment"], [{ status: "processing", expiresAt: past }, "review"],
      [{ status: "processing", paymentKey: "secret" }, "review"],
      [{ status: "approved", paymentKey: "secret" }, "followup"],
      [{ status: "failed", failureStage: "verify_auth", failureCode: "AUTH_FAILED" }, null],
      [{ status: "failed", failureStage: "approve_payment", failureCode: "APPROVE_FAILED",
        paymentKey: "secret", niceApprovalEvidence: { resultCode: "decline" } }, null],
      [{ status: "failed", failureCode: "PAYMENT_STATE_CONFLICT" }, "review"],
    ]) await expectDelete({ toss_payment_sessions: [{ ...base, ...changes }] }, reason);
  }
  const auto = { ...ready, paymentKey: "secret", status: "approve_succeeded_auto_cancel_succeeded",
    niceAutoCancel: { status: "succeeded", resultCode: "0000" } };
  await expectDelete({ toss_payment_sessions: [auto] });
  await expectDelete({ toss_payment_sessions: [{ ...auto, niceAutoCancel: { status: "failed" } }] }, "review");
  await expectDelete({ toss_payment_sessions: [{ ...ready, status: "approve_succeeded_order_failed" }] }, "followup");
  await expectDelete({ toss_payment_sessions: [{ ...ready, provider: "toss" }] }, "payment");
  await expectDelete({ toss_payment_sessions: [{ ...ready, provider: "toss", status: "confirm_succeeded_order_failed" }] }, "followup");
  await expectDelete({ toss_payment_sessions: [{ ...ready, expiresAt: past, nicePurchaseIntent: { scope: "slot" } }],
    nice_purchase_intents: [{ _id: "slot", state: "claimed", claim: { sessionId: appId } }] }, "review");
  const expired = Array.from({ length: 105 }, () => ({ ...ready, _id: new ObjectId(), expiresAt: past }));
  for (const list of [[...expired, ready], [ready, ...expired]]) {
    await expectDelete({ toss_payment_sessions: list }, "payment");
  }
  await expectDelete({ orders: [purchase], toss_payment_sessions: [ready, { ...ready, status: "processing", expiresAt: past }] }, "review");
});

test("상품 삭제 보호 다중 항목·라켓·다른 상품·지참 스트링·고객 이력 구분", async () => {
  const racket = { kind: "racket", productId };
  const other = { kind: "product", productId: requestedId };
  await expectDelete({ carts: [activeItem], wishlists: [activeItem], reviews: [activeItem],
    toss_payment_sessions: [{ ...ready, checkoutPayload: { items: [racket, other] } },
      { ...rentalReady, rentalPayload: { racketId: productId, stringing: { requested: false, stringId: productId } } }],
    orders: [{ ...purchase, items: [racket, other] }],
    stringing_applications: [{ ...work, stringItems: [{ productId: "custom", name: String(productId) }] }] });
  await expectDelete({ toss_payment_sessions: [{ ...ready, checkoutPayload: { items: [other, racket, activeItem] } }] }, "payment");
  await expectDelete({ toss_payment_sessions: [{ ...ready, checkoutPayload: { items: [racket],
    stringingApplicationInput: { lines: [{ stringProductId: productId }] } } }] }, "payment");
  await expectDelete({ stringing_applications: [{ ...work, stringItems: [],
    stringDetails: { lines: [{ stringProductId: requestedId }, { stringProductId: productId }] } }] }, "application");
});

test("상품 삭제 보호 주문·대여·교체 진행, 반송, 고립 연결과 대사 예외", async () => {
  await expectDelete(seed(), "application");
  await expectDelete({ stringing_applications: [{ ...work, status: "반송완료" }] });
  await expectDelete({ stringing_applications: [{ ...work, status: "취소", adminCancel: { refundRequired: true } }] }, "followup");
  await expectDelete({ orders: [purchase] }, "order");
  await expectDelete({ rental_orders: [hire] }, "rental");
  const delivered = { ...purchase, status: "배송완료", paymentStatus: "결제완료", paymentInfo: { method: "bank_transfer" } };
  const completed = { ...work, status: "교체완료", collectionMethod: "visit" };
  await expectDelete({ orders: [delivered, { ...delivered, _id: new ObjectId(), status: "구매확정" }],
    rental_orders: [{ ...hire, status: "returned" }], stringing_applications: [completed] });
  await expectDelete({ stringing_applications: [{ ...completed, collectionMethod: "self_ship" }] }, "application");
  await expectDelete({ stringing_applications: [{ ...completed, orderId }] }, "link");
  await expectDelete({ orders: [{ ...delivered, stringingApplicationId: appId }] }, "link");
  for (const status of ["검토 중", "작업 중"]) {
    await expectDelete({ orders: [{ ...delivered, stringingApplicationId: appId }],
      stringing_applications: [{ ...work, status, orderId }] }, "application");
  }
  await expectDelete({ rental_orders: [{ ...hire, status: "out", stringingApplicationId: appId }],
    stringing_applications: [{ ...work, rentalId: orderId }] }, "application");
  for (const status of ["approval_unknown", "cancel_unknown", "cancel_failed", "approving", "cancel_pending"]) {
    await expectDelete({ stringing_applications: [work], toss_payment_sessions: [
      { flowType: "stringing_application", applicationId: String(appId), status, expiresAt: past },
    ] }, "review");
  }
  const approved = { ...ready, status: "approved", paymentKey: "secret", mongoOrderId: String(orderId),
    niceOrderId: "N1", userId: null, amount: 100, niceApprovalEvidence: { resultCode: "0000" } };
  const paid = { ...delivered, totalPrice: 100, userId: null, paymentInfo: { provider: "nicepay", status: "paid",
    tid: "secret", approvedAt: past, total: 100, rawSummary: { orderId: "N1", totalAmount: 100 } } };
  await expectDelete({ orders: [paid], toss_payment_sessions: [approved] });
  await expectDelete({ orders: [paid], toss_payment_sessions: [{ ...approved, amount: 500 }] }, "review");
  const multi = await expectDelete({ orders: [purchase, { ...purchase, _id: new ObjectId() }] }, "order");
  assert.equal(multi.relatedId, undefined);
});

test("상품 삭제 보호 앱인토스 상품·통합 구매·대여 스냅샷 및 업무 반영", async () => {
  for (const [changes, reason] of [
    [{}, "payment"], [{ expiresAt: past }, null],
    [{ paymentPurpose: "racket_purchase", itemSnapshot: [{ kind: "racket", productId: requestedId }, activeItem] }, "payment"],
    [{ paymentPurpose: "racket_rental", itemSnapshot: [], rentalSnapshot: { stringing: { requested: true, stringProductId: productId } } }, "payment"],
    [{ state: "executing", expiresAt: past }, "review"], [{ state: "reconciliation_required" }, "review"],
    [{ state: "paid" }, "followup"], [{ state: "finalized", finalOrderId: orderId }, "followup"],
    [{ state: "refunded", refund: { refundedAt: past } }, null],
  ]) await expectDelete({ apps_in_toss_payment_intents: [{ ...mobileIntent, ...changes }] }, reason);
  await expectDelete({ apps_in_toss_payment_intents: [{ ...mobileIntent, state: "finalized", paidAt: past,
    finalOrderId: orderId, userId, pricingSnapshot: { payableAmount: 100 } }],
    orders: [{ ...purchase, userId, totalPrice: 100, status: "구매확정", paymentStatus: "결제완료",
      paymentInfo: { provider: "apps_in_toss_toss_pay", status: "paid" } }] });
});

test("상품 삭제 보호 취소 요청·PG 후처리·재고 복구와 필수 조회 실패", async () => {
  await expectDelete({ orders: [{ ...purchase, cancelRequest: { status: "requested" } }] }, "order");
  await expectDelete({ orders: [{ ...purchase, paymentStatus: "결제취소" }] }, "followup");
  const canceled = { ...purchase, status: "취소", paymentStatus: "결제취소",
    items: [{ ...activeItem, stockDeduction: { mode: "variant" } }], cancelRequest: { status: "approved" } };
  await expectDelete({ orders: [canceled] }, "followup");
  await expectDelete({ orders: [{ ...canceled, stockRestore: { variantStockRestoredAt: past } }] });
  await expectDelete({ stringing_applications: [{ ...work, status: "취소", cancelRequest: { status: "approved" },
    meta: { gaugeStockDeductedAt: past } }] }, "followup");
  const { m, send, logs, tags } = adminProductFixture();
  assert.equal((await send("DELETE", 0, {}, "bad")).status, 400);
  const original = m.db.collection;
  m.db.collection = name => name === "orders" ? { find() { throw new Error("private"); } } : original(name);
  const response = await send("DELETE", 0);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "PRODUCT_DELETE_GUARD_UNAVAILABLE");
  assert.equal(m.data.products[0].productRevision, undefined);
  assert.equal(logs.length + tags.length, 0);
});

test("상품 수정 초기값과 자동 반영 결과가 같고 실제 입력과 이미지 순서 변경은 보존한다", () => {
  const { initialSaleFields, initialBasicInfo, withHybridDefaults, normalizeHybridState, availableVariantStock,
    buildProductEditSnapshot: snapshot, reorderMainImage } =
    load("app/admin/products/[id]/edit/utils/productEditTransforms.ts", {
      "@/lib/product-pricing": load("lib/product-pricing.ts"),
    });
  const product = { name: "합성", price: "100", sku: null, description: "", gauge: "1.24",
    material: "hybrid", brand: "", length: "", color: "", isVisible: false,
    specifications: { hybrid: { main: { brand: "head", color: "black", gauge: "1.25" } } } };
  const { hybridMain } = normalizeHybridState(product);
  const basicInfo = initialBasicInfo(product, hybridMain);
  assert.equal(basicInfo.price, 100);
  assert.equal(basicInfo.sku, "");
  assert.equal(basicInfo.gauge, "1.24");
  assert.equal(basicInfo.length, "12");
  assert.equal(basicInfo.brand, "head");
  assert.equal(basicInfo.color, "black");
  const variants = [{ stock: 100 }, { stock: 92 }, { stock: 30, isSoldOut: true }];
  const form = { basicInfo, hybridMain, variantInventories: variants, gaugeInputsByColor: {},
    inventory: { stock: availableVariantStock(variants), isSale: false, salePrice: 0 },
    colorInventories: [{ image: "black" }], images: ["first", "second"], isVisible: false };
  assert.equal(form.inventory.stock, 192);
  assert.equal(availableVariantStock([]), 0);
  for (const flag of ["true", 1, true, false, "false", "1", 0, null, undefined]) {
    const inventory = initialSaleFields({ isSale: flag, salePrice: "50" });
    const enabled = [true, "true", 1].includes(flag);
    const state = () => snapshot({ ...form, inventory });
    const initial = snapshot({ ...form, inventory: { isSale: enabled, salePrice: 50 } });
    assert.equal(state(), initial);
    inventory.isSale = !enabled;
    assert.notEqual(state(), initial);
    inventory.isSale = enabled;
    inventory.salePrice = 45;
    assert.notEqual(state(), initial);
    inventory.salePrice = 50;
    assert.equal(state(), initial);
  }
  const baseline = snapshot(form);
  // 이전에는 기본값 보완 전에 기준을 만들고 이후 effect에서 세 필드를 변경했다.
  const before = { ...basicInfo, brand: "", color: "", length: "" };
  assert.notEqual(snapshot({ ...form, basicInfo: before }), baseline);
  assert.equal(snapshot({ ...form, basicInfo: withHybridDefaults(before, hybridMain) }), baseline);
  assert.equal(snapshot({ ...form, basicInfo: withHybridDefaults(basicInfo, hybridMain) }), baseline);
  const ordinary = initialBasicInfo({ ...product, material: "polyester" }, hybridMain);
  assert.equal(ordinary.length, "");
  assert.equal(withHybridDefaults(ordinary, hybridMain), ordinary);
  for (const change of [
    ...[{ name: "변경" }, { price: 101 }, { description: "내용" }, { gauge: "1.25" }]
      .map(fields => ({ basicInfo: { ...basicInfo, ...fields } })),
    { inventory: { ...form.inventory, isSale: true, salePrice: 80 } },
    { inventory: { ...form.inventory, stock: 191 } }, { variantInventories: [{ stock: 191 }] },
    { colorInventories: [{ image: "red" }] }, { gaugeInputsByColor: { black: "1.20" } },
    { images: ["first"] }, { images: reorderMainImage(form.images, 1) }, { isVisible: true },
  ]) assert.notEqual(snapshot({ ...form, ...change }), baseline);
  assert.equal(snapshot({ ...form, gaugeInputsByColor: { black: "" },
    images: reorderMainImage(reorderMainImage(form.images, 1), 1) }), baseline);
});

const purchasePath = "lib/payments/nice/purchase-intent.ts";
const sessionStore = { tossPaymentSessions: db => db.collection("toss_payment_sessions") };
const nicePurchaseModule = load(purchasePath, stubImports(purchasePath, {
  mongodb: { ObjectId }, "node:crypto": { createHmac, timingSafeEqual },
  "@/lib/payments/toss/session": sessionStore,
}), { ORDER_ACCESS_TOKEN_SECRET: "synthetic" });
const preparation = load("lib/payments/nice/product-prepare.ts", {
  mongodb: { ObjectId }, "./purchase-intent": nicePurchaseModule, "@/lib/payments/toss/session": sessionStore,
});

function prepareProduct(m, docs = clone(m.data.products), rental = false, amount = 1000, extra = {}) {
  const flow = rental ? "rental_order" : "checkout_order";
  const payload = rental ? { racketId: String(orderId), days: 7, stringing: { requested: !!docs.length, stringId: String(docs[0]?._id), selectedGauge: "1.25", selectedColor: "red" } }
    : { items: docs.map((doc, i) => ({ productId: String(doc._id), selectedGauge: String(i), selectedColor: String(i) })), ...extra };
  const niceOrderId = String(new ObjectId());
  return preparation.saveNicePreparation(m.db, {
    flow, payload, amount, userId: String(userId),
  }, {
    flowType: flow, amount, provider: "nicepay", niceOrderId, status: "ready",
    nicePrepared: { clientId: "fixture", orderId: niceOrderId }, expiresAt: new Date(Date.now() + 1800000), userId: String(userId),
    ...(rental ? { rentalPayload: payload } : { checkoutPayload: payload }),
  }, docs);
}

test("NICE 상품 보호 정렬·중복·통합 참조와 독립 버전, 준비 선커밋 후 삭제 거부", async () => {
  const { m, send, logs, tags } = adminProductFixture();
  const first = m.data.products[0];
  Object.assign(first, { productRevision: 7, updatedAt: new Date(1000), price: 1000 });
  const original = clone(first);
  const second = { _id: requestedId, paymentGuardRevision: 3 };
  m.data.products.push(second);
  const writes = [];
  m.hook = ({ filter, update }) => { if (update?.$inc?.paymentGuardRevision) writes.push(String(filter._id)); };
  const intent = await prepareProduct(m, [second, first, first]);
  assert.deepEqual(writes, [String(productId), String(requestedId)]);
  assert.deepEqual(m.data.products[0], { ...original, paymentGuardRevision: 1 });
  assert.equal(m.data.products[1].paymentGuardRevision, 4);
  assert.equal(m.data.nice_purchase_intents[0].revision, intent.revision);
  assert.equal((await prepareProduct(m, [second, first, first])).revision, intent.revision);
  const reads = [];
  m.onFind = (name, options) => reads.push([name, options.session]);
  const before = clone(m.data);
  assert.equal((await send("DELETE", 7)).status, 409);
  assert.ok(reads.length >= 6 && reads.every(([, s]) => s === m.sessions.at(-1)));
  assert.deepEqual(m.data, before);
  assert.equal(logs.length + tags.length, 0);
  assert.ok(m.sessions.every(s => s.ended));
  const other = adminProductFixture();
  const items = [{ kind: "racket", productId: String(productId) }];
  await prepareProduct(other.m, [], false, 1000, { items });
  await prepareProduct(other.m, [], true);
  assert.equal(other.m.data.products[0].paymentGuardRevision, undefined);
  await prepareProduct(other.m, [], false, 1000, { items,
    stringingApplicationInput: { lines: [{ stringProductId: productId }], stringTypes: ["custom", String(productId)] } });
  assert.equal(other.m.data.products[0].paymentGuardRevision, 1);
  assert.equal((await other.send("DELETE", 0)).status, 409);
});

test("NICE 상품 보호 판매 정보 변경·누락·잘못된 내부 버전과 다중 상품 롤백", async () => {
  for (const fields of [{ isDeleted: true }, { isVisible: false }, { price: 99 }, { productRevision: 1 },
    ...[null, -1, 0.1, "0", Number.MAX_SAFE_INTEGER].map(paymentGuardRevision => ({ paymentGuardRevision }))]) {
    const { m } = adminProductFixture();
    const docs = clone(m.data.products);
    Object.assign(m.data.products[0], fields);
    const before = clone(m.data);
    await assert.rejects(prepareProduct(m, docs), preparation.ProductUnavailable);
    assert.deepEqual(m.data, before);
  }
  const { m } = adminProductFixture();
  await assert.rejects(prepareProduct(m, [...m.data.products, { _id: requestedId }]), preparation.ProductUnavailable);
  await assert.rejects(prepareProduct(m, [{ _id: "bad" }]), preparation.ProductUnavailable);
  assert.equal(m.data.products[0].paymentGuardRevision, undefined);
  assert.equal(m.data.toss_payment_sessions.length, 0);
});

test("NICE 상품 보호 일반·대여 세션 저장 실패 시 기존 구매 의도와 상품 복구", async () => {
  for (const rental of [true, false]) {
    const { m } = adminProductFixture();
    await prepareProduct(m, undefined, rental);
    const before = clone(m.data);
    m.fail = name => name === "toss_payment_sessions";
    await assert.rejects(prepareProduct(m, undefined, rental, 2000), /SYNTHETIC_WRITE_FAILURE/);
    assert.equal(m.rollbacks, 1);
    assert.deepEqual(m.data, before);
    assert.ok(m.sessions.every(s => s.ended));
  }
});

test("NICE 상품 보호 B01 검사 직후 준비 커밋 또는 준비 도중 삭제 커밋 시 패자가 재검사한다", async () => {
  for (const rental of [true, false]) {
    for (const deleteFirst of [true, false]) {
      const { m, send, logs, tags } = adminProductFixture();
      const prepare = () => prepareProduct(m, undefined, rental);
      const remove = () => send("DELETE", 0);
      m.beforeCommit = async () => {
        m.beforeCommit = null;
        assert.equal(logs.length + tags.length, 0);
        if (deleteFirst) assert.equal((await remove()).status, 200);
        else assert.ok(await prepare());
      };
      if (deleteFirst) await assert.rejects(prepare(), preparation.ProductUnavailable);
      else assert.equal((await remove()).status, 409);
      assert.equal(m.retries, 1);
      assert.equal(m.data.products[0].isDeleted, deleteFirst ? true : undefined);
      assert.equal(m.data.products[0].paymentGuardRevision, deleteFirst ? undefined : 1);
      assert.equal(m.data.toss_payment_sessions.length, deleteFirst ? 0 : 1);
      assert.equal(m.data.nice_purchase_intents.length, deleteFirst ? 0 : 1);
      assert.equal(logs.length, Number(deleteFirst));
      assert.equal(tags.length, Number(deleteFirst));
    }
  }
});

test("NICE 상품 보호 역순 복수 상품 동시 준비는 재시도 후 요청별 한 세션만 저장한다", async () => {
  const { m } = adminProductFixture();
  m.data.products.push({ _id: requestedId });
  await Promise.all([prepareProduct(m), prepareProduct(m, clone(m.data.products).reverse())]);
  assert.equal(m.retries, 1);
  assert.equal(m.data.toss_payment_sessions.length, 2);
  assert.equal(new Set(m.data.toss_payment_sessions.map(s => String(s._id))).size, 2);
  assert.ok(m.data.products.every(p => p.paymentGuardRevision === 2));
});

test("NICE 상품 보호 커밋 응답 유실은 새 세션을 자동 생성하지 않고 관리자의 내부값 지정도 거부한다", async () => {
  const { m, send } = adminProductFixture();
  const start = m.db.client.startSession;
  m.db.client.startSession = () => {
    const session = start();
    const run = session.withTransaction;
    session.withTransaction = async fn => {
      await run(fn);
      throw new Error("SYNTHETIC_UNKNOWN_COMMIT");
    };
    return session;
  };
  await assert.rejects(prepareProduct(m), /SYNTHETIC_UNKNOWN_COMMIT/);
  assert.equal(m.data.toss_payment_sessions.length, 1);
  assert.equal(m.data.products[0].paymentGuardRevision, 1);
  assert.ok(m.sessions[0].ended);
  m.db.client.startSession = start;
  assert.equal((await send("PUT", 0, { paymentGuardRevision: 999 })).status, 200);
  assert.equal(m.data.products[0].paymentGuardRevision, 1);
  assert.equal(m.data.products[0].productRevision, 1);
});

const approvalGuard = load("lib/payments/nice/product-approval.ts", {
  mongodb: { ObjectId }, "./purchase-intent": nicePurchaseModule, "./product-prepare": preparation,
  "@/lib/payments/toss/session": sessionStore, "@/lib/public-visibility": load("lib/public-visibility.ts"),
  "@/lib/public-visibility-viewer": { getVisibilityViewerFromUserId: async (_, id, tx) => {
    assert.ok(tx.inTransaction());
    return { isAdmin: false };
  } },
  "@/app/features/rentals/api/rental-stringing-options": load("app/features/rentals/api/rental-stringing-options.ts"),
});

async function approveProduct(m, index = 0) {
  const payment = clone(m.data.toss_payment_sessions[index]);
  const result = await approvalGuard.claimProductApproval(m.db, payment, "synthetic");
  if (result.kind === "claimed") m.pg++;
  return result.kind;
}

test("NICE 승인 보호 만료 경계와 최종 선점 직전 만료", async () => {
  const payment = { expiresAt: new Date(100) };
  assert.equal(approvalGuard.approvalWindow(payment, 99), "open");
  assert.equal(approvalGuard.approvalWindow(payment, 100), "expired");
  assert.equal(approvalGuard.approvalWindow(payment, 101), "expired");
  for (const expiresAt of [undefined, new Date(NaN), "invalid", new Date(0), "during"]) {
    const { m } = adminProductFixture();
    await prepareProduct(m);
    let expiredAtWrite = false;
    if (expiresAt === "during") m.hook = ({ name, update, options }) => {
      if (name === "toss_payment_sessions" && update) {
        expiredAtWrite = options.session.local.products[0].paymentGuardRevision === m.data.products[0].paymentGuardRevision + 1;
        options.session.local.toss_payment_sessions[0].expiresAt = new Date(0);
      }
    };
    else m.data.toss_payment_sessions[0].expiresAt = expiresAt;
    // Node 버전별 Invalid Date 비교 및 TAP 직렬화 차이를 비교용 복사본에만 한정한다.
    const snapshot = () => {
      const data = clone(m.data);
      if (expiresAt instanceof Date && Number.isNaN(expiresAt.getTime())) {
        const row = data.toss_payment_sessions[0];
        assert.ok(row.expiresAt instanceof Date);
        assert.ok(Number.isNaN(row.expiresAt.getTime()));
        row.expiresAt = { type: "Date", valid: false };
      }
      return data;
    };
    const before = snapshot();
    assert.equal(await approveProduct(m), "conflict");
    assert.equal(expiredAtWrite, expiresAt === "during");
    assert.deepEqual(snapshot(), before);
    assert.equal(m.pg, 0);
  }
});

test("NICE 승인 보호 일반·통합·대여 삭제 커밋 순서와 만료 후 재시도", async () => {
  for (const flow of ["checkout", "integrated", "rental"]) {
    for (const deleteFirst of [false, true]) {
      const { m, send, logs } = adminProductFixture();
      await prepareProduct(m, undefined, flow === "rental", 1000, flow === "integrated" ? {
        items: [{ kind: "racket", productId: String(orderId) }, { productId: String(productId) }],
        stringingApplicationInput: { stringTypes: ["custom", String(productId)], lines: [{ stringProductId: productId }] },
      } : {});
      const original = clone(m.data.products[0]);
      if (deleteFirst) m.beforeCommit = async () => {
        m.beforeCommit = null;
        m.data.toss_payment_sessions[0].expiresAt = new Date(0);
        assert.equal((await send("DELETE", 0)).status, 200);
      };
      const kind = await approveProduct(m);
      const row = m.data.toss_payment_sessions[0];
      const slot = m.data.nice_purchase_intents[0];
      if (deleteFirst) {
        assert.equal(kind, "conflict", flow);
        assert.ok(m.retries);
        assert.equal(m.data.products[0].isDeleted, true);
        assert.equal(m.data.products[0].paymentGuardRevision, original.paymentGuardRevision);
        assert.equal(row.status, "ready");
        assert.equal(slot.state, "ready");
      } else {
        assert.equal(kind, "claimed", flow);
        assert.equal(row.status, "processing");
        assert.ok(row.processingStartedAt instanceof Date);
        assert.equal(slot.state, "claimed");
        assert.equal(String(slot.claim.sessionId), String(row._id));
        assert.deepEqual(m.data.products[0], { ...original, paymentGuardRevision: original.paymentGuardRevision + 1 });
        row.expiresAt = new Date(0);
        assert.equal(await approvalGuard.closeUnclaimed(m.db, row, true), false);
        assert.equal((await send("DELETE", 0)).status, 409);
      }
      assert.equal(logs.length, Number(deleteFirst));
      assert.equal(m.pg, Number(!deleteFirst));
      assert.ok(m.sessions.every(s => s.ended));
    }
  }
});

test("NICE 승인 보호 복수 상품 순서·레거시·부분 쓰기 롤백", async () => {
  for (const fault of ["none", "first", "second", "missing", "deleted", "invalid", "session", "intent", "write", "commit", "mismatch"]) {
    const { m } = adminProductFixture();
    m.data.products.push({ _id: requestedId });
    const [one, two] = m.data.products;
    await prepareProduct(m, [two, one, one]);
    const row = m.data.toss_payment_sessions[0];
    if (fault === "none") delete row.guardedProductIds;
    if (fault === "mismatch") row.guardedProductIds.pop();
    if (fault === "missing") m.data.products.pop();
    if (fault === "deleted") m.data.products[1].isDeleted = true;
    if (fault === "invalid") m.data.products[0].paymentGuardRevision = -1;
    if (fault === "intent") m.data.nice_purchase_intents[0].revision = "stale";
    const writes = [];
    m.hook = ({ name, filter, update, options }) => {
      if (!update) return;
      assert.ok(options.session.inTransaction());
      if (name === "products") writes.push(String(filter._id));
      if (name === "toss_payment_sessions" && fault === "session") options.session.local.toss_payment_sessions[0].paymentKey = "other";
    };
    m.fail = name => name === "products" && (fault === "first" || fault === "second" && writes.length === 2)
      || name === "nice_purchase_intents" && fault === "write";
    if (fault === "commit") m.beforeCommit = () => { throw Error("rollback"); };
    const before = clone(m.data);
    const kind = await approveProduct(m);
    if (fault === "none") {
      assert.equal(kind, "claimed");
      assert.deepEqual(writes, [String(productId), String(requestedId)]);
    } else {
      assert.notEqual(kind, "claimed", fault);
      assert.deepEqual(m.data, before, fault);
      assert.equal(m.pg, 0);
      assert.ok(m.rollbacks);
    }
    assert.ok(m.sessions.every(s => s.ended));
  }
});

test("NICE 승인 보호 동시 선점과 커밋 응답 유실은 승인 권한을 중복 발급하지 않는다", async () => {
  for (const mode of ["same", "different", "unknown"]) {
    const { m } = adminProductFixture();
    await prepareProduct(m);
    if (mode === "different") await prepareProduct(m);
    if (mode === "unknown") {
      const start = m.db.client.startSession;
      m.db.client.startSession = () => {
        const tx = start();
        const run = tx.withTransaction;
        tx.withTransaction = async fn => {
          await run.call(tx, fn);
          throw Object.assign(Error("lost"), { hasErrorLabel: label => label === "UnknownTransactionCommitResult" });
        };
        return tx;
      };
      assert.equal(await approveProduct(m), "unknown");
      assert.equal(await approveProduct(m), "conflict");
    } else {
      const results = await Promise.all([approveProduct(m), approveProduct(m, Number(mode === "different"))]);
      assert.deepEqual(results.sort(), ["claimed", "conflict"]);
    }
    assert.equal(m.data.toss_payment_sessions.filter(s => s.status === "processing").length, 1);
    assert.equal(m.data.nice_purchase_intents[0].state, "claimed");
    assert.equal(m.pg, Number(mode !== "unknown"));
    assert.ok(m.sessions.every(s => s.ended));
  }
});

test("NICE 승인 보호 대여 옵션·재고와 상품 노출 재검사, 견적과 기존 승인 근거 보존", async () => {
  for (const mode of ["deleted", "invalid", "hidden", "options", "stock", "price", "evidence", "none", "racket"]) {
    const { m } = adminProductFixture();
    const racket = mode === "racket";
    await prepareProduct(m, racket || mode === "none" ? [] : m.data.products, !racket, 1000,
      racket ? { items: [{ kind: "racket", productId: String(orderId) }] } : {});
    const product = m.data.products[0];
    const row = m.data.toss_payment_sessions[0];
    if (mode === "deleted") product.isDeleted = true;
    if (mode === "invalid") row.rentalPayload.stringing.stringId = "bad";
    if (mode === "hidden") product.isVisible = false;
    if (mode === "options") product.variantInventories[0].gaugeValue = "other";
    if (mode === "stock") product.inventory.stock = 0;
    if (mode === "price") Object.assign(product, { price: 9000, productRevision: 42 });
    if (mode === "evidence") row.niceApprovalEvidence = { resultCode: "0000" };
    const before = clone(m.data);
    const kind = await approveProduct(m);
    if (["price", "none", "racket"].includes(mode)) {
      assert.equal(kind, "claimed", mode);
      assert.equal(m.data.toss_payment_sessions[0].amount, 1000);
      if (mode !== "price") assert.deepEqual(m.data.products, before.products);
    } else {
      assert.notEqual(kind, "claimed", mode);
      assert.equal(m.pg, 0);
      assert.deepEqual(m.data, before);
    }
  }
});
