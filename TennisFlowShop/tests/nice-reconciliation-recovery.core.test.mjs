import assert from "node:assert/strict";
import test from "node:test";
import { ObjectId } from "mongodb";
import { compileTsModule as compile } from "./helpers/compile-ts-module.mjs";

const orderRecovery = compile("app/features/orders/api/order-recovery.ts");
const policy = compile("lib/payments/nice/reconciliation-recovery-policy.ts", {
  "@/app/features/orders/api/order-recovery": orderRecovery,
});
const audit = compile("lib/audit.ts");
const intent = compile("lib/payments/nice/purchase-intent.ts", {
  "@/app/features/orders/api/order-recovery": orderRecovery,
  "@/lib/date/payment-event-date": {}, "@/lib/orders/cancel-finalization": {},
  "@/lib/payments/nice/cancel-events": {}, "@/lib/payments/nice/order-write-guard": {},
  "@/lib/payments/nice/session-evidence": {},
  "@/lib/payments/toss/session": {},
});
const sessionId = new ObjectId();
const workId = new ObjectId();
const actorId = new ObjectId();
const date = new Date("2026-12-18T00:00:00Z");
const amount = 15000;
const orderId = "nicepay_fixture";
const tid = "fixture-tid";

function setPath(document, path, value) {
  const [property, ...nested] = path.split(".");
  const result = { ...document };
  if (nested.length) result[property] = setPath(result[property], nested.join("."), value);
  else if (value === undefined) delete result[property];
  else result[property] = value;
  return result;
}

async function fixture(t, { canceled = false, auditFailure = false, lost = false, changed = false,
  unknown = false, wrongOwner = false, staleRevision = false, incompleteEvidence = false } = {}) {
  const values = { NICE_RECONCILIATION_RECOVERY_ENABLED: "true", PORTFOLIO_DEMO_MODE: "false", ORDER_ACCESS_TOKEN_SECRET: "fixture" };
  const previous = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const flow = "checkout_order";
  const session = {
    _id: sessionId, provider: "nicepay", flowType: flow, userId: null, amount, niceOrderId: orderId, paymentKey: tid,
    updatedAt: date, checkoutPayload: {}, nicePurchaseIntent: { scope: "scope", revision: "revision" },
    confirmedPaymentSummary: { orderId, totalAmount: amount }, niceApprovalEvidence: { resultCode: "0000" },
    ...(canceled ? {
      status: "approve_succeeded_auto_cancel_succeeded", failureCode: "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
      failureStage: "create_order_after_approve", niceAutoCancel: { status: "succeeded", resultCode: "0000", attemptedAt: date },
    } : { status: "approved", mongoOrderId: String(workId) }),
  };
  const work = canceled ? null : {
    _id: workId, paymentStatus: "결제완료", paymentInfo: { status: "paid" },
    idemKey: orderRecovery.orderPaymentKey({ provider: "nicepay", flow, orderId }),
  };
  const target = { session, work, flow, orderId, tid, amount, claim: "matched", version: "fixture-version" };
  const workEvidence = {
    record: canceled ? "missing" : "present", state: canceled ? "unconfirmed" : "paid", checksLimited: false,
    points: incompleteEvidence ? "unconfirmed" : "recorded", stock: "recorded", linkedWork: "not_applicable",
    completionHistory: "not_applicable",
  };
  const pg = {
    state: canceled ? "full" : "approved", approvedAt: date.toISOString(), failedAt: null,
    balance: canceled ? 0 : amount, canceledTotal: canceled ? amount : 0, cancelCount: canceled ? 1 : 0,
  };
  const { action, version } = policy.niceRecoveryOffer(target, pg, { ...workEvidence, points: "recorded" });
  const input = { action, version, sessionId: String(sessionId), flow, ...(work ? { workId: String(workId) } : {}) };
  let rows = { toss_payment_sessions: session, orders: work };
  // Capture the exact production claim filter, including the HMAC fingerprint.
  const capture = { collection: () => ({ updateOne(filter) {
    rows.nice_purchase_intents = { ...filter, state: "claimed", revision: staleRevision ? "new-revision" : filter.revision,
      claim: { sessionId: wrongOwner ? new ObjectId() : sessionId, orderId, tid } };
    return { acknowledged: true, matchedCount: 1 };
  } }) };
  assert.ok(await intent.claimNicePurchase(capture, session, tid));

  let audits = [];
  let lookups = 0;
  let writes = 0;
  let pending = Promise.resolve();
  function matches(row, filter) {
    return row && Object.entries(filter).every(([key, expected]) => {
      const value = key.split(".").reduce((node, prop) => node?.[prop], row);
      if (expected instanceof ObjectId) return expected.equals(value);
      if (expected?.$exists === false) return value === undefined;
      return value === expected;
    });
  }
  const db = {
    client: { withSession(callback) {
      const run = pending.then(() => callback({
        async withTransaction(work, options) {
          assert.deepEqual(options.writeConcern, { w: "majority" });
          assert.equal(options.readConcern.level, "snapshot");
          const before = rows;
          const beforeAudits = audits;
          try {
            await work();
          } catch (error) {
            rows = before;
            audits = beforeAudits;
            throw error;
          }
          if (lost) throw new Error("commit response lost");
        },
      }));
      pending = run.catch(() => {});
      return run;
    } },
    collection(name) {
      return {
        async findOne(filter, options) {
          if (!options.session) assert.equal(options.readConcern.level, "majority");
          return matches(rows[name], filter) ? rows[name] : null;
        },
        async updateOne(filter, update, options) {
          assert.ok(options.session);
          if (!matches(rows[name], filter)) return { acknowledged: true, matchedCount: 0 };
          let row = rows[name];
          for (const [path, value] of Object.entries(update.$set)) row = setPath(row, path, value);
          for (const path of Object.keys(update.$unset ?? {})) row = setPath(row, path, undefined);
          rows = { ...rows, [name]: row };
          writes++;
          return { acknowledged: true, matchedCount: 1 };
        },
        async insertOne(row, options) {
          assert.equal(name, "audits");
          if (row.diff.outcome === "succeeded") {
            assert.ok(options.session);
            if (auditFailure) throw new Error("audit unavailable");
          }
          audits = [...audits, row];
          return { acknowledged: true };
        },
      };
    },
  };
  const reconciliation = {
    parseNiceReconciliationSelection(input) {
      if (Object.keys(input).some((key) => !["sessionId", "flow", "workId"].includes(key))) return null;
      return input.sessionId === String(sessionId) ? input : null;
    },
    async readNiceReconciliationTarget(_db, _selection, transaction) {
      assert.ok(transaction);
      return { target: {
        ...target, session: rows.toss_payment_sessions, claim: rows.nice_purchase_intents.state === "claimed" ? "matched" : "none",
        version: changed ? "changed-version" : target.version,
      } };
    },
    async readNiceReconciliationWork(_db, _target, _pg, transaction) {
      assert.ok(transaction);
      return workEvidence;
    },
  };
  const recovery = compile("lib/payments/nice/reconciliation-recovery.ts", {
    "@/lib/audit": audit,
    "@/lib/payments/nice/reconciliation-compare": { async compareNiceReconciliation() {
      lookups++;
      return { pg, recovery: unknown ? null : policy.niceRecoveryOffer(target, pg, workEvidence) };
    } },
    "@/lib/payments/nice/reconciliation": reconciliation,
    "@/lib/payments/nice/reconciliation-recovery-policy": policy,
    "@/lib/payments/nice/purchase-intent": intent,
  });
  let role = 200;
  let csrf = true;
  const { POST } = compile("app/api/admin/payments/nice/reconciliation/recover/route.ts", {
    "next/server": { NextResponse: Response },
    "../read-json": compile("app/api/admin/payments/nice/reconciliation/read-json.ts"),
    "@/lib/admin.guard": { requireAdmin: async () => role === 200
      ? { ok: true, db, admin: { _id: actorId } } : { ok: false, res: new Response(null, { status: role }) } },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => csrf ? { ok: true } : { ok: false, res: new Response(null, { status: 403 }) } },
    "@/lib/payments/nice/reconciliation": reconciliation,
    "@/lib/payments/nice/reconciliation-recovery-policy": policy,
    "@/lib/payments/nice/reconciliation-recovery": recovery,
  });
  return {
    input,
    request: (value = input) => POST(new Request("https://example.invalid/recover", { method: "POST", body: JSON.stringify(value) })),
    auth(status, csrfValid) { role = status; csrf = csrfValid; },
    get rows() { return rows; }, get audits() { return audits; }, get lookups() { return lookups; }, get writes() { return writes; },
  };
}

test("권한, CSRF, 기본 비활성화, Demo, 입력 제한은 PG 및 복구 쓰기 전에 적용된다", async (t) => {
  const f = await fixture(t);
  for (const status of [401, 403]) {
    f.auth(status, true);
    const response = await f.request();
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  f.auth(200, false);
  assert.equal((await f.request()).status, 403);
  f.auth(200, true);
  delete process.env.NICE_RECONCILIATION_RECOVERY_ENABLED;
  assert.equal((await f.request()).status, 403);
  process.env.NICE_RECONCILIATION_RECOVERY_ENABLED = "true";
  process.env.PORTFOLIO_DEMO_MODE = "true";
  assert.equal((await f.request()).status, 403);
  process.env.PORTFOLIO_DEMO_MODE = "false";
  assert.equal((await f.request({ ...f.input, tid, amount })).status, 400);
  assert.equal((await f.request({ ...f.input, action: "issue_package_pass" })).status, 400);
  assert.deepEqual([f.lookups, f.writes, f.audits.length], [0, 0, 0]);
});

test("기존 주문 완료 연결을 한 번만 기록하고 응답 재시도를 처리한다", async (t) => {
  const f = await fixture(t);
  const results = await Promise.all([f.request(), f.request()]);
  assert.deepEqual(results.map((res) => res.status), [200, 200]);
  assert.equal(f.rows.nice_purchase_intents.state, "completed");
  assert.equal(f.rows.nice_purchase_intents.completedOrderId, String(workId));
  assert.equal(f.rows.toss_payment_sessions.status, "approved");
  assert.equal(f.writes, 3);
  assert.equal(f.audits.filter((entry) => entry.diff.outcome === "succeeded").length, 1);
  const response = await f.request();
  assert.deepEqual(await response.json(), { ok: true, replayed: true });
  assert.equal(f.writes, 3);
});

test("전체 취소 근거와 감사 기록을 저장한 뒤 동일 선점만 해제하며 커밋 응답 유실을 확인한다", async (t) => {
  const f = await fixture(t, { canceled: true, lost: true });
  const response = await f.request();
  assert.deepEqual(await response.json(), { ok: true, replayed: true });
  assert.equal(f.rows.nice_purchase_intents.state, "ready");
  assert.equal(f.rows.nice_purchase_intents.claim, undefined);
  assert.equal(f.rows.toss_payment_sessions.status, "approve_succeeded_auto_cancel_succeeded");
  assert.equal(f.rows.toss_payment_sessions.adminNiceRecovery.release_full_cancel_claim.evidence.canceledTotal, amount);
  assert.equal(f.audits.filter((entry) => entry.diff.outcome === "succeeded").length, 1);
});

test("상태 변경, 선점·revision 충돌, 근거 부족, PG 조회 실패, 감사 실패에서 복구를 확정하지 않는다", async (t) => {
  for (const failure of ["changed", "wrongOwner", "staleRevision", "incompleteEvidence", "unknown", "auditFailure"]) {
    await t.test(failure, async (sub) => {
      const f = await fixture(sub, { [failure]: true });
      assert.equal((await f.request()).status, failure === "auditFailure" ? 503 : 409);
      assert.equal(f.rows.nice_purchase_intents.state, "claimed");
      assert.equal(f.rows.toss_payment_sessions.adminNiceRecovery, undefined);
      assert.equal(f.rows.orders.niceReconciliationLinkedAt, undefined);
      assert.equal(f.audits.some((entry) => entry.diff.outcome === "succeeded"), false);
      assert.equal(f.audits.at(-1).diff.outcome, failure === "auditFailure" ? "failed" : "rejected");
    });
  }
});
