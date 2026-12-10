// 데모 MongoDB의 세션 쓰기와 실제 Return을 검사한다. PG·주문 처리·알림은 격리한다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { MongoClient, ObjectId } from "mongodb";
import ts from "typescript";

const demo = "tennis_academy_demo";
const marker = { niceSharedSessionTest: randomUUID() };
const ids = [];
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
    Date, Error, Request, Response, URL, URLSearchParams,
    setTimeout: (callback) => callback(),
    console: { info() {}, error() {}, warn() {}, log() {} },
    process: { env: Object.freeze({ NICEPAY_CLIENT_KEY: testClient, NICEPAY_SECRET_KEY: "fixture-secret" }) },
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
const denied = () => assert.fail("실제 내부 주문·취소·알림 경로에 진입했습니다.");

async function exercise(collection, path, flowType, scenario) {
  const _id = new ObjectId();
  ids.push(_id);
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
    status: "ready", expiresAt: scenario === "expired" ? mode.expired : mode.active,
    nicePrepared: { orderId, clientId: testClient }, createdAt: new Date(), updatedAt: new Date(),
  });
  let approvalCalls = 0;
  let rejectedWrites = 0;
  let prohibitedCalls = 0;
  const rejectSideEffect = () => { prohibitedCalls++; return denied(); };
  const { GET } = load(`app/api/payments/nice/${path}return/route.ts`, {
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
    "@/lib/private-payments": { privatePayments: rejectSideEffect },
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
        return { resultCode: "0000", paidAt: "2026-01-01T00:00:00Z", authToken: "fixture-never-store" };
      },
      cancelNicePaymentByTid: rejectSideEffect,
      summarizeNiceCardRaw: () => ({}),
    },
  });
  const callback = () => GET(new Request(`https://example.invalid/return?${new URLSearchParams({
    orderId, tid, amount: "12000", clientId: testClient,
    authToken: "fixture-token", signature: "fixture-signature", authResultCode: "0000",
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

async function main() {
  const client = new MongoClient(uriForDemo(), { tls: true, readPreference: "primary",
    mongodbLogComponentSeverities: { default: "off" }, mongodbLogPath: { write() {} } });
  const db = client.db();
  assert.equal(db.databaseName, demo);
  const collection = db.collection("toss_payment_sessions");
  try {
    await client.connect();
    await verifyDemo(db, collection);
    for (const [path, flowType] of flows) {
      for (const scenario of ["evidence-failure", "lost-response", "expired"]) {
        phase = `${flowType} / ${scenario}`;
        await exercise(collection, path, flowType, scenario);
        console.log(`통과: ${phase}`);
      }
    }
  } finally {
    try {
      if (ids.length) {
        await collection.deleteMany({ ...marker, _id: { $in: ids } });
        assert.equal(await collection.countDocuments(marker), 0);
        console.log("정리 완료: 테스트 문서 잔여 0건");
      }
    } catch {
      process.exitCode = 1;
      console.error(`정리 실패: ${marker.niceSharedSessionTest}`);
    } finally {
      await client.close();
    }
  }
}

await main().catch((error) => {
  process.exitCode = 1;
  const location = String(error?.stack ?? "").match(/nice-shared-session\.mongo-integration\.mjs:(\d+:\d+)/)?.[1];
  console.error(`실패: ${phase} / ${marker.niceSharedSessionTest}${location ? ` / ${location}` : ""}`);
});
