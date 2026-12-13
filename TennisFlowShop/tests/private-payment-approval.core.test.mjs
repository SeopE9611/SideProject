import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server.js";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const date = compileTsModule("lib/date/payment-event-date.ts");
const sessionEvidence = compileTsModule("lib/payments/nice/session-evidence.ts", {
  "@/lib/date/payment-event-date": date,
});
const policy = compileTsModule("lib/payments/nice/private-payment-approval.ts");
const verification = compileTsModule("lib/payments/nice/stringing-attempt.ts", {
  "@/lib/date/payment-event-date": date,
  "@/app/features/stringing-applications/lib/collection": {},
  "@/app/features/stringing-applications/lib/visitReservationGuard": {},
  "@/lib/payments/toss/session": {},
});
const privatePaymentModule = compileTsModule("lib/private-payments.ts", {
  "@/lib/phone": compileTsModule("lib/phone.ts"),
});
const { serializePrivatePayment } = privatePaymentModule;

function compare(actual, expected) {
  if (expected instanceof ObjectId) return expected.equals(actual);
  if (expected instanceof RegExp) return typeof actual === "string" && expected.test(actual);
  if (expected && typeof expected === "object") {
    return Object.entries(expected).every(([operator, operand]) => {
      switch (operator) {
        case "$exists": return (actual !== undefined) === operand;
        case "$ne": return !compare(actual, operand);
        case "$in": return operand.some((item) => compare(actual, item));
        case "$type": return typeof actual === operand;
        case "$gt": return actual > operand;
        default: return assert.fail(operator);
      }
    });
  }
  return expected === null ? actual == null : actual === expected;
}
function matches(doc, filter) {
  return Object.entries(filter).every(([key, expected]) => key === "$or"
    ? expected.some((clause) => matches(doc, clause))
    : compare(key.split(".").reduce((value, field) => value?.[field], doc), expected));
}
function apply(doc, update) {
  for (const [path, value] of Object.entries(update.$set ?? {})) {
    const fields = path.split(".");
    const key = fields.pop();
    const target = fields.reduce((parent, field) => (parent[field] ??= {}), doc);
    target[key] = value;
  }
  if (update.$push?.history) doc.history = [...(doc.history ?? []), update.$push.history];
  for (const key of Object.keys(update.$unset ?? {})) delete doc[key];
}
const hash = (material) => createHash("sha256").update(material).digest("hex");
const clientKey = "fixture-client";
const secretKey = "fixture-secret";
const amount = 15000;

function fixture(mode = "success") {
  const first = { _id: new ObjectId(), amount, status: "active", paymentStatus: "결제대기", history: [] };
  const second = { ...first, _id: new ObjectId() };
  const documents = [first, second];
  const sessions = [];
  const calls = { approve: 0, applied: 0, alert: 0 };
  let cancelCalls = 0;
  let cleanupFaults = 0;
  const activeUntil = () => new Date(Date.now() + 100000);
  const add = (doc, key) => {
    const row = {
      _id: new ObjectId(), provider: "nicepay", flowType: "private_payment", userId: null,
      privatePaymentId: String(doc._id), niceOrderId: key, amount, status: "ready", expiresAt: activeUntil(),
      nicePrepared: { clientId: clientKey, orderId: key },
    };
    sessions.push(row);
    return row;
  };
  const payments = {
    findOne: async (filter) => documents.find((doc) => matches(doc, filter)) ?? null,
    deleteOne: async (filter) => {
      const index = documents.findIndex((doc) => matches(doc, filter));
      if (index === -1) return { deletedCount: 0 };
      documents.splice(index, 1);
      return { deletedCount: 1 };
    },
    updateOne: async (filter, update) => {
      const doc = documents.find((item) => matches(item, filter));
      if (!doc) return { acknowledged: true, matchedCount: 0 };
      if (update.$set?.approvalClaim && mode === "claim-failed") throw Error("claim failed");
      const removesApprovalClaim = Object.hasOwn(update.$unset ?? {}, "approvalClaim");
      if (removesApprovalClaim && cleanupFaults === 0 && mode === "cleanup-failed") {
        cleanupFaults++;
        throw Error("cleanup failed");
      }
      apply(doc, update);
      if (removesApprovalClaim && mode === "cleanup-lost") {
        cleanupFaults++;
        throw Error("cleanup response lost");
      }
      if (update.$set?.approvalClaim && mode === "claim-lost") throw Error("claim lost");
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    },
    findOneAndUpdate: async (filter, update) => {
      const doc = documents.find((item) => matches(item, filter));
      if (!doc) return null;
      if (mode === "apply-failed") throw Error("payment update failed");
      apply(doc, update);
      if (update.$set.paymentStatus === "결제완료") calls.applied++;
      if (mode === "apply-lost") throw Error("payment update lost");
      return doc;
    },
  };
  const col = {
    findOne: async (filter) => sessions.find((row) => matches(row, filter)) ?? null,
    insertOne: async (row) => sessions.push({ ...row, _id: new ObjectId() }),
    findOneAndUpdate: async (filter, update) => {
      const row = sessions.find((item) => matches(item, filter));
      if (!row) return null;
      apply(row, update);
      return { ...row };
    },
    updateOne: async (filter, update) => {
      const row = sessions.find((item) => matches(item, filter));
      if (!row) return { acknowledged: true, matchedCount: 0 };
      if (mode === "evidence-failed" && update.$set?.niceApprovalEvidence) throw Error("evidence failed");
      if (mode === "final-failed" && update.$set?.status === "approved") throw Error("final update failed");
      if (mode === "cancel-race" && update.$set?.status === "approved") {
        assert.equal(first.paymentStatus, "결제완료");
        assert.equal((await adminCancel()).status, 409);
        assert.equal(cancelCalls, 0);
      }
      apply(row, update);
      if (mode === "final-lost" && update.$set?.status === "approved") throw Error("final response lost");
      return { acknowledged: true, matchedCount: 1 };
    },
  };
  const stubs = {
    "next/server": { NextResponse },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => ({}) }) },
    "@/lib/private-payments": { privatePayments: () => payments },
    "@/lib/getBaseUrl": { getBaseUrl: () => "https://example.invalid" },
    "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => true },
    "@/lib/payments/toss/session": { ensureTossPaymentSessionIndexes: async () => {}, tossPaymentSessions: () => col },
    "@/lib/payments/nice/session-evidence": sessionEvidence,
    "@/lib/payments/nice/private-payment-approval": policy,
    "@/lib/payments/nice/stringing-attempt": verification,
    "@/lib/admin-alerts/sendAdminOperationalAlert": { sendAdminOperationalAlert: async () => { calls.alert++; } },
    "@/lib/payments/nice/server": {
      createNiceOrderId: () => "prepared",
      approveNicePaymentByTid: async ({ tid, amount: total }) => {
        calls.approve++;
        if (mode === "admin-race") {
          const context = { params: Promise.resolve({ id: String(first._id) }) };
          const edit = await admin.PATCH(new Request("https://example.invalid/admin", {
            method: "PATCH", body: JSON.stringify({ amount: 16000 }),
          }), context);
          const deletion = await admin.DELETE(new Request("https://example.invalid/admin", { method: "DELETE" }), context);
          assert.equal(edit.status, 409);
          assert.equal(deletion.status, 409);
        }
        if (mode === "pg-lost") throw Error("PG response lost");
        const at = "2026-12-13T02:00:00Z";
        const orderId = mode === "wrong-transaction" ? "other" : tid.slice(4);
        const declined = mode === "declined" && orderId === "one";
        return { tid, orderId, amount: String(total), ediDate: at,
          status: declined ? "failed" : "paid", resultCode: declined ? "9999" : "0000",
          failedAt: declined ? at : undefined, paidAt: declined ? undefined : at, balanceAmt: String(total),
          signature: hash(tid + total + at + secretKey) };
      },
      cancelNicePaymentByTid: () => assert.fail("자동 취소"),
      extractNiceCardInfo: () => null, extractNiceEasyPayProvider: () => null,
    },
  };
  const admin = compileTsModule("app/api/admin/private-payments/[id]/route.ts", {
    "next/server": { NextResponse },
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, db: {} }) },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => ({ ok: true }) },
    "@/lib/admin/appendAdminAudit": { appendAdminAudit: () => assert.fail("차단된 관리자 변경을 기록했습니다.") },
    "@/lib/private-payments": { ...privatePaymentModule, privatePayments: () => payments },
  });
  const cancel = compileTsModule("app/api/admin/private-payments/[id]/cancel/route.ts", {
    ...stubs,
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, db: {}, admin: { _id: new ObjectId() } }) },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => ({ ok: true }) },
    "@/lib/admin/appendAdminAudit": { appendAdminAudit: async () => {} },
    "@/lib/admin-alerts/sendAdminOperationalAlert": { sendAdminOperationalAlert: async () => {} },
    "@/lib/payments/nice/server": { cancelNicePaymentByTid: async () => {
      cancelCalls++;
      return { resultCode: "0000" };
    } },
  });
  const adminCancel = () => cancel.POST(new Request("https://example.invalid/cancel", { method: "POST" }),
    { params: Promise.resolve({ id: String(first._id) }) });
  const { GET } = compileTsModule("app/api/payments/nice/private-payment/return/route.ts", stubs);
  const { POST } = compileTsModule("app/api/payments/nice/private-payment/prepare/route.ts", stubs);
  const prepare = (doc) => POST(new Request("https://example.invalid/prepare", {
    method: "POST", body: JSON.stringify({ privatePaymentId: String(doc._id),
      buyerInfo: { name: "고객", phone: "01012345678" } }),
  }));
  const callback = async (row, signature = hash("fixture-token" + clientKey + amount + secretKey)) =>
    new URL((await GET(new Request("https://example.invalid/return?" + new URLSearchParams({
      orderId: row.niceOrderId, tid: "tid-" + row.niceOrderId, clientId: clientKey, authToken: "fixture-token",
      authResultCode: "0000", signature, amount: String(amount),
    })))).headers.get("location"));
  return { first, second, sessions, add, calls, callback, prepare, adminCancel, get cancelCalls() { return cancelCalls; },
    get cleanupFaults() { return cleanupFaults; } };
}

test("개인결제 의도 선점과 실패 처리를 실제 Return 및 Prepare로 검증한다", async () => {
  const keys = { NICEPAY_CLIENT_KEY: clientKey, NICEPAY_SECRET_KEY: secretKey };
  const previous = Object.fromEntries(Object.keys(keys).map((key) => [key, process.env[key]]));
  Object.assign(process.env, keys);
  try {
    const normal = fixture();
    assert.equal((await normal.prepare(normal.first)).status, 200);
    const prepared = normal.sessions[0];
    const parallel = normal.add(normal.first, "parallel");
    const results = await Promise.all([normal.callback(prepared), normal.callback(parallel)]);
    assert.equal(results.filter((response) => response.pathname.endsWith("/success")).length, 1);
    assert.deepEqual(normal.calls, { approve: 1, applied: 1, alert: 1 });
    const winner = normal.sessions.find((row) => row.status === "approved");
    assert.equal((await normal.callback(winner)).pathname, "/private-payments/success");
    assert.equal((await normal.callback(normal.add(normal.first, "late"))).searchParams.get("code"), "PAYMENT_PROCESSING_FAILED");
    assert.equal((await normal.callback(normal.add(normal.second, "separate"))).pathname, "/private-payments/success");
    assert.deepEqual(normal.calls, { approve: 2, applied: 2, alert: 2 });

    for (const mode of ["claim-failed", "claim-lost", "pg-lost", "wrong-transaction", "evidence-failed", "apply-failed", "final-failed", "apply-lost"]) {
      const flow = fixture(mode);
      const row = flow.add(flow.first, "one");
      const response = await flow.callback(row);
      if (mode === "apply-lost") {
        assert.equal(response.pathname, "/private-payments/success");
        assert.equal(flow.calls.applied, 1);
        continue;
      }
      assert.equal(response.searchParams.get("code"), "PAYMENT_PROCESSING_FAILED", mode);
      const didApprove = !mode.startsWith("claim-");
      assert.equal(flow.calls.approve, Number(didApprove), mode);
      if (mode !== "claim-failed") {
        assert.ok(flow.first.approvalClaim, mode);
        row.expiresAt = new Date(0);
        assert.equal((await flow.prepare(flow.first)).status, 409);
        await flow.callback(flow.add(flow.first, "second"));
        assert.equal(flow.calls.approve, Number(didApprove), mode);
        assert.equal(Object.hasOwn(serializePrivatePayment(flow.first), "approvalClaim"), false);
      }
    }

    for (const mode of ["cleanup-lost", "final-lost", "cancel-race"]) {
      const flow = fixture(mode);
      const row = flow.add(flow.first, "one");
      assert.equal((await flow.callback(row)).pathname, "/private-payments/success");
      assert.equal(flow.first.approvalClaim, undefined);
      assert.equal(flow.cleanupFaults, Number(mode === "cleanup-lost"));
      assert.equal((await flow.callback(row)).pathname, "/private-payments/success");
      assert.deepEqual(flow.calls, { approve: 1, applied: 1, alert: 1 });
    }

    const cleanup = fixture("cleanup-failed");
    const cleanupSession = cleanup.add(cleanup.first, "one");
    assert.equal((await cleanup.callback(cleanupSession)).searchParams.get("code"), "PAYMENT_PROCESSING_FAILED");
    assert.equal(cleanup.cleanupFaults, 1);
    const claim = cleanup.first.approvalClaim;
    assert.ok(claim);
    assert.equal((await cleanup.adminCancel()).status, 409);
    assert.equal(cleanup.cancelCalls, 0);
    cleanup.first.approvalClaim = { ...claim, sessionId: new ObjectId() };
    assert.equal((await cleanup.callback(cleanupSession)).searchParams.get("code"), "PAYMENT_PROCESSING_FAILED");
    assert.notEqual(String(cleanup.first.approvalClaim.sessionId), String(claim.sessionId));
    cleanup.first.approvalClaim = claim;
    cleanupSession.niceApprovalEvidence = undefined;
    assert.equal((await cleanup.callback(cleanupSession)).searchParams.get("code"), "PAYMENT_PROCESSING_FAILED");
    assert.deepEqual(cleanup.first.approvalClaim, claim);
    cleanupSession.niceApprovalEvidence = { resultCode: "0000" };
    assert.equal((await cleanup.callback(cleanupSession)).pathname, "/private-payments/success");
    assert.equal(cleanup.first.approvalClaim, undefined);
    assert.deepEqual(cleanup.calls, { approve: 1, applied: 1, alert: 0 });
    assert.equal((await cleanup.adminCancel()).status, 200);
    assert.equal(cleanup.cancelCalls, 1);
    assert.equal(cleanup.cleanupFaults, 1);
    assert.equal(cleanup.first.paymentInfo.status, "canceled");
    assert.deepEqual(cleanup.first.history.map((entry) => entry.status), ["결제완료", "결제취소"]);

    const adminRace = fixture("admin-race");
    assert.equal((await adminRace.callback(adminRace.add(adminRace.first, "admin-race"))).pathname, "/private-payments/success");
    assert.equal(adminRace.first.amount, amount);

    const rejected = fixture("declined");
    assert.equal((await rejected.callback(rejected.add(rejected.first, "one"))).searchParams.get("code"), "APPROVE_FAILED");
    assert.equal(rejected.first.approvalClaim, undefined);
    assert.equal((await rejected.callback(rejected.add(rejected.first, "two"))).pathname, "/private-payments/success");

    for (const scenario of ["processing", "approve_succeeded_auto_cancel_failed", "wrong-amount", "inactive", "expired", "invalid-id", "bad-signature"]) {
      const flow = fixture();
      if (scenario === "processing" || scenario === "approve_succeeded_auto_cancel_failed")
        flow.add(flow.first, "legacy").status = scenario;
      if (scenario === "wrong-amount") flow.first.amount++;
      if (scenario === "inactive") flow.first.status = "inactive";
      if (scenario === "expired") flow.first.expiresAt = new Date(0);
      const row = flow.add(flow.first, "one");
      if (scenario === "invalid-id") row.privatePaymentId = "invalid";
      await flow.callback(row, scenario === "bad-signature" ? "invalid" : undefined);
      assert.deepEqual(flow.calls, { approve: 0, applied: 0, alert: 0 }, scenario);
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
