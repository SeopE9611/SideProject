import assert from "node:assert/strict";
import test from "node:test";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";
import { ObjectId } from "mongodb";

const id = "507f1f77bcf86cd799439011";
const paths = {
  order: "app/api/orders/[id]/cancel-approve/route.ts",
  rental: "app/api/admin/rentals/[id]/cancel-approve/route.ts",
  deposit: "app/api/admin/rentals/[id]/deposit/refund/route.ts",
};
const lookupError = (kind, resultCode = "") => Object.assign(new Error("mock lookup failure"), { provider: "nicepay", operation: "lookup", kind, resultCode });
const postError = (resultCode) => Object.assign(new Error("mock cancel failure"), { resultCode });

function fixture(t, route, scenario = {}) {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected live fetch in route fixture"); });
  for (const [key, value] of [["NICEPAY_CLIENT_KEY", "mock-client"], ["NICEPAY_SECRET_KEY", "mock-secret"]]) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const document = {
    _id: new ObjectId(id), orderId: "mock-order", status: route === "deposit" ? "returned" : "pending",
    paymentStatus: "결제완료", paymentInfo: { provider: "nicepay", tid: "mock-tid", total: 10000, rawSummary: { orderId: "mock-order", totalAmount: 10000 } },
    amount: { deposit: 5000 }, cancelRequest: { status: "requested" }, items: [],
  };
  if (scenario.localPaymentStatus) document.paymentInfo.status = scenario.localPaymentStatus;
  if (scenario.claimStatus) document.cancelRequest.pgCancelClaim = { status: scenario.claimStatus };
  if (scenario.externallyCanceled) { document.paymentStatus = "결제취소"; document.paymentInfo.status = "canceled"; }
  const updates = [];
  const histories = [];
  const calls = { get: [], cancel: [], transactions: 0 };
  let dbFailureThrown = false;
  function setPath(path, value) {
    const parts = path.split(".");
    let target = document;
    for (const part of parts.slice(0, -1)) target = target[part] ??= {};
    target[parts.at(-1)] = value;
  }
  const primary = {
    findOne: async () => structuredClone(document),
    findOneAndUpdate: async (_filter, update) => {
      for (const [key, value] of Object.entries(update.$set)) setPath(key, value);
      return structuredClone(document);
    },
    updateOne: async (_filter, update) => {
      if (scenario.dbError && !dbFailureThrown && (update.$set?.paymentStatus === "결제취소" || update.$set?.["paymentInfo.depositRefund.status"] === "completed")) {
        dbFailureThrown = true;
        throw scenario.dbError;
      }
      updates.push(structuredClone(update));
      for (const [key, value] of Object.entries(update.$set ?? {})) setPath(key, value);
      if (update.$unset?.["cancelRequest.pgCancelClaim.requestStartedAt"]) delete document.cancelRequest.pgCancelClaim.requestStartedAt;
      if (update.$push?.history) histories.push(update.$push.history);
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    },
  };
  const empty = {
    findOne: async () => null,
    find: () => ({ toArray: async () => [] }),
    updateOne: async () => ({ matchedCount: 1, modifiedCount: 1 }),
    insertOne: async (entry) => { histories.push(entry); return {}; },
  };
  const db = { collection: (name) => name === (route === "order" ? "orders" : "rental_orders") ? primary : empty };
  const client = {
    db: () => db,
    startSession: () => ({
      withTransaction: async (fn) => { calls.transactions++; await fn(); },
      endSession: async () => {},
    }),
  };
  const stubs = {
    "@/lib/product-stock-audit": { updateProductStockWithAudit: async () => { throw new Error("예상하지 않은 재고 변경"); } },
    "next/server": { NextResponse: Response },
    "mongodb": { ObjectId },
    "@/lib/mongodb": { default: Promise.resolve(client) },
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, db, admin: { _id: id } }) },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => ({ ok: true }) },
    "@/lib/admin/appendAdminAudit": { appendAdminAudit: async () => {} },
    "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: id, role: "admin" }) },
    "next/headers": { cookies: async () => ({ get: (key) => key === "accessToken" ? { value: "mock-token" } : undefined }) },
    "jsonwebtoken": { default: {} },
    "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: () => null },
    "@/lib/orders/cancel-finalization": { isExternallyCanceledPayment: (doc) => doc.paymentStatus === "결제취소" && doc.paymentInfo?.status === "canceled" },
    "@/lib/orders/cancel-refund-policy": { isAdminCancelableOrderStatus: () => true, isAdminForceCancelRequired: () => false },
    "@/lib/passes.service": { revertConsumption: async () => {} },
    "@/lib/payments/nice/cancel-events": compileTsModule("lib/payments/nice/cancel-events.ts", {
      "@/lib/date/payment-event-date": compileTsModule("lib/date/payment-event-date.ts"),
    }),
    "@/lib/points.service": { grantPoints: async () => {}, deductPoints: async () => {} },
    "@/lib/risk/recordCancelRefundSignal": { buildCancelRefundSubject: () => ({}), recordCancelRefundSignal: async () => {} },
    "@/lib/payments/nice/server": {
      NICE_PAYMENT_CLAIM_LEASE_MS: 300000,
      getNicePaymentByTid: async (params) => {
        calls.get.push(params);
        if (calls.get.length === 1 && scenario.beforeError) throw scenario.beforeError;
        if (calls.get.length === 2 && scenario.afterError) throw scenario.afterError;
        return calls.get.length === 1 ? { resultCode: "0000", status: "paid", tid: "mock-tid", orderId: "mock-order", amount: "10000", balanceAmt: "10000", ...scenario.pgRaw } : route === "rental"
          ? { resultCode: "0000", status: "canceled", tid: "mock-tid", orderId: "mock-order", amount: "10000", balanceAmt: "0",
              cancels: "[array]", "cancels.0.tid": "cancel-event", "cancels.0.amount": "10000",
              "cancels.0.cancelledAt": "2026-12-19T12:00:00Z", ...scenario.afterRaw }
          : { resultCode: "0000", status: "partialcanceled", balanceAmt: "5000" };
      },
      cancelNicePaymentByTid: async (params) => {
        calls.cancel.push(params);
        if (scenario.cancelError) throw scenario.cancelError;
        return { resultCode: scenario.cancelCode ?? "0000", resultMsg: "mock PG response", status: "canceled", tid: "mock-tid", amount: "10000", balanceAmt: "0", ...scenario.cancelRaw };
      },
    },
  };
  // Compile the real snapshot helper so the fixture follows the route's CAS
  // fields without loading its production dependencies or duplicating them.
  stubs["@/lib/orders/cancel-write-guard"] = compileTsModule("lib/orders/cancel-write-guard.ts", {
    "@/lib/orders/cancel-finalization": stubs["@/lib/orders/cancel-finalization"],
    "@/lib/status/flow-status": {},
  });
  const routeModule = compileTsModule(paths[route], stubs);
  const run = async () => {
    const response = await routeModule.POST(new Request("https://shop.invalid/api/admin/cancel", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } }), { params: Promise.resolve({ id }) });
    return { response, body: await response.json() };
  };
  return { run, document, updates, histories, calls };
}

function assertNoShortage(f) {
  assert.equal(f.document.cancelRequest?.pgCancelBlocked, undefined);
  assert.equal(f.document.paymentInfo.niceSync?.manualActionReason, undefined);
  assert.notEqual(f.document.paymentInfo.depositRefund?.manualActionReason, "unsettled_amount_shortage");
  assert.equal(JSON.stringify(f.histories).includes("미정산"), false);
}

for (const route of Object.keys(paths)) {
  test(route + ": untagged pre-GET 2026 is not a cancel rejection", async (t) => {
    const f = fixture(t, route, { beforeError: postError("2026") });
    const { body } = await f.run();
    assert.notEqual(body.errorCode, "NICE_UNSETTLED_AMOUNT_SHORTAGE");
    assert.equal(f.calls.cancel.length, 0);
    assertNoShortage(f);
  });
  for (const kind of ["provider_business", "timeout", "network"]) {
    test(route + ": pre-GET " + kind + " does not cancel or confirm shortage", async (t) => {
      const f = fixture(t, route, { beforeError: lookupError(kind, kind === "provider_business" ? "2026" : "") });
      const { response, body } = await f.run();
      assert.equal(response.status, 502);
      assert.equal(body.errorCode, "NICE_PAYMENT_LOOKUP_FAILED");
      assert.equal(f.calls.cancel.length, 0);
      assert.equal(f.calls.get.length, 1);
      assert.equal(f.calls.transactions, 0);
      assert.equal(f.document.paymentStatus, "결제완료");
      assert.equal(f.document.depositRefundedAt, undefined);
      assertNoShortage(f);
    });
  }
  for (const thrown of [false, true]) {
    test(route + ": explicit POST 2026 keeps shortage handling (throw=" + thrown + ")", async (t) => {
      const f = fixture(t, route, thrown ? { cancelError: postError("2026") } : { cancelCode: "2026" });
      const { response, body } = await f.run();
      assert.equal(response.status, 409);
      assert.equal(body.errorCode, "NICE_UNSETTLED_AMOUNT_SHORTAGE");
      assert.equal(f.calls.cancel.length, 1);
      assert.equal(f.calls.transactions, 0);
      assert.equal(route === "deposit" ? f.document.paymentInfo.depositRefund.manualActionReason : f.document.cancelRequest.pgCancelBlocked.reason, "unsettled_amount_shortage");
    });
  }
  test(route + ": POST network error retains reconciliation and does not retry", async (t) => {
    const f = fixture(t, route, { cancelError: new Error("mock network failure") });
    const { response, body } = await f.run();
    assert.equal(response.status, 502);
    assert.match(body.errorCode, /NEEDS_RECONCILIATION$/);
    assert.equal(route === "deposit" ? f.document.paymentInfo.depositRefund.status : f.document.cancelRequest.pgCancelClaim.status, "needs_reconciliation");
    assert.equal(f.calls.cancel.length, 1);
    assert.equal(f.document.depositRefundedAt, undefined);
    assertNoShortage(f);
  });
  test(route + ": local error code 2026 after POST is not provider rejection", async (t) => {
    const f = fixture(t, route, { dbError: postError("2026") });
    const { body } = await f.run();
    assert.match(body.errorCode, /NEEDS_RECONCILIATION$/);
    assert.equal(f.calls.cancel.length, 1);
    assertNoShortage(f);
  });
  test(route + ": normal GET and cancel preserve success", async (t) => {
    const f = fixture(t, route);
    const { response, body } = await f.run();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(f.calls.cancel.length, 1);
    assert.equal(f.calls.cancel[0].cancelAmt, route === "order" ? undefined : route === "deposit" ? 5000 : 10000);
    if (route === "order") assert.equal(Object.hasOwn(f.calls.cancel[0], "cancelAmt"), false);
    assert.equal(f.calls.transactions, 1);
    if (route === "deposit") assert.equal(f.document.paymentInfo.depositRefund.status, "completed");
    else assert.equal(f.document.paymentStatus, "결제취소");
  });
}

for (const kind of ["provider_business", "timeout", "network"]) {
  test("deposit: post-cancel GET " + kind + " keeps uncertain refund", async (t) => {
    const f = fixture(t, "deposit", { afterError: lookupError(kind, kind === "provider_business" ? "2026" : "") });
    const { response, body } = await f.run();
    assert.equal(response.status, 502);
    assert.equal(body.errorCode, "NICE_DEPOSIT_REFUND_NEEDS_RECONCILIATION");
    assert.equal(f.calls.cancel.length, 1);
    assert.equal(f.calls.get.length, 2);
    assert.equal(f.calls.transactions, 0);
    assert.equal(f.document.paymentInfo.depositRefund.status, "needs_reconciliation");
    assert.equal(f.document.depositRefundedAt, undefined);
    assertNoShortage(f);
  });
}

for (const status of ["partialcanceled", "partialCancelled"]) {
  test(`order: ${status} retains explicit remaining-balance cancellation`, async (t) => {
    const f = fixture(t, "order", { pgRaw: { status, balanceAmt: "6000" } });
    assert.equal((await f.run()).response.status, 200);
    assert.equal(f.calls.cancel[0].cancelAmt, 6000);
    assert.equal(f.calls.transactions, 1);
  });
}
for (const pgRaw of [
  { balanceAmt: undefined }, { balanceAmt: "" }, { balanceAmt: "0" },
  { balanceAmt: "9999" }, { balanceAmt: "10000.5" }, { balanceAmt: "Infinity" },
  { amount: "9000" }, { tid: "wrong-tid" }, { orderId: "wrong-order" },
  { status: "partialcanceled", balanceAmt: "10000" },
  { status: "partialcanceled", balanceAmt: "0" },
  { status: "canceled", balanceAmt: "1" }, { status: "ready" },
]) {
  test(`order: inconsistent PG state is rejected before POST: ${JSON.stringify(pgRaw)}`, async (t) => {
    const f = fixture(t, "order", { pgRaw });
    assert.equal((await f.run()).response.status, 400);
    assert.equal(f.calls.cancel.length, 0);
    assert.equal(f.calls.transactions, 0);
    assert.equal(f.document.paymentStatus, "결제완료");
  });
}
for (const thrown of [false, true]) {
  test(`order: explicit 2033 rejection never finalizes (throw=${thrown})`, async (t) => {
    const f = fixture(t, "order", thrown ? { cancelError: postError("2033") } : { cancelCode: "2033" });
    const { body } = await f.run();
    assert.equal(body.errorCode, "NICE_CANCEL_FAILED");
    assert.equal(f.document.cancelRequest.pgCancelClaim.status, "failed");
    assert.equal(f.document.paymentStatus, "결제완료");
    assert.equal(f.calls.transactions, 0);
  });
}
for (const cancelRaw of [{ resultCode: "" }, { status: "paid" }, { status: "partialcanceled", balanceAmt: "1000" }, { balanceAmt: undefined }, { tid: "wrong-tid" }]) {
  test(`order: uncertain POST response never finalizes or resends: ${JSON.stringify(cancelRaw)}`, async (t) => {
    const f = fixture(t, "order", { cancelRaw });
    assert.equal((await f.run()).body.errorCode, "NICE_CANCEL_NEEDS_RECONCILIATION");
    assert.equal(f.document.cancelRequest.pgCancelClaim.status, "needs_reconciliation");
    assert.equal(f.calls.cancel.length, 1);
    assert.equal(f.calls.transactions, 0);
  });
}
for (const claimStatus of ["needs_reconciliation", "pg_canceled"]) {
  for (const canceled of [false, true]) {
    test(`order: ${claimStatus} only finalizes confirmed canceled lookup (${canceled})`, async (t) => {
      const f = fixture(t, "order", { claimStatus, pgRaw: canceled ? { status: "canceled", balanceAmt: "0" } : {} });
      const { response } = await f.run();
      assert.equal(response.status, canceled ? 200 : 502);
      assert.equal(f.calls.cancel.length, 0);
      assert.equal(f.calls.transactions, canceled ? 1 : 0);
      if (!canceled) assert.equal(f.document.cancelRequest.pgCancelClaim.status, "needs_reconciliation");
    });
  }
}
test("order: lookup failure preserves an uncertain prior cancellation", async (t) => {
  const f = fixture(t, "order", { claimStatus: "needs_reconciliation", beforeError: lookupError("network") });
  assert.equal((await f.run()).body.errorCode, "NICE_CANCEL_NEEDS_RECONCILIATION");
  assert.equal(f.document.cancelRequest.pgCancelClaim.status, "needs_reconciliation");
  assert.equal(f.calls.cancel.length, 0);
});
for (const externallyCanceled of [false, true]) {
  test(`order: external full cancellation never sends POST (local evidence=${externallyCanceled})`, async (t) => {
    const f = fixture(t, "order", { externallyCanceled, pgRaw: { status: "cancelled", balanceAmt: "0" } });
    assert.equal((await f.run()).response.status, 200);
    assert.equal(f.calls.cancel.length, 0);
    assert.equal(f.calls.get.length, externallyCanceled ? 0 : 1);
    assert.equal(f.calls.transactions, 1);
  });
}

test("order: local partial cancellation cannot become a full POST from a paid lookup", async (t) => {
  const f = fixture(t, "order", { localPaymentStatus: "partialcanceled" });
  assert.equal((await f.run()).response.status, 400);
  assert.equal(f.calls.cancel.length, 0);
  assert.equal(f.calls.transactions, 0);
});
for (const cancelCode of ["2001", "2211"]) {
  test(`order: documented cancel success code ${cancelCode} retains finalization`, async (t) => {
    const f = fixture(t, "order", { cancelCode });
    assert.equal((await f.run()).response.status, 200);
    assert.equal(f.calls.transactions, 1);
  });
}

for (const afterRaw of [
  { status: "partialcanceled", balanceAmt: "5000", "cancels.0.amount": "5000" },
  { cancels: undefined }, { tid: "other" }, { orderId: "other" }, { amount: "9000" },
]) {
  test("대여 전체 취소의 불완전한 거래 근거로 업무를 취소하지 않는다: " + JSON.stringify(afterRaw), async (t) => {
    const f = fixture(t, "rental", { afterRaw });
    assert.equal((await f.run()).body.errorCode, "NICE_CANCEL_NEEDS_RECONCILIATION");
    assert.equal(f.calls.transactions, 0);
    assert.equal(f.document.paymentStatus, "결제완료");
    await f.run();
    assert.equal(f.calls.cancel.length, 1);
    assert.equal(f.calls.transactions, 0);
  });
}
