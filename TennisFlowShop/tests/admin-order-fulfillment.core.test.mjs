import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ObjectId } from "mongodb";
import { compileTsModule as load } from "./helpers/compile-ts-module.mjs";

const shipping = { "@/lib/order-shipping": load("lib/order-shipping.ts") };
const flow = { "@/lib/status/flow-status": load("lib/status/flow-status.ts") };
const finalization = { "@/lib/orders/cancel-finalization": load("lib/orders/cancel-finalization.ts") };
const date = { "@/lib/date/payment-event-date": load("lib/date/payment-event-date.ts") };
const sessions = { "@/lib/payments/toss/session": { tossPaymentSessions: (db) => db.collection("toss_payment_sessions") } };
const policy = load("lib/admin/linked-order-stage-policy.ts", {
  ...shipping, ...flow, ...sessions,
  "@/lib/admin/linked-flow-stage": load("lib/admin/linked-flow-stage.ts", shipping),
  "@/lib/payments/payment-lifecycle-view": load("lib/payments/payment-lifecycle-view.ts", {
    ...date, ...flow, ...finalization,
    "@/lib/payments/nice/session-evidence": load("lib/payments/nice/session-evidence.ts", date),
    "@/lib/payments/nice/stringing-payment-policy": load("lib/payments/nice/stringing-payment-policy.ts", date),
  }),
});
const fulfillment = load("lib/admin/order-fulfillment.server.ts", {
  ...sessions, "@/lib/admin/linked-order-stage-policy": policy,
});
const cancellation = load("lib/orders/cancel-write-guard.ts", { ...flow, ...finalization });
const routePaths = ["app/api/orders/[id]/route.ts", "app/api/admin/orders/[id]/shipping/route.ts"];
const orderId = "507f1f77bcf86cd799439011";
const userId = "507f1f77bcf86cd799439013";
const approvedAt = "2026-12-20T05:00:00Z";
const card = {
  provider: "nicepay", method: "card", status: "paid", tid: "fixture-tid", approvedAt,
  rawSummary: { orderId: "fixture-pg", totalAmount: 35000, resultCode: "0000" },
};
const approvedSession = {
  _id: "507f1f77bcf86cd799439015", mongoOrderId: orderId, userId, flowType: "checkout_order",
  provider: "nicepay", niceOrderId: "fixture-pg", paymentKey: "fixture-tid", status: "approved", amount: 35000,
  updatedAt: new Date(approvedAt),
};
const paidBank = { method: "무통장 입금", status: "paid", total: 35000 };
const tracking = { shippingMethod: "courier", estimatedDate: "2027-01-02", invoice: { courier: "cj", trackingNumber: "123456789" } };
const shippingBody = { shippingMethod: "courier", estimatedDate: "2027-01-02", courier: "cj", trackingNumber: "123456789" };

function matches(row, filter) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === "$or") return expected.some((clause) => matches(row, clause));
    const actual = key.split(".").reduce((current, part) => current?.[part], row);
    if (expected instanceof ObjectId) return String(actual) === String(expected);
    if (expected?.$exists !== undefined) return (actual !== undefined) === expected.$exists;
    if (expected?.$ne !== undefined) return actual !== expected.$ne;
    if (expected == null) return actual == null;
    return JSON.stringify(actual) === JSON.stringify(expected);
  });
}

function fixture(overrides = {}, options = {}) {
  const initial = {
    _id: orderId, userId, status: "결제완료", paymentStatus: "결제완료", paymentInfo: card,
    totalPrice: 35000, shippingInfo: tracking, history: [], items: [{ kind: "product" }], ...overrides,
  };
  const state = { order: structuredClone(initial), pg: structuredClone(options.pg ?? null), notifications: 0, passes: 0, audits: 0, fences: 0 };
  const session = {
    async withTransaction(callback) {
      const savedPg = structuredClone(state.pg);
      try { await callback(); } catch (error) { state.pg = savedPg; throw error; }
    },
    async endSession() {},
  };
  const apply = (row, update) => {
    for (const [key, value] of Object.entries(update.$set ?? {})) {
      const parts = key.split(".");
      const target = parts.slice(0, -1).reduce((parent, part) => parent[part] ??= {}, row);
      target[parts.at(-1)] = value;
    }
    for (const key of Object.keys(update.$unset ?? {})) {
      const [head, child] = key.split(".");
      if (row[head]) delete row[head][child];
    }
    if (update.$push?.history) row.history.push(...(update.$push.history.$each ?? [update.$push.history]));
    return { matchedCount: 1, modifiedCount: 1 };
  };
  const miss = { matchedCount: 0, modifiedCount: 0 };
  const db = { collection(name) {
    if (name === "stringing_applications") return { findOne: async () => options.linked ? { status: "작업 중" } : null };
    if (name === "toss_payment_sessions") return {
      findOne: async (filter) => state.pg && matches(state.pg, filter) ? structuredClone(state.pg) : null,
      updateOne: async (filter, update, context) => {
        assert.equal(context.session, session);
        if (!state.pg || !matches(state.pg, filter) || options.sessionConflict) return miss;
        state.fences++;
        return apply(state.pg, update);
      },
    };
    assert.equal(name, "orders");
    return {
      findOne: async (filter) => matches(state.order, filter) ? structuredClone(state.order) : null,
      updateOne: async (filter, update) => {
        options.beforeOrderWrite?.(state.order);
        return matches(state.order, filter) ? apply(state.order, update) : miss;
      },
    };
  } };
  const denied = (status) => new Response("", { status });
  const stubs = {
    ...shipping, ...flow,
    "@/lib/admin/order-fulfillment.server": fulfillment,
    "@/lib/orders/cancel-write-guard": cancellation,
    "@/lib/admin-ops-normalize": { normalizeOrderStatus: (value) => value, normalizePaymentStatus: (value) => value },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => db, startSession: () => session }) },
    "@/lib/admin.guard": { requireAdmin: async () => options.role === "user" ? { ok: false, res: denied(403) }
      : { ok: true, db, admin: { _id: userId } } },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => options.csrf === false || options.demo
      ? { ok: false, res: denied(403) } : { ok: true } },
    "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: () => options.demo ? denied(403) : null },
    "@/lib/auth.utils": { verifyAccessToken: () => options.anonymous ? null : { sub: options.owner ?? userId, role: options.role ?? "admin" } },
    "next/headers": { cookies: async () => ({ get: (name) => name === "accessToken" ? { value: "fixture" } : undefined }) },
    "next/server": { NextResponse: Object.assign(Response, { json: Response.json }) },
    "@/lib/notifications/user-notification.service": { createUserNotification: async () => { state.notifications++; } },
    "@/lib/passes.service": { issuePassesForPaidOrder: async () => { state.passes++; } },
    "@/lib/admin/appendAdminAudit": { appendAdminAudit: async () => { state.audits++; } },
    "@/lib/shipping/courier-map": { normalizeCourierCode: (value) => value, findCourierCatalogItem: (code) => code ? { code } : null },
    "@/lib/shipping/tracking-number": { normalizeTrackingNumber: (value) => value ?? "" },
  };
  const request = {};
  for (const [index, path] of routePaths.entries()) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    const unused = Object.fromEntries([...source.matchAll(/from "(@\/[^"]+)"/g)].map((match) => [match[1], {}]));
    const route = load(path, { ...unused, ...stubs });
    request[index === 0 ? "status" : "shipping"] = (body, revision = fulfillment.getOrderFulfillmentRevision(state.order)) =>
      route.PATCH(new Request("https://fixture.invalid", {
        method: "PATCH", body: JSON.stringify({ expectedRevision: revision, ...body }),
      }), { params: Promise.resolve({ id: orderId }) });
  }
  return { state, ...request, revision: () => fulfillment.getOrderFulfillmentRevision(state.order) };
}

test("S-T01·S-T08 정상 PG 근거와 세션을 대조한 후 택배와 방문을 진행한다", async () => {
  const courier = fixture({}, { pg: approvedSession });
  const visit = fixture({ shippingInfo: { shippingMethod: "visit", estimatedDate: "2027-01-02" } }, { pg: approvedSession });
  assert.equal((await courier.status({ status: "상품준비중", expectedStatus: "결제완료" })).status, 200);
  assert.equal((await courier.status({ status: "배송중", expectedStatus: "상품준비중" })).status, 200);
  assert.equal((await courier.status({ status: "배송완료" })).status, 200);
  assert.equal((await visit.status({ status: "배송완료" })).status, 200);
  assert.equal(courier.state.fences, 3);
  assert.equal(courier.state.order.history.length, 3);
});

test("S-T02·S-T03·S-T17 입금 확정과 발급·알림 호출은 한 번만 수행한다", async () => {
  const f = fixture({ status: "대기중", paymentStatus: "결제대기", paymentInfo: { ...paidBank, status: "pending" } });
  assert.equal((await f.status({ status: "배송중" })).status, 409);
  const before = f.revision();
  assert.equal((await f.status({ status: "결제완료" }, before)).status, 200);
  assert.equal(f.state.order.paymentInfo.status, "paid");
  assert.equal((await f.status({ status: "결제완료" }, before)).status, 200);
  assert.deepEqual([f.state.order.history.length, f.state.passes, f.state.notifications], [1, 1, 1]);
  assert.equal((await f.status({ status: "배송중" })).status, 200);
});

test("S-T04~S-T07 승인 근거와 금액 불일치, 세션 대사 필요를 양쪽 경로에서 차단한다", async () => {
  for (const [paymentInfo, pg] of [
    [{ ...card, tid: null }, null],
    [{ ...card, rawSummary: { ...card.rawSummary, totalAmount: 36000 } }, null],
    [card, { ...approvedSession, userId: "different-user" }],
    [card, { ...approvedSession, niceOrderId: "different-order", mongoOrderId: undefined }],
    [card, { ...approvedSession, status: "cancel_unknown" }],
  ]) {
    const f = fixture({ paymentInfo, shippingInfo: { deliveryMethod: "택배수령" } }, { pg });
    assert.equal((await f.status({ status: "상품준비중" })).status, 409);
    assert.equal((await f.shipping(shippingBody)).status, 409);
    assert.equal(f.state.order.history.length + f.state.notifications + f.state.audits, 0);
  }
  const pending = fixture({ status: "대기중", paymentStatus: "결제대기", paymentInfo: { ...card, status: "pending" }, shippingInfo: {} });
  assert.equal((await pending.status({ status: "결제완료" })).status, 409);
  assert.equal((await pending.shipping(shippingBody)).status, 200);
  assert.equal(pending.state.order.status, "대기중");
});

test("S-T09~S-T13 취소, 세션 쓰기 경합, 확인창 충돌과 재전송을 보호한다", async () => {
  for (const cancelRequest of [{ status: "requested" }, { status: "approved", pgCancelClaim: { status: "pg_canceled" } }]) {
    const f = fixture({ cancelRequest });
    assert.equal((await f.shipping(shippingBody)).status, 403);
    assert.equal((await f.status({ status: "배송중" })).status, 409);
  }
  const concurrent = fixture({ shippingInfo: {} }, { pg: approvedSession, beforeOrderWrite(order) {
    order.cancelRequest = { status: "requested" };
  } });
  assert.equal((await concurrent.shipping(shippingBody)).status, 409);
  assert.deepEqual(concurrent.state.pg, approvedSession);
  assert.equal(concurrent.state.order.history.length + concurrent.state.audits, 0);

  const paymentChanged = fixture({}, { pg: approvedSession, beforeOrderWrite(order) {
    order.paymentInfo.rawSummary.totalAmount = 36000;
  } });
  assert.equal((await paymentChanged.status({ status: "배송중" })).status, 409);
  assert.equal(paymentChanged.state.order.history.length + paymentChanged.state.notifications, 0);
  assert.deepEqual(paymentChanged.state.pg, approvedSession);

  const refunded = fixture({ paymentStatus: "환불완료" });
  assert.equal((await refunded.shipping(shippingBody)).status, 403);
  assert.equal((await refunded.status({ status: "배송중" })).status, 409);

  const sessionChanged = fixture({}, { pg: approvedSession, sessionConflict: true });
  assert.equal((await sessionChanged.status({ status: "배송중" })).status, 409);
  assert.equal(sessionChanged.state.order.history.length, 0);

  const f = fixture();
  const a = f.revision();
  assert.equal((await f.status({ status: "배송중", expectedStatus: "결제완료" }, a)).status, 200);
  assert.equal((await f.status({ status: "배송중", expectedStatus: "결제완료" }, a)).status, 200);
  assert.equal((await f.status({ status: "상품준비중", expectedStatus: "결제완료" }, a)).status, 409);
  assert.equal((await f.status({ status: "결제완료", expectedStatus: "배송중" })).status, 200);
  assert.equal((await f.status({ status: "배송중", expectedStatus: "결제완료" }, a)).status, 409);
  assert.deepEqual([f.state.order.history.length, f.state.notifications], [2, 2]);
});

test("S-T14~S-T16 연결 주문, 관리자 경계와 정상 레거시 자료를 검증한다", async () => {
  assert.equal((await fixture({}, { linked: true }).status({ status: "배송중" })).status, 409);
  for (const options of [{ role: "user" }, { role: "user", owner: "different-user" }, { demo: true }, { csrf: false }]) {
    const f = fixture({}, options);
    assert.equal((await f.status({ status: "배송중" })).status, 403);
    assert.equal((await f.shipping(shippingBody)).status, 403);
    assert.equal(f.state.order.history.length, 0);
  }
  assert.equal((await fixture({}, { anonymous: true }).status({ status: "배송중" })).status, 401);
  assert.equal((await fixture().status({ status: "상품준비중" })).status, 200);
  const bank = { ...paidBank, status: "pending" };
  const history = [{ status: "결제완료", description: "주문 상태가 '결제완료'(으)로 변경되었습니다." }];
  assert.equal((await fixture({ paymentInfo: bank }).status({ status: "배송중" })).status, 409);
  assert.equal((await fixture({ paymentInfo: bank, history }).status({ status: "배송중" })).status, 200);
  const auto = fixture({ shippingInfo: {} });
  const revision = auto.revision();
  assert.equal((await auto.shipping(shippingBody, revision)).status, 200);
  assert.equal(auto.state.order.status, "배송중");
  assert.equal((await auto.shipping(shippingBody, revision)).status, 200);
  assert.deepEqual([auto.state.order.history.length, auto.state.audits], [2, 1]);
});
