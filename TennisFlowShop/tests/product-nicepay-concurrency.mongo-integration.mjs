import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID, createHash, createHmac, timingSafeEqual } from "node:crypto";
import { basename, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { setTimeout as delay } from "node:timers/promises";
import { ObjectId } from "mongodb";
import ts from "typescript";
import { coreContractFiles, advisoryContractFiles } from "../scripts/contract-test-manifest.mjs";

const replica = "sp03b03";
const filename = fileURLToPath(import.meta.url);
const newName = () => "adm07b03_" + randomUUID().replaceAll("-", "");
const validName = name => assert.match(name, /^adm07b03_[a-f0-9]{32}$/);
const oid = () => new ObjectId();
const sessions = "toss_payment_sessions";
const intents = "nice_purchase_intents";
const collections = ["products", sessions, intents, "orders", "rental_orders", "stringing_applications",
  "stringing_visit_slot_guards", "product_stock_events", "apps_in_toss_payment_intents"];
let connections = 0;

function mode(args) {
  assert.equal(args.length, 1);
  assert.ok(["--self-check", "--isolated-local"].includes(args[0]));
  return args[0];
}

function address(env) {
  const port = env.B03_LOCAL_PORT;
  assert.ok(typeof port === "string" && /^[1-9]\d{3,4}$/.test(port) &&
    Number(port) >= 1024 && Number(port) <= 65535 && port !== "27017");
  return "127.0.0.1:" + port;
}

function verify(hello, host) {
  assert.equal(hello.setName, replica);
  assert.equal(hello.isWritablePrimary, true);
  assert.ok(hello.logicalSessionTimeoutMinutes > 0 && hello.maxWireVersion >= 8);
  assert.equal(hello.me, host);
  assert.equal(hello.primary, host);
  assert.deepEqual(hello.hosts, [host]);
  assert.deepEqual(hello.passives ?? [], []);
  assert.deepEqual(hello.arbiters ?? [], []);
}

// DB와 실행별 소유 표식을 클로저 안에서만 사용한다.
function ownership(db, name, host) {
  const marker = randomUUID();
  let owned = false;
  const empty = async () => assert.equal((await db.listCollections({}, { nameOnly: true }).toArray()).length, 0);
  async function check() {
    validName(name);
    assert.equal(db.databaseName, name);
    verify(await db.command({ hello: 1 }), host);
  }
  return {
    async acquire() {
      await check();
      await empty();
      await db.createCollection("b03_owner");
      assert.ok((await db.collection("b03_owner").insertOne({ _id: marker })).acknowledged);
      owned = true;
    },
    async clean() {
      if (!owned) return false;
      await check();
      assert.ok(await db.collection("b03_owner").findOne({ _id: marker }));
      owned = false;
      assert.ok(await db.dropDatabase());
      await empty();
      return true;
    },
  };
}

const pgKey = "fixture-client";
const secret = "fixture-only";
const blocked = () => { throw Error("외부 호출 금지"); };
function fakePg(state) {
  return {
    approveNicePaymentByTid: async ({ tid, amount }) => {
      state.approvals.push({ tid, amount });
      if (state.lost) throw Error("합성 승인 응답 유실");
      const ediDate = new Date().toISOString();
      return { resultCode: "0000", tid, orderId: tid.slice(4), amount: String(amount), ediDate,
        paidAt: ediDate, status: "paid", balanceAmt: String(amount), signature: sign(tid + amount + ediDate) };
    },
    cancelNicePaymentByTid: args => { state.cancels.push(args.tid); blocked(); },
    summarizeNiceCardRaw: () => ({}), extractNiceCardInfo: () => null, extractNiceEasyPayProvider: () => null,
  };
}

const nice = "lib/payments/nice/";
const stringLib = "app/features/stringing-applications/lib/";
const admin = "app/api/admin/products/[id]/route";
const allow = new Set([
  admin, "app/api/admin/products/revision", "lib/admin/product-delete-guard.server", "lib/product-stock-audit",
  "lib/admin/roles", "lib/public-visibility", "lib/public-visibility-viewer", "lib/hangul-utils", "lib/shipping-fee",
  "lib/orders/string-mounting-policy", "lib/orders/cancel-finalization", "lib/status/flow-status", "lib/order-shipping",
  "lib/payments/payment-lifecycle-view", "lib/payments/toss/session", "lib/date/payment-event-date",
  "app/features/orders/api/order-recovery", "app/features/rentals/api/rental-stringing-options",
  "app/api/payments/nice/stringing/return/route", "app/api/payments/nice/return/route", "app/api/payments/nice/rental/return/route",
  ...["collection", "admin-shipping", "slotEngine", "visitReservationGuard"].map(x => stringLib + x),
  ...["product-approval", "product-prepare", "purchase-intent", "session-evidence", "order-return-recovery",
    "cancel-events", "order-write-guard", "stringing-attempt", "stringing-payment-policy"].map(x => nice + x),
]);

// 컴파일 결과는 공유하되 실제 require, 운영 환경, DB singleton은 제공하지 않는다.
const code = new Map();
function services(db, state) {
  const pg = fakePg(state);
  const approve = pg.approveNicePaymentByTid;
  pg.approveNicePaymentByTid = async input => {
    // 별도 읽기로 PG 호출 시점에 이미 커밋된 선점만 허용한다.
    state.unverified++;
    const saved = await db.collection(sessions).findOne({ niceOrderId: input.tid.slice(4), paymentKey: input.tid });
    assert.equal(saved?.amount, input.amount);
    if (saved.flowType === "stringing_application") assert.equal(saved.status, "approving");
    else {
      assert.equal(saved.status, "processing");
      assert.ok(await db.collection(intents).findOne({ _id: saved.nicePurchaseIntent.scope,
        state: "claimed", "claim.sessionId": saved._id, "claim.tid": input.tid }));
    }
    state.unverified--;
    return approve(input);
  };
  const client = { db: () => db, startSession: options => db.client.startSession(options) };
  const imports = new Map(Object.entries({
    mongodb: { ObjectId }, "node:crypto": { createHash, createHmac, timingSafeEqual }, "node:buffer": { Buffer },
    "server-only": {}, "next/cache": { revalidateTag() {} },
    "next/server": { NextResponse: class extends Response {
      static redirect(url, init) { return { headers: new Headers({ location: String(url) }), status: init.status, cookies: { set() {} } }; }
    } },
    "next/headers": { cookies: async () => new Map() },
    "lib/mongodb": { getDb: () => db, default: Promise.resolve(client) },
    "lib/home/home-preview": { HOME_PRODUCTS_CACHE_TAG: "fixture" },
    "lib/admin.guard": { requireAdmin: () => ({ ok: true, admin: { _id: oid() } }) },
    "lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => ({ ok: true }) },
    "lib/admin/appendAdminAudit": { appendAdminAudit: (_, log) => state.audit.push(log.type) },
    "lib/auth.utils": { signOrderAccessToken: () => "fixture", verifyAccessToken: () => null },
    "lib/auth/guest-resource-access.server": { hasGuestOrderRecoveryCookieAccess: () => false,
      hasGuestRentalCookieAccess: () => false, setGuestRentalAccessCookie() {} },
    "lib/payments/nice/server": pg,
    // 주문 생성 경계만 합성한다. 결제 반영·복구는 실제 Return과 DB에서 수행한다.
    "app/features/orders/api/handlers": { createOrder: async (_, payment) => {
      state.orders++;
      const idemKey = load("app/features/orders/api/order-recovery").orderPaymentKey(payment);
      const result = await db.collection("orders").insertOne({ idemKey, userId: null, totalPrice: payment.amount,
        paymentStatus: "결제대기", paymentInfo: { total: payment.amount } });
      return Response.json({ orderId: String(result.insertedId) }, { status: 201 });
    } },
    "app/features/rentals/api/create-rental-order-core": { createRentalOrderCore: async ({ idemKey, payload, paidMetadata }) => {
      state.orders++;
      const _id = oid();
      const linked = {};
      if (payload.stringing?.requested) {
        const app = await db.collection("stringing_applications").insertOne({ rentalId: _id, userId: null });
        Object.assign(linked, { isStringServiceApplied: true, stringingApplicationId: String(app.insertedId) });
      }
      const result = await db.collection("rental_orders").insertOne({ _id, ...linked, idemKey, userId: null, status: "paid",
        racketId: new ObjectId(payload.racketId), days: payload.days, pointsUsed: 0, amount: payload.amount, ...paidMetadata });
      return { id: String(result.insertedId) };
    } },
  }));
  function load(path) {
    if (imports.has(path)) return imports.get(path);
    if (!allow.has(path)) throw Error("미등록 모듈 " + path);
    if (!code.has(path)) {
      const source = readFileSync(new URL("../" + path + ".ts", import.meta.url), "utf8");
      code.set(path, ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText);
    }
    const exports = {};
    imports.set(path, exports);
    runInNewContext(code.get(path), {
      exports, require: id => load(id.startsWith(".") ? posix.join(posix.dirname(path), id) : id.replace(/^@\//, "")),
      Date, Buffer, Error, URL, Request, Response, URLSearchParams, Headers, setTimeout,
      process: { env: Object.freeze({ NICEPAY_CLIENT_KEY: pgKey, NICEPAY_SECRET_KEY: secret,
        ORDER_ACCESS_TOKEN_SECRET: secret, NICEPAY_APPROVE_API_BASE: "https://fixture.invalid" }) },
      fetch: () => { state.external++; blocked(); }, console: { log() {}, info() {}, warn() {}, error() {} },
    }, { filename: path });
    return exports;
  }
  return {
    admin: load(admin), stock: load("lib/product-stock-audit"), attempt: load(nice + "stringing-attempt"),
    slots: load(stringLib + "slotEngine"), payment: load("lib/payments/toss/session"),
    prepare: load(nice + "product-prepare"), approval: load(nice + "product-approval"),
    stringing: load("app/api/payments/nice/stringing/return/route"),
    checkout: load("app/api/payments/nice/return/route"), rental: load("app/api/payments/nice/rental/return/route"), pg,
  };
}

const sign = value => createHash("sha256").update(value + secret).digest("hex");
function product(fields = {}) {
  const _id = oid();
  return { _id, sku: "FIX-" + _id, name: "합성 상품", price: 15000, updatedAt: new Date(),
    sold: 2, inventory: { stock: 10, isSale: false, salePrice: 0 }, productRevision: 0, paymentGuardRevision: 0, ...fields };
}

function options() {
  const gauges = ["1.25", "1.30"];
  return {
    gaugeOptions: gauges, gaugeInventories: gauges.map(value => ({ value, stock: 5 })),
    colorInventories: [{ value: "red", stock: 10 }],
    variantInventories: gauges.map(gaugeValue => ({ colorValue: "red", gaugeValue, stock: 5 })),
  };
}

function fixture(docs, kind = "checkout") {
  const rental = kind === "rental";
  const flow = rental ? "rental_order" : "checkout_order";
  const items = docs.map((doc, i) => ({ kind: "product", productId: String(doc._id), quantity: 1,
    ...(doc.variantInventories ? { selectedGauge: i ? "1.30" : "1.25", selectedColor: "red" } : {}) }));
  if (kind === "integrated" || kind === "racket") items.unshift({ kind: "racket", productId: String(oid()), quantity: 1 });
  const amount = 15000;
  const payload = rental ? {
    racketId: String(oid()), days: 7, amount: { total: amount, fee: 10000, deposit: 5000 },
    stringing: docs.length ? { requested: true, stringId: String(docs[0]._id), selectedGauge: "1.25", selectedColor: "red" }
      : { requested: false },
  } : { items, ...(kind === "integrated" ? { stringingApplicationInput: { stringTypes: [String(docs[0]._id)] } } : {}) };
  const niceOrderId = String(oid());
  const row = { niceOrderId, provider: "nicepay", userId: null, amount, flowType: flow, status: "ready",
    expiresAt: new Date(Date.now() + 120000), nicePrepared: { orderId: niceOrderId, clientId: pgKey },
    [rental ? "rentalPayload" : "checkoutPayload"]: payload };
  return { row, input: { flow, userId: null, guestProof: sign(niceOrderId), payload, amount }, docs };
}

function stateFor(id) {
  return { id, initial: [], approvals: [], cancels: [], audit: [], external: 0, unverified: 0, orders: 0, open: new Set(),
    metrics: { writes: 0, conflicts: 0, duplicates: 0, callbacks: 0, retries: 0, commits: 0, aborts: 0, http409: 0 } };
}

function once(state, key, fn) {
  state[key] = async () => {
    delete state[key];
    await fn();
  };
}

// 원본 ClientSession을 그대로 전달한다. 최초 콜백의 쓰기 직전에만 상대 요청을 실행한다.
function observe(raw, state) {
  const metrics = state.metrics;
  function startSession(options) {
    const tx = raw.client.startSession(options);
    state.open.add(tx);
    const run = tx.withTransaction.bind(tx);
    const end = tx.endSession.bind(tx);
    tx.endSession = async (...args) => {
      await end(...args);
      state.open.delete(tx);
    };
    tx.withTransaction = async (callback, opts) => {
      let count = 0;
      const result = await run(session => {
        metrics.callbacks++;
        if (count++) metrics.retries++;
        return callback(session);
      }, opts);
      if (state.loseCommit) {
        state.loseCommit = false;
        throw Object.assign(Error("합성 커밋 응답 유실"), { hasErrorLabel: label => label === "UnknownTransactionCommitResult" });
      }
      return result;
    };
    return tx;
  }
  return {
    client: { startSession },
    collection(name) {
      const col = raw.collection(name);
      const update = col.updateOne.bind(col);
      col.updateOne = async (...args) => {
        if (name === "products") await state.beforeWrite?.();
        const result = await update(...args);
        if (name === "products" && args[1].$inc?.paymentGuardRevision && result.modifiedCount) metrics.writes++;
        return result;
      };
      if (name === "stringing_visit_slot_guards") {
        const insert = col.insertOne.bind(col);
        col.insertOne = async (...args) => {
          const result = await insert(...args);
          await state.visit?.();
          return result;
        };
      }
      return col;
    },
  };
}

async function crossExpiry(row) {
  const remaining = row.expiresAt.getTime() - Date.now();
  assert.ok(remaining > 0 && remaining <= 5000);
  await delay(remaining + 1);
  assert.ok(Date.now() >= row.expiresAt.getTime());
}

function context(raw, state) {
  const db = observe(raw, state);
  const api = services(db, state);
  const products = raw.collection("products");
  const payments = raw.collection(sessions);
  const slots = raw.collection(intents);
  const read = doc => products.findOne({ _id: doc._id });
  const payment = row => payments.findOne({ niceOrderId: row.niceOrderId });
  const slot = row => slots.findOne({ _id: row.nicePurchaseIntent.scope });
  async function seed(doc = product()) {
    state.initial.push({ revision: doc.productRevision ?? null, guard: doc.paymentGuardRevision ?? null, stock: doc.inventory.stock });
    await products.insertOne(doc);
    return doc;
  }
  async function prepare(data) {
    assert.ok(await api.prepare.saveNicePreparation(db, data.input, data.row, data.docs));
    const saved = await payment(data.row);
    assert.equal(saved.status, "ready");
    assert.equal((await slot(saved)).state, "ready");
    return saved;
  }
  async function send(doc, method = "DELETE", fields = {}) {
    const response = await api.admin[method](new Request("https://fixture.invalid/product", {
      method, body: JSON.stringify({ name: "수정", price: 15000, inventory: { stock: 10 },
        expectedRevision: doc.productRevision ?? 0, ...fields }),
    }), { params: Promise.resolve({ id: String(doc._id) }) });
    if (response.status === 409) state.metrics.http409++;
    return response.status;
  }
  async function claim(row) {
    const tid = "test" + row.niceOrderId;
    const result = await api.approval.claimProductApproval(db, row, tid);
    if (result.kind === "claimed") {
      assert.equal((await payment(row)).status, "processing");
      const current = await slot(row);
      assert.equal(current.state, "claimed");
      assert.ok(current.claim.sessionId.equals(row._id));
      assert.equal(current.claim.tid, tid);
      await api.pg.approveNicePaymentByTid({ tid, amount: row.amount });
    }
    return result.kind;
  }
  async function callback(row) {
    const body = new URLSearchParams({ authResultCode: "0000", clientId: pgKey, orderId: row.niceOrderId,
      tid: "test" + row.niceOrderId, authToken: "fixture", amount: String(row.amount),
      signature: sign("fixture" + pgKey + row.amount) });
    const target = { checkout_order: api.checkout, rental_order: api.rental, stringing_application: api.stringing }[row.flowType];
    const res = await target.POST(new Request("https://fixture.invalid/return", { method: "POST", body }));
    assert.equal(res.status, 303);
    return new URL(res.headers.get("location"));
  }
  const snapshot = async () => {
    const rows = {};
    for (const name of collections) rows[name] = await raw.collection(name).find().sort({ _id: 1 }).toArray();
    return rows;
  };
  async function unchanged(fn) {
    const before = await snapshot();
    const count = state.approvals.length;
    await fn();
    assert.deepEqual(await snapshot(), before);
    assert.equal(state.approvals.length, count);
  }
  async function stock(doc, change) {
    const result = await api.stock.updateProductStockWithAudit(db, {
      reason: change < 0 ? "order_created" : "order_canceled", mode: "automatic", operationId: String(oid()),
    }, { _id: doc._id, "inventory.stock": { $gte: 2 } }, { $inc: { "inventory.stock": change, sold: -change } });
    assert.equal(result.modifiedCount, 1);
  }
  return { raw, state, api, products, payments, slots, read, payment, slot, seed, prepare, send, claim, callback, unchanged, stock };
}

// 첫 작업의 스냅샷을 연 상태에서 두 번째 작업이 실제로 커밋된다.
// 독립 세션을 사용하고 각 작업을 끝까지 await하므로 정리 시 미완료 분기가 없다.
async function overlap(state, first, second) {
  let winner;
  const conflicts = state.metrics.conflicts;
  const retries = state.metrics.retries;
  once(state, "beforeWrite", async () => {
    winner = await second();
  });
  const loser = await first();
  assert.ok(!state.beforeWrite);
  assert.ok(state.metrics.conflicts > conflicts && state.metrics.retries > retries, "실제 쓰기 충돌 또는 재시도 미관찰");
  return [winner, loser];
}

async function revisions(c, restore) {
  const p = await c.read(await c.seed());
  await c.stock(p, -2);
  assert.equal((await c.read(p)).inventory.stock, 8);
  if (restore) await c.stock(p, 2);
  const saved = await c.read(p);
  assert.equal(saved.inventory.stock, restore ? 10 : 8);
  assert.equal(saved.productRevision, restore ? 2 : 1);
  await c.unchanged(async () => assert.equal(await c.send(p, "PUT"), 409));
}

async function protect(c, docs, kind) {
  const original = await c.read(docs[0]);
  const row = await c.prepare(fixture(docs, kind));
  assert.deepEqual(await c.read(original), { ...original, paymentGuardRevision: original.paymentGuardRevision + 1 });
  assert.equal(await c.claim(row), "claimed");
  assert.deepEqual(await c.read(original), { ...original, paymentGuardRevision: original.paymentGuardRevision + 2 });
  assert.equal(c.state.approvals.length, 1);
  return row;
}

async function completed(c, row) {
  const saved = await c.payment(row);
  assert.equal(saved.status, "approved");
  assert.equal(saved.niceApprovalEvidence.resultCode, "0000");
  assert.equal(saved.confirmedPaymentSummary.totalAmount, row.amount);
  assert.equal((await c.slot(row)).state, "completed");
  const result = await c.callback(row);
  assert.equal(result.searchParams.get("orderId"), saved.mongoOrderId);
  assert.equal(c.state.approvals.length, 1);
  assert.equal(c.state.orders, 1);
  assert.equal(await c.raw.collection("orders").countDocuments(), 1);
}

async function standalone(c, visit) {
  const p = await c.seed();
  const id = oid();
  const appId = oid();
  const row = { ...fixture([]).row, _id: id, flowType: "stringing_application", applicationId: String(appId),
    stringingAttemptId: String(id), expiresAt: new Date(Date.now() + (visit ? 3000 : 120000)) };
  delete row.checkoutPayload;
  const details = { stringTypes: [visit ? "custom" : String(p._id)] };
  if (visit) {
    const date = new Date(Date.now() + 7 * 86400000);
    while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
    details.preferredDate = date.toISOString().slice(0, 10);
    details.preferredTime = c.api.slots.generateAllTimesForDay(c.api.slots.resolveDaySchedule(null, details.preferredDate))[0];
    once(c.state, "visit", () => crossExpiry(row));
  } else await c.stock(p, -1);
  const attempt = { id: String(id), orderId: row.niceOrderId, status: "ready", amount: row.amount, expiresAt: row.expiresAt };
  const app = { _id: appId, status: "접수완료", paymentMethod: "nicepay", paymentStatus: "결제대기",
    servicePaid: false, paymentInfo: { provider: "nicepay", status: "ready" }, totalPrice: row.amount,
    collectionMethod: visit ? "visit" : "self_ship", stringDetails: details, nicePaymentAttempt: attempt };
  assert.ok(c.api.attempt.canStartStringingNiceAttempt(app));
  await c.raw.collection("stringing_applications").insertOne(app);
  await c.payments.insertOne(row);
  if (!visit) assert.equal(await c.send(await c.read(p)), 409);
  const before = await c.read(p);
  const count = c.state.approvals.length;
  await c.callback(row);
  assert.equal((await c.payment(row)).status, visit ? "expired" : "approved");
  assert.equal(c.state.approvals.length, count + Number(!visit));
  assert.deepEqual(await c.read(p), before);
  assert.ok(!c.state.visit);
  assert.equal((await c.raw.collection("stringing_applications").findOne({ _id: appId })).servicePaid, !visit);
}

const cases = [
  ["M01", async c => {
    const p = await c.seed();
    const edit = (name, price) => c.send(p, "PUT", { name, price });
    assert.deepEqual(await overlap(c.state, () => edit("후행", 11000), () => edit("선행", 12000)), [200, 409]);
    const doc = await c.read(p);
    assert.deepEqual([doc.productRevision, doc.name, doc.price], [1, "선행", 12000]);
  }],
  ["M02", c => revisions(c, false)],
  ["M03", c => revisions(c, true)],
  ["M04", async c => {
    const p = await c.seed();
    let saved;
    const results = await overlap(c.state, () => c.send(p), async () => {
      const status = await c.send(p);
      saved = await c.read(p);
      return status;
    });
    assert.deepEqual(results, [200, 409]);
    assert.ok(saved.isDeleted && saved.deletedAt instanceof Date && saved.productRevision === 1);
    assert.deepEqual(await c.read(p), saved);
    assert.deepEqual(c.state.audit, ["product.delete"]);
  }],
  ["M05", async c => {
    const p = await c.seed();
    await c.prepare(fixture([p]));
    assert.equal((await c.read(p)).paymentGuardRevision, 1);
    await c.unchanged(async () => assert.equal(await c.send(p), 409));
  }],
  ["M06", async c => {
    const p = await c.seed();
    const data = fixture([p]);
    assert.equal(await c.send(p), 200);
    await c.unchanged(() => assert.rejects(c.prepare(data), c.api.prepare.ProductUnavailable));
  }],
  ["M07", async c => {
    const p = await c.seed();
    await protect(c, [p], "integrated");
    await c.unchanged(async () => assert.equal(await c.send(p), 409));
  }],
  ["M08", async c => {
    const p = await c.seed();
    const data = fixture([p]);
    data.row.expiresAt = new Date(Date.now() + 2000);
    const row = await c.prepare(data);
    await crossExpiry(row);
    assert.equal(await c.send(p), 200);
    await c.unchanged(async () => assert.equal(await c.claim(row), "conflict"));
  }],
  ["M09", async c => {
    const row = await protect(c, [await c.seed()]);
    assert.equal(c.state.approvals[0].amount, row.amount);
  }],
  ["M10", async c => {
    const now = Date.now();
    assert.equal(c.api.approval.approvalWindow({ expiresAt: new Date(now) }, now), "expired");
    assert.equal(c.api.approval.approvalWindow({ expiresAt: new Date(NaN) }), "invalid");
    for (const expiresAt of [new Date(now - 1), undefined, "invalid"]) {
      const data = fixture([await c.seed()]);
      if (expiresAt === undefined) delete data.row.expiresAt;
      else data.row.expiresAt = expiresAt;
      const row = await c.prepare(data);
      await c.unchanged(async () => assert.equal(await c.claim(row), "conflict"));
    }
  }],
  ["M11", async c => {
    const p = await c.seed();
    const data = fixture([p]);
    data.row.expiresAt = new Date(Date.now() + 2500);
    const row = await c.prepare(data);
    const before = await c.read(p);
    const slot = await c.slot(row);
    const [, result] = await overlap(c.state, () => c.claim(row), async () => {
      await c.products.updateOne({ _id: p._id }, { $set: { description: "동시 변경" } });
      await crossExpiry(row);
    });
    assert.equal(result, "conflict");
    assert.deepEqual(await c.read(p), { ...before, description: "동시 변경" });
    assert.deepEqual(await c.payment(row), row);
    assert.deepEqual(await c.slot(row), slot);
  }],
  ["M12", async c => {
    const docs = [await c.seed(), await c.seed()].sort((a, b) => String(a._id).localeCompare(String(b._id)));
    const row = await c.prepare(fixture(docs));
    await c.products.updateOne({ _id: docs[1]._id }, { $set: { isVisible: false } });
    await c.unchanged(async () => assert.equal(await c.claim(row), "product"));
    assert.equal(c.state.metrics.writes, 3);
  }],
  ["M13", async c => {
    const p = await c.seed(product(options()));
    await protect(c, [p, p]);
    assert.equal(c.state.metrics.writes, 2);
  }],
  ["M14", async c => {
    for (const fields of [{ revision: "other" }, { state: "claimed", claim: { sessionId: oid(), tid: "other" } }]) {
      const row = await c.prepare(fixture([await c.seed()]));
      await c.slots.updateOne({ _id: row.nicePurchaseIntent.scope }, { $set: fields });
      const n = c.state.metrics.writes;
      await c.unchanged(async () => assert.equal(await c.claim(row), "conflict"));
      assert.equal(c.state.metrics.writes, n + 1);
    }
  }],
  ["M15", async c => {
    const row = await c.prepare(fixture([await c.seed()]));
    const urls = await overlap(c.state, () => c.callback(row), () => c.callback(row));
    await completed(c, row);
    for (const url of urls) assert.equal(url.searchParams.get("orderId"), (await c.payment(row)).mongoOrderId);
  }],
  ["M16", async c => {
    const p = await c.seed();
    const row = await c.prepare(fixture([p]));
    c.state.loseCommit = true;
    assert.equal(await c.claim(row), "unknown");
    assert.equal((await c.read(p)).paymentGuardRevision, 2);
    assert.equal((await c.payment(row)).status, "processing");
    assert.equal((await c.slot(row)).state, "claimed");
    await c.unchanged(async () => assert.equal(await c.claim(row), "conflict"));
  }],
  ["M17", async c => {
    const p = await c.seed();
    const row = await c.prepare(fixture([p]));
    c.state.lost = true;
    await c.callback(row);
    await c.payments.updateOne({ _id: row._id }, { $set: { expiresAt: new Date(0) } });
    assert.equal((await c.payment(row)).status, "processing");
    assert.equal(c.state.approvals.length, 1);
    await c.unchanged(async () => {
      assert.equal(await c.send(p), 409);
      await c.callback(row);
    });
    for (const status of ["failed", "succeeded"]) {
      const other = await c.seed();
      const canceled = fixture([other]).row;
      await c.payments.insertOne({ ...canceled, status: "approve_succeeded_auto_cancel_" + status,
        niceAutoCancel: { status, resultCode: status === "succeeded" ? "0000" : "9999" } });
      assert.equal(await c.send(other), status === "succeeded" ? 200 : 409);
    }
  }],
  ["M18", async c => {
    const row = await c.prepare(fixture([await c.seed()]));
    await c.callback(row);
    await completed(c, row);
  }],
  ["M19", async c => {
    for (const change of [{ isDeleted: true }, { variantInventories: [{ gaugeValue: "other" }] }, { "inventory.stock": 0 }]) {
      const p = await c.seed(product(options()));
      const row = await c.prepare(fixture([p], "rental"));
      await c.products.updateOne({ _id: p._id }, { $set: change });
      await c.unchanged(async () => assert.equal(await c.claim(row), "product"));
    }
    for (const linked of [true, false]) {
      const p = await c.seed(product(options()));
      const row = await c.prepare(fixture(linked ? [p] : [], "rental"));
      if (linked) {
        const [url, status] = await overlap(c.state, () => c.send(p), () => c.callback(row));
        assert.equal(status, 409);
        assert.equal(url.pathname, "/rentals/success");
      } else await c.callback(row);
      const saved = await c.payment(row);
      assert.equal(saved.status, "approved");
      assert.equal(saved.confirmedPaymentSummary.totalAmount, row.amount);
      assert.equal((await c.read(p)).paymentGuardRevision, linked ? 2 : 0);
    }
    assert.equal(c.state.approvals.length, 2);
  }],
  ["M20", async c => {
    await standalone(c, false);
    await standalone(c, true);
  }],
  ["M21", async c => {
    const p = product();
    delete p.productRevision;
    delete p.paymentGuardRevision;
    await c.seed(p);
    await c.prepare(fixture([p]));
    assert.equal((await c.read(p)).paymentGuardRevision, 1);
    assert.equal(await c.send(p, "PUT"), 200);
    assert.equal((await c.read(p)).productRevision, 1);
    for (const value of [-1, "1", 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      const bad = await c.seed(product({ productRevision: value, paymentGuardRevision: value }));
      await c.unchanged(async () => {
        assert.equal(await c.send({ ...bad, productRevision: 0 }, "PUT"), 409);
        await assert.rejects(c.prepare(fixture([bad])), c.api.prepare.ProductUnavailable);
      });
    }
  }],
  ["M22", async c => {
    for (const kind of ["checkout", "rental", "racket"]) {
      const p = await c.seed(product(options()));
      const data = fixture(kind === "racket" ? [] : [p], kind);
      if (kind === "checkout") data.input.payload.items[0].productId = p._id;
      const row = await c.prepare(data);
      await c.payments.updateOne({ _id: row._id }, { $unset: { guardedProductIds: "" } });
      assert.equal(await c.claim(await c.payment(row)), "claimed");
    }
    const missing = await c.prepare(fixture([await c.seed()]));
    await c.payments.updateOne({ _id: missing._id }, { $unset: { guardedProductIds: "", "checkoutPayload.items.0.productId": "" } });
    await c.unchanged(async () => assert.equal(await c.claim(missing), "product"));
    const row = await c.prepare(fixture([await c.seed()]));
    await c.payments.updateOne({ _id: row._id }, { $set: { guardedProductIds: [oid()] } });
    await c.unchanged(async () => assert.equal(await c.claim(row), "conflict"));
  }],
  ["M23", async c => {
    await protect(c, [await c.seed(product({ ...options(), productRevision: 8, paymentGuardRevision: 3,
      inventory: { stock: 10, isSale: true, salePrice: 12000 } }))]);
  }],
  ["M24", owner => owner.clean()],
];

async function selfCheck() {
  const host = address({ B03_LOCAL_PORT: "37018" });
  const name = newName();
  const hello = { setName: replica, isWritablePrimary: true, primary: host, me: host, hosts: [host],
    logicalSessionTimeoutMinutes: 30, maxWireVersion: 13 };
  const reject = value => assert.throws(() => address({ B03_LOCAL_PORT: value }));
  let drops = 0;
  const fake = (reply, rows = []) => ({
    databaseName: name, command: async () => reply, listCollections: () => ({ toArray: async () => rows }),
    dropDatabase: async () => { drops++; },
  });
  const state = stateFor("self");
  const checks = [
    () => assert.throws(() => mode([])),
    () => assert.throws(() => mode(["--other"])),
    () => assert.throws(() => mode(["--self-check", "--isolated-local"])),
    () => reject(undefined),
    () => [" 37018", "37018x", "3.7", "-1", "0"].forEach(reject),
    () => reject("27017"),
    () => reject("65536"),
    () => ["mongodb://fixture.invalid", "mongodb+srv://fixture.invalid"].forEach(reject),
    () => assert.throws(() => address({ SP03B03_LOCAL_PORT: "37018", MONGODB_URI: "fixture" })),
    () => validName(name),
    () => assert.notEqual(name, newName()),
    async () => {
      for (const bad of ["admin", "config", "local", "test", "adm07b03_abc", name + "x"]) {
        const owner = ownership({ ...fake(hello), databaseName: bad }, bad, host);
        await assert.rejects(owner.acquire());
        assert.equal(await owner.clean(), false);
      }
      assert.equal(drops, 0);
    },
    async () => {
      const owner = ownership(fake({}), name, host);
      await assert.rejects(owner.acquire());
      assert.equal(await owner.clean(), false);
      assert.equal(drops, 0);
    },
    async () => {
      const owner = ownership(fake(hello, [{}]), name, host);
      await assert.rejects(owner.acquire());
      assert.equal(await owner.clean(), false);
      assert.equal(drops, 0);
    },
    () => assert.throws(() => verify({ ...hello, setName: "other" }, host)),
    () => assert.throws(() => verify({ ...hello, isWritablePrimary: false }, host)),
    () => {
      verify(hello, host);
      for (const key of ["hosts", "passives", "arbiters"]) assert.throws(() => verify({ ...hello, [key]: ["fixture.invalid"] }, host));
    },
    () => {
      const p = product(options());
      const data = fixture([p]);
      assert.equal(data.row.checkoutPayload.items[0].productId, String(p._id));
      assert.equal(data.row.status, "ready");
      assert.equal(fixture([p], "rental").row.rentalPayload.stringing.stringId, String(p._id));
    },
    async () => {
      const request = { tid: "testfixture", amount: 15000 };
      assert.equal((await fakePg(state).approveNicePaymentByTid(request)).orderId, "fixture");
      assert.deepEqual(state.approvals, [request]);
    },
    () => {
      assert.throws(blocked, /외부 호출 금지/);
      assert.ok(!allow.has("lib/mongodb") && !allow.has("lib/payments/nice/server"));
    },
    () => assert.equal(connections, 0),
    () => assert.deepEqual(cases.map(([id]) => id), Array.from({ length: 24 }, (_, i) => "M" + String(i + 1).padStart(2, "0"))),
    () => {
      const api = services(Object.freeze({}), state);
      for (const fn of [api.admin.PUT, api.admin.DELETE, api.stock.updateProductStockWithAudit,
        api.approval.claimProductApproval, api.prepare.saveNicePreparation, api.checkout.POST, api.rental.POST,
        api.stringing.POST, api.attempt.checkStringingNiceVisit, api.payment.ensureTossPaymentSessionIndexes]) {
        assert.equal(typeof fn, "function");
      }
      assert.equal(state.external + connections, 0);
    },
    () => {
      assert.ok(![...coreContractFiles, ...advisoryContractFiles].includes(basename(filename)));
      assert.ok(!basename(filename).endsWith(".test.mjs"));
      assert.equal(shouldRun(filename, "child-v8"), false);
    },
  ];
  for (const [index, check] of checks.entries()) {
    const label = "S" + String(index + 1).padStart(2, "0");
    try { await check(); } catch (error) {
      console.error(label, "실패", error.message.startsWith("미등록 모듈 ") ? error.message : error.name);
      throw error;
    }
    console.log(label, "통과");
  }
  assert.equal(connections, 0);
  console.log("실제 MongoDB 검증 미실행");
}

async function summary(db) {
  const products = await db.collection("products").find().sort({ _id: 1 }).toArray();
  return {
    products: products.map(p => ({ deleted: !!p.isDeleted, revision: p.productRevision ?? null,
      guard: p.paymentGuardRevision ?? null, stock: p.inventory.stock })),
    payments: (await db.collection(sessions).find().toArray()).map(row => row.status),
    intents: (await db.collection(intents).find().toArray()).map(row => row.state),
  };
}

async function isolated(host) {
  const name = newName();
  validName(name);
  const { MongoClient } = await import("mongodb");
  const client = new MongoClient("mongodb://" + host + "/" + name, {
    directConnection: true, replicaSet: replica, readPreference: "primary", tls: false,
    serverSelectionTimeoutMS: 6000, connectTimeoutMS: 5000, socketTimeoutMS: 15000,
    monitorCommands: true, mongodbLogComponentSeverities: { default: "off" }, mongodbLogPath: { write() {} },
  });
  const db = client.db(name);
  const owner = ownership(db, name, host);
  let current;
  function record(code) {
    if (!current) return;
    if (code === 112) current.metrics.conflicts++;
    if (code === 11000) current.metrics.duplicates++;
  }
  client.on("commandFailed", event => record(event.failure?.code));
  client.on("commandSucceeded", ({ commandName, reply }) => {
    for (const error of reply.writeErrors ?? []) record(error.code);
    if (!current || !reply.ok || reply.writeConcernError) return;
    if (commandName === "commitTransaction") current.metrics.commits++;
    if (commandName === "abortTransaction") current.metrics.aborts++;
  });
  try {
    connections++;
    await client.connect();
    await owner.acquire();
    console.log("격리 확인", { name, replica, version: (await db.command({ buildInfo: 1 })).version });
    for (const collection of collections) await db.createCollection(collection);
    await services(db, stateFor("indexes")).payment.ensureTossPaymentSessionIndexes(db);
    for (const collection of ["orders", "rental_orders"]) {
      await db.collection(collection).createIndex({ idemKey: 1 }, { unique: true, sparse: true });
    }
    for (const [id, exercise] of cases.slice(0, -1)) {
      for (const collection of collections) await db.collection(collection).deleteMany({});
      current = stateFor(id);
      const started = Date.now();
      let passed = false;
      try {
        await exercise(context(db, current));
        assert.equal(current.open.size, 0);
        assert.equal(current.external + current.unverified + current.cancels.length, 0);
        if (!["M07", "M09", "M13", "M15", "M17", "M18", "M19", "M20", "M22", "M23"].includes(id)) {
          assert.equal(current.approvals.length, 0);
        }
        assert.ok(current.metrics.callbacks > 0);
        passed = true;
      } finally {
        for (const session of current.open) await session.endSession();
        console.log(id, { passed, initial: current.initial, ms: Date.now() - started, ...current.metrics, approvals: current.approvals.length,
          cancels: current.cancels.length, orders: current.orders, audits: current.audit.length, ...await summary(db) });
        current = undefined;
      }
    }
  } finally {
    const start = Date.now();
    let cleaned = false;
    try {
      cleaned = await cases.at(-1)[1](owner);
      assert.ok(cleaned);
    } finally {
      await client.close();
      console.log("M24", { cleaned, remaining: cleaned ? 0 : null, closed: true, ms: Date.now() - start });
    }
  }
}

function shouldRun(entry, testContext) {
  return entry === filename && !testContext;
}

if (shouldRun(process.argv[1], process.env.NODE_TEST_CONTEXT)) {
  try {
    const selected = mode(process.argv.slice(2));
    console.log(selected, process.version);
    if (selected === "--self-check") await selfCheck();
    else await isolated(address({ B03_LOCAL_PORT: process.env.B03_LOCAL_PORT }));
  } catch {
    console.error("격리 검증 실패");
    process.exitCode = 1;
  }
}
