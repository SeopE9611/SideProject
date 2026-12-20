// 독립 실행 전용. 실제 MongoDB와 합성 NICEPAY 응답을 사용한다. .env는 로드하지 않는다.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { MongoClient, ObjectId } from "mongodb";
import ts from "typescript";

const demo = "tennis_academy_demo";
const isolated = process.argv.includes("--isolated-local");
const localName = `sp03b03_${randomUUID().replaceAll("-", "")}`;
const runId = `stringing-nice-integration:${randomUUID()}`;
const marker = { stringingNiceIntegrationRunId: runId };
const applications = "stringing_applications";
const sessions = "toss_payment_sessions";
const visitGuards = "stringing_visit_slot_guards";
const collections = [sessions, applications, visitGuards];
const ids = Object.fromEntries(collections.map((name) => [name, new Set()]));
const visitDate = new Date(Date.now() + (90 + parseInt(runId.slice(-4), 16) % 180) * 86400000).toISOString().slice(0, 10);
const visitTimes = ["10:00", "10:30"];
const allowedGuardIds = visitTimes.map((time) => `${visitDate}:${time}`);
const owner = new ObjectId();
const syntheticKey = "stringing-integration-client";
const syntheticSecret = "stringing-integration-secret";
const amount = 12000;
let phase = "환경 검사";

function demoUri() {
  const uri = process.env.MONGODB_URI ?? "";
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+@[^/]+\/([^?]+)(?:\?(.*))?$/i.exec(uri);
  assert.ok(match && decodeURIComponent(match[1]) === demo);
  assert.equal(process.env.MONGODB_DB, demo);
  assert.equal(process.env.STRINGING_NICE_DEMO_WRITE_APPROVAL, "ALLOW_STRINGING_NICE_DEMO_TEST");
  for (const [key, value] of new URLSearchParams(match[2])) {
    const name = key.toLowerCase();
    assert.ok(!(["tls", "ssl"].includes(name) && value.toLowerCase() !== "true"));
    assert.ok(!(["tlsinsecure", "tlsallowinvalidcertificates", "tlsallowinvalidhostnames"].includes(name) && value.toLowerCase() !== "false"));
  }
  return uri;
}

async function verifyDemo(db) {
  assert.equal(db.databaseName, demo);
  const { authInfo } = await db.command({ connectionStatus: 1, showPrivileges: true });
  assert.equal(authInfo?.authenticatedUsers?.length, 1);
  assert.ok(authInfo.authenticatedUserRoles?.every(({ db: name, role }) =>
    name === demo && ["read", "readWrite"].includes(role)));
  assert.ok(authInfo.authenticatedUserRoles.some(({ role }) => role === "readWrite"));
  const privileges = authInfo.authenticatedUserPrivileges;
  assert.ok(privileges?.length);
  assert.ok(privileges.every(({ resource, actions }) => resource?.db === demo &&
    typeof resource.collection === "string" && !resource.cluster && !resource.anyResource && actions?.length));
  const hello = await db.command({ hello: 1 });
  assert.ok((hello.setName || hello.msg === "isdbgrid") && hello.logicalSessionTimeoutMinutes != null);

  for (const name of collections) {
    phase = `권한·컬렉션·인덱스 확인 / ${name}`;
    const allowed = new Set(privileges.filter(({ resource }) =>
      resource.collection === "" || resource.collection === name).flatMap(({ actions }) => actions));
    for (const action of ["find", "insert", "update", "remove", "listIndexes"]) assert.ok(allowed.has(action));
    const info = await db.listCollections({ name }, { nameOnly: false }).next();
    assert.ok(info?.type === "collection" && !info.options?.capped && !info.options?.timeseries && !info.options?.clusteredIndex);
    const indexes = await db.collection(name).listIndexes().toArray();
    const hasIndex = (field, uniqueSparse = false) => indexes.some((index) =>
      Object.keys(index.key).length === 1 && index.key[field] === 1 && !index.hidden &&
      (!uniqueSparse || (index.unique && index.sparse && !index.partialFilterExpression)));
    assert.ok(hasIndex("_id"));
    if (name === sessions) {
      assert.ok(hasIndex("niceOrderId", true) && hasIndex("tossOrderId", true));
      const expiryTtl = indexes.some((index) => index.key.expiresAt === 1 && index.expireAfterSeconds != null);
      console.log(`세션 expiresAt TTL: ${expiryTtl ? "있음" : "없음"} / 논리 시간 검증과 실제 TTL 삭제는 별도`);
    }
    console.log(`준비 확인: ${name} / 인덱스 ${indexes.length}개`);
  }

  phase = "데모 트랜잭션 읽기 확인";
  const tx = db.client.startSession({ defaultTransactionOptions: { writeConcern: { w: "majority" } } });
  try {
    await tx.withTransaction(() => db.collection(applications).findOne({ _id: new ObjectId(), ...marker }, { session: tx }));
  } finally {
    await tx.endSession();
  }
}

function isolatedUri() {
  const port = process.env.SP03B03_LOCAL_PORT;
  assert.ok(/^\d{4,5}$/.test(port ?? "") && Number(port) <= 65535 && Number(port) !== 27017);
  return `mongodb://127.0.0.1:${port}/${localName}?directConnection=true&replicaSet=sp03b03`;
}

async function prepareIsolatedDb(db) {
  const hello = await db.command({ hello: 1 });
  assert.equal(hello.setName, "sp03b03");
  assert.equal(hello.isWritablePrimary, true);
  assert.ok(hello.logicalSessionTimeoutMinutes != null);
  assert.equal(db.databaseName, localName);
  assert.deepEqual(await db.listCollections({}, { nameOnly: true }).toArray(), []);
  console.log(`격리 확인: MongoDB ${(await db.command({ buildInfo: 1 })).version} / replica set sp03b03 / 신규 DB ${localName}`);
  for (const name of [...collections, "settings", "stringing_nice_intent_heads", "stringing_nice_submission_intents"]) {
    await db.createCollection(name);
  }
  await load("lib/payments/toss/session.ts", {}, { now: Date.now() }).ensureTossPaymentSessionIndexes(db);
}

const track = (name, id) => ids[name].add(String(id));
const owned = (name, filter) => ({
  $and: [filter, marker, { _id: { $in: [...ids[name]].map((id) => name === visitGuards ? id : new ObjectId(id)) } }],
});

function scopedDb(db, state) {
  return {
    client: { startSession: (options) => db.client.startSession(options) },
    collection(name) {
      if (name === "settings") return {
        findOne: async ({ _id }) => {
          assert.equal(_id, "stringingSlots");
          return { _id, capacity: 1, interval: 30, start: "10:00", end: "11:00",
            businessDays: [0, 1, 2, 3, 4, 5, 6], bookingWindowDays: 300 };
        },
      };
      assert.ok(collections.includes(name));
      const col = db.collection(name);
      return {
        find(filter, options) {
          assert.equal(name, applications);
          assert.equal(filter["stringDetails.preferredDate"], visitDate);
          return col.find(owned(name, filter), options);
        },
        async findOne(filter, options) {
          const document = await col.findOne(owned(name, filter), options);
          if (name === applications && options?.session) await state.race?.(filter, options.session);
          return document;
        },
        insertOne(doc, options) {
          assert.ok(options?.session?.inTransaction());
          if (name === visitGuards) {
            assert.ok(allowedGuardIds.includes(doc._id) && doc.date === visitDate && visitTimes.includes(doc.time));
            track(name, doc._id);
            return col.insertOne({ ...doc, ...marker }, options);
          }
          assert.equal(name, sessions);
          assert.ok(doc._id instanceof ObjectId && doc.stringingAttemptId === String(doc._id));
          assert.ok(doc.provider === "nicepay" && doc.flowType === "stringing_application" && ids[applications].has(doc.applicationId));
          track(name, doc._id);
          return col.insertOne({
            ...doc, ...marker, ...(state.duplicateOrderId ? { niceOrderId: state.duplicateOrderId } : {}),
          }, options);
        },
        updateOne(filter, update, options) {
          assert.ok(!options?.upsert && (options?.session?.inTransaction() ||
            (name === applications && Object.hasOwn(update.$set, "paymentInfo.niceSync"))));
          // MongoDB 자체가 중복 경로를 거절하게 해 특정 세션 쓰기를 실패시킨다.
          const fail = name === sessions && state.failStage && update.$set?.status === state.failStage;
          return col.updateOne(owned(name, filter), fail ? { ...update, $unset: { status: "" } } : update, options);
        },
      };
    },
  };
}

function load(path, imports, clock, env = {}) {
  const input = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(input, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const compiledModule = { exports: {} };
  // 만료 경계는 코드의 시계만 전진시킨다. 실제 DB의 TTL 시간은 바뀌지 않는다.
  class FixtureDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock.now])); }
    static now() { return clock.now; }
    static [Symbol.hasInstance](date) { return date instanceof Date; }
  }
  vm.runInNewContext(`(function(require,module,exports){${outputText}\n})`, {
    // 라우트·슬롯 가드·MongoDB 드라이버가 같은 Error 계층으로 오류를 판별한다.
    Date: FixtureDate, Error, Request, Response, URL, URLSearchParams,
    process: { env: Object.freeze({ NICEPAY_CLIENT_KEY: syntheticKey, NICEPAY_SECRET_KEY: syntheticSecret, STRINGING_MEMBER_INTENTS_ORIGIN: "https://integration.invalid", ...env }) },
    fetch: () => { throw new Error("LIVE_IO_FORBIDDEN"); },
  })((id) => {
    assert.ok(Object.hasOwn(imports, id));
    return imports[id];
  }, compiledModule, compiledModule.exports);
  return compiledModule.exports;
}

const sign = (material) => createHash("sha256").update(material + syntheticSecret).digest("hex");
const pgTime = new Date(Date.now() - 10000).toISOString();
const cancelTime = new Date(Date.now() - 5000).toISOString();

function signedResult(orderId, tid, fields = {}) {
  const raw = {
    resultCode: "0000", tid, orderId, amount: String(amount), balanceAmt: String(amount),
    status: "paid", ediDate: pgTime, paidAt: pgTime, ...fields,
  };
  return { ...raw, signature: sign(raw.tid + raw.amount + raw.ediDate) };
}

function modules(db, state, mock) {
  const clock = state.clock;
  const loadModule = (path, imports = {}) => load(path, imports, clock);
  const dates = loadModule("lib/date/payment-event-date.ts");
  const slots = loadModule("app/features/stringing-applications/lib/slotEngine.ts");
  const visitGuard = loadModule("app/features/stringing-applications/lib/visitReservationGuard.ts", { "./slotEngine": slots });
  const booking = { guardVisitReservation: async (params) => {
    assert.ok(params.session.inTransaction() && ids[applications].has(String(params.excludeApplicationId)));
    state.visitChecks++;
    return visitGuard.guardVisitReservation(params);
  } };
  const sharedSession = loadModule("lib/payments/toss/session.ts", { mongodb: { ObjectId } });
  const paymentSession = {
    ...sharedSession,
    // 실제 인덱스는 verifyDemo에서 검사한다. 라우트에서는 DDL을 허용하지 않는다.
    ensureTossPaymentSessionIndexes: async () => {},
  };
  const shared = {
    mongodb: { ObjectId },
    "next/server": { NextResponse: { json: Response.json, redirect: (url, { status }) => Response.redirect(url, status) } },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => db, startSession: db.client.startSession }) },
    "@/lib/payments/toss/session": paymentSession,
    "@/lib/payments/nice/server": mock,
  };
  shared["@/lib/payments/nice/stringing-attempt"] = loadModule("lib/payments/nice/stringing-attempt.ts", {
    "node:crypto": { createHash, timingSafeEqual }, "node:buffer": { Buffer }, mongodb: { ObjectId },
    "@/app/features/stringing-applications/lib/collection": loadModule("app/features/stringing-applications/lib/collection.ts"),
    "@/app/features/stringing-applications/lib/visitReservationGuard": booking,
    "@/lib/date/payment-event-date": dates, "@/lib/payments/toss/session": paymentSession,
  });
  return {
    slots,
    confirm: loadModule("app/api/applications/stringing/[id]/confirm/route.ts", {
      ...shared,
      "next/headers": { cookies: async () => new Map([["accessToken", { value: "test" }]]) },
      "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: String(owner) }) },
      "@/lib/points.policy": { calcOrderEarnPoints: () => 100 },
      "@/lib/points.service": { grantPoints: () => { throw new Error("POINTS_WRITE_FORBIDDEN"); } },
      "@/lib/payments/nice/stringing-payment-policy": loadModule("lib/payments/nice/stringing-payment-policy.ts", {
        "@/lib/date/payment-event-date": dates,
      }),
      "@/lib/status/flow-status": loadModule("lib/status/flow-status.ts"),
    }).POST,
    prepare: loadModule("app/api/payments/nice/stringing/prepare/route.ts", {
      ...shared,
      "@/app/api/applications/stringing/_helpers/access-gate": {
        canAccessStringingApplicationById: async (id) => ids[applications].has(id)
          ? { ok: true, ownerUserId: String(owner) }
          : { ok: false, response: Response.json({}, { status: 403 }) },
      },
      "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => true },
      "@/app/features/stringing-applications/lib/slotEngine": slots,
      "@/lib/getBaseUrl": { getBaseUrl: () => "https://integration.invalid" },
    }).POST,
    returned: loadModule("app/api/payments/nice/stringing/return/route.ts", {
      ...shared, "@/lib/status/flow-status": loadModule("lib/status/flow-status.ts"),
    }).POST,
    sync: loadModule("app/api/applications/stringing/[id]/payment-sync/route.ts", {
      ...shared,
      "next/headers": { cookies: async () => new Map([["accessToken", { value: "test" }]]) },
      "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: String(owner), role: "admin" }) },
      "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: () => null },
      "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => ({ ok: true }) },
      "@/lib/date/kst": loadModule("lib/date/kst.ts"),
      "@/lib/date/payment-event-date": dates,
      "@/lib/payments/nice/cancel-events": loadModule("lib/payments/nice/cancel-events.ts", {
        "node:crypto": { createHash }, "@/lib/date/payment-event-date": dates,
      }),
    }).POST,
  };
}

async function seed(db, name, fields) {
  const _id = new ObjectId();
  track(name, _id);
  await db.collection(name).insertOne({ ...fields, ...marker, _id });
  return _id;
}

const post = (body) => new Request("https://integration.invalid/payment", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const redirectCode = (response) => new URL(response.headers.get("location")).searchParams.get("paymentError");

async function exercise(db, errorCount) {
  const state = { clock: { now: Date.now() }, visitChecks: 0 };
  const scoped = scopedDb(db, state);
  const application = (id) => scoped.collection(applications).findOne({ _id: id });
  const paymentSession = (orderId) => scoped.collection(sessions).findOne({ niceOrderId: orderId });
  const fixtures = new Map();
  let approvals = 0;
  let cancels = 0;
  let lookups = 0;

  const mock = {
    createNiceOrderId: () => `integration_${randomUUID()}`,
    buildNiceOrderName: () => "격리 교체서비스",
    extractNiceCardInfo: () => null, extractNiceEasyPayProvider: () => "",
    async approveNicePaymentByTid({ tid, amount: approvedAmount }) {
      approvals++;
      assert.equal(approvedAmount, amount);
      const id = fixtures.get(tid);
      assert.ok(id);
      const saved = await application(id);
      const attempt = saved.nicePaymentAttempt;
      assert.equal(attempt.status, "approving");
      assert.equal(attempt.tid, tid);
      assert.ok(attempt.approvalStartedAt instanceof Date);
      const savedSession = await paymentSession(attempt.orderId);
      assert.equal(savedSession.status, "approving");
      assert.equal(savedSession.paymentKey, tid);
      if (state.unknownApproval) throw new Error("synthetic approval connection lost");
      if (state.cancelMode && (!state.cancelTid || state.cancelTid === tid)) {
        const update = await db.collection(applications).updateOne(owned(applications, { _id: id }), { $inc: { totalPrice: 1 } });
        assert.equal(update.matchedCount, 1);
      }
      return signedResult(attempt.orderId, tid);
    },
    async cancelNicePaymentByTid({ orderId, tid }) {
      cancels++;
      const saved = await application(fixtures.get(tid));
      assert.equal(saved.nicePaymentAttempt.status, "cancel_pending");
      if (state.cancelMode === "unknown") throw new Error("synthetic cancel connection lost");
      return state.cancelMode === "failed"
        ? signedResult(orderId, tid, { resultCode: "9999" })
        : signedResult(orderId, tid, { status: "cancelled", balanceAmt: "0", cancelledAt: cancelTime });
    },
    async getNicePaymentByTid({ tid }) {
      lookups++;
      const saved = await application(fixtures.get(tid));
      assert.equal(saved.nicePaymentAttempt.status, "approved");
      return signedResult(saved.nicePaymentAttempt.orderId, tid, {
        status: "cancelled", balanceAmt: "0", cancelledAt: cancelTime, cancels: "[array]",
        "cancels.0.tid": "fixture-full-cancel", "cancels.0.amount": String(amount),
        "cancels.0.cancelledAt": cancelTime, ...state.lookupFields,
      });
    },
    getNicePaymentByOrderId: () => { throw new Error("unexpected order lookup"); },
  };
  const api = modules(scoped, state, mock);
  const create = (extra = {}) => seed(db, applications, {
    userId: owner, status: "검토 중", servicePaid: false, paymentMethod: "nicepay", paymentStatus: "결제대기",
    paymentInfo: { provider: "nicepay", status: "결제대기" }, totalPrice: amount,
    nicePaymentAttempt: { status: "unstarted" }, ...extra,
  });
  const prepare = (id, fields = {}) => api.prepare(post({ applicationId: String(id), ...fields }));
  const prepared = async (id) => {
    const res = await prepare(id);
    assert.equal(res.status, 200);
    return (await res.json()).nice.orderId;
  };
  const returned = (id, orderId, callbackAmount = amount) => {
    const tid = id.toHexString();
    fixtures.set(tid, id);
    const authToken = "integration-auth-token";
    return api.returned(post({
      orderId, tid, authToken, amount: callbackAmount, clientId: syntheticKey, authResultCode: "0000",
      signature: sign(authToken + syntheticKey + callbackAmount),
    }));
  };

  phase = "동시 Prepare 및 방문 가드 호출";
  // DB에 같은 날짜의 문서가 있으면 중단한다. 실행 중에도 조회·수정·정리는 실행 표식과 ID를 모두 요구한다.
  assert.equal(await db.collection(visitGuards).countDocuments({ _id: { $in: allowedGuardIds } }), 0);
  const visit = { collectionMethod: "visit", visitSlotCount: 2,
    stringDetails: { preferredDate: visitDate, preferredTime: visitTimes[0] } };
  const visitId = await create({ ...visit, niceVisitHoldUntil: new Date(state.clock.now - 1000) });
  const reserved = async () => Array.from(await api.slots.findFullyBookedTimesWithSpan(scoped, visitDate, 1, visitTimes));
  assert.deepEqual(await reserved(), []);
  const contenders = new Set();
  let release;
  const bothRead = new Promise((resolve) => { release = resolve; });
  const timeout = setTimeout(release, 5000);
  state.race = async (filter, session) => {
    if (!visitId.equals(filter._id) || contenders.has(session) || contenders.size >= 2) return;
    contenders.add(session);
    if (contenders.size === 2) release();
    await bothRead;
  };
  let concurrent;
  try { concurrent = await Promise.all([prepare(visitId), prepare(visitId)]); }
  finally { clearTimeout(timeout); state.race = undefined; }
  assert.equal(contenders.size, 2);
  assert.deepEqual(concurrent.map((res) => res.status).sort(), [200, 409]);
  const winningOrder = (await concurrent.find((res) => res.ok).json()).nice.orderId;
  assert.ok(state.visitChecks >= 1);
  assert.equal(await db.collection(sessions).countDocuments(owned(sessions, { applicationId: String(visitId) })), 1);
  assert.deepEqual(await reserved(), visitTimes);

  const beforeHoldExpiry = approvals;
  phase = "예약 보류 / 만료 직전 점유";
  const expiresAt = (await application(visitId)).nicePaymentAttempt.expiresAt.getTime();
  try {
    state.clock.now = expiresAt - 1;
    await checkReservation(reserved, visitTimes);
    state.clock.now = expiresAt + 1;
    phase = "예약 보류 / 만료 직후 Return 전 점유";
    await checkReservation(reserved, visitTimes);
    phase = "예약 보류 / 늦은 Return";
    const late = await returned(visitId, winningOrder);
    const location = late.headers.get("location");
    checkHttp(late, location ? redirectCode(late) : null, 303, "SESSION_EXPIRED");
    phase = "예약 보류 / 서버 만료 기록 후 해제";
    await checkReservation(reserved, []);
    phase = "예약 보류 / 다른 신청의 슬롯 확보";
    const other = await create({ ...visit, niceVisitHoldUntil: new Date(state.clock.now - 1000) });
    const replacement = await prepare(other);
    const replacementBody = await replacement.json().catch(() => null);
    checkHttp(replacement, replacementBody?.code ?? null, 200, null);
    assert.ok(replacementBody?.nice?.orderId);
    await checkReservation(reserved, visitTimes);
    phase = "예약 보류 / 기존 신청의 재확보 거절";
    const rejected = await prepare(visitId);
    const rejectedBody = await rejected.json().catch(() => null);
    checkHttp(rejected, rejectedBody?.code ?? null, 409, "VISIT_SLOT_UNAVAILABLE");
  } finally { state.clock.now = Date.now(); }
  phase = "예약 보류 / 늦은 승인 호출 없음";
  assert.equal(approvals, beforeHoldExpiry);

  phase = "미결제 교체완료 신청의 고객 확정 차단";
  const unpaidCompleted = await create({ status: "교체완료" });
  assert.equal((await api.confirm(post({}), { params: Promise.resolve({ id: String(unpaidCompleted) }) })).status, 409);
  assert.equal((await application(unpaidCompleted)).userConfirmedAt, undefined);
  assert.equal((await application(visitId)).nicePaymentAttempt.orderId, winningOrder);

  phase = "세션 삽입 실패 롤백";
  const insertFailure = await create();
  const duplicateErrors = errorCount(11000);
  state.duplicateOrderId = winningOrder;
  try { assert.equal((await prepare(insertFailure)).status, 500); }
  finally { state.duplicateOrderId = undefined; }
  assert.ok(errorCount(11000) > duplicateErrors);
  assert.equal((await application(insertFailure)).nicePaymentAttempt.status, "unstarted");
  assert.equal(await db.collection(sessions).countDocuments(owned(sessions, { applicationId: String(insertFailure) })), 0);

  phase = "승인 전 증거 실패와 승인 응답 유실";
  const unknownId = await create();
  const unknownOrder = await prepared(unknownId);
  const evidenceErrors = errorCount(40);
  state.failStage = "approving";
  try { assert.equal(redirectCode(await returned(unknownId, unknownOrder)), "PAYMENT_CHECK_REQUIRED"); }
  finally { state.failStage = undefined; }
  assert.ok(errorCount(40) > evidenceErrors);
  assert.equal(approvals, 0);
  assert.equal((await application(unknownId)).nicePaymentAttempt.status, "ready");
  assert.equal((await paymentSession(unknownOrder)).status, "ready");
  state.unknownApproval = true;
  try { assert.equal(redirectCode(await returned(unknownId, unknownOrder)), "APPROVAL_RESULT_UNKNOWN"); }
  finally { state.unknownApproval = false; }
  assert.equal((await application(unknownId)).nicePaymentAttempt.status, "approval_unknown");
  assert.equal((await paymentSession(unknownOrder)).status, "approval_unknown");
  assert.equal((await prepare(unknownId)).status, 409);
  assert.equal(redirectCode(await returned(unknownId, unknownOrder)), "PAYMENT_CHECK_REQUIRED");
  assert.equal(approvals, 1);

  phase = "정상 승인 및 승인 후 반영 실패";
  const successId = await create();
  const successOrder = await prepared(successId);
  assert.match((await returned(successId, successOrder)).headers.get("location"), /\/services\/success\?/);
  const paid = await application(successId);
  assert.equal(paid.paymentStatus, "결제완료");
  assert.equal(paid.servicePaid, true);
  assert.equal(paid.nicePaymentAttempt.status, "approved");
  assert.equal((await paymentSession(successOrder)).status, "approved");
  assert.equal((await paymentSession(successOrder)).niceAuthRaw, undefined);

  const unappliedId = await create();
  const unappliedOrder = await prepared(unappliedId);
  const applyErrors = errorCount(40);
  const beforeUnapplied = approvals;
  state.failStage = "approved";
  try { assert.equal(redirectCode(await returned(unappliedId, unappliedOrder)), "PAYMENT_CHECK_REQUIRED"); }
  finally { state.failStage = undefined; }
  assert.ok(errorCount(40) > applyErrors);
  const unapplied = await application(unappliedId);
  assert.equal(unapplied.servicePaid, false);
  assert.equal(unapplied.nicePaymentAttempt.status, "approved_unapplied");
  assert.ok(unapplied.nicePaymentAttempt.approvedAt instanceof Date);
  assert.equal((await paymentSession(unappliedOrder)).status, "approved_unapplied");
  assert.equal((await prepare(unappliedId)).status, 409);
  assert.equal(redirectCode(await returned(unappliedId, unappliedOrder)), "PAYMENT_CHECK_REQUIRED");
  assert.equal(approvals, beforeUnapplied + 1);

  phase = "활성 시도 교체·오래된 탭·늦은 Return";
  const restartId = await create();
  const restartOrder = await prepared(restartId);
  const initialAttemptId = (await application(restartId)).nicePaymentAttempt.id;
  const pending = await prepare(restartId);
  assert.equal(pending.status, 409);
  assert.equal((await pending.json()).attemptId, initialAttemptId);
  const beforeRestart = approvals;
  const restarts = await Promise.all([
    prepare(restartId, { expectedAttemptId: initialAttemptId }),
    prepare(restartId, { expectedAttemptId: initialAttemptId }),
  ]);
  assert.deepEqual(restarts.map((response) => response.status).sort(), [200, 409]);
  const restarted = (await restarts.find((response) => response.ok).json()).nice;
  assert.notEqual(restarted.orderId, restartOrder);
  assert.equal((await paymentSession(restartOrder)).status, "expired");
  assert.equal(redirectCode(await returned(restartId, restartOrder)), "PAYMENT_CHECK_REQUIRED");
  assert.equal(approvals, beforeRestart);
  assert.equal((await prepare(restartId, { expectedAttemptId: initialAttemptId, releaseOnly: true })).status, 409);
  assert.equal((await application(restartId)).nicePaymentAttempt.id, restarted.attemptId);
  const released = await prepare(restartId, { expectedAttemptId: restarted.attemptId, releaseOnly: true });
  assert.equal((await released.json()).released, true);
  assert.equal((await paymentSession(restarted.orderId)).status, "expired");
  assert.ok((await application(restartId)).nicePaymentAttempt.releasedAt instanceof Date);
  assert.equal(redirectCode(await returned(restartId, restarted.orderId)), "SESSION_EXPIRED");
  assert.equal(approvals, beforeRestart);

  phase = "만료·늦은 Return·신규 Prepare 경합";
  const expiredId = await create();
  const expiredOrder = await prepared(expiredId);
  const beforeExpiry = approvals;
  state.clock.now += 31 * 60 * 1000;
  try {
    const retained = await paymentSession(expiredOrder);
    assert.ok(retained && retained.expiresAt < new Date(state.clock.now));
    assert.equal(retained.applicationId, String(expiredId));
    const [old, replacement] = await Promise.all([returned(expiredId, expiredOrder), prepare(expiredId)]);
    assert.ok(["SESSION_EXPIRED", "PAYMENT_CHECK_REQUIRED"].includes(redirectCode(old)));
    assert.equal(replacement.status, 200);
    assert.notEqual((await replacement.json()).nice.orderId, expiredOrder);
    assert.equal((await paymentSession(expiredOrder)).status, "expired");
    assert.equal(redirectCode(await returned(expiredId, expiredOrder)), "PAYMENT_CHECK_REQUIRED");
  } finally { state.clock.now = Date.now(); }
  assert.equal(approvals, beforeExpiry);

  phase = "자동 취소 성공·실패·응답 유실";
  for (const [mode, code, status] of [
    ["success", "AUTO_CANCEL_CONFIRMED", "canceled"],
    ["failed", "AUTO_CANCEL_FAILED", "cancel_failed"],
    ["unknown", "AUTO_CANCEL_RESULT_UNKNOWN", "cancel_unknown"],
  ]) {
    const id = await create();
    const order = await prepared(id);
    state.cancelMode = mode;
    try { assert.equal(redirectCode(await returned(id, order)), code); }
    finally { state.cancelMode = undefined; }
    assert.equal((await application(id)).nicePaymentAttempt.status, status);
    assert.equal((await application(id)).servicePaid, false);
    assert.equal((await paymentSession(order)).status, status);
    assert.equal((await prepare(id)).status, mode === "success" ? 200 : 409);
  }
  assert.equal(cancels, 3);

  phase = "레거시 ready·processing Return 및 세션 유실";
  const legacy = await create({ nicePaymentAttempt: null });
  const beforeLegacy = approvals;
  for (const status of ["ready", "processing"]) {
    const orderId = `integration_legacy_${randomUUID()}`;
    await seed(db, sessions, { niceOrderId: orderId, provider: "nicepay", flowType: "stringing_application",
      applicationId: String(legacy), amount, status, expiresAt: new Date(Date.now() + 1800000) });
    assert.equal(redirectCode(await returned(legacy, orderId)), "PAYMENT_CHECK_REQUIRED");
    assert.equal((await paymentSession(orderId)).status, status);
  }
  assert.equal((await prepare(legacy)).status, 409);
  const missing = await create();
  const missingOrder = await prepared(missing);
  const removed = await db.collection(sessions).deleteOne(owned(sessions, { niceOrderId: missingOrder, applicationId: String(missing) }));
  assert.equal(removed.deletedCount, 1);
  assert.equal((await prepare(missing)).status, 409);
  assert.equal(approvals, beforeLegacy);

  phase = "PG 동기화 전체 환불 증거 및 보존";
  const sync = () => api.sync(post({}), { params: Promise.resolve({ id: String(successId) }) });
  assert.equal((await sync()).status, 200);
  const synced = await application(successId);
  assert.equal(synced.status, paid.status);
  assert.equal(synced.paymentStatus, "결제취소");
  assert.equal(synced.paymentInfo.niceSync.cancelAmount, amount);
  assert.equal(synced.paymentInfo.niceSync.canceledAt, cancelTime);
  assert.equal(synced.paymentInfo.niceSync.cancelHistory.events[0].amount, amount);
  state.lookupFields = { cancAmt: "1" };
  assert.equal((await (await sync()).json()).code, "PAYMENT_CHECK_REQUIRED");
  assert.deepEqual((await application(successId)).paymentInfo.niceSync, synced.paymentInfo.niceSync);
  assert.equal(lookups, 2);
  if (isolated) {
    console.log("기존 Prepare·Return·예약·자동 취소·동기화 회귀 통과");
    await exerciseMemberIntents(db, errorCount, {
      application, paymentSession, prepare, prepared, returned,
      setCancel: (mode, id) => { state.cancelMode = mode; state.cancelTid = id?.toHexString(); },
      approvals: () => approvals,
    });
  }
}

async function exerciseMemberIntents(db, errorCount, payment) {
  const clock = { now: Date.now() };
  const loadModule = (path, imports = {}, env) => load(path, imports, clock, env);
  const modulePath = "app/features/stringing-applications/api/member-submission-intent.ts";
  const providerFlags = (enabled) => loadModule("lib/payments/provider-flags.ts", {}, {
    NEXT_PUBLIC_ENABLE_NICE_PAYMENTS: String(enabled),
  });
  const loadService = (intentEnabled, cardEnabled) => loadModule(modulePath, {
    mongodb: { ObjectId }, "@/lib/payments/provider-flags": providerFlags(cardEnabled),
  }, { STRINGING_MEMBER_INTENTS_ENABLED: String(intentEnabled) });
  const base = loadService(false, true);
  const enabled = loadService(true, true);
  const disabled = loadService(true, false);
  const slots = loadModule("app/features/stringing-applications/lib/slotEngine.ts");
  const guard = loadModule("app/features/stringing-applications/lib/visitReservationGuard.ts", { "./slotEngine": slots });
  const heads = db.collection("stringing_nice_intent_heads");
  const intents = db.collection("stringing_nice_submission_intents");
  const apps = db.collection(applications);
  await db.collection("settings").insertOne({
    _id: "stringingSlots", capacity: 1, interval: 30, start: "10:00", end: "11:00",
    businessDays: [0, 1, 2, 3, 4, 5, 6], bookingWindowDays: 300,
  });
  let notifications = 0;
  const collection = loadModule("app/features/stringing-applications/lib/collection.ts");
  const auth = {
    verifyAccessToken: (token) => token ? { sub: token } : null,
    verifyOrderAccessToken: () => null, hasGuestOrderAccess: () => false,
  };
  const path = "app/features/stringing-applications/api/handlers.ts";
  const imports = Object.fromEntries(ts.createSourceFile(path, readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), ts.ScriptTarget.ES2022, true)
    .statements.filter(ts.isImportDeclaration).map((item) => [item.moduleSpecifier.text, {}]));
  const endpointFor = (service, cardEnabled = true) => {
    const core = loadModule("app/features/stringing-applications/api/submit-core.ts", {
      mongodb: { ObjectId }, "node:crypto": { createHash },
      "@/app/features/stringing-applications/api/member-submission-intent": service,
      "@/lib/payments/provider-flags": providerFlags(cardEnabled),
      "@/app/features/stringing-applications/lib/collection": collection,
      "@/app/features/stringing-applications/lib/package-pricing": loadModule("app/features/stringing-applications/lib/package-pricing.ts"),
      "@/app/features/stringing-applications/lib/slotEngine": slots,
      "@/app/features/stringing-applications/lib/visitReservationGuard": guard,
      "@/lib/claims": { normalizeEmail: (value) => value ?? "" },
      "@/lib/search-email": { normalizeEmailForSearch: (value) => value ?? "" },
      "@/lib/pricing": { calcStringingTotal: async () => amount },
      "@/lib/passes.service": { findOneActivePassForUser: async () => null },
      "@/lib/orders/cancel-write-guard": {},
      "@/lib/public-visibility": {},
      "@/lib/public-visibility-viewer": {},
      "@/lib/portfolio-demo/interactive.server": { shouldPreservePortfolioDemoInventory: () => false },
    });
    return (userId, payload) => loadModule(path, {
      ...imports, mongodb: { ObjectId }, "next/server": { NextResponse: Response },
      "next/headers": { cookies: async () => new Map([["accessToken", { value: String(userId) }]]) },
      "@/lib/auth.utils": auth, "@/lib/auth/guest-resource-access.server": { getGuestRentalAccessClaims: () => null },
      "@/lib/mongodb": { getDb: async () => db, default: Promise.resolve(db.client) },
      "@/app/features/stringing-applications/api/submit-core": core,
      "@/app/features/stringing-applications/api/member-submission-intent": service,
      "@/app/features/stringing-applications/lib/collection": collection,
      "@/lib/admin-alerts/formatters": loadModule("lib/admin-alerts/formatters.ts"),
      "@/lib/admin-alerts/sendAdminOperationalAlert": { sendAdminOperationalAlert: async () => { notifications++; } },
    }).handleSubmitStringingApplication(new Request("https://integration.invalid/submit", {
      method: "POST", headers: { Origin: "https://integration.invalid", Host: "integration.invalid", "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }));
  };
  const card = { name: "격리 신청", phone: "000", stringTypes: ["custom"], paymentMethod: "nicepay", packageOptOut: true };
  const payload = (member, id, extra = {}) => ({ ...card, niceSubmissionIntentId: id, niceSubmissionOwner: `member:${member}`, ...extra });
  const accountOwner = owner;
  const endpoint = endpointFor(enabled);
  const save = (id, extra) => endpoint(accountOwner, payload(accountOwner, id, extra));
  const print = (test) => console.log(`PASS ${test}`);
  phase = "legacy 및 정책 없는 활성화";
  assert.equal(await base.getMemberIntentMode(db), "legacy");
  assert.equal(await enabled.getMemberIntentMode(db), "paused");
  const legacy = { ...card, niceSubmissionKey: randomUUID(), niceSubmissionOwner: `member:${accountOwner}` };
  assert.equal((await endpointFor(base)(accountOwner, legacy)).status, 201);
  await heads.insertOne({ _id: "policy", version: 1 });
  assert.equal((await endpoint(accountOwner, legacy)).status, 200);
  assert.equal((await endpoint(accountOwner, card)).status, 409);
  assert.equal((await endpoint(accountOwner, { ...legacy, niceSubmissionKey: randomUUID() })).status, 409);
  print("legacy·정책 누락·레거시 신규 생성 가드");

  phase = "T01 동시 시작";
  const beforeConflicts = errorCount(112) + errorCount(11000);
  const starts = await Promise.all(Array.from({ length: 8 }, () => enabled.startMemberIntent(db, accountOwner, 0)));
  const first = starts[0].intent.id;
  assert.equal(starts.filter((entry) => entry.started).length, 1);
  assert.ok(starts.every((entry) => entry.intent.id === first));
  assert.equal(await intents.countDocuments({ userId: accountOwner }), 1);
  assert.equal(await heads.countDocuments({ _id: `member:${accountOwner}` }), 1);
  print("T01");
  phase = "T03 동일 의도 동시 저장";
  const initial = notifications;
  const results = await Promise.all(Array.from({ length: 6 }, () => save(first)));
  assert.equal(results.filter(({ status }) => status === 201).length, 1);
  assert.ok(results.every(({ status }) => status === 200 || status === 201), JSON.stringify(results.map(({ status }) => status)));
  assert.ok((await Promise.all(results.map((res) => res.json()))).every((result) => result.applicationId === first));
  assert.equal(notifications, initial + 1);
  assert.equal(await apps.countDocuments({ niceSubmissionIntentId: new ObjectId(first) }), 1);
  const visitMember = new ObjectId();
  const visitIntent = (await enabled.startMemberIntent(db, visitMember, 0)).intent.id;
  const visitOn = (offset) => new Date(new Date(`${visitDate}T00:00:00Z`).getTime() + offset * 86400000).toISOString().slice(0, 10);
  const visitFields = (offset) => ({ shippingInfo: { collectionMethod: "visit" }, preferredDate: visitOn(offset), preferredTime: visitTimes[0] });
  const visitBody = payload(visitMember, visitIntent, visitFields(2));
  phase = "카드결제 비활성 상태";
  const counts = () => Promise.all([apps, heads, intents, db.collection(visitGuards)].map((col) => col.countDocuments()));
  const beforeDisabled = await counts();
  const noticesBeforeDisabled = notifications;
  const draftBeforeDisabled = await enabled.readMemberIntentState(db, visitMember);
  await assert.rejects(disabled.startMemberIntent(db, new ObjectId(), 0), { code: "PAYMENT_DISABLED" });
  for (const response of [
    await endpointFor(disabled, false)(visitMember, visitBody),
    await endpointFor(loadService(false, false), false)(visitMember, { ...card, ...visitFields(2) }),
  ]) {
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "PAYMENT_DISABLED");
  }
  assert.equal((await endpointFor(disabled, false)(accountOwner, payload(accountOwner, first))).status, 200);
  assert.equal((await endpointFor(disabled, false)(accountOwner, legacy)).status, 200);
  assert.equal((await disabled.readMemberIntentState(db, accountOwner)).intent.applicationId, first);
  assert.deepEqual(await disabled.readMemberIntentState(db, visitMember), draftBeforeDisabled);
  assert.deepEqual(await counts(), beforeDisabled);
  assert.equal(notifications, noticesBeforeDisabled);
  print("카드결제 비활성 신규 생성 거부 및 재전송 유지");

  const visitNotifications = notifications;
  const visitResults = await Promise.all([endpoint(visitMember, visitBody), endpoint(visitMember, visitBody)]);
  assert.deepEqual(visitResults.map(({ status }) => status).sort(), [200, 201]);
  assert.equal(await apps.countDocuments({ "stringDetails.preferredDate": visitOn(2) }), 1);
  assert.equal(await db.collection(visitGuards).countDocuments({ date: visitOn(2) }), 1);
  assert.equal(notifications, visitNotifications + 1);
  print("T03");
  phase = "T02·T04·T07·T09 지연 시작·충돌·응답 유실·재시도";
  const replay = await enabled.startMemberIntent(db, accountOwner, starts[0].version);
  assert.equal(replay.started, false);
  assert.equal(replay.intent.applicationId, first);
  assert.equal((await save(first, { requirements: "다른 요청" })).status, 409);
  assert.notEqual((await apps.findOne({ _id: new ObjectId(first) })).stringDetails.requirements, "다른 요청");
  const recovered = await enabled.readMemberIntentState(db, accountOwner, new ObjectId(first));
  assert.equal(recovered.intent.applicationId, first);
  assert.equal(await intents.countDocuments({ userId: accountOwner }), 1);
  assert.equal(notifications, visitNotifications + 1);
  assert.ok(errorCount(112) + errorCount(11000) > beforeConflicts);
  print("T02·T04·T07·T09");

  phase = "T10 기존 미확정 A 준비";
  const a = new ObjectId(first);
  track(applications, a);
  await apps.updateOne({ _id: a }, { $set: marker });
  const orderA = await payment.prepared(a);
  assert.equal((await db.collection(sessions).deleteOne(owned(sessions, { niceOrderId: orderA }))).deletedCount, 1);
  const unchanged = await payment.application(a);
  assert.equal((await payment.prepare(a)).status, 409);

  phase = "T05·T06 별개 신청 및 실제 중복 키 롤백";
  const second = (await enabled.startMemberIntent(db, accountOwner, replay.version)).intent.id;
  assert.notEqual(second, first);
  const occupied = new ObjectId(second);
  await apps.insertOne({ _id: occupied, fixtureCollision: true });
  const beforeFailure = notifications;
  assert.equal((await save(second, visitFields(3))).status, 500);
  assert.equal((await enabled.readMemberIntentState(db, accountOwner)).intent.status, "editing");
  assert.equal(await db.collection(visitGuards).countDocuments({ date: visitOn(3) }), 0);
  assert.equal(await apps.countDocuments({ "stringDetails.preferredDate": visitOn(3) }), 0);
  assert.equal(notifications, beforeFailure);
  assert.equal((await apps.findOne({ _id: occupied })).fixtureCollision, true);
  await apps.deleteOne({ _id: occupied, fixtureCollision: true });
  await save(second); // 커밋 후 응답은 소비하지 않고 의도 조회로 복구한다.
  assert.equal((await enabled.readMemberIntentState(db, accountOwner, occupied)).intent.applicationId, second);
  assert.equal((await save(second)).status, 200);
  assert.equal(notifications, beforeFailure + 1);
  print("T05·T06");
  phase = "T08 방문 마지막 슬롯 경쟁";
  const members = [new ObjectId(), new ObjectId()];
  const edits = await Promise.all(members.map((member) => enabled.startMemberIntent(db, member, 0)));
  const date = new Date(new Date(`${visitDate}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);
  const visits = await Promise.all(members.map((member, i) => endpoint(member, payload(member, edits[i].intent.id, {
    shippingInfo: { collectionMethod: "visit" }, preferredDate: date, preferredTime: visitTimes[0],
  }))));
  assert.deepEqual(visits.map(({ status }) => status).sort(), [201, 409]);
  const losing = visits.findIndex(({ status }) => status === 409);
  assert.equal((await visits[losing].json()).code, "VISIT_SLOT_UNAVAILABLE");
  assert.equal(await apps.countDocuments({ "stringDetails.preferredDate": date }), 1);
  assert.equal((await enabled.readMemberIntentState(db, members[losing])).intent.status, "editing");
  print("T08");

  phase = "paused·전환·재전송";
  assert.equal(await base.getMemberIntentMode(db), "paused");
  await assert.rejects(base.startMemberIntent(db, accountOwner, 4), { code: "INTENT_DISABLED" });
  assert.equal((await endpointFor(base)(members[losing], payload(members[losing], edits[losing].intent.id))).status, 503);
  assert.equal((await endpointFor(base)(accountOwner, payload(accountOwner, first))).status, 200);
  assert.equal(await enabled.getMemberIntentMode(db), "enabled");
  assert.equal((await endpoint(accountOwner, { ...card, expectedApplicantOwner: "guest" })).status, 403);
  const inFlightOwner = new ObjectId();
  const inFlightIntent = (await enabled.startMemberIntent(db, inFlightOwner, 0)).intent.id;
  let reachedRead;
  let releaseRead;
  const entered = new Promise((resolve) => { reachedRead = resolve; });
  const released = new Promise((resolve) => { releaseRead = resolve; });
  const priorInstance = endpointFor({
    ...enabled,
    async readMemberIntent(...args) {
      const intent = await enabled.readMemberIntent(...args);
      assert.equal(args[3]?.inTransaction(), true);
      reachedRead();
      await released;
      return intent;
    },
  });
  const inFlightBody = payload(inFlightOwner, inFlightIntent);
  const prior = priorInstance(inFlightOwner, inFlightBody);
  await Promise.race([entered, prior.then((res) => assert.fail(`진행 중 요청이 먼저 종료됨: ${res.status}`))]);
  try {
    assert.equal((await endpointFor(base)(inFlightOwner, inFlightBody)).status, 503);
  } finally {
    releaseRead();
  }
  assert.equal((await prior).status, 201);
  assert.equal((await endpointFor(base)(inFlightOwner, inFlightBody)).status, 200);
  assert.equal(await heads.countDocuments({ _id: "policy" }), 1);
  print("전환: 중지 구성은 신규 쓰기 차단, 이전 구성의 진행 중 요청은 완료될 수 있음");
  print("paused·재활성화·계정 불일치");

  phase = "T10·T12 세션 누락 A 및 신규 승인 B";
  const b = new ObjectId(second);
  track(applications, b);
  await apps.updateOne({ _id: b }, { $set: marker });
  const orderB = await payment.prepared(b);
  assert.equal(redirectCode(await payment.returned(b, orderB)), null);
  assert.equal((await payment.application(b)).servicePaid, true);
  assert.deepEqual(await payment.application(a), unchanged);
  assert.equal((await enabled.readMemberIntentState(db, accountOwner, a)).intent.applicationId, first);
  print("T10·T12");

  phase = "T11·T13 신규 시도의 지연·교차 응답";
  const ids = await Promise.all([0, 1].map(() => seed(db, applications, {
    userId: owner, status: "검토 중", servicePaid: false, paymentMethod: "nicepay", paymentStatus: "결제대기",
    paymentInfo: { provider: "nicepay", status: "결제대기" }, totalPrice: amount, nicePaymentAttempt: { status: "unstarted" },
  })));
  const [c, d] = ids;
  const cOrder = await payment.prepared(c);
  const dOrder = await payment.prepared(d);
  const before = payment.approvals();
  assert.equal(redirectCode(await payment.returned(c, cOrder, amount + 1)), "PAYMENT_AUTH_UNVERIFIED");
  const session = await payment.paymentSession(cOrder);
  await db.collection(sessions).updateOne(owned(sessions, { _id: session._id }), { $set: { stringingAttemptId: d.toHexString() } });
  assert.equal(redirectCode(await payment.returned(c, cOrder)), "PAYMENT_CHECK_REQUIRED");
  await db.collection(sessions).updateOne(owned(sessions, { _id: session._id }), { $set: { stringingAttemptId: session.stringingAttemptId } });
  assert.equal(payment.approvals(), before);
  payment.setCancel("success", c);
  try {
    assert.equal(redirectCode(await payment.returned(d, dOrder)), null);
    const responses = await Promise.all([payment.returned(c, cOrder), payment.returned(d, dOrder)]);
    assert.equal(redirectCode(responses[0]), "AUTO_CANCEL_CONFIRMED");
    assert.equal(redirectCode(responses[1]), null);
  } finally { payment.setCancel(undefined); }
  assert.equal(payment.approvals(), before + 2);
  assert.equal((await payment.application(c)).servicePaid, false);
  assert.equal((await payment.application(d)).servicePaid, true);
  assert.equal((await payment.paymentSession(cOrder)).applicationId, String(c));
  assert.equal((await payment.paymentSession(dOrder)).applicationId, String(d));
  print("T11·T13");
  phase = "복구 목록 실행 계획";
  const other = new ObjectId();
  const fixtures = Array.from({ length: 600 }, (_, index) => ({
    userId: index % 3 === 0 ? accountOwner : other, orderId: null, rentalId: null,
    status: "검토 중", paymentStatus: index % 5 === 0 ? "결제취소" : "결제대기",
    paymentMethod: "nicepay", totalPrice: amount,
    createdAt: new Date(Date.now() - index * 1000), nicePaymentAttempt: { status: "unstarted" },
  }));
  await apps.insertMany(fixtures);
  const eventDate = loadModule("lib/date/payment-event-date.ts");
  const policy = loadModule("lib/payments/nice/stringing-payment-policy.ts", { "@/lib/date/payment-event-date": eventDate });
  const checkoutViews = loadModule("lib/payments/nice/stringing-checkout-view.ts", {
    mongodb: { ObjectId },
    "@/lib/payments/toss/session": loadModule("lib/payments/toss/session.ts"),
    "@/lib/date/payment-event-date": eventDate,
    "@/app/features/stringing-applications/lib/collection": collection,
    "@/lib/status/flow-status": loadModule("lib/status/flow-status.ts"),
    "./stringing-attempt": loadModule("lib/payments/nice/stringing-attempt.ts", {
      "node:crypto": { createHash, timingSafeEqual }, "node:buffer": { Buffer }, mongodb: { ObjectId },
      "@/app/features/stringing-applications/lib/collection": collection,
      "@/app/features/stringing-applications/lib/visitReservationGuard": guard,
      "@/lib/date/payment-event-date": eventDate,
      "@/lib/payments/toss/session": loadModule("lib/payments/toss/session.ts"),
    }),
    "./stringing-payment-policy": policy,
  });
  let query;
  const recovery = loadModule("app/features/stringing-applications/api/member-card-recovery.ts", {
    "@/lib/payments/nice/stringing-checkout-view": checkoutViews,
    "@/lib/payments/nice/stringing-payment-policy": policy,
  });
  const list = await recovery.readMemberCardRecovery({ collection(name) {
    if (name !== applications) return db.collection(name);
    return { find(filter) { query = filter; return apps.find(filter); } };
  } }, accountOwner);
  assert.equal(list.applications.length, 8);
  assert.equal(list.hasMore, true);
  assert.equal(await apps.countDocuments({
    _id: { $in: list.applications.map((row) => new ObjectId(row.id)) }, userId: accountOwner,
  }), list.applications.length);
  const plan = (hint) => {
    const cursor = apps.find(query).sort({ createdAt: -1, _id: -1 }).limit(9);
    return (hint ? cursor.hint(hint) : cursor).explain("executionStats");
  };
  const stats = (result) => ({
    examined: result.executionStats.totalDocsExamined, returned: result.executionStats.nReturned,
    sort: /"stage":"SORT"/.test(JSON.stringify(result.queryPlanner.winningPlan)),
  });
  const baseline = stats(await plan());
  const index = await apps.createIndex({ userId: 1, createdAt: -1, _id: -1 }, { name: "sp03b03_recovery_candidate" });
  const candidate = stats(await plan(index));
  assert.equal(candidate.returned, 9);
  assert.ok(candidate.examined < baseline.examined && !candidate.sort);
  console.log(`복구 explain: 기본 ${JSON.stringify(baseline)} / ${index} ${JSON.stringify(candidate)}`);
}

async function cleanup(db) {
  if (!collections.some((name) => ids[name].size > 0)) return;
  let clean = true;
  for (const name of collections) {
    try {
      await db.collection(name).deleteMany(owned(name, {}));
      assert.equal(await db.collection(name).countDocuments(marker), 0);
    } catch {
      clean = false;
      process.exitCode = 1;
      console.error(`정리 실패 또는 잔여 문서: ${name} / ${runId}`);
    }
  }
  if (clean) console.log("정리 완료: 테스트 문서 잔여 0건");
}

function checkHttp(response, code, expectedStatus, expectedCode) {
  try {
    assert.equal(response.status, expectedStatus);
    assert.equal(code, expectedCode);
  } catch (error) {
    const allowed = ["SESSION_EXPIRED", "VISIT_SLOT_UNAVAILABLE", "PAYMENT_CHECK_REQUIRED",
      "PAYMENT_ATTEMPT_ACTIVE", "PAYMENT_NOT_AVAILABLE", "PAYMENT_AUTH_UNVERIFIED", "PAYMENT_ERROR"];
    console.error("HTTP 검증", {
      expectedStatus, actualStatus: response.status,
      expectedCode, actualCode: code == null ? null : allowed.includes(code) ? code : "기타",
    });
    throw error;
  }
}

async function checkReservation(readReserved, expected) {
  const actual = await readReserved();
  try {
    assert.deepEqual(actual, expected);
  } catch (error) {
    console.error("예약 점유 검증", {
      expected, actual: actual.map((time) => visitTimes.includes(time) ? time : "기타"),
    });
    throw error;
  }
}

function reportFailure(error) {
  process.exitCode = 1;
  console.error(`실패: ${phase} / ${runId}`);
  if (isolated && typeof error?.stack === "string") console.error(error.stack);
  if (error instanceof assert.AssertionError && typeof error.stack === "string") {
    const locations = [...error.stack.matchAll(/stringing-nicepay-attempt\.mongo-integration\.mjs:(\d+):(\d+)/g)];
    for (const [, line, column] of locations.slice(0, 3)) {
      console.error(`검증 위치: stringing-nicepay-attempt.mongo-integration.mjs:${line}:${column}`);
    }
  }
}

async function main() {
  const client = new MongoClient(isolated ? isolatedUri() : demoUri(), {
    tls: !isolated, serverSelectionTimeoutMS: 8000, readPreference: "primary", monitorCommands: true,
    mongodbLogComponentSeverities: { default: "off" }, mongodbLogPath: { write() {} },
  });
  const db = client.db();
  assert.equal(db.databaseName, isolated ? localName : demo);
  let verifiedLocal = false;
  const errors = new Map();
  const errorCount = (code) => errors.get(code) ?? 0;
  const record = (code) => {
    if ([40, 112, 11000].includes(code)) errors.set(code, errorCount(code) + 1);
  };
  client.on("commandFailed", ({ failure }) => record(failure?.code));
  client.on("commandSucceeded", ({ reply }) => {
    for (const error of reply?.writeErrors ?? []) record(error.code);
  });
  try {
    await client.connect();
    if (isolated) {
      await prepareIsolatedDb(db);
      verifiedLocal = true;
    } else await verifyDemo(db);
    await exercise(db, errorCount);
    console.log(`통과: 결제 시도·복구 보호·동기화 / write conflict ${errorCount(112)}건, duplicate key ${errorCount(11000)}건`);
  } catch (error) {
    reportFailure(error);
  } finally {
    try {
      if (verifiedLocal) {
        await db.dropDatabase();
        assert.deepEqual(await db.listCollections({}, { nameOnly: true }).toArray(), []);
        console.log("격리 테스트 DB 정리 완료");
      } else if (!isolated) await cleanup(db);
    }
    finally { await client.close(); }
  }
}

await main().catch(reportFailure);
