import { AsyncLocalStorage } from "node:async_hooks";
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
const scope = new AsyncLocalStorage();
const stages = new Set(["실행 인자", "전용 포트", "MongoDB 연결", "복제 세트", "Primary", "DB 소유권",
  "기존 컬렉션", "서비스 모듈", "합성 데이터", "MongoDB 쿼리", "HTTP 응답", "업무 상태", "쓰기 충돌 미관찰",
  "재시도 미관찰", "승인 호출 횟수", "경합 시간 초과", "만료 준비", "진입 전 만료", "만료 대기 시간 초과",
  "서버 시각", "시각 차이 초과", "롤백 검증", "외부 호출", "잔여 세션", "DB 정리", "클라이언트 종료", "세션 종료",
  "커밋 응답 유실", "모의 결제", "실행 환경"]);
class CheckError extends Error {
  constructor(stage, uncertain = false, cause) {
    super(stage, { cause });
    this.stage = stage;
    this.uncertain = uncertain;
  }
}
function requireCheck(condition, stage, uncertain = false) {
  if (!condition) throw new CheckError(stage, uncertain);
}
function diagnose(error, fallback) {
  const source = error instanceof CheckError ? error.cause : error;
  const mongo = [50, 91, 112, 251, 11000].includes(source?.code) ? source.code : undefined;
  const stage = error instanceof CheckError ? error.stage : mongo && fallback === "업무 상태" ? "MongoDB 쿼리" : fallback;
  return {
    stage: stages.has(stage) ? stage : "실행 환경",
    type: ["AssertionError", "MongoServerError", "MongoNetworkError", "MongoServerSelectionError", "TypeError"].includes(source?.name)
      ? source.name : "Error",
    http: error instanceof CheckError && error.stage === "HTTP 응답" ? error.http : undefined,
    mongo, labels: ["TransientTransactionError", "UnknownTransactionCommitResult"].filter(label =>
      Array.isArray(source?.errorLabels) && source.errorLabels.includes(label)),
  };
}
function http(actual, expected) {
  if (actual !== expected) {
    const error = new CheckError("HTTP 응답");
    error.http = { expected, actual: Number.isInteger(actual) && actual >= 100 && actual <= 599 ? actual : null };
    throw error;
  }
}
function phase(stage, fn) {
  try { return fn(); } catch (error) { throw new CheckError(stage, false, error); }
}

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
  requireCheck(hello.setName === replica, "복제 세트");
  requireCheck(hello.isWritablePrimary === true, "Primary");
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
    const hello = await db.command({ hello: 1 });
    requireCheck(hello.isWritablePrimary === true, "Primary");
    phase("복제 세트", () => verify(hello, host));
  }
  return {
    async acquire() {
      await check();
      requireCheck((await db.listCollections({}, { nameOnly: true }).toArray()).length === 0, "기존 컬렉션");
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
    requireCheck(allow.has(path), "서비스 모듈");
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
    if (path === nice + "stringing-attempt") {
      const checkVisit = exports.checkStringingNiceVisit;
      exports.checkStringingNiceVisit = async (...args) => {
        if (!state.visit) return checkVisit(...args);
        await state.enterVisit();
        await checkVisit(...args);
        await state.visit();
      };
    }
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
    clock: [], metrics: { injected: 0, writes: 0, conflicts: 0, duplicates: 0, callbacks: 0, retries: 0, commits: 0, aborts: 0, http409: 0 } };
}

function once(state, key, fn) {
  state[key] = async () => {
    delete state[key];
    try { await fn(); } catch (error) { state.hookError ??= error; throw error; }
  };
}

// 원본 ClientSession을 그대로 전달한다. 최초 콜백의 쓰기 직전에만 상대 요청을 실행한다.
function injectLoss(state, result) {
  const target = state.loseCommit;
  const row = result?.payment;
  if (!target || result?.kind !== "claimed" || row?.status !== "processing" ||
      row.niceOrderId !== target.niceOrderId || row.flowType !== target.flowType ||
      row.paymentKey !== "test" + target.niceOrderId || !target._id.equals(row._id)) return;
  delete state.loseCommit;
  state.metrics.injected++;
  throw Object.assign(Error("합성 커밋 응답 유실"), { hasErrorLabel: label => label === "UnknownTransactionCommitResult" });
}

function observe(raw, state) {
  const metrics = state.metrics;
  function startSession(options) {
    const tx = raw.client.startSession(options);
    state.open.add(tx);
    const request = scope.getStore();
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
        if (count++) {
          metrics.retries++;
          if (request?.target === tx) request.retried = true;
        }
        return callback(session);
      }, opts);
      injectLoss(state, result);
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
        const request = scope.getStore();
        const target = name === "products" && isWaiting(state, request);
        if (target) {
          request.target = args[2]?.session;
          assert.ok(request.target?.inTransaction());
          await state.beforeWrite?.();
        }
        const result = await update(...args).catch(error => {
          if (target && error.code === 112) request.conflicted = true;
          throw error;
        });
        if (name === "products" && args[1].$inc?.paymentGuardRevision && result.modifiedCount) metrics.writes++;
        return result;
      };

      return col;
    },
  };
}

const tolerance = 1000;
const waitLimit = 12000;
function clockSample(start, end, server) {
  requireCheck(server instanceof Date && Number.isFinite(server.getTime()), "서버 시각", true);
  const skew = Math.round(server.getTime() - (start + end) / 2);
  requireCheck(Math.abs(skew) <= tolerance && end - start <= tolerance, "시각 차이 초과", true);
  return { skew, earliest: Math.min(start, server.getTime()), latest: Math.max(end, server.getTime()) };
}
async function sample(c, point) {
  const start = Date.now();
  const hello = await c.raw.command({ hello: 1 }).catch(error => { throw new CheckError("서버 시각", true, error); });
  const time = clockSample(start, Date.now(), hello.localTime);
  c.state.clock.push({ point, skewMs: time.skew });
  return time;
}
function validAt(time, end) {
  requireCheck(time.latest < end, "진입 전 만료", true);
}
async function deadline(c) {
  return new Date((await sample(c, "설정")).latest + 6000);
}
async function timedReady(c, p) {
  const row = await c.prepare(fixture([p]));
  const expiresAt = await deadline(c);
  const saved = await c.payments.findOneAndUpdate({ _id: row._id, status: "ready" },
    { $set: { expiresAt } }, { returnDocument: "after" });
  requireCheck(saved?.expiresAt.getTime() === expiresAt.getTime(), "만료 준비");
  validAt(await sample(c, "선점 전"), expiresAt.getTime());
  return saved;
}
function waitForBoundary(time, end, elapsed) {
  requireCheck(elapsed <= waitLimit, "만료 대기 시간 초과", true);
  return Math.max(0, end - time.earliest);
}
async function crossExpiry(c, row) {
  const end = row.expiresAt.getTime();
  const start = performance.now();
  let time = await sample(c, "진입");
  validAt(time, end);
  for (let i = 0; i < 5; i++) {
    const remaining = waitForBoundary(time, end, performance.now() - start);
    if (!remaining) return;
    requireCheck(remaining <= waitLimit, "만료 대기 시간 초과", true);
    await delay(remaining + 5);
    time = await sample(c, "만료 확인");
  }
  requireCheck(waitForBoundary(time, end, performance.now() - start) === 0, "만료 대기 시간 초과", true);
}

function handler(api, row) {
  return { checkout_order: api.checkout, rental_order: api.rental, stringing_application: api.stringing }[row.flowType];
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
    state.initial.push([doc.productRevision, doc.paymentGuardRevision, doc.inventory.stock].map(n => Number.isSafeInteger(n) ? n : null));
    await products.insertOne(doc).catch(error => { throw new CheckError("합성 데이터", false, error); });
    return doc;
  }
  async function prepare(data) {
    requireCheck(await api.prepare.saveNicePreparation(db, data.input, data.row, data.docs), "합성 데이터");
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
    if (![200, 409].includes(response.status)) http(response.status, 200);
    if (response.status === 409) state.metrics.http409++;
    return response.status;
  }
  async function claim(row) {
    const tid = "test" + row.niceOrderId;
    const result = await api.approval.claimProductApproval(db, row, tid);
    if (state.hookError) throw state.hookError;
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
    const target = handler(api, row);
    const res = await target.POST(new Request("https://fixture.invalid/return", { method: "POST", body }));
    http(res.status, 303);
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
    const after = await snapshot();
    phase("롤백 검증", () => assert.deepEqual(after, before));
    requireCheck(state.approvals.length === count, "승인 호출 횟수");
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
function isWaiting(state, request) {
  return !!request && request === state.waiting;
}
function observed(request, conflicts, retries) {
  requireCheck(request.conflicted && conflicts > 0, "쓰기 충돌 미관찰", true);
  requireCheck(request.retried && retries > 0, "재시도 미관찰", true);
}
async function overlap(state, first, second) {
  const request = {};
  const { conflicts, retries } = state.metrics;
  let winner;
  let pending;
  state.waiting = request;
  once(state, "beforeWrite", async () => {
    delete state.waiting;
    let timer;
    try {
      pending = Promise.resolve(scope.run({}, second));
      winner = await Promise.race([pending, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new CheckError("경합 시간 초과", true)), 20000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  });
  try {
    const loser = await scope.run(request, first);
    if (state.beforeWrite && ["M08-A", "M11"].includes(state.id)) throw new CheckError("만료 준비", true);
    if (state.hookError) throw state.hookError;
    observed(request, state.metrics.conflicts - conflicts, state.metrics.retries - retries);
    return [winner, loser];
  } finally {
    delete state.beforeWrite;
    delete state.waiting;
    // 시간 초과 시 먼저 원래 트랜잭션을 중단하고 상대 요청의 종료까지 확인한다.
    if (pending) await Promise.allSettled([pending]);
  }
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
    stringingAttemptId: String(id), expiresAt: new Date(Date.now() + 120000) };
  delete row.checkoutPayload;
  const details = { stringTypes: [visit ? "custom" : String(p._id)] };
  if (visit) {
    const date = new Date(Date.now() + 7 * 86400000);
    while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
    details.preferredDate = date.toISOString().slice(0, 10);
    details.preferredTime = c.api.slots.generateAllTimesForDay(c.api.slots.resolveDaySchedule(null, details.preferredDate))[0];
    once(c.state, "enterVisit", async () => validAt(await sample(c, "예약 진입"), row.expiresAt.getTime()));
    once(c.state, "visit", () => crossExpiry(c, row));
  } else await c.stock(p, -1);
  if (visit) row.expiresAt = await deadline(c);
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
  requireCheck(!c.state.visit && !c.state.enterVisit, "진입 전 만료", true);
  if (visit) {
    const stored = await c.raw.collection("stringing_applications").findOne({ _id: appId });
    assert.equal(stored.nicePaymentAttempt.status, "expired");
    assert.equal(stored.nicePaymentAttempt.id, attempt.id);
    assert.equal(stored.nicePaymentAttempt.tid, undefined);
    assert.equal(await c.raw.collection("stringing_visit_slot_guards").countDocuments({
      date: details.preferredDate, time: details.preferredTime,
    }), 1);
  }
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
    const row = await timedReady(c, p);
    await crossExpiry(c, row);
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
    const row = await timedReady(c, p);
    const before = await c.read(p);
    const slot = await c.slot(row);
    const [, result] = await overlap(c.state, () => c.claim(row), async () => {
      validAt(await sample(c, "상품 쓰기 전"), row.expiresAt.getTime());
      await c.products.updateOne({ _id: p._id }, { $set: { description: "동시 변경" } });
      await crossExpiry(c, row);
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
    c.state.loseCommit = row;
    assert.equal(await c.claim(row), "unknown");
    assert.equal(c.state.metrics.injected, 1);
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

async function claimed(c, row) {
  const saved = await c.payment(row);
  const slot = await c.slot(row);
  assert.equal(saved.status, "processing");
  assert.equal(saved.paymentKey, "test" + row.niceOrderId);
  assert.equal(saved.amount, row.amount);
  assert.equal(slot.state, "claimed");
  assert.equal(slot.revision, row.nicePurchaseIntent.revision);
  assert.ok(slot.claim.sessionId.equals(row._id));
  assert.equal(slot.claim.orderId, row.niceOrderId);
  assert.equal(slot.claim.tid, saved.paymentKey);
  assert.deepEqual(saved.rentalPayload, row.rentalPayload);
}

async function protectedRace(c, kind) {
  const p = await c.seed();
  const data = fixture([p], kind);
  const row = await c.prepare(data);
  if (kind === "integrated") {
    const { items, stringingApplicationInput } = row.checkoutPayload;
    assert.equal(items[0].kind, "racket");
    assert.notEqual(items[0].productId, String(p._id));
    assert.equal(items[1].productId, String(p._id));
    assert.deepEqual(stringingApplicationInput.stringTypes, [String(p._id)]);
  }
  assert.deepEqual(row.guardedProductIds, [p._id]);
  const [result, status] = await overlap(c.state, () => c.send(p), () => c.claim(row));
  http(status, 409);
  assert.equal(result, "claimed");
  await claimed(c, row);
  assert.deepEqual(await c.read(p), { ...p, paymentGuardRevision: 2 });
  assert.equal(c.state.metrics.writes, 2);
  assert.equal(c.state.audit.length, 0);
  requireCheck(c.state.approvals.length === 1, "승인 호출 횟수");
}

async function deleted(c, p) {
  http(await c.send(p), 200);
  const saved = await c.read(p);
  assert.ok(saved.deletedAt instanceof Date);
  assert.deepEqual(saved, { ...p, productRevision: 1, isDeleted: true, deletedAt: saved.deletedAt });
  assert.deepEqual(c.state.audit, ["product.delete"]);
  return saved;
}

async function lostReturn(c, kind) {
  const p = await c.seed(product(kind === "rental" ? options() : {}));
  const row = await c.prepare(fixture([p], kind));
  const commits = c.state.metrics.commits;
  c.state.loseCommit = row;
  const rental = kind === "rental";
  async function verifyResponse(replay) {
    const url = await c.callback(row);
    assert.equal(url.pathname, rental ? "/rentals/nice/fail" : "/checkout/nice/fail");
    assert.equal(url.searchParams.get("code"), rental ? "PAYMENT_PROCESSING_FAILED" :
      replay ? "PAYMENT_PROCESSING" : "PAYMENT_SESSION_ALREADY_PROCESSING");
    if (rental) assert.equal(url.searchParams.get("racketId"), row.rentalPayload.racketId);
  }
  await verifyResponse(false);
  requireCheck(c.state.metrics.injected === 1 && c.state.metrics.commits === commits + 1, "커밋 응답 유실");
  await claimed(c, row);
  assert.deepEqual(await c.read(p), { ...p, paymentGuardRevision: 2 });
  await c.unchanged(async () => {
    await verifyResponse(true);
    http(await c.send(p), 409);
  });
  assert.equal(c.state.metrics.injected, 1);
  assert.equal(c.state.orders + c.state.audit.length, 0);
  for (const name of ["orders", "rental_orders", "stringing_applications"]) {
    assert.equal(await c.raw.collection(name).countDocuments(), 0);
  }
}

const children = [
  ["M05-A", async c => {
    const p = await c.seed();
    const [row, status] = await overlap(c.state, () => c.send(p), () => c.prepare(fixture([p])));
    http(status, 409);
    assert.deepEqual(await c.read(p), { ...p, paymentGuardRevision: 1 });
    assert.equal(await c.payments.countDocuments(), 1);
    assert.equal(await c.slots.countDocuments(), 1);
    assert.equal((await c.slot(row)).state, "ready");
    assert.deepEqual(await c.payment(row), row);
    assert.equal(c.state.audit.length, 0);
  }],
  ["M06-A", async c => {
    const p = await c.seed();
    const data = fixture([p]);
    const [saved] = await overlap(c.state, () => assert.rejects(c.prepare(data), c.api.prepare.ProductUnavailable),
      () => deleted(c, p));
    assert.deepEqual(await c.read(p), saved);
    assert.equal(await c.payments.countDocuments(), 0);
    assert.equal(await c.slots.countDocuments(), 0);
  }],
  ["M07-A", c => protectedRace(c, "checkout")],
  ["M07-B", c => protectedRace(c, "integrated")],
  ["M08-A", async c => {
    const p = await c.seed();
    const row = await timedReady(c, p);
    const before = await c.slot(row);
    const [saved, result] = await overlap(c.state, () => c.claim(row), async () => {
      await crossExpiry(c, row);
      return deleted(c, await c.read(p));
    });
    assert.equal(result, "conflict");
    assert.deepEqual(await c.read(p), saved);
    assert.equal(saved.paymentGuardRevision, 1);
    assert.deepEqual(await c.payment(row), row);
    assert.deepEqual(await c.slot(row), before);
    assert.equal(c.state.orders, 0);
  }],
  ["M16-A", c => lostReturn(c, "checkout")],
  ["M16-B", c => lostReturn(c, "rental")],
  // 명확한 롤백은 M14의 동일한 실제 구매 의도 충돌 검사를 독립 DB 상태에서 반복한다.
  ["M16-C", async c => {
    await cases.find(([id]) => id === "M14")[1](c);
    assert.equal(c.state.metrics.injected, 0);
    assert.ok(c.state.metrics.aborts >= 2);
  }],
];

function plan(extra = children) {
  assert.deepEqual(extra.map(([id]) => id), ["M05-A", "M06-A", "M07-A", "M07-B", "M08-A", "M16-A", "M16-B", "M16-C"]);
  return cases.flatMap(entry => [entry, ...extra.filter(([id]) => id.startsWith(entry[0] + "-"))]);
}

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
  function lossFixture(kind) {
    const target = { ...fixture([product()], kind).row, _id: oid() };
    const test = stateFor("self");
    test.loseCommit = target;
    const result = { kind: "claimed", payment: { ...target, status: "processing", paymentKey: "test" + target.niceOrderId } };
    return { test, result };
  }
  function verifyInjection(kind) {
    const pair = lossFixture(kind);
    const api = services(Object.freeze({}), pair.test);
    assert.equal(handler(api, pair.result.payment).POST, api[kind].POST);
    assert.throws(() => injectLoss(pair.test, pair.result), e => e.hasErrorLabel("UnknownTransactionCommitResult"));
    assert.equal(pair.test.metrics.injected, 1);
    return pair;
  }
  const close = async () => {};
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
      await assert.rejects(owner.acquire(), e => e.stage === "기존 컬렉션");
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
    () => assert.deepEqual(plan().filter(([id]) => id.includes("-")), children),
    () => {
      assert.throws(() => plan(children.slice(1)));
      assert.throws(() => plan([...children, children[0]]));
    },
    () => assert.deepEqual(plan().filter(([id]) => !id.includes("-")), cases),
    () => {
      const first = {};
      const test = { waiting: first };
      scope.run(first, () => {
        assert.ok(isWaiting(test, scope.getStore()));
        scope.run({}, () => assert.ok(!isWaiting(test, scope.getStore())));
      });
    },
    async () => {
      let calls = 0;
      const test = {};
      once(test, "hook", async () => calls++);
      await test.hook();
      await test.hook?.();
      assert.equal(calls, 1);
    },
    async () => {
      const test = stateFor("self");
      await assert.rejects(overlap(test, () => test.beforeWrite(), async () => { throw Error("합성"); }));
      assert.ok(test.hookError && !test.waiting && !test.beforeWrite);
    },
    () => verifyInjection("checkout"),
    () => verifyInjection("rental"),
    () => {
      const { test, result } = lossFixture("checkout");
      injectLoss(test, { scope: "prepare" });
      injectLoss(test, { ...result, payment: { ...result.payment, _id: oid() } });
      assert.equal(test.metrics.injected, 0);
      assert.ok(test.loseCommit);
    },
    () => {
      const { test, result } = verifyInjection("checkout");
      injectLoss(test, result);
      assert.equal(test.metrics.injected, 1);
    },
    () => {
      const log = report();
      log.results.M01 = "PASS";
      log.fail("M02", Error(), "업무 상태");
      log.fail("M03", new CheckError("서버 시각", true));
      assert.deepEqual(Object.values(log.groups()).map(ids => ids.length), [1, 1, 1, plan().length - 3]);
      assert.ok(!log.ok());
    },
    () => assert.deepEqual(report().groups().NOT_RUN, plan().map(([id]) => id)),
    () => {
      assert.throws(() => observed({ retried: true }, 0, 1), e => e.uncertain);
      assert.throws(() => observed({ conflicted: true }, 1, 0), e => e.uncertain);
    },
    async () => {
      const log = report();
      log.fail("M01", Error(), "업무 상태");
      await finish(log, { clean: blocked }, { close: blocked });
      assert.deepEqual(log.issues.map(x => x.stage), ["업무 상태", "DB 정리", "클라이언트 종료"]);
    },
    async () => {
      const log = report();
      const result = await finish(log, ownership(fake(hello), name, host), { close });
      assert.ok(!result.cleaned && result.closed && !log.issues.length && drops === 0);
      assert.equal(log.results.M24, "NOT_RUN");
    },
    async () => {
      const log = report();
      const result = await finish(log, { clean: blocked }, { close });
      assert.ok(!result.cleaned && log.results.M24 === "FAIL" && !log.ok());
    },
    () => {
      const error = Object.assign(Error("fixture-secret"), { name: "fixture-secret", actual: { token: "fixture-secret" },
        errorLabels: ["fixture-secret"], code: "fixture-secret" });
      assert.ok(!JSON.stringify(diagnose(error, "fixture-secret")).includes("fixture-secret"));
    },
    () => {
      const error = Object.assign(Error(), { actual: new Date(NaN), expected: oid(), code: 112 });
      const safe = JSON.parse(JSON.stringify(diagnose(error, "업무 상태")));
      assert.equal(safe.mongo, 112);
      assert.ok(!("actual" in safe) && !("expected" in safe));
    },
    () => validAt(clockSample(10, 11, new Date(12)), 13),
    () => {
      for (const now of [20, 21]) assert.equal(waitForBoundary({ earliest: now }, 20, 1), 0);
    },
    () => assert.throws(() => validAt({ latest: 10 }, 10), e => e.uncertain),
    () => assert.throws(() => waitForBoundary({ earliest: 1 }, 10, waitLimit + 1), e => e.uncertain),
    () => {
      assert.equal(clockSample(0, 2, new Date(11)).skew, 10);
      assert.throws(() => clockSample(0, 0, new Date(tolerance + 1)), e => e.uncertain);
      assert.throws(() => clockSample(0, 0, new Date(NaN)), e => e.uncertain);
    },
    () => assert.equal(connections + state.external, 0),
  ];
  assert.equal(checks.length, 48);
  for (const [index, check] of checks.entries()) {
    const label = "S" + String(index + 1).padStart(2, "0");
    try { await check(); } catch (error) {
      console.error(label, "실패", diagnose(error, "실행 환경"));
      throw error;
    }
    console.log(label, "통과");
  }
  assert.equal(connections, 0);
  console.log("실제 MongoDB 검증 미실행");
}

function report() {
  const results = Object.fromEntries(plan().map(([id]) => [id, "NOT_RUN"]));
  const issues = [];
  function fail(id, error, fallback) {
    const status = error instanceof CheckError && error.uncertain ? "INCONCLUSIVE" : "FAIL";
    if (id in results && results[id] !== "FAIL") results[id] = status;
    issues.push({ id, ...diagnose(error, fallback) });
  }
  function groups() {
    return Object.fromEntries(["PASS", "FAIL", "INCONCLUSIVE", "NOT_RUN"].map(status =>
      [status, Object.keys(results).filter(id => results[id] === status)]));
  }
  return { results, issues, groups, fail, ok: () => !issues.length && Object.values(results).every(x => x === "PASS") };
}

async function finish(log, owner, client) {
  const start = Date.now();
  let cleaned = false;
  let closed = false;
  try {
    cleaned = await cases.at(-1)[1](owner);
  } catch (error) {
    log.fail("M24", new CheckError("DB 정리", false, error));
  }
  try {
    await client.close();
    closed = true;
  } catch (error) {
    log.fail("M24", new CheckError("클라이언트 종료", false, error));
  }
  if (cleaned && closed && log.results.M24 === "NOT_RUN") log.results.M24 = "PASS";
  return { cleaned, remaining: cleaned ? 0 : null, closed, ms: Date.now() - start };
}

async function summary(db) {
  const allowed = new Set(["ready", "processing", "approved", "expired", "claimed", "completed",
    "approve_succeeded_auto_cancel_failed", "approve_succeeded_auto_cancel_succeeded"]);
  const number = n => Number.isSafeInteger(n) ? n : null;
  const products = await db.collection("products").find().sort({ _id: 1 }).toArray();
  return {
    products: products.map(p => ({ deleted: !!p.isDeleted, revision: number(p.productRevision),
      guard: number(p.paymentGuardRevision), stock: number(p.inventory.stock) })),
    payments: (await db.collection(sessions).find().toArray()).map(row => allowed.has(row.status) ? row.status : null),
    intents: (await db.collection(intents).find().toArray()).map(row => allowed.has(row.state) ? row.state : null),
  };
}

async function isolated(host, log) {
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
  let stage = "MongoDB 연결";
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
    stage = "DB 소유권";
    await owner.acquire();
    stage = "MongoDB 쿼리";
    const { version } = await db.command({ buildInfo: 1 });
    console.log("격리 확인", { name, replica, version: /^\d+\.\d+\.\d+$/.test(version) ? version : null });
    for (const collection of collections) await db.createCollection(collection);
    await services(db, stateFor("indexes")).payment.ensureTossPaymentSessionIndexes(db);
    for (const collection of ["orders", "rental_orders"]) {
      await db.collection(collection).createIndex({ idemKey: 1 }, { unique: true, sparse: true });
    }
    for (const [id, exercise] of plan().slice(0, -1)) {
      current = stateFor(id);
      const started = Date.now();
      let final;
      try {
        stage = "MongoDB 쿼리";
        for (const collection of collections) await db.collection(collection).deleteMany({});
        stage = "서비스 모듈";
        const c = context(db, current);
        stage = "업무 상태";
        await exercise(c);
        if (current.hookError) throw current.hookError;
        requireCheck(!current.open.size, "잔여 세션");
        requireCheck(!current.external, "외부 호출");
        requireCheck(!current.unverified && !current.cancels.length, "모의 결제");
        const expected = { M07: 1, "M07-A": 1, "M07-B": 1, M09: 1, M13: 1, M15: 1,
          M17: 1, M18: 1, M19: 2, M20: 1, M22: 3, M23: 1 };
        requireCheck(current.approvals.length === (expected[id] ?? 0), "승인 호출 횟수");
        assert.ok(current.metrics.callbacks > 0);
        stage = "MongoDB 쿼리";
        final = await summary(db);
        log.results[id] = "PASS";
      } catch (error) {
        log.fail(id, current.hookError ?? error, stage);
        if (current.external) log.fail(id, new CheckError("외부 호출"));
        if (current.unverified || current.cancels.length) log.fail(id, new CheckError("모의 결제"));
      } finally {
        for (const session of current.open) {
          try { await session.endSession(); } catch (error) {
            log.fail("M24", new CheckError("세션 종료", false, error));
          }
        }
        console.log(id, log.results[id], { initial: current.initial, ms: Date.now() - started, ...current.metrics,
          clock: current.clock, sessionsClosed: !current.open.size, approvals: current.approvals.length,
          cancels: current.cancels.length, orders: current.orders, audits: current.audit.length, ...final });
        current = undefined;
      }
      if (log.issues.length) break;
    }
  } catch (error) {
    log.fail("격리", error, stage);
  } finally {
    console.log("M24", await finish(log, owner, client));
  }
}

function shouldRun(entry, testContext) {
  return entry === filename && !testContext;
}

if (shouldRun(process.argv[1], process.env.NODE_TEST_CONTEXT)) {
  const log = report();
  let selected;
  try {
    selected = phase("실행 인자", () => mode(process.argv.slice(2)));
    console.log(selected, process.version);
    if (selected === "--self-check") await selfCheck();
    else {
      const host = phase("전용 포트", () => address({ B03_LOCAL_PORT: process.env.B03_LOCAL_PORT }));
      await isolated(host, log);
    }
  } catch (error) {
    log.fail("시작", error, "실행 환경");
  }
  if (selected === "--isolated-local") console.log("실행 결과", log.groups());
  if (log.issues.length || (selected === "--isolated-local" && !log.ok())) {
    for (const issue of log.issues) console.error(issue);
    process.exitCode = 1;
  }
}
