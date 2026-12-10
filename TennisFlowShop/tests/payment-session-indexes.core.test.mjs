import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const sessionPath = "lib/payments/toss/session.ts";
const { ensureTossPaymentSessionIndexes, tossPaymentSessions } = compileTsModule(sessionPath);
const { STRINGING_NICE_HOLD_MS } = compileTsModule("app/features/stringing-applications/lib/slotEngine.ts");
const expectedIndexes = [
  [{ tossOrderId: 1 }, { unique: true, sparse: true }],
  [{ niceOrderId: 1 }, { unique: true, sparse: true }],
];

function fixture(t) {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected live fetch"); });
  const collection = {
    createIndex: t.mock.fn(async () => "mock-index"),
    dropIndex: t.mock.fn(),
    dropIndexes: t.mock.fn(),
  };
  const db = {
    collection: t.mock.fn(() => collection),
    command: t.mock.fn(),
    dropCollection: t.mock.fn(),
  };
  return { db, collection };
}

for (const repetitions of [1, 3]) {
  test(`index ensure called ${repetitions} time(s) preserves only the two unique sparse indexes`, async (t) => {
    const { db, collection } = fixture(t);
    for (let i = 0; i < repetitions; i++) await ensureTossPaymentSessionIndexes(db);
    const requests = collection.createIndex.mock.calls.map(({ arguments: args }) => args);
    assert.deepEqual(requests, Array.from({ length: repetitions }, () => expectedIndexes).flat());
    assert.equal(requests.filter(([keys, options]) => "expiresAt" in keys || "expireAfterSeconds" in options).length, 0);
    assert.equal(collection.dropIndex.mock.callCount(), 0);
    assert.equal(collection.dropIndexes.mock.callCount(), 0);
    assert.equal(db.command.mock.callCount(), 0);
    assert.equal(db.dropCollection.mock.callCount(), 0);
    for (const call of db.collection.mock.calls) assert.deepEqual(call.arguments, ["toss_payment_sessions"]);
  });
}

test("tossPaymentSessions returns the existing shared collection", (t) => {
  const { db, collection } = fixture(t);
  assert.equal(tossPaymentSessions(db), collection);
  assert.deepEqual(db.collection.mock.calls[0].arguments, ["toss_payment_sessions"]);
  assert.equal(collection.createIndex.mock.callCount(), 0);
});

function sourceFile(path) {
  return ts.createSourceFile(path, readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
}

test("shared session expiresAt remains a required Date", () => {
  const source = sourceFile(sessionPath);
  const session = source.statements.find((node) => ts.isTypeAliasDeclaration(node) && node.name.text === "TossPaymentSession");
  const expiresAt = session.type.members.find((node) => node.name?.getText(source) === "expiresAt");
  assert.equal(expiresAt.questionToken, undefined);
  assert.equal(expiresAt.type.getText(source), "Date");
});

for (const flow of ["", "package/", "racket/", "rental/", "stringing/", "private-payment/"]) {
  test(`NICE ${flow || "checkout/"}prepare retains a 30-minute payment window`, () => {
    const source = sourceFile(`app/api/payments/nice/${flow}prepare/route.ts`);
    const initializers = [];
    function visit(node) {
      if (ts.isPropertyAssignment(node) && node.name.getText(source) === "expiresAt") initializers.push(node.initializer);
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === "expiresAt" && node.initializer) initializers.push(node.initializer);
      ts.forEachChild(node, visit);
    }
    visit(source);
    assert.equal(initializers.length, 1);
    // Evaluate only the expiry expression; no route, provider or database is executed.
    const now = new Date("2026-01-01T00:00:00Z");
    const expiresAt = runInNewContext(initializers[0].getText(source), { now, STRINGING_NICE_HOLD_MS });
    assert.equal(expiresAt.getTime() - now.getTime(), 30 * 60 * 1000);
  });
}

test("NICE 세션에는 복구에 필요한 승인 결과와 시각만 저장한다", () => {
  const { niceSessionApprovalEvidence, hasNiceSessionApprovalEvidence } = compileTsModule(
    "lib/payments/nice/session-evidence.ts",
    { "@/lib/date/payment-event-date": compileTsModule("lib/date/payment-event-date.ts") },
  );
  const evidence = niceSessionApprovalEvidence({
    ResultCode: "0000", paidAt: "2026-01-01T09:00:00+0900",
    authToken: "synthetic-token", signature: "synthetic-signature",
    cardNumber: "synthetic-card", buyerEmail: "fixture@example.invalid",
  });
  assert.deepEqual(Object.keys(evidence), ["resultCode", "approvedAt"]);
  assert.equal(evidence.approvedAt.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(hasNiceSessionApprovalEvidence({ niceApprovalEvidence: evidence, paymentKey: "fixture-tid" }), true);
  assert.equal(hasNiceSessionApprovalEvidence({ niceApprovalEvidence: evidence }), false);
  assert.equal(hasNiceSessionApprovalEvidence({ niceApprovedRaw: { ResultCode: "0000" } }), true);
  assert.equal(hasNiceSessionApprovalEvidence({
    niceApprovalEvidence: { resultCode: null }, niceApprovedRaw: { resultCode: "0000" },
  }), false);
  assert.equal(niceSessionApprovalEvidence({ resultCode: "unknown result", paidAt: "2026-01-01" }).approvedAt, undefined);
});

test("NICE Return은 원본을 쓰지 않으며 상품 복구는 기존 주문을 조회한다", () => {
  for (const flow of ["", "package/", "racket/", "rental/", "stringing/", "private-payment/"]) {
    const source = sourceFile(`app/api/payments/nice/${flow}return/route.ts`).text;
    assert.doesNotMatch(source, /nice(?:Auth|Approved)Raw\s*:/);
    if (flow !== "stringing/") {
      assert.match(source, /status: "processing"[^\n]*\n[^\n]*paymentKey: tid/);
      assert.match(source, /niceApprovalEvidence: niceSessionApprovalEvidence/);
    }
    if (!flow) {
      assert.match(source, /hasNiceSessionApprovalEvidence\(latest\)/);
      assert.match(source, /findOne\(\{ idemKey: `nice:\$\{orderId\}` \}\)/);
      assert.match(source, /let approvedRaw = session\.niceApprovedRaw/);
    }
  }
});

test("상품 Return은 정규화·레거시 승인 근거로 기존 주문을 복구하고 만료 세션은 승인하지 않는다", async () => {
  const orderId = "66b111111111111111111111";
  const order = { _id: orderId, paymentStatus: "결제완료" };
  const evidenceModule = compileTsModule("lib/payments/nice/session-evidence.ts", {
    "@/lib/date/payment-event-date": compileTsModule("lib/date/payment-event-date.ts"),
  });
  for (const evidence of [
    { status: "processing", paymentKey: "fixture-tid", niceApprovalEvidence: { resultCode: "0000" } },
    { status: "processing", niceApprovedRaw: { resultCode: "0000" } },
    { status: "ready", expiresAt: new Date(0) },
  ]) {
    const updates = [];
    const col = {
      findOne: async () => ({ _id: orderId, provider: "nicepay", userId: "fixture", ...evidence }),
      updateOne: async (...args) => { updates.push(args); return { matchedCount: 1 }; },
      findOneAndUpdate: () => assert.fail("만료나 기존 승인에서 새 승인을 선점할 수 없습니다."),
    };
    const db = { collection: () => ({
      findOne: async (filter) => {
        assert.equal(filter.idemKey ?? String(filter._id), filter.idemKey ? "nice:fixture" : orderId);
        return order;
      },
    }) };
    const { GET } = compileTsModule("app/api/payments/nice/return/route.ts", {
      "@/lib/payments/nice/session-evidence": evidenceModule,
      "@/app/features/orders/api/handlers": { createOrder: () => assert.fail("새 주문 생성") },
      "@/lib/mongodb": { __esModule: true, default: Promise.resolve({ db: () => db }) },
      "@/lib/payments/nice/order-write-guard": { niceOrderWriteFilter: () => ({}) },
      "@/lib/payments/nice/server": { approveNicePaymentByTid: () => assert.fail("새 PG 승인") },
      "@/lib/payments/toss/session": {
        ensureTossPaymentSessionIndexes: async () => {},
        tossPaymentSessions: () => col,
      },
      "next/headers": {},
      "next/server": { NextResponse: { redirect: (url, options) => Response.redirect(url, options.status) } },
      "@/lib/auth.utils": {},
    });
    const result = await GET(new Request("https://example.invalid/api/payments/nice/return?orderId=fixture"));
    const destination = new URL(result.headers.get("location"));
    if (evidence.status === "ready") {
      assert.equal(destination.searchParams.get("code"), "SESSION_EXPIRED");
      assert.equal(updates.length, 1);
      assert.equal(updates[0][0].status, "ready");
    } else {
      assert.equal(destination.pathname, "/checkout/success");
      assert.equal(destination.searchParams.get("orderId"), orderId);
      assert.equal(updates.length, 0);
    }
  }
});
