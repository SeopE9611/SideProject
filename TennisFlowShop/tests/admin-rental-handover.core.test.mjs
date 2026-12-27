import assert from "node:assert/strict";
import test from "node:test";
import { ObjectId } from "mongodb";
import { compileTsModule as load } from "./helpers/compile-ts-module.mjs";

const date = { "@/lib/date/payment-event-date": load("lib/date/payment-event-date.ts") };
const flow = { "@/lib/status/flow-status": load("lib/status/flow-status.ts") };
const cancel = { "@/lib/orders/cancel-finalization": load("lib/orders/cancel-finalization.ts") };
const work = load("lib/admin/rental-work.ts", {
  ...flow,
  "@/lib/rental-stringing-flow": load("lib/rental-stringing-flow.ts", flow),
  "@/lib/payments/payment-lifecycle-view": load("lib/payments/payment-lifecycle-view.ts", {
    ...date, ...flow, ...cancel,
    "@/lib/payments/nice/session-evidence": load("lib/payments/nice/session-evidence.ts", date),
    "@/lib/payments/nice/stringing-payment-policy": load("lib/payments/nice/stringing-payment-policy.ts", date),
  }),
});
const handover = load("lib/admin/rental-handover.server.ts", {
  "@/lib/rental-stringing-flow": load("lib/rental-stringing-flow.ts", flow),
  "@/lib/admin/rental-work": work,
  "@/lib/admin/rental-stringing-flow.server": load("lib/admin/rental-stringing-flow.server.ts"),
  "@/lib/orders/cancel-write-guard": load("lib/orders/cancel-write-guard.ts", { ...flow, ...cancel }),
  "@/lib/payments/toss/session": load("lib/payments/toss/session.ts"),
});

const rentalId = new ObjectId();
const userId = new ObjectId();
const applicationId = new ObjectId();
const paymentTime = new Date("2026-01-01T00:00:00Z");
const card = {
  provider: "nicepay", method: "card", status: "paid", tid: "fixture-tid", approvedAt: paymentTime,
  rawSummary: { orderId: "fixture-order", totalAmount: 15000 },
};
const bank = { provider: "manual_bank_transfer", method: "bank_transfer", status: "paid", approvedAt: paymentTime };
const approved = {
  provider: "nicepay", flowType: "rental_order", status: "approved", userId: String(userId),
  mongoOrderId: String(rentalId), niceOrderId: "fixture-order", paymentKey: "fixture-tid", amount: 15000,
};
const completed = { _id: applicationId, userId, rentalId, status: "교체완료" };
const tracking = { outbound: { trackingNumber: "1234567890" } };

function same(actual, expected) {
  if (expected === null) return actual == null;
  if (expected instanceof ObjectId) return actual instanceof ObjectId && expected.equals(actual);
  return actual === expected;
}

function matches(row, filter) {
  return Object.entries(filter).every(([path, expected]) => {
    if (path === "$and") return expected.every((entry) => matches(row, entry));
    if (path === "$or") return expected.some((entry) => matches(row, entry));
    if (path === "$nor") return !expected.some((entry) => matches(row, entry));
    const value = path.split(".").reduce((current, key) => current?.[key], row);
    if (expected instanceof RegExp) return typeof value === "string" && expected.test(value);
    if (expected?.$in) return expected.$in.some((entry) => same(value, entry));
    if (expected?.$nin) return !expected.$nin.some((entry) => same(value, entry));
    if (expected?.$ne !== undefined) return !same(value, expected.$ne);
    if (expected?.$exists !== undefined) return (value !== undefined) === expected.$exists;
    return same(value, expected);
  });
}

function fixture({ rental = {}, applications = [], paymentSessions = [], otherOrders = [],
  adminDenial, csrfDenial, beforeWrite } = {}) {
  const order = { _id: rentalId, userId, status: "paid", servicePickupMethod: "SHOP_VISIT",
    amount: { total: 15000 }, paymentStatus: "결제완료", paymentInfo: bank, ...rental };
  const history = [];
  const effects = [];
  const writes = [];
  let activeSession = false;
  const session = {
    async withTransaction(callback) {
      activeSession = true;
      try { return await callback(); } finally { activeSession = false; }
    },
    async endSession() {},
  };
  const rows = { rental_orders: [order], stringing_applications: applications, orders: otherOrders,
    toss_payment_sessions: paymentSessions, rental_history: history, used_rackets: [] };
  const db = {
    collection(name) {
      const records = rows[name];
      assert.ok(records, name);
      const query = (filter) => records.filter((row) => matches(row, filter));
      return {
        findOne: async (filter) => query(filter)[0] ?? null,
        find(filter) {
          let size = Infinity;
          return { limit(value) { size = value; return this; }, async toArray() { return query(filter).slice(0, size); } };
        },
        async updateOne(filter, update, options) {
          beforeWrite?.(name, order, update);
          const row = query(filter)[0];
          if (!row) return { matchedCount: 0, modifiedCount: 0 };
          if (activeSession) assert.equal(options?.session, session);
          writes.push(name);
          for (const [path, value] of Object.entries(update.$set ?? {})) {
            const keys = path.split(".");
            const target = keys.slice(0, -1).reduce((current, key) => current[key] ??= {}, row);
            target[keys.at(-1)] = value;
          }
          return { matchedCount: 1, modifiedCount: 1 };
        },
        async insertOne(value) { records.push(value); },
      };
    },
  };
  return {
    order, writes, history, effects,
    stubs: {
      "next/headers": { cookies: async () => ({ get: () => ({ value: "synthetic-session" }) }) },
      "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: String(userId) }) },
      "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
      "@/lib/mongodb": { default: Promise.resolve({ db: () => db, startSession: () => session }) },
      "@/lib/admin.guard": { requireAdmin: async () => adminDenial ? { ok: false, res: { status: adminDenial } }
        : { ok: true, db, admin: { _id: userId } } },
      "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => csrfDenial ? { ok: false, res: { status: csrfDenial } } : { ok: true } },
      "@/lib/admin/rental-handover.server": handover,
      "@/lib/admin/appendAdminAudit": { appendAdminAudit: async () => effects.push("audit") },
      "@/app/features/rentals/utils/status": load("app/features/rentals/utils/status.ts"),
      "@/app/features/rentals/utils/history": load("app/features/rentals/utils/history.ts"),
      "@/lib/shipping/courier-map": { findCourierCatalogItem: (code) => ({ code }), normalizeCourierCode: (value) => value },
      "@/lib/shipping/tracking-number": { normalizeTrackingNumber: (value) => value },
      "@/lib/application-status": load("lib/application-status.ts"),
      "@/app/api/rentals/_lib/rental-access": {
        getRentalAccess: async () => ({
          ok: true, _id: rentalId, rental: order, accessFilter: order.userId ? { _id: rentalId, userId } :
            { _id: rentalId, $or: [{ userId: { $exists: false } }, { userId: null }] },
        }),
        rentalNotAvailable: () => ({ status: 404 }),
      },
      "@/lib/cancel-request/refund-account": { RefundAccountSchema: { safeParse: () => ({ success: true, data: {} }) } },
      "@/lib/admin-alerts/sendAdminOperationalAlert": { sendAdminOperationalAlert: async () => effects.push("alert") },
      "@/lib/admin-alerts/formatters": Object.fromEntries([
        "buildRentalRacketName", "compactId", "formatRentalPeriod", "formatRentalPickupLabel", "formatWon",
        "maskPhone", "previewText", "truthyField",
      ].map((key) => [key, () => ""])),
    },
  };
}

const paths = {
  out: "app/api/admin/rentals/[id]/out/route.ts",
  shipping: "app/api/admin/rentals/[id]/shipping/outbound/route.ts",
  cancel: "app/api/rentals/[id]/cancel-request/route.ts",
  receive: "app/api/rentals/[id]/receive/route.ts",
  stringing: "app/api/admin/linked-flows/rental-stringing/[rentalId]/application-status/route.ts",
};
async function run(state, operation, body = {}) {
  const method = operation === "stringing" ? "PATCH" : "POST";
  const route = load(paths[operation], state.stubs);
  const request = new Request("https://fixture.invalid", {
    method, body: JSON.stringify(operation === "shipping" ? { courier: "cj", trackingNumber: "1234567890" } : body),
  });
  return route[method](request, { params: Promise.resolve({ id: String(rentalId), rentalId: String(rentalId) }) });
}

test("R01·R02·R10·R11 정상 카드·무통장·기존 근거와 재요청", async () => {
  for (const [paymentInfo, paymentSessions] of [[card, [approved]], [card, []], [bank, []]]) {
    const state = fixture({ rental: { paymentInfo, servicePickupMethod: "SELF_SEND" }, paymentSessions });
    assert.equal((await run(state, "shipping")).status, 200);
    assert.equal(state.order.status, "paid");
    assert.equal((await run(state, "out")).status, 200);
    const { outAt, dueAt } = state.order;
    assert.equal((await run(state, "out")).status, 200);
    assert.deepEqual([state.order.outAt, state.order.dueAt], [outAt, dueAt]);
    assert.deepEqual(state.history.map(({ action }) => action), ["outbound-shipping-set", "out"]);
    assert.deepEqual(state.effects, ["audit", "audit"]);
  }
  assert.equal((await run(fixture(), "out")).status, 200);
});

test("R03·R04·R05 결제 누락·불일치와 PG 취소 상태는 부작용 없이 거부", async () => {
  const samples = [
    { rental: { paymentInfo: { ...card, tid: null } } },
    { rental: { paymentInfo: { ...card, rawSummary: { ...card.rawSummary, totalAmount: 16000 } } } },
    { rental: { paymentInfo: card }, paymentSessions: [{ ...approved, mongoOrderId: String(applicationId) }] },
    { rental: { paymentInfo: card }, paymentSessions: [{ ...approved, status: "cancel_unknown" }] },
    { rental: { paymentInfo: card, cancelRequest: { status: "approved_pending_finalization" } } },
    { rental: { paymentInfo: undefined, paymentStatus: undefined, paidAt: paymentTime, payment: { method: "bank_transfer" } } },
  ];
  for (const input of samples) {
    const state = fixture(input);
    for (const operation of ["out", "shipping"]) assert.equal((await run(state, operation)).status, 409);
    assert.equal(state.writes.length + state.history.length + state.effects.length, 0);
  }
});

test("R06·R07 양쪽 성공 순서를 차단하고 최종 쓰기에서 선행 조건을 다시 비교", async () => {
  for (const operation of ["out", "shipping"]) {
    const first = fixture({ rental: { userId: null } });
    assert.equal((await run(first, "cancel")).status, 200);
    assert.equal((await run(first, operation)).status, 409);
    assert.deepEqual(first.effects, ["alert"]);

    const second = fixture();
    assert.equal((await run(second, operation)).status, 200);
    assert.equal((await run(second, "cancel")).status, 409);
    assert.deepEqual(second.effects, ["audit"]);

    const afterCancelRead = fixture({ beforeWrite(_, order) {
      if (operation === "out") order.status = "out";
      else order.shipping = { outbound: { trackingNo: "1234567890" } };
    } });
    assert.equal((await run(afterCancelRead, "cancel")).status, 409);
    assert.equal(afterCancelRead.effects.length + afterCancelRead.history.length, 0);

    const afterHandoverRead = fixture({ beforeWrite(_, order) { order.cancelRequest = { status: "requested" }; } });
    assert.equal((await run(afterHandoverRead, operation)).status, 409);
    assert.equal(afterHandoverRead.effects.length + afterHandoverRead.history.length, 0);
  }
});

test("R08·R09 신청서 충돌을 차단하고 연결 상태 변경은 부모 쓰기로 인도와 경쟁", async () => {
  const rental = { stringingApplicationId: applicationId };
  for (const [applications, otherOrders] of [
    [[], []], [[{ ...completed, status: "작업 중" }], []],
    [[{ ...completed, rentalId: null }], []],
    [[{ ...completed, userId: new ObjectId() }], []],
    [[{ ...completed, paymentSource: `rental:${new ObjectId()}` }], []],
    [[completed, { ...completed, _id: new ObjectId() }], []],
    [[completed], [{ _id: new ObjectId(), stringingApplicationId: applicationId }]],
  ]) {
    const state = fixture({ rental, applications, otherOrders });
    for (const operation of ["out", "shipping"]) assert.equal((await run(state, operation)).status, 409);
    assert.equal(state.writes.length, 0);
  }
  for (const operation of ["out", "shipping"]) {
    const first = fixture({ rental, applications: [{ ...completed }] });
    assert.equal((await run(first, "stringing", { status: "작업 중" })).status, 200);
    assert.deepEqual(first.writes, ["rental_orders", "stringing_applications"]);
    assert.equal((await run(first, operation)).status, 409);

    const second = fixture({ rental, applications: [{ ...completed }] });
    assert.equal((await run(second, operation)).status, 200);
    assert.equal((await run(second, "stringing", { status: "작업 중" })).status, 409);

    const during = fixture({ rental, applications: [{ ...completed }], beforeWrite(name, order) {
      if (name === "rental_orders") order.shipping = tracking;
    } });
    assert.equal((await run(during, "stringing", { status: "작업 중" })).status, 409);
    assert.equal(during.writes.length, 0);
  }
});

test("R12·R13 반납·환불 상태, 관리자 인증 및 쓰기 차단", async () => {
  for (const rental of [{ status: "returned" }, { depositRefundedAt: paymentTime }]) {
    const state = fixture({ rental });
    assert.equal((await run(state, "cancel")).status, 409);
    assert.equal((await run(state, "shipping")).status, 409);
    assert.equal(state.writes.length, 0);
  }
  for (const input of [{ adminDenial: 401 }, { csrfDenial: 403 }]) {
    const state = fixture(input);
    for (const operation of ["out", "shipping", "stringing"]) {
      assert.equal((await run(state, operation)).status, input.adminDenial ?? input.csrfDenial);
    }
    assert.equal(state.writes.length, 0);
  }
  const ownerChanged = fixture({ beforeWrite(_, order) { order.userId = new ObjectId(); } });
  assert.equal((await run(ownerChanged, "cancel")).status, 404);
  assert.equal(ownerChanged.writes.length, 0);
});

test("고객 수령도 소유권과 동일한 결제·연결 조건을 검증", async () => {
  for (const rental of [
    { shipping: tracking, paymentInfo: { ...card, tid: null } },
    { shipping: tracking, stringingApplicationId: applicationId },
    { shipping: tracking, cancelRequest: { status: "requested" } },
  ]) {
    const state = fixture({ rental });
    assert.equal((await run(state, "receive")).status, 409);
    assert.equal(state.writes.length + state.history.length, 0);
  }
  const state = fixture({ rental: { shipping: tracking } });
  assert.equal((await run(state, "receive")).status, 200);
  assert.equal(state.history[0].actor.role, "user");
  assert.equal((await run(fixture({ rental: { shipping: tracking, userId: new ObjectId() } }), "receive")).status, 404);
});
