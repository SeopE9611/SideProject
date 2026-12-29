import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { createHash, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { ObjectId } from "mongodb";

// 기존 core 테스트와 동일하게 TS를 격리 로드한다. DB·PG 연결은 제공하지 않는다.
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
function load(path, dependencies = {}, globals = {}) {
  const compiledModule = { exports: {} };
  const { outputText } = ts.transpileModule(read(path), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  vm.runInNewContext(`(function(require,module,exports){${outputText}\n})`, { Date, Response, URL, console: { info() {}, error() {} }, ...globals })((id) => {
    assert.ok(Object.hasOwn(dependencies, id), `미지정 의존성: ${id}`);
    return dependencies[id];
  }, compiledModule, compiledModule.exports);
  return compiledModule.exports;
}
const policy = load("app/api/settlements/_lib/settlementPolicy.ts");
const dates = load("lib/date/payment-event-date.ts");
const cancellations = load("lib/payments/nice/cancel-events.ts", { "node:crypto": { createHash }, "@/lib/date/payment-event-date": dates });
const events = load("app/api/settlements/_lib/paymentEvents.ts", {
  "@/lib/date/payment-event-date": dates,
  "@/lib/payments/nice/cancel-events": cancellations,
  "./settlementPolicy": policy,
  "@/app/api/admin/offline/_lib/packageOrderOffline": { EXCLUDE_OFFLINE_PACKAGE_ORDERS_FILTER: { "meta.source": { $ne: "offline_admin" } } },
});
const paidAt = new Date("2026-10-31T23:00:00+09:00");
const canceledAt = "2026-11-14T13:00:00+09:00";
const order = (sync) => ({ paymentStatus: sync ? "결제취소" : "결제완료", totalPrice: 35000, paymentInfo: { approvedAt: paidAt, total: 35000, niceSync: sync } });
const canceled = () => order({ source: "manual_sync_api", pgStatus: "canceled", canceledAt, cancelAmount: 35000 });

test("정상 결제와 외부 전액 취소를 독립 이벤트로 보존한다", () => {
  assert.equal(events.paymentEventsForDocument("orders", order()).length, 1);
  const rows = events.paymentEventsForDocument("orders", canceled());
  assert.equal(rows.length, 2);
  assert.equal(rows[0].amount, 35000);
  assert.equal(rows[1].amount, 35000);
  assert.equal(rows[0].at.getTime(), paidAt.getTime());
  assert.equal(rows[1].at.getTime(), new Date(canceledAt).getTime());
});
test("중복 PG 조회는 이벤트를 누적하지 않는다", () => {
  const doc = canceled();
  assert.deepEqual(events.paymentEventsForDocument("orders", doc), events.paymentEventsForDocument("orders", doc));
});
test("부분 취소 후 잔액 취소는 마지막 금액을 전체 환불로 추정하지 않는다", () => {
  const doc = canceled();
  doc.paymentInfo.niceSync.cancelAmount = 20000;
  assert.equal(events.paymentEventsForDocument("orders", doc).filter((row) => row.kind === "refund").length, 0);
  doc.paymentInfo.niceSync.pgStatus = "partialcanceled";
  assert.equal(events.paymentEventsForDocument("orders", doc).length, 1);
});
test("취소 금액·일시 누락과 서버 처리 시각 대체를 사용하지 않는다", () => {
  for (const patch of [{ cancelAmount: null }, { canceledAt: null }, { source: "admin_cancel_approve", lastSyncedAt: canceledAt }]) {
    const doc = canceled();
    Object.assign(doc.paymentInfo.niceSync, patch);
    assert.equal(events.paymentEventsForDocument("orders", doc).length, 1);
  }
  assert.equal(events.paymentEventDate("2026-11-14"), null);
  assert.equal(events.paymentEventsForDocument("orders", { createdAt: paidAt, paymentStatus: "결제취소", totalPrice: 35000 }).length, 0);
});
test("연결 신청서를 중복 집계하지 않고 대여 보증금을 분리한다", () => {
  assert.equal(events.paymentEventsForDocument("applications", { ...canceled(), orderId: "linked" }).length, 0);
  assert.equal(events.paymentEventsForDocument("applications", { ...canceled(), rentalId: "linked" }).length, 0);
  const rental = { ...canceled(), amount: { total: 35000, deposit: 20000 } };
  const rows = events.paymentEventsForDocument("rentals", rental);
  assert.equal(rows[0].amount, 15000);
  assert.equal(rows[0].deposit, 20000);
  assert.equal(rows[1].amount, 15000);
});
test("전월 결제와 다음 달 취소를 KST 기간별로 분리한다", async () => {
  const db = { collection: (name) => ({ find: () => ({ toArray: async () => name === "orders" ? [canceled()] : [] }) }) };
  const october = await events.buildOnlinePaymentEvents(db, new Date("2026-10-01T00:00:00+09:00"), new Date("2026-11-01T00:00:00+09:00"));
  const november = await events.buildOnlinePaymentEvents(db, new Date("2026-11-01T00:00:00+09:00"), new Date("2026-12-01T00:00:00+09:00"));
  assert.equal(october.totals.paid, 35000);
  assert.equal(october.totals.refund, 0);
  assert.equal(november.totals.paid, 0);
  assert.equal(november.totals.refund, 35000);
  assert.equal(november.totals.net, -35000);
  const sameMonth = canceled();
  sameMonth.paymentInfo.approvedAt = new Date("2026-11-14T11:00:00+09:00");
  const sameDb = { collection: (name) => ({ find: () => ({ toArray: async () => name === "orders" ? [sameMonth] : [] }) }) };
  const total = await events.buildOnlinePaymentEvents(sameDb, new Date("2026-11-01T00:00:00+09:00"), new Date("2026-12-01T00:00:00+09:00"));
  assert.equal(total.totals.paid, 35000);
  assert.equal(total.totals.refund, 35000);
  assert.equal(total.totals.net, 0);
});
test("개인결제 이벤트와 오프라인 패키지 제외 필터를 유지한다", async () => {
  const rows = events.paymentEventsForDocument("privatePayments", { paidAt, canceledAt, amount: 35000 });
  assert.equal(rows.length, 2);
  let packageFilter;
  const db = { collection: (name) => ({ find: (filter) => { if (name === "packageOrders") packageFilter = filter; return { toArray: async () => [] }; } }) };
  await events.buildOnlinePaymentEvents(db, paidAt, new Date(canceledAt));
  assert.match(JSON.stringify(packageFilter), /offline_admin/);
  assert.doesNotMatch(read("app/api/settlements/_lib/paymentEvents.ts"), /collection\("offline/);
});

const approval = "2026-11-14T09:06:23.000+0900";
const cancellation = "2026-11-14T11:17:24.000+0900";
const expected = { tid: "synthetic-original", orderId: "synthetic-merchant-order", amount: 35000 };
const legacyOrder = () => ({ _id: new ObjectId(), orderId: expected.orderId, status: "취소", paymentStatus: "결제취소", totalPrice: 35000,
  paymentInfo: { provider: "nicepay", tid: expected.tid, total: 35000, approvedAt: approval, status: "canceled",
    niceSync: { source: "manual_sync_api", pgStatus: "cancelled", canceledAt: cancellation, cancelAmount: 0 } } });
function rawHistory(rows = [{ tid: "synthetic-cancel", amount: 35000, cancelledAt: cancellation }], balance = 0) {
  const raw = { resultCode: "0000", tid: expected.tid, orderId: expected.orderId, amount: "35000", status: balance ? "partialCancelled" : "cancelled", balanceAmt: String(balance), cancels: "[array]" };
  rows.forEach((row, index) => { raw[`cancels.${index}`] = "[object]"; for (const [key, value] of Object.entries(row)) raw[`cancels.${index}.${key}`] = String(value); });
  return raw;
}
function withEvidence(doc, raw = rawHistory()) {
  const result = cancellations.normalizeNiceCancelHistory(raw, expected);
  doc.paymentInfo.niceSync = { ...doc.paymentInfo.niceSync, pgStatus: raw.status, cancelHistory: result.history, cancelAmount: result.cancelAmount, canceledAt: result.canceledAt };
  return doc;
}

const stringingAttempt = load("lib/payments/nice/stringing-attempt.ts", {
  "node:crypto": { createHash, timingSafeEqual }, "node:buffer": { Buffer }, mongodb: { ObjectId },
  "@/app/features/stringing-applications/lib/collection": load("app/features/stringing-applications/lib/collection.ts"),
  "@/app/features/stringing-applications/lib/visitReservationGuard": {},
  "@/lib/date/payment-event-date": dates, "@/lib/payments/toss/session": {},
});

function stringingSyncFixture(raw = rawHistory()) {
  const { paymentInfo } = legacyOrder();
  paymentInfo.rawSummary = { orderId: expected.orderId, totalAmount: expected.amount };
  const doc = { _id: new ObjectId(), status: "검토 중", paymentStatus: "결제취소", totalPrice: expected.amount, servicePaid: true, paymentInfo };
  let updates = 0;
  const pg = { ...raw, paidAt: approval, ediDate: cancellation, cancelledAt: cancellation };
  const sign = () => createHash("sha256").update(pg.tid + pg.amount + pg.ediDate + "synthetic").digest("hex");
  pg.signature = sign();
  const db = { collection(name) {
    assert.equal(name, "stringing_applications");
    return {
      findOne: async () => doc,
      updateOne: async (filter, { $set }) => {
        assert.equal(filter.paymentInfo, doc.paymentInfo);
        for (const [key, value] of Object.entries($set)) {
          if (key.startsWith("paymentInfo.")) doc.paymentInfo[key.slice("paymentInfo.".length)] = value;
          else doc[key] = value;
        }
        updates++;
        return { matchedCount: 1, modifiedCount: 1 };
      },
    };
  } };
  const sync = load("app/api/applications/stringing/[id]/payment-sync/route.ts", {
    "next/server": { NextResponse: Response }, mongodb: { ObjectId },
    "next/headers": { cookies: async () => new Map([["accessToken", { value: "test" }]]) },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => db }) },
    "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: "test", role: "admin" }) },
    "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: () => null },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => ({ ok: true }) },
    "@/lib/date/kst": load("lib/date/kst.ts"),
    "@/lib/date/payment-event-date": dates, "@/lib/payments/nice/cancel-events": cancellations,
    "@/lib/payments/nice/stringing-attempt": stringingAttempt,
    "@/lib/payments/nice/server": { getNicePaymentByTid: async () => pg, extractNiceCardInfo: () => null },
  }, { process: { env: { NICEPAY_CLIENT_KEY: "synthetic", NICEPAY_SECRET_KEY: "synthetic" } } });
  return { doc, pg, resign: () => { pg.signature = sign(); }, writes: () => updates,
    run: () => sync.POST(new Request("https://synthetic.invalid/sync", { method: "POST" }), { params: Promise.resolve({ id: String(doc._id) }) }) };
}

test("단독 신청은 최상위 취소액이 없는 검증된 전액 취소를 환불로 보존한다", async () => {
  for (const raw of [rawHistory(), { ...expected, amount: String(expected.amount), status: "cancelled", balanceAmt: "0", resultCode: "0000" }]) {
    const f = stringingSyncFixture(raw);
    assert.equal((await f.run()).status, 200);
    assert.equal(f.doc.status, "검토 중");
    assert.equal(f.doc.paymentInfo.approvedAt, approval);
    assert.equal(f.doc.paymentInfo.niceSync.cancelAmount, expected.amount);
    assert.equal(f.doc.paymentInfo.niceSync.canceledAt, new Date(cancellation).toISOString());
    const refunded = () => events.paymentEventsForDocument("applications", f.doc).filter(({ kind }) => kind === "refund");
    assert.deepEqual(Array.from(refunded(), ({ amount }) => amount), [expected.amount]);
    assert.equal((await f.run()).status, 200);
    assert.deepEqual(Array.from(refunded(), ({ amount }) => amount), [expected.amount]);
  }
});

test("단독 신청의 전액 취소가 여러 이력에 걸치면 확인된 일시와 금액을 각각 사용한다", async () => {
  const firstCancelAt = "2026-11-14T10:00:00+09:00";
  const f = stringingSyncFixture(rawHistory([
    { tid: "first-cancel", amount: 10000, cancelledAt: firstCancelAt },
    { tid: "last-cancel", amount: 25000, cancelledAt: cancellation },
  ]));
  assert.equal((await f.run()).status, 200);
  const rows = events.paymentEventsForDocument("applications", f.doc).filter(({ kind }) => kind === "refund");
  assert.deepEqual(Array.from(rows, ({ amount, at }) => [amount, at.toISOString()]), [
    [10000, new Date(firstCancelAt).toISOString()], [25000, new Date(cancellation).toISOString()],
  ]);
  const savedHistory = JSON.stringify(f.doc.paymentInfo.niceSync.cancelHistory);
  for (const key of Object.keys(f.pg)) {
    if (key === "cancels" || key.startsWith("cancels.")) delete f.pg[key];
  }
  assert.equal((await f.run()).status, 200);
  assert.equal(JSON.stringify(f.doc.paymentInfo.niceSync.cancelHistory), savedHistory);
  f.doc.paymentInfo.niceSync.pgStatus = "partialCancelled";
  assert.equal(events.paymentEventsForDocument("applications", f.doc).filter(({ kind }) => kind === "refund").length, 0);
});

test("단독 신청은 충돌하는 취소 증거, 미확인 취소, 부분 취소로 유효한 환불을 덮어쓰지 않는다", async () => {
  for (const patch of [
    { cancAmt: "0" }, { cancelAmount: "35000", cancelAmt: "1" }, { cancelledAt: "2026-11-14" },
    { cancelledAt: "2026-11-14T12:00:00+09:00" }, { "cancels.0.amount": "1" },
    { status: "partialCancelled", balanceAmt: "10000" }, { balanceAmt: "1" },
    { status: "paid", balanceAmt: "35000" },
    { amount: "34000" }, { orderId: "other" },
  ]) {
    const f = stringingSyncFixture();
    assert.equal((await f.run()).status, 200);
    const before = JSON.stringify(f.doc);
    Object.assign(f.pg, patch);
    f.resign();
    assert.equal((await (await f.run()).json()).code, "PAYMENT_CHECK_REQUIRED");
    assert.equal(JSON.stringify(f.doc), before);
    assert.equal(f.writes(), 1);
  }
  const f = stringingSyncFixture();
  f.pg.signature = "invalid";
  assert.equal((await (await f.run()).json()).code, "PAYMENT_CHECK_REQUIRED");
  assert.equal(f.writes(), 0);
});

test("NICEPAY +0900 승인·취소 시각과 Z·콜론 오프셋·MongoDB Date를 처리한다", () => {
  for (const value of [approval, "2026-11-14T09:06:23.000+09:00", "2026-11-14T00:06:23.000Z", new Date("2026-11-14T00:06:23.000Z")]) {
    assert.equal(events.paymentEventDate(value).toISOString(), "2026-11-14T00:06:23.000Z");
  }
  assert.equal(events.paymentEventDate(cancellation).toISOString(), "2026-11-14T02:17:24.000Z");
  for (const value of ["2026-02-30T00:00:00Z", "2026-11-14T24:00:00+0900", "2026-11-14T09:06:23", "2026-11-14", "2026-11-14T00:00:00+2400", new Date(NaN)]) assert.equal(events.paymentEventDate(value), null);
});
test("기존 cancelAmount 0은 승인만 집계하며 원금으로 환불을 추정하지 않는다", () => {
  const rows = events.paymentEventsForDocument("orders", legacyOrder());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "paid");
  assert.equal(rows[0].amount, 35000);
});
test("검증된 단일 전체 취소만 35000원 환불 이벤트로 사용한다", () => {
  const doc = withEvidence(legacyOrder());
  const rows = events.paymentEventsForDocument("orders", doc);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].amount, 35000);
  assert.equal(rows[1].at.toISOString(), "2026-11-14T02:17:24.000Z");
  assert.doesNotMatch(JSON.stringify(doc.paymentInfo.niceSync.cancelHistory), /synthetic-original|synthetic-cancel/);
});
test("여러 부분 취소와 동일 내역 중복은 거래키로 중복 없이 정규화한다", () => {
  const first = { tid: "partial-1", amount: 10000, cancelledAt: "2026-11-30T23:59:59.000+0900" };
  const second = { tid: "partial-2", amount: 25000, cancelledAt: "2026-12-01T00:00:00.000+0900" };
  const partial = cancellations.normalizeNiceCancelHistory(rawHistory([first], 25000), expected);
  assert.equal(partial.history.events.length, 1);
  assert.equal(partial.history.balanceAmount, 25000);
  const raw = rawHistory([first, second, first]);
  const full = cancellations.normalizeNiceCancelHistory(raw, expected);
  assert.equal(full.history.verified, true);
  assert.equal(full.history.events.length, 2);
  assert.equal(full.cancelAmount, 25000, "기존 scalar는 누적액이 아닌 마지막 취소액");
  assert.deepEqual(full, cancellations.normalizeNiceCancelHistory(raw, expected));
  const rows = events.paymentEventsForDocument("orders", withEvidence(legacyOrder(), raw));
  assert.equal(rows.filter((row) => row.kind === "refund").reduce((sum, row) => sum + row.amount, 0), 35000);
});
for (const patch of [{ tid: "wrong" }, { orderId: "wrong" }, { amount: "34000" }, { balanceAmt: "1" }, { balanceAmt: "" }]) {
  test(`식별자·원금·잔액 모순은 동기화 근거를 거부한다: ${JSON.stringify(patch)}`, () => {
    assert.throws(() => cancellations.normalizeNiceCancelHistory({ ...rawHistory(), ...patch }, expected));
  });
}
for (const rows of [[], [{ tid: "x", cancelledAt: cancellation }], [{ tid: "x", amount: 35000 }], [{ tid: "x", amount: 35000, cancelledAt: "invalid" }], [{ tid: "x", amount: 35000, cancelledAt: cancellation }, {}], [{ tid: "x", amount: 10000, cancelledAt: cancellation }, { tid: "x", amount: 35000, cancelledAt: cancellation }]]) {
  test(`불완전 취소 내역은 0원이나 원금으로 보완하지 않는다: ${JSON.stringify(rows)}`, () => {
    const result = cancellations.normalizeNiceCancelHistory(rawHistory(rows), expected);
    assert.equal(result.history.verified, false);
    assert.equal(result.cancelAmount, null);
    assert.equal(result.history.events.length, 0);
    const doc = withEvidence(legacyOrder(), rawHistory(rows));
    doc.paymentInfo.niceSync.cancelAmount = 35000;
    assert.equal(events.paymentEventsForDocument("orders", doc).filter((row) => row.kind === "refund").length, 0);
  });
}

// 아래는 생성된 MongoDB 조회/갱신 표현식의 합성 실행기다. 실제 MongoDB 검증이 아니다.
const pathValue = (value, path) => path.split(".").reduce((current, key) => current?.[key], value);
function expression(value, doc, vars = {}) {
  if (typeof value === "string") {
    if (value.startsWith("$$")) return pathValue(vars, value.slice(2));
    return value.startsWith("$") ? pathValue(doc, value.slice(1)) : value;
  }
  if (value == null || typeof value !== "object" || value instanceof Date) return value;
  if (Array.isArray(value)) return value.map((item) => expression(item, doc, vars));
  const run = (item) => expression(item, doc, vars);
  if ("$literal" in value) return value.$literal;
  if ("$let" in value) return expression(value.$let.in, doc, { ...vars, ...Object.fromEntries(Object.entries(value.$let.vars).map(([key, item]) => [key, run(item)])) });
  if ("$type" in value) { const result = run(value.$type); return result instanceof Date ? "date" : result == null ? "missing" : Array.isArray(result) ? "array" : typeof result; }
  if ("$switch" in value) { const branch = value.$switch.branches.find((item) => run(item.case)); return run(branch ? branch.then : value.$switch.default); }
  if ("$cond" in value) return run(value.$cond[run(value.$cond[0]) ? 1 : 2]);
  if ("$regexMatch" in value) return value.$regexMatch.regex.test(run(value.$regexMatch.input));
  if ("$strLenBytes" in value) return run(value.$strLenBytes).length;
  if ("$subtract" in value) return run(value.$subtract[0]) - run(value.$subtract[1]);
  if ("$substrBytes" in value) return run(value.$substrBytes[0]).slice(run(value.$substrBytes[1]), run(value.$substrBytes[1]) + run(value.$substrBytes[2]));
  if ("$concat" in value) return value.$concat.map(run).join("");
  if ("$convert" in value) { const input = run(value.$convert.input); if (input == null) return value.$convert.onNull; if (typeof input === "string") assert.doesNotMatch(input, /[+-]\d{4}$/, "DB 변환 전에 오프셋을 정규화해야 합니다"); return events.paymentEventDate(input) ?? value.$convert.onError; }
  if ("$and" in value) return value.$and.every(run);
  if ("$or" in value) return value.$or.some(run);
  if ("$eq" in value) return run(value.$eq[0]) === run(value.$eq[1]);
  if ("$ne" in value) return run(value.$ne[0]) !== run(value.$ne[1]);
  if ("$gte" in value) { const left = run(value.$gte[0]); return left != null && left >= run(value.$gte[1]); }
  if ("$lte" in value) { const left = run(value.$lte[0]); return left != null && left <= run(value.$lte[1]); }
  if ("$lt" in value) { const left = run(value.$lt[0]); return left != null && left < run(value.$lt[1]); }
  if ("$isArray" in value) return Array.isArray(run(value.$isArray));
  if ("$map" in value) return run(value.$map.input).map((item) => expression(value.$map.in, doc, { ...vars, [value.$map.as]: item }));
  if ("$anyElementTrue" in value) return run(value.$anyElementTrue[0]).some(Boolean);
  if ("$mergeObjects" in value) return Object.assign({}, ...value.$mergeObjects.map(run));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, run(item)]));
}
function queryDatabase(orders) {
  return { collection: (name) => ({ find: (filter) => ({ toArray: async () => name === "orders" ? orders.filter((doc) => expression(filter.$and[0].$expr, doc)) : [] }) }) };
}
const range = (from, to) => [new Date(`${from}T00:00:00+09:00`), new Date(`${to}T00:00:00+09:00`)];
test("+0900 데이터가 Mongo 조회 표현식에서 제외되지 않고 같은 KST 날짜에 결제·환불로 잡힌다", async () => {
  const result = await events.buildOnlinePaymentEvents(queryDatabase([withEvidence(legacyOrder())]), ...range("2026-11-14", "2026-11-15"));
  assert.equal(result.totals.paid, 35000);
  assert.equal(result.totals.refund, 35000);
  assert.equal(result.totals.net, 0);
  const before = await events.buildOnlinePaymentEvents(queryDatabase([withEvidence(legacyOrder())]), ...range("2026-11-13", "2026-11-14"));
  assert.equal(before.events.length, 0);
});
test("승인월·최종 취소월 밖의 중간 취소도 cancels 이벤트 날짜로 조회한다", async () => {
  const doc = legacyOrder(); doc.paymentInfo.approvedAt = "2026-10-31T23:59:59.000+0900";
  const raw = rawHistory([{ tid: "november", amount: 10000, cancelledAt: "2026-11-14T11:17:24.000+0900" }, { tid: "december", amount: 25000, cancelledAt: "2026-12-01T00:00:00.000+0900" }]);
  withEvidence(doc, raw);
  const october = await events.buildOnlinePaymentEvents(queryDatabase([doc]), ...range("2026-10-01", "2026-11-01"));
  const november = await events.buildOnlinePaymentEvents(queryDatabase([doc]), ...range("2026-11-01", "2026-12-01"));
  const december = await events.buildOnlinePaymentEvents(queryDatabase([doc]), ...range("2026-12-01", "2027-01-01"));
  assert.equal(october.totals.paid, 35000); assert.equal(october.totals.refund, 0);
  assert.equal(november.totals.paid, 0); assert.equal(november.totals.refund, 10000);
  assert.equal(december.totals.refund, 25000);
});
test("부모 주문에 포함된 신청서는 검증된 취소 내역이 있어도 별도 매출로 집계하지 않는다", () => {
  const doc = withEvidence(legacyOrder()); doc.orderId = "parent";
  assert.equal(events.paymentEventsForDocument("applications", doc).length, 0);
});

const guard = load("lib/payments/nice/order-write-guard.ts", {
  "@/lib/status/flow-status": load("lib/status/flow-status.ts"),
  "@/lib/orders/cancel-finalization": load("lib/orders/cancel-finalization.ts"),
});
function syncFixture(raw = rawHistory()) {
  const doc = legacyOrder();
  const calls = { lookups: 0, writes: 0, logs: [] };
  const db = { collection: (name) => { assert.equal(name, "orders"); return {
    findOne: async () => doc,
    updateOne: async (filter, pipeline) => {
      if (filter.$expr && !expression(filter.$expr, doc)) return { matchedCount: 0, modifiedCount: 0 };
      for (const stage of pipeline) Object.assign(doc, expression(stage.$set, doc));
      calls.writes++;
      return { matchedCount: 1, modifiedCount: 1 };
    },
  }; } };
  const sync = load("lib/payments/nice/syncOrder.ts", {
    mongodb: { ObjectId }, "next/server": { NextResponse: Response },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => db }) },
    "@/lib/payments/nice/order-write-guard": guard,
    "@/lib/payments/nice/cancel-events": cancellations,
    "@/lib/payments/nice/server": { getNicePaymentByTid: async () => { calls.lookups++; return raw; }, extractNiceCardInfo: () => null, summarizeNiceCardRaw: () => ({ topLevelKeys: [], presentCandidateKeys: [] }) },
  }, { process: { env: { NICEPAY_CLIENT_KEY: "synthetic", NICEPAY_SECRET_KEY: "synthetic" } }, console: { info: (...args) => calls.logs.push(args), error: (...args) => calls.logs.push(args) } });
  return { doc, calls, run: () => sync.syncNicePaymentByOrderId(String(doc._id)) };
}
test("취소 주문 재동기화는 조회만 하며 상태 유지·검증 내역 저장·중복 방지를 지킨다", async () => {
  const fixture = syncFixture();
  assert.equal((await fixture.run()).status, 200);
  const history = JSON.stringify(fixture.doc.paymentInfo.niceSync.cancelHistory);
  assert.equal(fixture.doc.status, "취소");
  assert.equal(fixture.doc.paymentStatus, "결제취소");
  assert.equal(fixture.doc.paymentInfo.niceSync.cancelAmount, 35000);
  assert.equal((await fixture.run()).status, 200);
  assert.equal(JSON.stringify(fixture.doc.paymentInfo.niceSync.cancelHistory), history);
  assert.equal(fixture.calls.lookups, 2);
  assert.equal(fixture.calls.writes, 2);
  assert.doesNotMatch(JSON.stringify(fixture.calls.logs), /synthetic-original|synthetic-cancel/);
});
test("조회 거래가 다르면 저장하지 않고 기존 취소 상태를 유지한다", async () => {
  const fixture = syncFixture({ ...rawHistory(), tid: "other-transaction" });
  assert.equal((await fixture.run()).status, 502);
  assert.equal(fixture.calls.writes, 0);
  assert.equal(fixture.doc.paymentInfo.niceSync.cancelAmount, 0);
});
test("취소 내역 없는 조회는 원금 환불이나 0원 확정 없이 확인 필요로 저장한다", async () => {
  const raw = rawHistory(); for (const key of Object.keys(raw)) if (key.startsWith("cancels")) delete raw[key];
  const fixture = syncFixture(raw);
  assert.equal((await fixture.run()).status, 200);
  assert.equal(fixture.doc.paymentInfo.niceSync.cancelAmount, null);
  assert.equal(fixture.doc.paymentInfo.niceSync.cancelHistory.verified, false);
  assert.equal(fixture.doc.paymentInfo.niceSync.cancelHistory.events.length, 0);
});
test("동기화 필터는 취소 주문을 paid 응답으로 되돌리지 않는다", async () => {
  const fixture = syncFixture({ ...rawHistory([]), status: "paid", balanceAmt: "35000" });
  assert.equal((await fixture.run()).status, 409);
  assert.equal(fixture.doc.status, "취소");
  assert.equal(fixture.doc.paymentStatus, "결제취소");
  assert.equal(fixture.calls.writes, 0);
});

test("명시적 시간대 없는 값은 Mongo 조회 조건과 최종 집계 양쪽에서 제외한다", async () => {
  const doc = legacyOrder();
  doc.paymentInfo.approvedAt = "2026-11-14T09:06:23";
  doc.paymentInfo.niceSync.canceledAt = "2026-11-14T11:17:24";
  doc.paymentInfo.niceSync.cancelAmount = 35000;
  const result = await events.buildOnlinePaymentEvents(queryDatabase([doc]), ...range("2026-11-14", "2026-11-15"));
  assert.equal(result.events.length, 0);
});
test("정산 live와 매출 리포트의 공개 금액 응답 계약을 유지한다", async () => {
  const db = queryDatabase([withEvidence(legacyOrder())]);
  const live = load("app/api/settlements/live/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, db, admin: { _id: "synthetic-admin" } }) },
    "@/app/api/settlements/_lib/paymentEvents": events,
    "@/lib/admin/adminRateLimit": { enforceAdminRateLimit: async () => null },
    "@/lib/admin/adminEndpointCostPolicy": { ADMIN_EXPENSIVE_ENDPOINT_POLICIES: { settlementsRead: {} } },
    "@/app/api/settlements/_lib/offlineReference": { buildOfflineSettlementReference: async () => ({}) },
  });
  const response = await live.GET(new Request("https://synthetic.invalid/api/settlements/live?from=2026-11-14&to=2026-11-14"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.totals, { paid: 35000, refund: 35000, net: 0, rentalDeposit: 0 });
  assert.deepEqual(Object.keys(body).sort(), ["accountingBasis", "breakdown", "notice", "offline", "range", "totals"]);
  const report = load("app/api/admin/reports/revenue/_lib/buildRevenueReport.ts", {
    "@/app/api/settlements/_lib/paymentEvents": events,
    "@/app/api/admin/offline/_lib/revenueSummary": { buildOfflineRevenueSummary: async () => ({ total: { paidAmount: 0, refundedAmount: 0, pendingAmount: 0, netAmount: 0, byMethod: {} }, records: { paidAmount: 0 }, packageSales: { paidAmount: 0 }, daily: [] }) },
  });
  const result = await report.buildRevenueReport(db, { from: "2026-11-14", to: "2026-11-14", groupBy: "day" });
  assert.deepEqual(Object.keys(result).sort(), ["combinedPreview", "offline", "online", "range", "series"]);
  assert.equal(result.online.paidAmount, 35000);
  assert.equal(result.online.refundedAmount, 35000);
  assert.equal(result.online.netAmount, 0);
  assert.equal(result.series[0].date, "2026-11-14");
  assert.equal(result.series[0].onlineRefundAmount, 35000);
});

test("실시간·스냅샷 CSV는 결제액·환불·순매출을 구분하고 추이 값 순서를 유지한다", () => {
  const csv = load("app/api/admin/reports/revenue/_lib/revenueReportCsv.ts");
  const report = {
    range: { from: "2026-11-01", to: "2026-11-30", groupBy: "day" },
    online: {
      accountingBasis: "payment_events_v1",
      paidAmount: 35000,
      refundedAmount: 35000,
      netAmount: 0,
      count: 1,
      bySource: { orders: 35000, stringingApplications: 0, packageOrders: 0, rentals: 0 },
    },
    offline: {
      paidAmount: 94000,
      refundedAmount: 0,
      netAmount: 94000,
      pendingAmount: 0,
      recordsPaidAmount: 94000,
      packageSalesPaidAmount: 0,
      byMethod: { cash: 94000, card: 0, bank_transfer: 0, etc: 0 },
    },
    combinedPreview: { paidAmount: 129000, refundedAmount: 35000, netAmount: 94000, note: "정산 지급액 계산 미사용" },
    series: [
      { date: "2026-11-14", onlinePaidAmount: 35000, onlineRefundAmount: 10000, onlineNetAmount: 25000, offlinePaidAmount: 94000, combinedPaidAmount: 129000 },
      { date: "2026-11-15", onlinePaidAmount: 0, onlineRefundAmount: 25000, onlineNetAmount: -25000, offlinePaidAmount: 0, combinedPaidAmount: 0 },
    ],
  };
  const live = csv.buildRevenueReportCsv(report);
  const snapshot = csv.buildRevenueReportSnapshotCsv(
    { ...report, online: { ...report.online, accountingBasis: undefined } },
    { yyyymm: "202611", status: "finalized" },
  );
  for (const exported of [live, snapshot]) {
    assert.match(exported, /온라인 총결제액,35000,1,/);
    assert.match(exported, /온라인 환불,35000,,/);
    assert.match(exported, /온라인 순매출,0,,/);
    assert.match(exported, /오프라인 순매출,94000,,/);
    assert.match(exported, /합산 총결제액,129000,,/);
    assert.match(exported, /합산 순매출,94000,,/);
    assert.doesNotMatch(exported, /개인결제 환불/);
    assert.deepEqual(exported.split("\r\n").slice(-4), [
      "날짜,온라인 총결제액(원),온라인 환불(원),온라인 순매출(원),오프라인 결제금액(원),합산 결제금액(원)",
      "2026-11-14,35000,10000,25000,94000,129000",
      "2026-11-15,0,25000,-25000,0,0",
      "",
    ]);
  }
  assert.match(snapshot, /온라인 환불,35000,,저장 당시 집계 기준/);
  const emptyAmounts = { paidAmount: 0, refundedAmount: 0, netAmount: 0 };
  const monthly = csv.buildRevenueReportCsv({
    ...report,
    range: { ...report.range, groupBy: "month" },
    online: { ...report.online, ...emptyAmounts, count: 0, bySource: { ...report.online.bySource, orders: 0 } },
    offline: { ...report.offline, ...emptyAmounts, recordsPaidAmount: 0, byMethod: { ...report.offline.byMethod, cash: 0 } },
    combinedPreview: { ...report.combinedPreview, ...emptyAmounts },
    series: [],
  });
  assert.match(monthly, /그룹 기준,월별/);
  assert.match(monthly, /합산 순매출,0,,/);
  assert.deepEqual(monthly.split("\r\n").slice(-2), [live.split("\r\n").at(-4), ""]);
});

const offlineDate = load("lib/date/kst.ts");
const offlinePackage = load("app/api/admin/offline/_lib/packageOrderOffline.ts");
const offlineAccounting = load("lib/offline/payment-accounting.ts", {
  "@/lib/date/kst": offlineDate,
  "@/lib/date/payment-event-date": dates,
});
const offline = load("app/api/admin/offline/_lib/revenueSummary.ts", {
  "./packageOrderOffline": offlinePackage,
  "@/app/api/settlements/_lib/settlementPolicy": policy,
  "@/lib/date/kst": offlineDate,
  "@/lib/date/payment-event-date": dates,
  "@/lib/offline/payment-accounting": offlineAccounting,
});

function matchesOfflineFilter(filter, doc) {
  return Object.entries(filter).every(([path, expected]) => {
    if (path === "$expr") return expression(expected, doc);
    if (path === "$and") return expected.every((condition) => matchesOfflineFilter(condition, doc));
    if (path === "$or") return expected.some((condition) => matchesOfflineFilter(condition, doc));
    const actual = pathValue(doc, path);
    if (expected === null) return actual == null;
    if (Object.prototype.toString.call(expected) === "[object RegExp]") return typeof actual === "string" && expected.test(actual);
    if (expected && typeof expected === "object") {
      return Object.entries(expected).every(([operator, value]) => {
        if (operator === "$ne") return actual !== value;
        if (operator === "$exists") return (actual !== undefined) === value;
        // MongoDB의 타입 브래키팅을 흉내 낸다. 문자열은 Date 범위에 직접 들어가지 않는다.
        assert.ok(operator === "$gte" || operator === "$lte", operator);
        return actual instanceof Date && (operator === "$gte" ? actual >= value : actual <= value);
      });
    }
    return actual === expected;
  });
}

const oldWorkDay = new Date("2026-10-01T00:00:00+09:00");
const novemberPaid = { key: "paid", amount: 30000, method: "cash", dateBasis: "confirmed", occurredAt: "2026-11-30T23:59:59.999+0900" };
const decemberRefund = { key: "refund", paidKey: "paid", amount: 30000, occurredAt: new Date("2026-12-01T00:00:00+09:00") };
const offlineRecord = (paid = novemberPaid, refund = decemberRefund, fields = {}) => ({
  kind: "stringing", occurredAt: oldWorkDay, payment: { status: "refunded", amount: 30000 },
  paymentAccounting: { version: 1, revision: 2, paid, refund, ...fields },
});

function offlineQueryDatabase(records, packages) {
  return { collection: (name) => ({
    find(filter, { projection }) {
      assert.ok(name === "offline_service_records" || name === "packageOrders");
      if (name === "offline_service_records") assert.equal(projection.paymentAccounting, 1);
      else assert.equal(projection["history.status"], 1);
      assert.match(JSON.stringify(filter), /\$lte/);
      const source = name === "offline_service_records" ? records : packages;
      return { toArray: async () => source.filter((doc) => matchesOfflineFilter(filter, doc)) };
    },
  }) };
}

async function offlinePeriod(from, lastDay, { records = [], packages = [], groupBy = "month" } = {}) {
  return offline.buildOfflineRevenueSummary(offlineQueryDatabase(records, packages), {
    from: offline.parseOfflineSummaryDateBoundary(from, "from"),
    to: offline.parseOfflineSummaryDateBoundary(lastDay, "to"),
    groupBy,
  });
}
const figures = (bucket) => [bucket.paidAmount, bucket.refundedAmount, bucket.netAmount, bucket.totalCount];

test("원결제일이 없는 기존 거래는 확인된 환불일에 환불만 반영한다", async () => {
  const paid = { ...novemberPaid, dateBasis: "legacy_record_date", occurredAt: null };
  const record = offlineRecord(paid);
  delete record.occurredAt;
  const dec = await offlinePeriod("2026-12-01", "2026-12-31", { records: [record] });
  assert.deepEqual(figures(dec.total), [0, 30000, -30000, 1]);
  assert.equal(dec.total.paidCount, 0);
  assert.equal(dec.total.refundedCount, 1);
  assert.equal(dec.daily.length, 0);
  const nov = await offlinePeriod("2026-11-01", "2026-11-30", { records: [record] });
  assert.deepEqual(figures(nov.total), [0, 0, 0, 0]);

  const rejected = [
    offlineRecord(paid, { ...decemberRefund, amount: 29000 }),
    offlineRecord(paid, { ...decemberRefund, paidKey: "other" }),
    offlineRecord({ ...paid, key: 1 }, { ...decemberRefund, paidKey: 1 }),
    offlineRecord({ ...paid, method: "unknown" }),
    offlineRecord({ ...paid, dateBasis: "confirmed" }),
    offlineRecord(paid, { ...decemberRefund, occurredAt: "2026-12-01T00:00:00" }),
    offlineRecord(paid, decemberRefund, { version: 2 }),
    offlineRecord(paid, decemberRefund, { corrected: { paid } }),
    offlineRecord(paid, decemberRefund, { corrected: { paid, refund: null } }),
    offlineRecord(paid, decemberRefund, { corrected: { paid: null, refund: decemberRefund } }),
    offlineRecord({ ...novemberPaid, occurredAt: "2026-12-02T00:00:00+09:00" }),
  ];
  const invalid = await offlinePeriod("2026-12-01", "2026-12-31", { records: rejected });
  assert.deepEqual(figures(invalid.total), [0, 0, 0, 0]);
});

test("같은 날 전액 환불은 결제·환불 이벤트를 각각 한 번 집계하고 거래 수는 한 건으로 표시한다", async () => {
  const sameDay = { ...decemberRefund, occurredAt: "2026-11-30T23:59:59.999+09:00" };
  const result = await offlinePeriod("2026-11-30", "2026-11-30", {
    records: [offlineRecord(novemberPaid, sameDay)], groupBy: "day",
  });
  assert.deepEqual(figures(result.total), [30000, 30000, 0, 1]);
  assert.equal(result.total.paidCount, 1);
  assert.equal(result.total.refundedCount, 1);
  assert.equal(result.records.byKind.stringing, 30000);
  assert.equal(result.total.byMethod.cash, 30000);
  assert.equal(result.daily[0].date, "2026-11-30");
});

test("작업일이 달라도 결제일과 환불일로 각각 KST 월 경계에 포함한다", async () => {
  const records = [offlineRecord()];
  const nov = await offlinePeriod("2026-11-01", "2026-11-30", { records });
  const dec = await offlinePeriod("2026-12-01", "2026-12-31", { records });
  assert.deepEqual(figures(nov.total), [30000, 0, 30000, 1]);
  assert.deepEqual(figures(dec.total), [0, 30000, -30000, 1]);
  assert.equal(nov.daily[0].date, "2026-11");
  assert.equal(dec.daily.length, 0);
});

test("최종 정정일만 조회 기간에 있어도 집계하고 원본·무효화 값의 중복을 막는다", async () => {
  const paid = { ...novemberPaid, amount: 40000, occurredAt: "2026-12-02T09:00:00.000+0900" };
  const moved = offlineRecord(novemberPaid, null, { corrected: { paid, refund: null } });
  const refund = { ...decemberRefund, occurredAt: "2027-01-01T00:00:00.000+0900" };
  const movedRefund = offlineRecord(novemberPaid, decemberRefund, { corrected: { paid: novemberPaid, refund } });
  const voided = offlineRecord(novemberPaid, decemberRefund, { corrected: { paid: null, refund: null } });
  voided.payment.status = "pending";
  const records = [moved, movedRefund, voided];
  const dec = await offlinePeriod("2026-12-01", "2026-12-31", { records });
  const nov = await offlinePeriod("2026-11-01", "2026-11-30", { records });
  const jan = await offlinePeriod("2027-01-01", "2027-01-31", { records });
  assert.deepEqual(figures(dec.total), [40000, 0, 40000, 1]);
  assert.deepEqual(figures(nov.total), [30000, 0, 30000, 1]);
  assert.deepEqual(figures(jan.total), [0, 30000, -30000, 1]);
  assert.equal(dec.total.pendingAmount, 0);
  const voidRefund = offlineRecord(novemberPaid, decemberRefund, { corrected: { paid: novemberPaid, refund: null } });
  assert.deepEqual(figures((await offlinePeriod("2026-11-01", "2026-12-31", { records: [voidRefund] })).total), [30000, 0, 30000, 1]);
});

test("기존 결제일과 보존된 집계일은 반영하고 근거 부족·개인결제·미지원 버전은 제외한다", async () => {
  const valid = { occurredAt: oldWorkDay, payment: { status: "paid", amount: 10000, paidAt: novemberPaid.occurredAt } };
  const legacyDate = offlineRecord({ ...novemberPaid, dateBasis: "legacy_record_date" }, null);
  const invalid = offlineRecord(novemberPaid, null, { corrected: { paid: novemberPaid } });
  const unknownVersion = offlineRecord(novemberPaid, null, { version: 2 });
  for (const doc of [invalid, unknownVersion]) doc.payment = valid.payment;
  const pending = { occurredAt: novemberPaid.occurredAt, payment: { status: "pending", amount: 2000 } };
  const records = [valid, legacyDate, invalid, unknownVersion, pending,
    { occurredAt: novemberPaid.occurredAt, payment: { status: "refunded", amount: 20000 } },
    ...[{ source: "private_payment" }, { revenueExcluded: true }, { privatePaymentId: null }, { privatePaymentSync: { paymentStatus: "결제취소" } }]
      .map((marker) => ({ ...valid, ...marker })),
  ];
  const nov = await offlinePeriod("2026-11-01", "2026-11-30", { records });
  const oct = await offlinePeriod("2026-10-01", "2026-10-31", { records: [valid] });
  assert.deepEqual(figures(nov.total), [40000, 0, 40000, 3]);
  assert.equal(nov.total.pendingAmount, 2000);
  assert.deepEqual(figures(oct.total), [0, 0, 0, 0]);
});

test("패키지 환불 후에도 확인된 원결제를 유지하며 발급 실패와 결제 확정을 구분한다", async () => {
  const basic = {
    createdAt: oldWorkDay, totalPrice: 30000,
    paymentInfo: { approvedAt: novemberPaid.occurredAt, status: "paid" },
    meta: { source: "offline_admin", paymentMethod: "card", requiresOfflineIssueReconcile: true },
  };
  const refunded = {
    ...basic, paymentStatus: "환불", history: [{ status: "결제완료" }, { status: "환불" }],
    meta: { ...basic.meta, offlineRefundedAt: "2026-12-01T00:00:00.000+0900", offlineRefundAmount: 30000 },
  };
  const packages = [
    refunded, { ...basic, paymentStatus: "결제대기" }, { ...basic, paymentStatus: "결제완료" },
    { ...basic, paymentStatus: "환불" }, // 환불 상태만으로는 결제와 환불 모두 추정하지 않는다.
    { ...refunded, meta: { source: "online" } },
  ];
  const nov = await offlinePeriod("2026-11-01", "2026-11-30", { packages });
  const dec = await offlinePeriod("2026-12-01", "2026-12-31", { packages });
  assert.deepEqual(figures(nov.packageSales), [60000, 0, 60000, 3]);
  assert.equal(nov.packageSales.pendingAmount, 30000);
  assert.equal(nov.packageSales.issueFailedCount, 4);
  assert.equal(nov.packageSales.byMethod.card, 60000);
  assert.deepEqual(figures(dec.total), [0, 30000, -30000, 1]);
  assert.equal(dec.packageSales.issueFailedCount, 0);
});

test("무료 패키지는 결제 건수에 남기고 0원 환불은 금전 이벤트에 포함하지 않는다", async () => {
  const base = { meta: { source: "offline_admin" }, paymentInfo: { approvedAt: novemberPaid.occurredAt } };
  const packages = [
    { ...base, totalPrice: 0, paymentStatus: "결제완료" },
    { ...base, totalPrice: 0, paymentStatus: "환불", history: [{ status: "결제완료" }], refundedAt: decemberRefund.occurredAt, refundAmount: 0 },
    { ...base, totalPrice: 12.5, paymentStatus: "환불", history: [{ status: "결제완료" }], refundedAt: decemberRefund.occurredAt, refundAmount: 12.5 },
  ];
  const nov = await offlinePeriod("2026-11-01", "2026-11-30", { packages });
  const dec = await offlinePeriod("2026-12-01", "2026-12-31", { packages });
  assert.deepEqual(figures(nov.total), [12.5, 0, 12.5, 3]);
  assert.equal(nov.total.paidCount, 3);
  assert.deepEqual(figures(dec.total), [0, 12.5, -12.5, 1]);
  assert.equal(dec.total.refundedCount, 1);
});

test("실시간 리포트와 CSV는 환불만 있는 오프라인 월의 음수 순매출을 사용하고 추이 계약을 유지한다", async () => {
  const liveReport = load("app/api/admin/reports/revenue/_lib/buildRevenueReport.ts", {
    "@/app/api/admin/offline/_lib/revenueSummary": offline,
    "@/app/api/settlements/_lib/paymentEvents": {
      buildOnlinePaymentEvents: async () => ({ events: [], totals: { paid: 0, refund: 0, net: 0 }, breakdown: {} }),
    },
  });
  const report = await liveReport.buildRevenueReport(offlineQueryDatabase([offlineRecord()], []), {
    from: "2026-12-01", to: "2026-12-31", groupBy: "month",
  });
  assert.equal(report.offline.netAmount, -30000);
  assert.equal(report.combinedPreview.netAmount, -30000);
  assert.equal(report.combinedPreview.paidAmount, 0);
  assert.equal(report.series.length, 0);
  const csv = load("app/api/admin/reports/revenue/_lib/revenueReportCsv.ts");
  assert.match(csv.buildRevenueReportCsv(report), /오프라인 순매출,-30000,,/);
});

const work = {
  ...load("app/admin/offline/_components/offlineWork.ts", { "@/lib/date/kst": offlineDate }, { URLSearchParams }),
  ...load("lib/offline/work.ts"),
};

test("오프라인 업무 조회는 페이지와 무관하게 공통 조건으로 집계하고 같은 조건으로 목록을 좁힌다", async () => {
  const base = { occurredAt: oldWorkDay, kind: "stringing", status: "completed",
    customerSnapshot: { name: "가상고객", phone: "010-0000-0000" }, payment: { status: "pending", method: "cash" } };
  const rows = [
    ...Array.from({ length: 21 }, () => base),
    { ...base, status: "in_progress" }, { ...base, status: "received", payment: { status: "paid" } },
    { ...base, status: "picked_up" }, { ...base, status: "canceled" }, { ...base, payment: { status: "refunded" } },
    { ...base, kind: "package_sale" }, { ...base, kind: "etc" }, { ...base, kind: "etc", privatePaymentId: "excluded" },
  ].map((row, i) => ({ ...row, _id: String(i) }));
  const select = filter => rows.filter(row => matchesOfflineFilter(filter, row));
  const db = { collection(name) {
    assert.equal(name, "offline_service_records");
    return {
      countDocuments: async filter => select(filter).length,
      find(filter) {
        let result = select(filter);
        return {
          sort() { return this; },
          skip(n) { result = result.slice(n); return this; },
          limit(n) { result = result.slice(0, n); return this; },
          toArray: async () => result,
        };
      },
    };
  } };
  const { GET } = load("app/api/admin/offline/records/route.ts", {
    "next/server": { NextResponse: { json: value => value } }, mongodb: { ObjectId },
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, admin: { role: "admin" }, db }) },
    "@/lib/admin/roles": { isSuperAdminRole: () => false }, "@/lib/date/kst": offlineDate,
    "@/lib/offline/normalizers": load("lib/offline/normalizers.ts"), "@/lib/offline/payment-accounting": offlineAccounting,
    "@/lib/audit": {}, "@/lib/admin/verifyAdminCsrf": {}, "@/lib/admin/appendAdminAudit": {}, "@/lib/offline/validators": {},
  });
  const list = query => GET(new Request("https://fixture.invalid/records?includeTasks=1&" + query));
  const all = await list("");
  assert.equal(all.items.length, 20);
  assert.equal(all.items[0].workRevision, 0);
  assert.equal(all.total, 29);
  const counts = { waiting: 21, received: 1, in_progress: 1, unpaid: 25 };
  for (const [key, count] of Object.entries(counts)) {
    const result = await list("task=" + key);
    assert.equal(result.total, count);
    assert.deepEqual({ ...result.taskCounts }, counts);
    assert.ok(result.items.every(row => row.customerPhoneMasked === "010-****-0000"));
  }
  assert.equal((await list("task=waiting&page=2")).items.length, 1);
  assert.equal((await list("quick=paid")).total, 1);
  assert.equal((await list("quick=package_sale")).total, 1);
  assert.equal((await list("name=가상&phone=01000000000&from=2026-10-01&to=2026-10-01&kind=stringing&status=in_progress&paymentMethod=cash&task=unpaid")).total, 1);
  assert.equal((await list("name=미일치")).total, 0);
  assert.equal((await list("phone=9999")).total, 0);
});

test("오프라인 업무 URL은 공개 조건만 복원하고 다음 작업은 결제와 수령을 분리한다", () => {
  const filters = { from: "2026-10-01", to: "", kind: "stringing", status: "completed", paymentMethod: "cash", paymentStatus: "" };
  const query = work.offlineQuery("unpaid", 2, { ...filters, name: "가상", phone: "0000" });
  assert.doesNotMatch(query, /name|phone|0000/);
  const state = work.readOfflineQuery(new URLSearchParams(query));
  assert.equal(state.page, 2);
  assert.equal(state.view, "unpaid");
  assert.deepEqual({ ...state.filters }, { ...filters, name: "", phone: "" });
  const action = (status, payment, fields) => work.nextWork({ kind: "stringing", status, payment: { status: payment }, ...fields });
  assert.equal(action("received", "pending").status, "in_progress");
  assert.equal(action("in_progress", "pending").status, "completed");
  assert.equal(action("completed", "pending").payment, true);
  assert.equal(action("completed", "paid").status, "picked_up");
  assert.equal(action("picked_up", "pending").payment, true);
  assert.equal(action("completed", "paid", { kind: "etc" }).status, undefined);
  assert.equal(action("received", "paid", { packageUsage: { passId: "pass" } }).label, "보정 확인");
  assert.equal(action("completed", "pending", { paymentExcluded: true }).payment, undefined);
  for (const result of [action("picked_up", "paid"), action("canceled", "pending"), action("completed", "refunded")]) {
    assert.equal(result.label, "기록 보기");
  }
});

test("오프라인 선택은 재조회와 전체 선택 후에도 최초 버전을 유지한다", () => {
  const rows = [{ id: "A", workRevision: 0 }, { id: "B", workRevision: 3 }];
  const first = work.changeSelection([], rows.slice(0, 1), true);
  rows[0].workRevision++;
  const all = work.changeSelection(first, rows, true);
  assert.equal(all.length, 2);
  assert.equal(all[0].expectedRevision, 0);
  assert.equal(all[1].expectedRevision, 3);
  assert.ok(work.selectionChanged(all, rows));
  const rest = work.changeSelection(all, rows.slice(0, 1), false);
  assert.equal(rest.length, 1);
  assert.equal(rest[0].id, "B");
  assert.ok(work.selectionChanged(rest, []));
  assert.equal(work.selectionChanged(rest, rows), false);
  assert.equal(work.changeSelection(rest, rows, false).length, 0);
});
