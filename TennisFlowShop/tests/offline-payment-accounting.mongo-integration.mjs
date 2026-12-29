// 독립 실행 전용. 기본 계약 테스트에서 실행하지 않으며 .env를 로드하지 않는다.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { isDeepStrictEqual } from "node:util";
import { MongoClient, ObjectId } from "mongodb";
import ts from "typescript";
import { z } from "zod";

const demo = "tennis_academy_demo";
const runId = `offline-integration:${randomUUID()}`;
const marker = { offlineIntegrationRunId: runId };
const collections = [
  "audits", "service_pass_consumptions", "service_passes", "packageOrders", "offline_service_records", "offline_customers",
];
const writableCollections = ["offline_service_records", "offline_customers", "packageOrders", "service_passes"];
const ids = Object.fromEntries(collections.map((name) => [name, []]));
const actor = new ObjectId();
let phase = "환경 검사";
let writesStarted = false;

function uriForDemo() {
  const uri = process.env.MONGODB_URI ?? "";
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+@[^/]+\/([^?]+)(?:\?(.*))?$/i.exec(uri);
  assert.ok(match && decodeURIComponent(match[1]) === demo);
  assert.equal(process.env.MONGODB_DB, demo);
  assert.equal(process.env.OFFLINE_DEMO_WRITE_APPROVAL, "ALLOW_OFFLINE_DEMO_TEST");
  for (const [key, value] of new URLSearchParams(match[2])) {
    const name = key.toLowerCase();
    assert.ok(!(["tls", "ssl"].includes(name) && value.toLowerCase() !== "true"));
    assert.ok(!(["tlsinsecure", "tlsallowinvalidcertificates", "tlsallowinvalidhostnames"].includes(name) && value.toLowerCase() !== "false"));
  }
  return uri;
}

async function preflight(db) {
  assert.equal(db.databaseName, demo);
  const { authInfo } = await db.command({ connectionStatus: 1, showPrivileges: true });
  assert.equal(authInfo?.authenticatedUsers?.length, 1);
  assert.ok(authInfo.authenticatedUserRoles?.length);
  assert.ok(authInfo.authenticatedUserRoles.every(({ db: name, role }) => name === demo && ["read", "readWrite"].includes(role)));
  assert.ok(authInfo.authenticatedUserRoles.some(({ role }) => role === "readWrite"));
  const privileges = authInfo.authenticatedUserPrivileges;
  assert.ok(privileges?.length);
  assert.ok(privileges.every(({ resource, actions }) => resource?.db === demo &&
    typeof resource.collection === "string" && !resource.cluster && !resource.anyResource && actions?.length));
  const hello = await db.command({ hello: 1 });
  assert.ok((hello.setName || hello.msg === "isdbgrid") && hello.logicalSessionTimeoutMinutes != null);
  for (const name of collections) {
    const allowed = new Set(privileges.filter(({ resource }) =>
      resource.collection === "" || resource.collection === name).flatMap(({ actions }) => actions));
    for (const action of ["find", "insert", "remove", "listIndexes", ...(writableCollections.includes(name) ? ["update"] : [])]) {
      assert.ok(allowed.has(action), name);
    }
    // Atlas에서는 이름 배열 필터 대신 컬렉션을 하나씩 조회한다.
    const info = await db.listCollections({ name }, { nameOnly: false }).next();
    assert.ok(info?.type === "collection" && !info.options?.capped && !info.options?.timeseries && !info.options?.clusteredIndex, name);
    const indexes = await db.collection(name).listIndexes().toArray();
    const hasKey = (key) => indexes.some((index) => JSON.stringify(index.key) === JSON.stringify(key) && !index.hidden);
    assert.ok(hasKey({ _id: 1 }), name);
    if (name === "offline_service_records") {
      assert.ok(hasKey({ occurredAt: -1 }) && hasKey({ offlineCustomerId: 1 }), name);
    }
    console.log(`준비 확인: ${name} / 인덱스 ${indexes.length}개`);
  }
  const session = db.client.startSession();
  try {
    await session.withTransaction(() => db.collection("offline_service_records").findOne({ _id: new ObjectId(), ...marker }, { session }));
  } finally {
    await session.endSession();
  }
}

function load(path, imports = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const loaded = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports){${outputText}\n})`, { Date, Response })(
    (id) => {
      // 서비스 DB 초기화와 네트워크 모듈은 허용 목록에 없다.
      assert.ok(Object.hasOwn(imports, id));
      return imports[id];
    }, loaded, loaded.exports,
  );
  return loaded.exports;
}

function modules(db) {
  const kst = load("lib/date/kst.ts");
  const dates = load("lib/date/payment-event-date.ts");
  const accounting = load("lib/offline/payment-accounting.ts", {
    "@/lib/date/kst": kst, "@/lib/date/payment-event-date": dates,
  });
  const offlinePackage = load("app/api/admin/offline/_lib/packageOrderOffline.ts");
  const common = {
    zod: { z },
    "node:util": { isDeepStrictEqual },
    "node:crypto": { createHash },
    "@/lib/offline/work": load("lib/offline/work.ts"),
    mongodb: { ObjectId },
    "next/server": { NextResponse: Response },
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, db, admin: { _id: actor, role: "superadmin" } }) },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => ({ ok: true }) },
    "@/lib/offline/payment-accounting": accounting,
    "@/lib/admin/appendAdminAudit": { appendAdminAudit: async () => {} },
    "@/lib/offline/validators": load("lib/offline/validators.ts", {
      "mongodb": { ObjectId }, zod: { z }, "@/lib/offline/normalizers": load("lib/offline/normalizers.ts"),
    }),
  };
  return {
    money: load("app/api/admin/offline/records/[id]/payment/route.ts", {
      ...common,
      "node:crypto": { createHash },
      "@/lib/admin/roles": load("lib/admin/roles.ts"),
      "@/lib/audit": load("lib/audit.ts", { mongodb: { ObjectId } }),
    }).POST,
    patch: load("app/api/admin/offline/records/[id]/route.ts", common).PATCH,
    remove: load("app/api/admin/offline/records/bulk/route.ts", common).DELETE,
    packageRefund: load("app/api/admin/offline/package-orders/[id]/refund/route.ts", {
      ...common, zod: { z }, "@/lib/date/kst": kst,
      "@/app/api/admin/offline/_lib/packageOrderOffline": offlinePackage,
    }).POST,
    summary: load("app/api/admin/offline/_lib/revenueSummary.ts", {
      "./packageOrderOffline": offlinePackage,
      "@/app/api/settlements/_lib/settlementPolicy": load("app/api/settlements/_lib/settlementPolicy.ts"),
      "@/lib/date/kst": kst,
      "@/lib/date/payment-event-date": dates,
      "@/lib/offline/payment-accounting": accounting,
    }),
  };
}

function isolation(db, state) {
  const owned = (name, filter) => ({ $and: [filter, marker, { _id: { $in: ids[name] } }] });
  const packageUpdate = (name, update) => {
    if (state.failPackageWrite !== name) return update;
    // 라우트의 $set.status와 충돌시켜 MongoDB 자체의 쓰기 오류를 유도한다.
    assert.ok(Object.hasOwn(update.$set, "status"));
    return { ...update, $unset: { status: "" } };
  };
  return {
    client: { startSession: () => db.client.startSession() },
    collection(name) {
      assert.ok(collections.includes(name));
      const col = db.collection(name);
      return {
        async findOne(filter, opts) {
          const doc = await col.findOne(owned(name, filter), opts);
          if (name === "offline_service_records") await state.waitForRace?.(filter, opts);
          return doc;
        },
        find(filter, opts) {
          if (state.explain) state.plans.set(name, { filter, opts });
          return col.find(owned(name, filter), opts);
        },
        countDocuments(filter, opts) {
          assert.ok(name === "service_pass_consumptions" && opts?.session?.inTransaction());
          return col.countDocuments(owned(name, filter), opts);
        },
        async updateOne(filter, update, opts) {
          assert.ok(opts?.session?.inTransaction() && !opts.upsert &&
            ["offline_service_records", "offline_customers", "packageOrders"].includes(name));
          const result = await col.updateOne(owned(name, filter), packageUpdate(name, update), opts);
          if (name === "packageOrders" && state.failPackageWrite === "service_passes") {
            state.orderWrittenBeforePassFailure = result.modifiedCount === 1;
          }
          return result;
        },
        updateMany(filter, update, opts) {
          assert.ok(name === "service_passes" && opts?.session?.inTransaction() && !opts.upsert);
          return col.updateMany(owned(name, filter), packageUpdate(name, update), opts);
        },
        findOneAndUpdate(filter, update, opts) {
          assert.ok(opts?.session && name === "offline_service_records" && !opts.upsert);
          return col.findOneAndUpdate(owned(name, filter), update, opts);
        },
        deleteMany(filter, opts) {
          assert.ok(opts?.session && name === "offline_service_records");
          return col.deleteMany(owned(name, filter), opts);
        },
        insertOne(doc, opts) {
          assert.ok(name === "audits" && opts?.session && doc.requestId?.startsWith(`${runId}:`) &&
            ids.offline_service_records.some((id) => id.equals(doc.targetId)));
          const _id = state.auditCollision ?? new ObjectId();
          if (!state.auditCollision) ids.audits.push(_id);
          return col.insertOne({ ...doc, ...marker, _id }, opts);
        },
      };
    },
  };
}

async function seed(db, name, doc) {
  const _id = new ObjectId();
  ids[name].push(_id);
  writesStarted = true;
  await db.collection(name).insertOne({ ...doc, ...marker, _id });
  return _id;
}

function ownedAuditFilter() {
  return { ...marker, _id: { $in: ids.audits }, targetId: { $in: ids.offline_service_records },
    requestId: { $regex: `^${runId}:` } };
}

async function clean(db) {
  let failed = false;
  for (const name of collections) {
    const filter = name === "audits" ? ownedAuditFilter() : { ...marker, _id: { $in: ids[name] } };
    try {
      await db.collection(name).deleteMany(filter);
      const remaining = await db.collection(name).countDocuments(marker);
      if (remaining) {
        failed = true;
        console.error(`정리 후 잔여: ${name} / ${remaining}건 / ${runId}`);
      }
    } catch {
      failed = true;
      console.error(`정리 실패: ${name} / ${runId}`);
    }
  }
  if (failed) process.exitCode = 1;
  else console.log("정리 완료: 테스트 문서 잔여 0건");
}

const kstPaid = "2026-11-30T14:59:59.999Z";
const kstRefund = "2026-11-30T15:00:00.000Z";
const workDay = new Date("2026-10-01T00:00:00+09:00");
const confirm = { action: "confirm", revision: 0, amount: 30000, method: "cash", paidAt: kstPaid };
const refund = { action: "refund", revision: 1, amount: 30000, refundedAt: kstRefund, reason: "격리 전액 환불" };
const facts = {
  paid: { key: "paid", amount: 30000, method: "cash", dateBasis: "confirmed", occurredAt: kstPaid },
  refund: { key: "refund", paidKey: "paid", amount: 30000, occurredAt: kstRefund },
};
const record = (customer, extra = {}) => ({
  offlineCustomerId: customer, kind: "stringing", source: "offline_admin", occurredAt: workDay,
  payment: { status: "pending", method: "cash", amount: 30000 }, ...extra,
});
const accounting = (paid, refundValue, extra = {}) => ({ version: 1, revision: 2, paid, refund: refundValue, ...extra });
const amounts = ({ paidAmount, refundedAmount, netAmount, totalCount }) => [paidAmount, refundedAmount, netAmount, totalCount];

async function exerciseWrites(db, api, state, customer, commandErrors) {
  const records = db.collection("offline_service_records");
  const customers = db.collection("offline_customers");
  const audits = db.collection("audits");
  const call = (handler, id, body, name, workRevision) => handler(
    new Request("https://integration.invalid/offline", {
      method: handler === api.patch ? "PATCH" : handler === api.remove ? "DELETE" : "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": `${runId}:${name}`,
        ...(workRevision === undefined ? {} : { "X-Offline-Work-Revision": String(workRevision) }) },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
  const money = (id, body, key, workRevision = 0) => call(api.money, id, body, key, workRevision);
  const id = await seed(db, "offline_service_records", record(customer));
  assert.equal((await money(id, confirm, "confirm")).status, 200);
  assert.equal((await money(id, confirm, "confirm")).status, 200);
  assert.equal((await money(id, { ...confirm, amount: 1 }, "confirm")).status, 409);
  assert.equal((await call(api.patch, id, { expectedRevision: 1, mode: "edit", payment: { amount: 1 } }, "patch")).status, 409);
  assert.equal((await call(api.remove, id, { targets: [{ id: String(id), expectedRevision: 1 }] }, "delete")).status, 409);

  const sessions = new Set();
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  const timer = setTimeout(release, 5000);
  state.waitForRace = async (filter, opts) => {
    if (!id.equals(filter._id) || !opts?.session || sessions.has(opts.session) || sessions.size >= 2) return;
    sessions.add(opts.session);
    if (sessions.size === 2) release();
    await ready;
  };
  const beforeConflict = commandErrors(112);
  let outcomes;
  try {
    outcomes = await Promise.allSettled([money(id, refund, "refund-a", 1), money(id, refund, "refund-b", 1)]);
  } finally {
    clearTimeout(timer);
    state.waitForRace = undefined;
  }
  assert.equal(sessions.size, 2);
  assert.ok(outcomes.every((result) => result.status === "fulfilled"));
  assert.deepEqual(outcomes.map((result) => result.value.status).sort(), [200, 409]);
  assert.ok(commandErrors(112) > beforeConflict);
  assert.equal((await money(id, refund, "stale", 1)).status, 409);
  assert.equal((await money(id, confirm, "confirm")).status, 200);
  const saved = await records.findOne({ _id: id, ...marker });
  assert.equal(saved.payment.status, "refunded");
  assert.equal(saved.paymentAccounting.paid.amount, 30000);
  assert.equal(saved.paymentAccounting.refund.amount, 30000);
  assert.equal(saved.paymentAccounting.revision, 2);
  assert.equal(await audits.countDocuments({ ...marker, targetId: id }), 2);
  assert.equal((await customers.findOne({ _id: customer, ...marker })).stats.totalPaid, 0);

  const badCustomer = await seed(db, "offline_customers", { name: runId, stats: { totalPaid: "invalid-fixture" } });
  const bad = await seed(db, "offline_service_records", record(badCustomer));
  const beforeTypeError = commandErrors(14);
  assert.equal((await money(bad, confirm, "fail-customer")).status, 500);
  assert.ok(commandErrors(14) > beforeTypeError);
  assert.equal((await records.findOne({ _id: bad, ...marker })).paymentAccounting, undefined);
  assert.equal((await customers.findOne({ _id: badCustomer, ...marker })).stats.totalPaid, "invalid-fixture");
  assert.equal(await audits.countDocuments({ ...marker, targetId: bad }), 0);

  const failedAudit = await seed(db, "offline_service_records", record(customer));
  state.auditCollision = await seed(db, "audits", { type: "integration_collision", targetId: failedAudit, requestId: `${runId}:seed-collision` });
  try {
    const beforeDuplicate = commandErrors(11000);
    assert.equal((await money(failedAudit, confirm, "fail-audit")).status, 500);
    assert.ok(commandErrors(11000) > beforeDuplicate);
  } finally {
    state.auditCollision = undefined;
  }
  assert.equal((await records.findOne({ _id: failedAudit, ...marker })).paymentAccounting, undefined);
  assert.equal((await customers.findOne({ _id: customer, ...marker })).stats.totalPaid, 0);
  assert.equal(await audits.countDocuments({ ...marker, targetId: failedAudit }), 1);

  const legacyCustomer = await seed(db, "offline_customers", { name: runId, stats: { totalPaid: 30000 } });
  const legacy = await seed(db, "offline_service_records", {
    offlineCustomerId: legacyCustomer, kind: "stringing", source: "offline_admin",
    payment: { status: "paid", method: "cash", amount: 30000 },
  });
  assert.equal((await money(legacy, { ...refund, revision: 0 }, "legacy-refund-without-paid-date")).status, 200);
  const savedLegacy = await records.findOne({ _id: legacy, ...marker });
  assert.equal(savedLegacy.payment.paidAt, undefined);
  assert.equal(savedLegacy.paymentAccounting.paid.occurredAt, null);
  assert.equal(savedLegacy.paymentAccounting.paid.amount, 30000);
  assert.equal(savedLegacy.paymentAccounting.refund.paidKey, savedLegacy.paymentAccounting.paid.key);
  assert.equal(savedLegacy.paymentAccounting.refund.occurredAt.toISOString(), kstRefund);
}

async function exercisePackageRefund(db, scoped, api, state, commandErrors) {
  const price = 35000.01234;
  const paidAt = new Date("2025-11-30T14:59:59.999Z");
  const refundedAt = "2025-11-30T15:00:00.000Z";
  const userId = new ObjectId();
  const orderId = await seed(db, "packageOrders", {
    userId, createdAt: paidAt, status: "결제완료", paymentStatus: "결제완료", totalPrice: price,
    packageInfo: { price },
    paymentInfo: { status: "paid", approvedAt: paidAt },
    history: [{ status: "결제완료", date: paidAt }],
    meta: { source: "offline_admin", channel: "offline", paymentMethod: "card", paidAt: paidAt.toISOString() },
  });
  const passId = await seed(db, "service_passes", {
    userId, orderId, orderItemId: String(orderId), packageSize: 10, usedCount: 0, remainingCount: 10,
    status: "active", purchasedAt: paidAt, expiresAt: null, redemptions: [], createdAt: paidAt, updatedAt: paidAt,
  });
  const consumptionId = await seed(db, "service_pass_consumptions", {
    passId, applicationId: new ObjectId(), usedAt: paidAt, count: 1, reverted: false, createdAt: paidAt,
  });
  const order = () => scoped.collection("packageOrders").findOne({ _id: orderId });
  const pass = () => scoped.collection("service_passes").findOne({ _id: passId });
  const originalOrder = await order();
  const originalPass = await pass();
  assert.ok(originalOrder && originalPass);
  const requestRefund = (refundAmount = price) => api.packageRefund(
    new Request("https://integration.invalid/offline/package-refund", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "격리 패키지 전액 환불", refundedAt, refundAmount }),
    }),
    { params: Promise.resolve({ id: String(orderId) }) },
  );
  const expectRejected = async (response, status, message) => {
    assert.equal(response.status, status);
    assert.equal((await response.json()).message, message);
    assert.deepEqual(await order(), originalOrder);
    assert.deepEqual(await pass(), originalPass);
  };
  await expectRejected(await requestRefund(Math.round(price)), 400, "refund amount must equal paid amount");
  await expectRejected(await requestRefund(), 409, "package already used");
  const cleared = await db.collection("service_pass_consumptions").deleteOne({
    ...marker, passId, _id: { $eq: consumptionId, $in: ids.service_pass_consumptions },
  });
  assert.equal(cleared.deletedCount, 1);

  for (const name of ["packageOrders", "service_passes"]) {
    const priorErrors = commandErrors(40);
    state.failPackageWrite = name;
    try {
      await expectRejected(await requestRefund(), 500, "refund failed");
      assert.ok(commandErrors(40) > priorErrors);
      if (name === "service_passes") assert.equal(state.orderWrittenBeforePassFailure, true);
    } finally {
      state.failPackageWrite = undefined;
    }
  }

  const response = await requestRefund();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.item.refundAmount, price);
  assert.deepEqual(body.passes, [{ id: String(passId), status: "cancelled" }]);
  const savedOrder = await order();
  const savedPass = await pass();
  assert.equal(savedOrder.totalPrice, price);
  assert.equal(savedOrder.paymentInfo.approvedAt.toISOString(), paidAt.toISOString());
  assert.equal(savedOrder.paymentStatus, "환불");
  assert.equal(savedOrder.refundAmount, price);
  assert.equal(savedOrder.refundedAt.toISOString(), refundedAt);
  assert.equal(savedPass.status, "cancelled");
  const repeated = await requestRefund();
  assert.equal(repeated.status, 409);
  assert.equal((await repeated.json()).message, "package order already refunded");
  assert.deepEqual(await order(), savedOrder);
  assert.deepEqual(await pass(), savedPass);

  const { buildOfflineRevenueSummary, parseOfflineSummaryDateBoundary } = api.summary;
  const period = async (from, to) => (await buildOfflineRevenueSummary(scoped, {
    from: parseOfflineSummaryDateBoundary(from, "from"), to: parseOfflineSummaryDateBoundary(to, "to"),
  })).packageSales;
  assert.deepEqual(amounts(await period("2025-11-01", "2025-11-30")), [price, 0, price, 1]);
  assert.deepEqual(amounts(await period("2025-12-01", "2025-12-31")), [0, price, -price, 1]);
  assert.deepEqual(amounts(await period("2025-11-01", "2025-12-31")), [price, price, 0, 1]);
}

function planStages(plan, result = new Set()) {
  if (plan && typeof plan === "object") {
    if (typeof plan.stage === "string") result.add(plan.stage);
    for (const child of Object.values(plan)) planStages(child, result);
  }
  return result;
}

async function exerciseSummary(db, scoped, summary, state, customer) {
  const paid = { ...facts.paid, occurredAt: new Date(kstPaid) };
  const sameDay = accounting(paid, { ...facts.refund, occurredAt: "2026-11-30T23:59:59.999+0900" });
  const dateMoved = accounting(paid, null, { corrected: {
    paid: { ...paid, amount: 7000, occurredAt: "2027-01-01T00:00:00.000+09:00" }, refund: null,
  } });
  const legacy = (amount) => record(customer, { occurredAt: new Date("2026-10-01T03:00:00Z"), payment: { status: "paid", method: "cash", amount } });
  for (const amount of [10000, 19000, 25000, 40000]) {
    await seed(db, "offline_service_records", legacy(amount));
  }
  for (const [value, extra] of [
    [sameDay, {}], [dateMoved, {}],
    [accounting(paid, facts.refund, { corrected: { paid: null, refund: null } }), {}],
    [accounting({ ...paid, amount: 4000 }, { ...facts.refund, amount: 4000 }, { corrected: { paid: { ...paid, amount: 4000 }, refund: null } }), {}],
    [accounting(paid, facts.refund, { version: 9 }), {}],
    [accounting(paid, facts.refund), { source: "private_payment" }],
    [accounting(paid, facts.refund), { revenueExcluded: true }],
    [accounting(paid, facts.refund), { privatePaymentId: null }],
  ]) {
    await seed(db, "offline_service_records", record(customer, {
      payment: { status: "paid", amount: 30000, method: "cash" }, paymentAccounting: value, ...extra,
    }));
  }
  await seed(db, "offline_service_records", record(customer, { payment: { status: "refunded", amount: 9000 } }));
  const pack = (totalPrice, paymentStatus, extra = {}) => ({
    createdAt: workDay, totalPrice, paymentStatus, paymentInfo: { status: "paid", approvedAt: "2026-11-30T23:59:59.999+0900" },
    meta: { source: "offline_admin", paymentMethod: "card", requiresOfflineIssueReconcile: true }, ...extra,
  });
  await seed(db, "packageOrders", pack(12000, "환불", {
    refundedAt: new Date(kstRefund), refundAmount: 12000, history: [{ status: "결제완료" }, { status: "환불" }],
  }));
  await seed(db, "packageOrders", pack(34000, "결제대기"));
  await seed(db, "packageOrders", pack(0, "결제완료"));
  await seed(db, "packageOrders", pack(1.5, "결제완료"));
  await seed(db, "packageOrders", pack(100000, "결제완료", { meta: { source: "online" } }));

  const period = (from, to, groupBy = "month") => summary.buildOfflineRevenueSummary(scoped, {
    from: summary.parseOfflineSummaryDateBoundary(from, "from"),
    to: summary.parseOfflineSummaryDateBoundary(to, "to"), groupBy,
  });
  const oct = await period("2026-10-01", "2026-10-31");
  assert.deepEqual(amounts(oct.records), [94000, 0, 94000, 6]); // 미결제 롤백 사례 2건 포함
  state.explain = true;
  const nov = await period("2026-11-30", "2026-11-30", "day");
  state.explain = false;
  assert.deepEqual(amounts(nov.records), [64000, 30000, 34000, 3]);
  assert.deepEqual(amounts(nov.packageSales), [12001.5, 0, 12001.5, 4]);
  assert.equal(nov.packageSales.paidCount, 3);
  assert.equal(nov.packageSales.issueFailedCount, 4);
  assert.equal(nov.packageSales.pendingAmount, 34000);
  assert.equal(nov.daily[0].date, "2026-11-30");
  const dec = await period("2026-12-01", "2026-12-31");
  assert.deepEqual(amounts(dec.records), [0, 60000, -60000, 2]);
  assert.deepEqual(amounts(dec.total), [0, 72000, -72000, 3]);
  assert.equal(dec.daily.length, 0);
  const jan = await period("2027-01-01", "2027-01-31");
  assert.deepEqual(amounts(jan.records), [7000, 0, 7000, 1]);

  phase = "데모 조회 실행 계획";
  for (const [name, { filter, opts }] of state.plans) {
    // UUID를 빼서 서비스와 동일한 실행 계획을 확인한다. explain은 문서 원문을 반환하지 않는다.
    const plan = await db.collection(name).find(filter, { ...opts, maxTimeMS: 5000 }).explain("executionStats");
    const stats = plan.executionStats;
    assert.ok(stats);
    console.log(JSON.stringify({ collection: name, stages: [...planStages(plan.queryPlanner.winningPlan)],
      docsExamined: stats.totalDocsExamined, keysExamined: stats.totalKeysExamined, returned: stats.nReturned }));
  }
}

async function main() {
  const client = new MongoClient(uriForDemo(), {
    tls: true, readPreference: "primary", monitorCommands: true,
    mongodbLogComponentSeverities: { default: "off" }, mongodbLogPath: { write() {} },
  });
  const db = client.db();
  const failures = new Map();
  const commandErrors = (code) => failures.get(code) ?? 0;
  const recordError = (code) => {
    if ([14, 40, 112, 11000].includes(code)) failures.set(code, commandErrors(code) + 1);
  };
  client.on("commandFailed", ({ failure }) => recordError(failure?.code));
  client.on("commandSucceeded", ({ reply }) => {
    for (const error of reply?.writeErrors ?? []) recordError(error.code);
  });
  try {
    phase = "데모 연결·권한·컬렉션·인덱스 확인";
    assert.equal(db.databaseName, demo);
    await client.connect();
    await preflight(db);
    const state = { plans: new Map(), explain: false };
    const scoped = isolation(db, state);
    const api = modules(scoped);
    phase = "실제 트랜잭션·재시도·경합·롤백";
    const customer = await seed(db, "offline_customers", { name: runId, stats: { totalPaid: 0 } });
    await exerciseWrites(db, api, state, customer, commandErrors);
    console.log(`통과: 금전 쓰기·경합·롤백 / write conflict ${commandErrors(112)}건`);
    phase = "실제 MongoDB 기간 필터와 집계";
    await exerciseSummary(db, scoped, api.summary, state, customer);
    console.log("통과: 기간 집계·실행 계획");
    phase = "실제 소수 패키지 환불·롤백·집계";
    await exercisePackageRefund(db, scoped, api, state, commandErrors);
    console.log("통과: 소수 패키지 환불·롤백·집계");
  } catch {
    process.exitCode = 1;
    console.error(`실패: ${phase} / ${runId}`);
  } finally {
    try { if (writesStarted) await clean(db); }
    finally {
      try { await client.close(); }
      catch { process.exitCode = 1; console.error(`연결 종료 실패: ${runId}`); }
    }
  }
}

await main().catch(() => {
  process.exitCode = 1;
  console.error(`실패: ${phase} / ${runId}`);
});
