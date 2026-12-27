import assert from "node:assert/strict";
import test from "node:test";
import { ObjectId } from "mongodb";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const shipping = compileTsModule("lib/order-shipping.ts");
const status = compileTsModule("lib/status/flow-status.ts");
const linkedStage = compileTsModule("lib/admin/linked-flow-stage.ts", { "@/lib/order-shipping": shipping });
const cancellation = compileTsModule("lib/orders/cancel-finalization.ts");
const cancelGuard = compileTsModule("lib/orders/cancel-write-guard.ts", {
  "@/lib/orders/cancel-finalization": cancellation,
  "@/lib/status/flow-status": status,
});
const date = compileTsModule("lib/date/payment-event-date.ts");
const lifecycle = compileTsModule("lib/payments/payment-lifecycle-view.ts", {
  "@/lib/date/payment-event-date": date,
  "@/lib/orders/cancel-finalization": cancellation,
  "@/lib/status/flow-status": status,
  "@/lib/payments/nice/session-evidence": compileTsModule("lib/payments/nice/session-evidence.ts", {
    "@/lib/date/payment-event-date": date,
  }),
  "@/lib/payments/nice/stringing-payment-policy": compileTsModule("lib/payments/nice/stringing-payment-policy.ts", {
    "@/lib/date/payment-event-date": date,
  }),
});
const policy = compileTsModule("lib/admin/linked-order-stage-policy.ts", {
  "@/lib/admin/linked-flow-stage": linkedStage,
  "@/lib/order-shipping": shipping,
  "@/lib/payments/payment-lifecycle-view": lifecycle,
  "@/lib/payments/toss/session": { tossPaymentSessions: (db) => db.collection("toss_payment_sessions") },
  "@/lib/status/flow-status": status,
});
const orderId = "507f1f77bcf86cd799439011";
const applicationId = "507f1f77bcf86cd799439012";
const userId = "507f1f77bcf86cd799439013";
const pgOrderId = "fixture-pg-order";
const courier = { shippingMethod: "delivery", estimatedDate: "2027-01-02", invoice: { courier: "cj", trackingNumber: "123456789" } };

function fixture() {
  const state = {
    order: {
      _id: orderId, userId, status: "결제완료", paymentStatus: "결제완료", totalPrice: 35000,
      paymentInfo: {
        provider: "nicepay", method: "card", status: "paid", tid: "fixture-tid",
        approvedAt: "2026-12-20T05:00:00Z", rawSummary: { orderId: pgOrderId, totalAmount: 35000, resultCode: "0000" },
      },
      history: [],
    },
    apps: [{ _id: applicationId, orderId, status: "접수완료", history: [] }],
    paymentSession: null,
    passes: [],
  };
  const attempts = { order: 0, app: 0, passes: 0 };
  const scenario = { appConflict: false };
  const matches = (document, filter) => Object.entries(filter).every(([key, expected]) => {
    const actual = key.split(".").reduce((record, part) => record?.[part], document);
    if (expected instanceof ObjectId) return String(actual) === expected.toHexString();
    return expected == null ? actual == null : JSON.stringify(expected) === JSON.stringify(actual);
  });
  const apply = (record, update) => {
    for (const [field, value] of Object.entries(update.$set)) {
      const path = field.split(".");
      const parent = path.slice(0, -1).reduce((doc, part) => doc[part] ??= {}, record);
      parent[path.at(-1)] = value;
    }
    if (update.$push?.history) record.history.push(update.$push.history);
    return { matchedCount: 1 };
  };
  const collections = {
    orders: {
      findOne: async () => structuredClone(state.order),
      updateOne: async (filter, update) => {
        attempts.order++;
        return matches(state.order, filter) ? apply(state.order, update) : { matchedCount: 0 };
      },
    },
    stringing_applications: {
      find: (filter) => ({ toArray: async () => structuredClone(state.apps.filter((app) => filter.orderId.$in.includes(app.orderId))) }),
      updateOne: async (filter, update) => {
        attempts.app++;
        const app = state.apps.find((candidate) => matches(candidate, filter));
        return !scenario.appConflict && app ? apply(app, update) : { matchedCount: 0 };
      },
    },
    toss_payment_sessions: {
      findOne: async (filter) => state.paymentSession && matches(state.paymentSession, filter)
        ? structuredClone(state.paymentSession) : null,
    },
  };
  const db = { collection: (name) => {
    assert.ok(collections[name], `예상하지 않은 컬렉션: ${name}`);
    return collections[name];
  } };
  const client = {
    startSession: () => ({
      withTransaction: async (fn) => {
        const before = structuredClone(state);
        try { return await fn(); }
        catch (error) { Object.assign(state, before); throw error; }
      },
      endSession: async () => {},
    }),
  };
  const { PATCH } = compileTsModule("app/api/admin/linked-flows/order-stringing/[orderId]/stage/route.ts", {
    "next/server": { NextResponse: Response },
    mongodb: { ObjectId },
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, db }) },
    "@/lib/admin/verifyAdminCsrf": { verifyAdminCsrf: () => ({ ok: true }) },
    "@/lib/mongodb": { default: Promise.resolve(client) },
    "@/lib/orders/cancel-write-guard": cancelGuard,
    "@/lib/passes.service": { issuePassesForPaidOrder: async (_db, order) => {
      attempts.passes++;
      assert.equal(order.paymentStatus, "결제완료");
      state.passes.push(String(order._id));
    } },
    "@/lib/admin/linked-flow-stage": linkedStage,
    "@/lib/admin/linked-order-stage-policy": policy,
    "@/lib/status/flow-status": status,
  });
  const preview = async (intent = {}) => ({
    applicationId,
    expectedRevision: policy.getLinkedOrderStageRevision(
      state.order, state.apps[0], await policy.readLinkedOrderStagePayment(db, state.order, new Date()),
    ),
    ...intent,
  });
  const send = (body) => PATCH(new Request("https://fixture.invalid/stage", {
    method: "PATCH", body: JSON.stringify(body),
  }), { params: Promise.resolve({ orderId }) });
  return { state, attempts, scenario, preview, send };
}

async function rejectUnchanged(f, payload, code = 409) {
  const before = structuredClone(f.state);
  const response = await f.send(payload);
  assert.equal(response.status, code);
  assert.equal((await response.json()).success, false);
  assert.deepEqual(f.state, before);
  assert.equal(f.attempts.passes, 0);
}

test("미결제 카드, 승인 근거 누락, 금액 불일치와 미확정 승인 세션은 업무 전이를 거부한다", async () => {
  for (const invalidate of [
    ({ order }) => { order.paymentStatus = "결제대기"; order.paymentInfo = { provider: "nicepay", method: "card", status: "pending" }; },
    ({ order }) => { delete order.paymentInfo.approvedAt; },
    ({ order }) => { order.paymentInfo.rawSummary.totalAmount = 36000; },
    ({ order }) => { order.paymentInfo.status = "approving"; },
    (state) => { state.paymentSession = {
      provider: "nicepay", status: "approval_unknown", flowType: "checkout_order", userId,
      mongoOrderId: orderId, paymentKey: "fixture-tid", niceOrderId: pgOrderId, amount: 35000,
    }; },
  ]) {
    const f = fixture();
    invalidate(f.state);
    await rejectUnchanged(f, await f.preview({ stage: "작업중" }));
    assert.deepEqual(f.attempts, { order: 0, app: 0, passes: 0 });
  }
});

test("카드 결제를 보존하고 새로운 업무 단계와 이력을 한 번만 기록한다", async () => {
  const f = fixture();
  const previousPayment = structuredClone(f.state.order.paymentInfo);
  const payload = await f.preview({ stage: "작업중" });
  assert.equal((await f.send(payload)).status, 200);
  assert.equal(f.state.apps[0].status, "작업 중");
  assert.equal(f.state.order.paymentStatus, "결제완료");
  assert.deepEqual(f.state.order.paymentInfo, previousPayment);
  assert.equal((await (await f.send(payload)).json()).noop, true);
  assert.deepEqual(f.attempts, { order: 1, app: 1, passes: 0 });
  assert.equal(f.state.order.history.length, 1);
  assert.equal(f.state.apps[0].history.length, 1);
  await rejectUnchanged(f, await f.preview({ stage: "결제대기" }));
});

test("무통장입금은 별도 확인 작업으로만 결제 반영과 패스 발급을 한 번 수행한다", async () => {
  const f = fixture();
  f.state.order.status = "대기중";
  f.state.order.paymentStatus = "결제대기";
  f.state.order.paymentInfo = { method: "무통장입금", status: "pending" };
  f.state.apps[0].status = "검토 중";
  await rejectUnchanged(f, await f.preview({ stage: "신청접수" }));
  const deposit = await f.preview({ action: "confirm_bank_transfer" });
  assert.equal((await f.send(deposit)).status, 200);
  assert.equal(f.state.order.paymentStatus, "결제완료");
  assert.equal(f.state.apps[0].status, "검토 중");
  assert.equal(f.state.order.status, "대기중");
  assert.equal((await (await f.send(deposit)).json()).noop, true);
  assert.equal(f.attempts.passes, 1);
  assert.equal((await f.send(await f.preview({ stage: "신청접수" }))).status, 200);
  assert.equal(f.state.apps[0].status, "접수완료");
  assert.equal(f.attempts.passes, 1);
});

test("카드 주문은 입금 확인으로 처리할 수 없다", async () => {
  const f = fixture();
  f.state.order.paymentStatus = "결제대기";
  f.state.order.paymentInfo = { provider: "nicepay", method: "card", status: "pending" };
  await rejectUnchanged(f, await f.preview({ action: "confirm_bank_transfer" }));
});

test("인도 전에 매장 발송 정보와 준비 상태를 확인한다", async () => {
  const f = fixture();
  f.state.apps[0].status = "작업 중";
  f.state.apps[0].shippingInfo = { selfShip: { trackingNo: "123456789" } };
  await rejectUnchanged(f, await f.preview({ stage: "인도준비" }));
  f.state.apps[0].shippingInfo = courier;
  await rejectUnchanged(f, await f.preview({ stage: "인도완료" }));
});

for (const registered of [
  courier,
  { shippingMethod: "visit", estimatedDate: "2027-01-02" },
  { shippingMethod: "quick", estimatedDate: "2027-01-02" },
]) {
  test(`${registered.shippingMethod} 등록 이후에도 명시적으로 인도를 확정한다`, async () => {
    const f = fixture();
    f.state.apps[0].shippingInfo = registered;
    f.state.apps[0].status = "작업 중";
    assert.equal((await f.send(await f.preview({ stage: "인도준비" }))).status, 200);
    assert.equal(f.state.order.status, "배송중");
    assert.equal(f.state.apps[0].status, "교체완료");
    assert.equal((await f.send(await f.preview({ stage: "인도완료" }))).status, 200);
    assert.equal(f.state.order.status, "배송완료");
  });
}

test("복수 활성 신청서, 잘못된 신청서 ID와 취소·환불 진행 거래는 변경하지 않는다", async () => {
  const f = fixture();
  const original = await f.preview({ stage: "작업중" });
  f.state.apps.push({ _id: userId, orderId, status: "접수완료", history: [] });
  await rejectUnchanged(f, original);
  f.state.apps.pop();
  await rejectUnchanged(f, { ...original, applicationId: userId });
  f.state.apps[0].cancelRequest = { status: "requested" };
  await rejectUnchanged(f, original);
  delete f.state.apps[0].cancelRequest;
  for (const request of [{ status: "approved_pending_finalization" }, { pgCancelClaim: { status: "processing" } }]) {
    f.state.order.cancelRequest = request;
    await rejectUnchanged(f, original);
  }
  delete f.state.order.cancelRequest;
  f.state.order.paymentStatus = "환불완료";
  await rejectUnchanged(f, original);
  assert.deepEqual(f.attempts, { order: 0, app: 0, passes: 0 });
});

test("오래된 확인창과 신청서 조건부 쓰기 충돌에서 이전 상태와 이력을 보존한다", async () => {
  const f = fixture();
  const preview = await f.preview({ stage: "작업중" });
  f.state.order.shippingInfo = courier;
  await rejectUnchanged(f, preview);
  assert.deepEqual(f.attempts, { order: 0, app: 0, passes: 0 });
  f.scenario.appConflict = true;
  await rejectUnchanged(f, await f.preview({ stage: "작업중" }));
  assert.deepEqual(f.attempts, { order: 1, app: 1, passes: 0 });
});
