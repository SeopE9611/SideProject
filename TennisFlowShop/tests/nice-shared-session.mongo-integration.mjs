// 데모 MongoDB에서 실제 Return과 격리된 업무 문서 쓰기를 검사한다. PG와 알림은 대체한다.
import assert from "node:assert/strict";
import { createHash, randomUUID, timingSafeEqual, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { MongoClient, ObjectId } from "mongodb";
import ts from "typescript";

const demo = "tennis_academy_demo";
const marker = { niceSharedSessionTest: randomUUID() };
const args = process.argv.slice(2);
const finalize = args.length === 1 && args[0] === "--finalization";
const collectionNames = finalize
  ? ["toss_payment_sessions", "orders", "rental_orders", "packageOrders", "privatePayments"]
  : ["toss_payment_sessions"];
const ids = new Map(collectionNames.map((name) => [name, []]));
const track = (name, id) => ids.get(name).push(id);
const testClient = "fixture-client";
let phase = "환경 검증";
const flows = [
  ["", "checkout_order"], ["racket/", "racket_order"], ["rental/", "rental_order"],
  ["package/", "package_order"], ["private-payment/", "private_payment"],
];

function uriForDemo() {
  const uri = process.env.MONGODB_URI ?? "";
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+@[^/]+\/([^?]+)(?:\?(.*))?$/i.exec(uri);
  assert.ok(match && decodeURIComponent(match[1]) === demo);
  assert.equal(process.env.MONGODB_DB, demo);
  assert.equal(process.env.NICE_SHARED_DEMO_WRITE_APPROVAL, "ALLOW_NICE_SHARED_SESSION_TEST");
  for (const [key, value] of new URLSearchParams(match[2])) {
    assert.ok(!(/^(tls|ssl)$/i.test(key) && value.toLowerCase() !== "true"));
    assert.ok(!(/^(tlsinsecure|tlsallowinvalidcertificates|tlsallowinvalidhostnames)$/i.test(key) && value.toLowerCase() !== "false"));
  }
  return uri;
}

async function verifyDemo(db, collection) {
  assert.equal(db.databaseName, demo);
  const { authInfo } = await db.command({ connectionStatus: 1, showPrivileges: true });
  assert.equal(authInfo.authenticatedUsers.length, 1);
  assert.ok(authInfo.authenticatedUserRoles.some(({ role }) => role === "readWrite"));
  assert.ok(authInfo.authenticatedUserRoles.every(({ db: name, role }) =>
    name === demo && ["read", "readWrite"].includes(role)));
  const privileges = authInfo.authenticatedUserPrivileges;
  assert.ok(privileges.length && privileges.every(({ resource }) =>
    resource.db === demo && typeof resource.collection === "string" && !resource.cluster && !resource.anyResource));
  const actions = new Set(privileges.filter(({ resource }) =>
    ["", collection.collectionName].includes(resource.collection)).flatMap(({ actions }) => actions));
  for (const action of ["find", "insert", "update", "remove", "listIndexes"]) assert.ok(actions.has(action));
  const info = await db.listCollections({ name: collection.collectionName }, { nameOnly: false }).next();
  assert.ok(info?.type === "collection" && !info.options?.capped && !info.options?.timeseries && !info.options?.clusteredIndex);
  if (collection.collectionName !== "toss_payment_sessions") return;
  const indexes = await collection.listIndexes().toArray();
  assert.ok(!indexes.some((index) => index.key.expiresAt === 1 && index.expireAfterSeconds != null));
  for (const field of ["niceOrderId", "tossOrderId"]) {
    assert.ok(indexes.some((index) => Object.keys(index.key).length === 1 && index.key[field] === 1 &&
      index.unique && index.sparse && !index.partialFilterExpression && !index.hidden));
  }
}

function load(path, imports = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const compiledModule = { exports: {} };
  const execute = vm.runInNewContext(`(function(require,module,exports){${outputText}\n})`, {
    Date, Buffer, Error, Request, Response, URL, URLSearchParams,
    setTimeout: (callback) => callback(),
    console: { info() {}, error() {}, warn() {}, log() {} },
    process: { env: Object.freeze({ NICEPAY_CLIENT_KEY: testClient, NICEPAY_SECRET_KEY: "fixture-secret", ORDER_ACCESS_TOKEN_SECRET: "fixture-order-secret" }) },
    fetch: () => assert.fail("외부 요청이 발생했습니다."),
  });
  execute((id) => {
    assert.ok(Object.hasOwn(imports, id));
    return imports[id];
  }, compiledModule, compiledModule.exports);
  return compiledModule.exports;
}

const evidence = load("lib/payments/nice/session-evidence.ts", {
  "@/lib/date/payment-event-date": load("lib/date/payment-event-date.ts"),
});
const recoveryModule = load("app/features/orders/api/order-recovery.ts", {
  "node:crypto": { createHash, timingSafeEqual, createHmac },
  mongodb: { ObjectId },
});
const returnRecoveryModule = load("lib/payments/nice/order-return-recovery.ts", {
  "node:crypto": { createHash, timingSafeEqual },
  "next/headers": { cookies: async () => ({ get: () => undefined }) },
  "@/app/features/orders/api/order-recovery": recoveryModule,
  "@/lib/auth/guest-resource-access.server": {},
  "@/lib/auth.utils": { verifyAccessToken: () => null },
  "@/lib/payments/nice/session-evidence": evidence,
});
const checkoutRecoveryImports = {
  "@/lib/payments/nice/purchase-intent": {
    claimNicePurchase: async () => true,
    completeNicePurchase: async (_db, _session, _tid, _id, response) => response,
  },
  "@/lib/payments/nice/private-payment-approval": load("lib/payments/nice/private-payment-approval.ts"),
  "@/app/features/orders/api/order-recovery": recoveryModule,
  "@/lib/payments/nice/order-return-recovery": returnRecoveryModule,
  "@/lib/payments/nice/stringing-attempt": {
    verifyStringingNiceSignature: (signature, material) =>
      createHash("sha256").update(material).digest("hex") === signature,
    verifiedStringingNiceResult: (raw, expected) =>
      raw.tid === expected.tid && raw.orderId === expected.orderId && Number(raw.amount) === expected.amount
        ? { code: raw.resultCode, status: "paid", paidAt: new Date(raw.paidAt), balance: raw.amount }
        : null,
  },
};
const fixtureSignature = (amount) => createHash("sha256")
  .update("fixture-token" + testClient + String(amount) + "fixture-secret").digest("hex");
const denied = () => assert.fail("실제 내부 주문·취소·알림 경로에 진입했습니다.");

async function exercise(collection, path, flowType, scenario) {
  const _id = new ObjectId();
  track(collection.collectionName, _id);
  const orderId = `fixture-${_id}`;
  const tid = `fixture-tid-${_id}`;
  const owned = (filter) => ({ $and: [filter, marker, { _id }] });
  const read = () => collection.findOne(owned({}));
  const mode = {
    expired: new Date(0),
    active: new Date(Date.now() + 30 * 60 * 1000),
  };
  await collection.insertOne({
    _id, ...marker, niceOrderId: orderId, provider: "nicepay", flowType, amount: 12000,
    status: "ready", userId: null, ...(flowType === "private_payment" ? { privatePaymentId: String(_id) } : {}), expiresAt: scenario === "expired" ? mode.expired : mode.active,
    nicePrepared: { orderId, clientId: testClient }, createdAt: new Date(), updatedAt: new Date(),
  });
  let approvalCalls = 0;
  let rejectedWrites = 0;
  let prohibitedCalls = 0;
  const rejectSideEffect = () => { prohibitedCalls++; return denied(); };
  const { GET } = load(`app/api/payments/nice/${path}return/route.ts`, {
    ...checkoutRecoveryImports,
    mongodb: { ObjectId },
    "next/server": { NextResponse: { redirect: (url, { status }) => Response.redirect(url, status) } },
    "next/headers": { cookies: rejectSideEffect },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => ({ collection: rejectSideEffect }) }) },
    "@/lib/payments/nice/session-evidence": evidence,
    "@/lib/payments/nice/order-write-guard": {},
    "@/lib/auth.utils": {},
    "@/app/features/orders/api/handlers": { createOrder: rejectSideEffect },
    "@/lib/orders/racket-standalone-policy": { ENABLE_RACKET_STANDALONE_ORDER: true },
    "@/app/features/rentals/api/create-rental-order-core": { createRentalOrderCore: rejectSideEffect },
    "@/lib/auth/guest-resource-access.server": { setGuestRentalAccessCookie: rejectSideEffect },
    "@/lib/public-visibility-viewer": { getVisibilityViewerFromUserId: rejectSideEffect },
    "@/app/features/packages/api/db": { getPackagePricingInfo: rejectSideEffect },
    "@/lib/package-orders/mark-paid": { markPackageOrderPaid: rejectSideEffect },
    "@/lib/private-payments": { privatePayments: flowType === "private_payment"
      ? () => ({ updateOne: async () => ({ acknowledged: true, matchedCount: 1 }), findOne: async () => null })
      : rejectSideEffect },
    "@/lib/admin-alerts/sendAdminOperationalAlert": { sendAdminOperationalAlert: rejectSideEffect },
    "@/lib/payments/toss/session": {
      ensureTossPaymentSessionIndexes: async () => {},
      tossPaymentSessions: () => ({
        findOne: (filter) => collection.findOne(owned(filter)),
        findOneAndUpdate: (filter, update, options) => collection.findOneAndUpdate(owned(filter), update, options),
        async updateOne(filter, update) {
          if (scenario === "evidence-failure" && update.$set?.niceApprovalEvidence) {
            rejectedWrites++;
            return collection.updateOne(owned(filter), { ...update, $unset: { niceApprovalEvidence: "" } });
          }
          return collection.updateOne(owned(filter), update);
        },
      }),
    },
    "@/lib/payments/nice/server": {
      async approveNicePaymentByTid(input) {
        approvalCalls++;
        assert.equal(input.tid, tid);
        assert.equal(input.amount, 12000);
        const before = await read();
        assert.equal(before.paymentKey, tid);
        assert.equal(before.status, "processing");
        if (scenario === "lost-response") throw new Error("합성 승인 응답 유실");
        return { resultCode: "0000", tid, orderId, amount: "12000", paidAt: "2026-01-01T00:00:00Z", authToken: "fixture-never-store" };
      },
      cancelNicePaymentByTid: rejectSideEffect,
      summarizeNiceCardRaw: () => ({}),
    },
  });
  const callback = () => GET(new Request(`https://example.invalid/return?${new URLSearchParams({
    orderId, tid, amount: "12000", clientId: testClient,
    authToken: "fixture-token", signature: fixtureSignature(12000), authResultCode: "0000",
  })}`));
  const first = await callback();
  assert.equal(first.status, 303);
  assert.equal(new URL(first.headers.get("location")).searchParams.get("code"),
    scenario === "expired" ? "SESSION_EXPIRED" : path ? "PAYMENT_PROCESSING_FAILED" : "NICE_PAYMENT_STATE_CONFLICT");
  if (scenario !== "expired") {
    await collection.updateOne(owned({ status: "processing" }), { $set: { expiresAt: mode.expired } });
  }
  const duplicate = await callback();
  assert.equal(duplicate.status, 303);
  if (scenario !== "expired") {
    assert.equal(new URL(duplicate.headers.get("location")).searchParams.get("code"),
      path ? "PAYMENT_PROCESSING_FAILED" : "PAYMENT_PROCESSING");
  }
  const saved = await read();
  assert.equal(saved.status, scenario === "expired" ? "failed" : "processing");
  assert.equal(saved.paymentKey, scenario === "expired" ? undefined : tid);
  assert.equal(saved.niceAuthRaw, undefined);
  assert.equal(saved.niceApprovedRaw, undefined);
  assert.equal(saved.niceApprovalEvidence, undefined);
  assert.equal(approvalCalls, scenario === "expired" ? 0 : 1);
  assert.equal(rejectedWrites, Number(scenario === "evidence-failure"));
  assert.equal(prohibitedCalls, 0);
}

// SKU·고객·재고·패스 서비스 대신 실제 DB에 격리된 최소 업무 문서만 사용한다.
// Return의 DB 갱신과 package 결제 반영 함수는 그대로 실행한다.
const fixtureGuard = finalize ? load("lib/payments/nice/order-write-guard.ts", {
  "@/lib/status/flow-status": {
    isOrderCanceledStatus: () => false,
    isOrderRefundedStatus: () => false,
  },
  "@/lib/orders/cancel-finalization": {
    isCancelFinalizedOrderStatus: () => false,
    isExternallyCanceledPayment: () => false,
  },
}) : null;

const rawMarker = "synthetic-approval-private-field";

async function exerciseFinalization(db, path, flowType, scenario) {
  const sessionId = new ObjectId();
  let recordId = new ObjectId();
  const userId = new ObjectId();
  const orderId = `fixture-${sessionId}`;
  const tid = `fixture-tid-${sessionId}`;
  const amount = 12000;
  const approveAt = "2026-01-01T00:00:00.000Z";
  const success = scenario === "success";
  const cancelOk = scenario === "cancel-success";
  const cancelUnknown = scenario === "cancel-unknown";
  const cashCode = cancelOk ? "0000" : cancelUnknown ? "AUTO_CANCEL_REQUEST_ERROR" : "9999";
  const noCancel = (flowType === "private_payment" && !success) ||
    ["package-insert-failure", "order-write-conflict"].includes(scenario);
  const names = {
    checkout_order: "orders", racket_order: "orders", rental_order: "rental_orders",
    package_order: "packageOrders", private_payment: "privatePayments",
  };
  const recordName = names[flowType];
  const sessionName = "toss_payment_sessions";
  const sessionCollection = db.collection(sessionName);
  const recordCollection = db.collection(recordName);
  track(sessionName, sessionId);
  track(recordName, recordId);
  const owned = (id, filter) => ({ $and: [filter, marker, { _id: id }] });
  const scope = (collection, id) => ({
    findOne: (filter, options) => collection.findOne(owned(id, filter), options),
    findOneAndUpdate: (filter, update, options) =>
      collection.findOneAndUpdate(owned(id, filter), update, options),
    updateOne: (filter, update, options) => collection.updateOne(owned(id, filter), update, options),
  });
  const session = scope(sessionCollection, sessionId);
  let record = scope(recordCollection, recordId);
  const readSession = () => session.findOne({});
  const readRecord = () => record.findOne({});
  const insertRecord = (value) => recordCollection.insertOne({ ...value, _id: recordId, ...marker });
  await sessionCollection.insertOne({
    _id: sessionId, ...marker, provider: "nicepay", flowType, niceOrderId: orderId, amount,
    status: "ready", expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    nicePrepared: { orderId, clientId: testClient }, userId: flowType === "private_payment" ? null : String(userId),
    checkoutPayload: {},
    racketPayload: { racketId: String(recordId), items: [], shippingInfo: {}, totalPrice: amount },
    rentalPayload: { racketId: String(recordId), days: 7 },
    packagePayload: { packageId: "fixture", serviceInfo: { name: "Fixture", email: "fixture@example.invalid", phone: "00000000000" } },
    privatePaymentId: String(recordId),
    createdAt: new Date(), updatedAt: new Date(),
  });
  if (flowType === "private_payment") {
    await insertRecord({ title: "Fixture", amount, status: "active", paymentStatus: "결제대기" });
  }

  let approvalCalls = 0;
  let cancelCalls = 0;
  let internalCalls = 0;
  let deniedCalls = 0;
  const deny = () => { deniedCalls++; return denied(); };
  async function beforeInternal() {
    internalCalls++;
    assert.equal(internalCalls, 1);
    const saved = await readSession();
    assert.equal(saved.status, "processing");
    assert.equal(saved.paymentKey, tid);
    assert.equal(saved.niceApprovalEvidence?.resultCode, "0000");
    assert.equal(saved.niceApprovalEvidence?.approvedAt.toISOString(), approveAt);
    assert.equal(saved.niceAuthRaw, undefined);
    assert.equal(saved.niceApprovedRaw, undefined);
  }

  let issuedPackagePass;
  const scopedDb = {
    collection(name) {
      if (name === "service_passes" && flowType === "package_order") {
        return { findOne: async (filter) => issuedPackagePass && Object.entries(filter).every(([key, value]) =>
          typeof value === "object" ? value.equals(issuedPackagePass[key]) : value === issuedPackagePass[key],
        ) ? issuedPackagePass : null };
      }
      if (name !== recordName) return deny();
      return {
        ...record,
        findOne: (filter, options) => record.findOne(filter, options),
        async insertOne(value) {
          assert.equal(flowType, "package_order");
          await beforeInternal();
          recordId = value._id;
          track(recordName, recordId);
          record = scope(recordCollection, recordId);
          if (scenario === "package-insert-failure") {
            // 실제 서버가 중복 _id를 거부하도록 충돌 문서를 테스트 범위 안에 만든다.
            await insertRecord({ paymentStatus: "결제대기" });
          }
          return insertRecord(value);
        },
        async updateOne(filter, update) {
          if (scenario === "order-write-conflict") {
            return record.updateOne({ ...filter, _id: new ObjectId() }, update);
          }
          return record.updateOne(filter, update);
        },
      };
    },
  };
  const { markPackageOrderPaid } = load("lib/package-orders/mark-paid.ts", {
    mongodb: { ObjectId },
    "@/lib/passes.service": { issuePassesForPaidPackageOrder: async () => {} },
    "@/lib/pass-status": { shouldRestoreActive: deny },
  });
  const { GET } = load(`app/api/payments/nice/${path}return/route.ts`, {
    ...checkoutRecoveryImports,
    mongodb: { ObjectId },
    "next/server": { NextResponse: { redirect: (url, { status }) => Response.redirect(url, status) } },
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => scopedDb }) },
    "@/lib/payments/nice/session-evidence": evidence,
    "@/lib/payments/nice/order-write-guard": fixtureGuard,
    "@/lib/auth.utils": {},
    "@/app/features/orders/api/handlers": {
      async createOrder(_req, payment) {
        await beforeInternal();
        if (!success && !noCancel) return Response.json({ error: "합성 업무 입력 오류" }, { status: 422 });
        await insertRecord({
          idemKey: recoveryModule.orderPaymentKey(payment), userId, totalPrice: amount,
          paymentStatus: "결제대기", idemRecovery: recoveryModule.createOrderRecovery(
            recoveryModule.orderPaymentKey(payment), {}, null, payment,
          ),
        });
        return Response.json({ orderId: String(recordId) });
      },
    },
    "@/lib/orders/racket-standalone-policy": { ENABLE_RACKET_STANDALONE_ORDER: true },
    "@/app/features/rentals/api/create-rental-order-core": {
      async createRentalOrderCore(input) {
        await beforeInternal();
        if (!success) throw new Error("합성 대여 반영 실패");
        await insertRecord({ idemKey: input.idemKey, status: input.initialStatus, ...input.paidMetadata });
        return { id: String(recordId) };
      },
    },
    "@/lib/auth/guest-resource-access.server": { setGuestRentalAccessCookie: deny },
    "@/lib/public-visibility-viewer": { getVisibilityViewerFromUserId: async () => ({ isAdmin: false }) },
    "@/app/features/packages/api/db": { getPackagePricingInfo: async () => ({
      configById: { fixture: { id: "fixture", name: "Fixture", isActive: success || noCancel || flowType !== "package_order", price: amount, sessions: 1 } },
    }) },
    "@/lib/package-orders/mark-paid": {
      async markPackageOrderPaid(database, input) {
        if (!success) throw new Error("합성 패키지 반영 실패");
        await markPackageOrderPaid(database, input);
        issuedPackagePass = { orderId: new ObjectId(input.packageOrderId), userId, orderItemId: "package:fixture:1" };
      },
    },
    "@/lib/private-payments": { privatePayments: () => ({
      updateOne: (filter, update, options) => record.updateOne(filter, update, options),
      async findOneAndUpdate(filter, update, options) {
        await beforeInternal();
        if (scenario === "private-recheck-failure") throw new Error("합성 개인결제 반영 결과 유실");
        return record.findOneAndUpdate(success ? filter : { ...filter, _id: new ObjectId() }, update, options);
      },
      async findOne(filter) {
        if (scenario === "private-recheck-failure") throw new Error("합성 개인결제 재조회 실패");
        return record.findOne(filter);
      },
    }) },
    "@/lib/admin-alerts/sendAdminOperationalAlert": { sendAdminOperationalAlert: async () => {} },
    "@/lib/payments/toss/session": {
      ensureTossPaymentSessionIndexes: async () => {},
      tossPaymentSessions: () => session,
    },
    "@/lib/payments/nice/server": {
      async approveNicePaymentByTid(input) {
        approvalCalls++;
        assert.equal(input.tid, tid);
        assert.equal(input.amount, amount);
        const saved = await readSession();
        assert.equal(saved.status, "processing");
        assert.equal(saved.paymentKey, tid);
        assert.equal(saved.niceApprovalEvidence, undefined);
        return { resultCode: "0000", tid, orderId, amount: String(amount), paidAt: approveAt, authToken: rawMarker };
      },
      async cancelNicePaymentByTid(input) {
        cancelCalls++;
        assert.equal(input.tid, tid);
        assert.equal(input.orderId, orderId);
        assert.equal((await readSession()).niceApprovalEvidence?.resultCode, "0000");
        if (cancelUnknown) throw new Error("합성 자동 취소 응답 유실");
        return { resultCode: cashCode };
      },
      extractNiceCardInfo: () => null,
      extractNiceEasyPayProvider: () => null,
      summarizeNiceCardRaw: () => ({}),
    },
  });
  const callback = () => GET(new Request(`https://example.invalid/return?${new URLSearchParams({
    orderId, tid, amount: String(amount), clientId: testClient, authToken: "fixture-token",
    signature: fixtureSignature(amount), authResultCode: "0000",
  })}`));
  const first = await callback();
  assert.equal(first.status, 303);
  const destination = new URL(first.headers.get("location"));
  const saved = await readSession();
  const business = await readRecord();
  assert.equal(saved.paymentKey, tid);
  assert.equal(saved.niceApprovalEvidence?.resultCode, "0000");
  assert.equal(saved.niceApprovalEvidence.approvedAt.toISOString(), approveAt);
  assert.equal(saved.niceAuthRaw, undefined);
  assert.equal(saved.niceApprovedRaw, undefined);
  assert.ok(!JSON.stringify(saved).includes(rawMarker));
  if (success) {
    assert.ok(destination.pathname.includes("success") || destination.pathname === `/racket-orders/${recordId}/select-string`);
    assert.ok(destination.href.includes(String(recordId)));
    assert.equal(saved.status, "approved");
    assert.equal(saved.mongoOrderId, String(recordId));
    assert.equal(business.paymentStatus, "결제완료");
    assert.equal(business.paymentInfo.tid, tid);
    assert.equal(saved.niceAutoCancel, undefined);
  } else if (noCancel) {
    assert.ok(destination.searchParams.has("code"));
    assert.equal(saved.status, scenario === "order-write-conflict" ? "approved" : "processing");
    assert.equal(saved.niceAutoCancel, undefined);
    assert.equal(business.paymentStatus, "결제대기");
  } else {
    assert.equal(destination.searchParams.get("code"), flowType === "package_order" && !cancelOk
      ? "PAYMENT_PROCESSING_FAILED" : "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE");
    assert.equal(saved.status, `approve_succeeded_auto_cancel_${cancelOk ? "succeeded" : "failed"}`);
    assert.equal(saved.niceAutoCancel?.status, cancelOk ? "succeeded" : "failed");
    assert.equal(saved.niceAutoCancel?.resultCode, cashCode);
    assert.ok(saved.niceAutoCancel.attemptedAt instanceof Date);
    if (flowType === "private_payment") {
      assert.equal(business.paymentStatus, "결제대기");
    } else {
      assert.equal(business, null);
    }
  }
  assert.equal((await callback()).status, 303);
  assert.deepEqual(await readRecord(), business);
  assert.deepEqual(await readSession(), saved);
  assert.equal(approvalCalls, 1);
  assert.equal(internalCalls, flowType === "package_order" && !success && !noCancel ? 0 : 1);
  assert.equal(cancelCalls, success || noCancel ? 0 : 1);
  assert.equal(deniedCalls, 0);
  // 개인결제 업무 문서도 검사한다. 기존 rawSummary 원본 저장이 있으면 실패한다.
  assert.ok(!JSON.stringify(business).includes(rawMarker), "업무 문서에 PG 응답 원본이 남았습니다.");
}

async function exercisePrivateApprovalRace(db, loseApproval) {
  const payments = db.collection("privatePayments");
  const sessions = db.collection("toss_payment_sessions");
  const paymentId = new ObjectId();
  const amount = 12000;
  track(payments.collectionName, paymentId);
  const rows = ["first", "second"].map((suffix) => {
    const _id = new ObjectId();
    const orderId = `fixture-${_id}-${suffix}`;
    track(sessions.collectionName, _id);
    return {
      ...marker, _id, privatePaymentId: String(paymentId), provider: "nicepay", flowType: "private_payment",
      userId: null, status: "ready", amount, niceOrderId: orderId, expiresAt: new Date(Date.now() + 60000),
      nicePrepared: { clientId: testClient, orderId }, createdAt: new Date(), updatedAt: new Date(),
    };
  });
  await payments.insertOne({ ...marker, _id: paymentId, title: "경쟁 테스트", status: "active", paymentStatus: "결제대기", amount });
  await sessions.insertMany(rows);
  const paymentFilter = (filter) => ({ $and: [marker, { _id: paymentId }, filter] });
  const sessionFilter = (filter) => ({ $and: [marker, { _id: { $in: rows.map((row) => row._id) } }, filter] });
  let approvals = 0;
  let completed = 0;
  let claimAttempts = 0;

  const { GET } = load("app/api/payments/nice/private-payment/return/route.ts", {
    ...checkoutRecoveryImports,
    mongodb: { ObjectId },
    "next/server": { NextResponse: { redirect: (url, { status }) => Response.redirect(url, status) } },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => ({}) }) },
    "@/lib/payments/nice/session-evidence": evidence,
    "@/lib/payments/toss/session": {
      ensureTossPaymentSessionIndexes: async () => {},
      tossPaymentSessions: () => ({
        findOne: (filter, options) => sessions.findOne(sessionFilter(filter), options),
        findOneAndUpdate: (filter, update, options) => sessions.findOneAndUpdate(sessionFilter(filter), update, options),
        updateOne: (filter, update, options) => sessions.updateOne(sessionFilter(filter), update, options),
      }),
    },
    "@/lib/private-payments": { privatePayments: () => ({
      findOne: (filter) => payments.findOne(paymentFilter(filter)),
      updateOne: async (filter, update, options) => {
        if (update.$set?.approvalClaim) {
          assert.equal(options?.writeConcern?.w, "majority");
          claimAttempts++;
          if (claimAttempts === 1) await bothClaims;
          else releaseFirstClaim();
        }
        return payments.updateOne(paymentFilter(filter), update, options);
      },
      findOneAndUpdate: async (filter, update, options) => {
        const result = await payments.findOneAndUpdate(paymentFilter(filter), update, options);
        if (result) completed++;
        return result;
      },
    }) },
    "@/lib/admin-alerts/sendAdminOperationalAlert": { sendAdminOperationalAlert: async () => {} },
    "@/lib/payments/nice/server": {
      approveNicePaymentByTid: async ({ tid }) => {
        approvals++;
        if (loseApproval) throw Error("합성 승인 응답 유실");
        return { resultCode: "0000", tid, orderId: tid.slice(4), amount: String(amount), paidAt: "2026-01-01T00:00:00Z" };
      },
      cancelNicePaymentByTid: denied, extractNiceCardInfo: () => null, extractNiceEasyPayProvider: () => null,
    },
  });
  let releaseFirstClaim;
  const bothClaims = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("두 선점 요청이 도달하지 않았습니다.")), 10000);
    releaseFirstClaim = () => { clearTimeout(timeout); resolve(); };
  });
  void bothClaims.catch(() => {});
  const callback = (row) => GET(new Request(`https://example.invalid/return?${new URLSearchParams({
    orderId: row.niceOrderId, tid: `tid-${row.niceOrderId}`, clientId: testClient, amount: String(amount),
    authResultCode: "0000", authToken: "fixture-token", signature: fixtureSignature(amount),
  })}`));
  const outcomes = await Promise.all(rows.map(callback));
  assert.equal(claimAttempts, 2);
  assert.equal(approvals, 1);
  assert.equal(completed, Number(!loseApproval));
  const stored = await payments.findOne(paymentFilter({}));
  const reloaded = await sessions.find(sessionFilter({})).toArray();
  const nominated = reloaded.find((row) => row.paymentKey);
  assert.ok(nominated);
  const loser = rows.find((row) => !row._id.equals(nominated._id));
  const duplicate = await callback(loser);
  assert.equal(new URL(duplicate.headers.get("location")).searchParams.get("code"), "PAYMENT_PROCESSING_FAILED");
  assert.equal(approvals, 1);
  if (loseApproval) {
    assert.equal(stored.paymentStatus, "결제대기");
    assert.ok(stored.approvalClaim.sessionId.equals(nominated._id));
    assert.equal(nominated.status, "processing");
    assert.ok(outcomes.every((response) => new URL(response.headers.get("location")).searchParams.get("code") === "PAYMENT_PROCESSING_FAILED"));
  } else {
    assert.equal(stored.paymentStatus, "결제완료");
    assert.equal(stored.approvalClaim, undefined);
    assert.equal(nominated.status, "approved");
    assert.equal(stored.history.filter((entry) => entry.status === "결제완료").length, 1);
    assert.equal(outcomes.filter((response) => new URL(response.headers.get("location")).pathname.endsWith("/success")).length, 1);
  }
}

async function main() {
  assert.ok(!args.length || finalize, "지원하지 않는 실행 옵션");
  const client = new MongoClient(uriForDemo(), { tls: true, readPreference: "primary",
    mongodbLogComponentSeverities: { default: "off" }, mongodbLogPath: { write() {} } });
  const db = client.db();
  assert.equal(db.databaseName, demo);
  const collection = db.collection("toss_payment_sessions");
  try {
    await client.connect();
    for (const name of collectionNames) {
      phase = `권한·컬렉션 확인 / ${name}`;
      await verifyDemo(db, db.collection(name));
    }
    for (const [path, flowType] of flows) {
      const special = {
        checkout_order: ["order-write-conflict"],
        package_order: ["package-insert-failure"],
        private_payment: ["private-recheck-failure"],
      };
      const scenarios = finalize
        ? ["success", "cancel-success", "cancel-failure", "cancel-unknown", ...(special[flowType] ?? [])]
        : ["evidence-failure", "lost-response", "expired"];
      for (const scenario of scenarios) {
        phase = `${flowType} / ${scenario}`;
        try {
          if (finalize) await exerciseFinalization(db, path, flowType, scenario);
          else await exercise(collection, path, flowType, scenario);
          console.log(`통과: ${phase}`);
        } catch (error) {
          if (!finalize) throw error;
          reportFailure(error);
        }
      }
    }
    if (finalize) {
      for (const loseApproval of [false, true]) {
        phase = loseApproval ? "개인결제 선점 경쟁 / 승인 응답 유실" : "개인결제 선점 경쟁 / 정상 완료";
        await exercisePrivateApprovalRace(db, loseApproval);
        console.log(`통과: ${phase}`);
      }
    }
  } finally {
    try {
      let clean = true;
      for (const [name, ownedIds] of [...ids].reverse()) {
        if (!ownedIds.length) continue;
        try {
          const scoped = db.collection(name);
          await scoped.deleteMany({ ...marker, _id: { $in: ownedIds } });
          assert.equal(await scoped.countDocuments(marker), 0);
        } catch {
          clean = false;
          process.exitCode = 1;
          console.error(`정리 실패: ${name} / ${marker.niceSharedSessionTest}`);
        }
      }
      if (clean && [...ids.values()].some((list) => list.length)) console.log("정리 완료: 테스트 문서 잔여 0건");
    } finally {
      await client.close();
    }
  }
}

function reportFailure(error) {
  process.exitCode = 1;
  const location = String(error?.stack ?? "").match(/nice-shared-session\.mongo-integration\.mjs:(\d+:\d+)/)?.[1];
  const rawStored = error?.message === "업무 문서에 PG 응답 원본이 남았습니다.";
  console.error(`실패: ${phase} / ${marker.niceSharedSessionTest}${location ? ` / ${location}` : ""}${rawStored ? " / 업무 문서 PG 원본 저장" : ""}`);
}

await main().catch(reportFailure);
