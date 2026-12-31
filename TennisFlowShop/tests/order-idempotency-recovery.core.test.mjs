import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { ObjectId } from "mongodb";
import jwt from "jsonwebtoken";
import { NextResponse } from "next/server.js";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

process.env.ORDER_ACCESS_TOKEN_SECRET = "contract-test-order-secret";
process.env.GUEST_ORDER_MODE = "on";

const recoveryPath = "app/features/orders/api/order-recovery.ts";
const recovery = compileTsModule(recoveryPath);
const auth = compileTsModule("lib/auth.utils.ts", { jsonwebtoken: { default: jwt } });
const accessPath = "lib/auth/guest-resource-access.server.ts";
const access = compileTsModule(accessPath, { "server-only": {}, "@/lib/auth.utils": auth });
const handlerPath = "app/features/orders/api/handlers.ts";
const memberId = "012345678901234567890123";
const otherId = "fedcba987654321012345678";
const productId = "aaaabbbbccccddddeeeeffff";
const applicationId = "aaaaaaaaaaaaaaaaaaaaaaaa";
const proof = "a2".repeat(32);
const body = {
  items: [{ productId, quantity: 1 }],
  shippingInfo: { name: "주문자", phone: "010-1234-5678", depositor: "입금자", deliveryMethod: "방문수령" },
  guestInfo: { name: "주문자", email: "order@example.invalid" },
  paymentInfo: { bank: "shinhan" },
};

function fixture() {
  const orders = new Map();
  const counts = { stock: 0, insert: 0, transaction: 0 };
  const cookies = new Map();
  const viewer = [];
  const cookieStore = { get: (name) => cookies.has(name) ? { value: cookies.get(name) } : undefined };
  const authStub = { ...auth, verifyAccessToken: (token) => token ? { sub: token } : null };
  const collections = {
    orders: {
      createIndex: async () => "order-idem-index",
      findOne: async ({ idemKey }) => orders.get(idemKey),
      insertOne: async (document, { session }) => {
        const _id = new ObjectId();
        session.order = { ...document, _id, stringingApplicationId: applicationId };
        return { insertedId: _id };
      },
    },
    products: { findOne: async () => ({ name: "주문 상품", inventory: { stock: 5 } }) },
    product_stock_events: { updateMany: async () => {} },
  };
  const db = { collection: (name) => {
    assert.ok(collections[name], `예상 밖 컬렉션 ${name}`);
    return collections[name];
  } };
  const client = {
    db: () => db,
    startSession() {
      counts.transaction++;
      return {
        stock: 0,
        async withTransaction(work) {
          await work();
          // 중복 키 오류는 커밋 단계에서 발생하며 해당 세션의 재고 변경도 폐기된다.
          if (orders.has(this.order.idemKey)) throw Object.assign(new Error("duplicate"), { code: 11000 });
          orders.set(this.order.idemKey, this.order);
          counts.stock += this.stock;
          counts.insert++;
        },
        async endSession() {},
      };
    },
  };
  const source = readFileSync(new URL(`../${handlerPath}`, import.meta.url), "utf8");
  const aliases = Array.from(source.matchAll(/from "(@\/[^"]+|\.\/db)";/g), ([, path]) => path);
  const stubs = Object.fromEntries(aliases.map((path) => [path, {}]));
  Object.assign(stubs, {
    "@/lib/auth.utils": authStub,
    [`@/${accessPath.slice(0, -3)}`]: access,
    "./order-recovery": recovery,
    "./db": { findUserSnapshot: async () => null },
    "@/lib/mongodb": { __esModule: true, default: Promise.resolve(client) },
    "next/headers": { cookies: async () => cookieStore },
    "next/server": { NextResponse },
    "@/lib/product-stock-audit": { updateProductStockWithAudit: async (_db, _audit, _filter, patch, { session }) => {
      session.stock -= patch.$inc["inventory.stock"];
    } },
    "@/lib/product-pricing": { getEffectiveProductPrice: () => 15000, getProductPriceDisplayMeta: () => ({}) },
    "@/lib/shipping-fee": { normalizeItemShippingFee: () => 0, calcOrderShippingFeeWithBundlePolicy: () => 0 },
    "@/lib/checkout-stringing-guard": compileTsModule("lib/checkout-stringing-guard.ts"),
    "@/lib/orders/string-mounting-policy": { isMountableStringByFee: () => false },
    "@/lib/public-visibility": { productVisibilityFilterFor: () => ({}) },
    "@/lib/public-visibility-viewer": {
      getVisibilityViewerFromCookies: async () => ({}),
      getVisibilityViewerFromUserId: async (_db, userId) => { viewer.push(userId); return {}; },
    },
    "@/lib/portfolio-demo/interactive.server": { shouldPreservePortfolioDemoInventory: () => false },
    "@/app/features/stringing-applications/lib/package-pricing": {
      resolveRequiredPassCountFromInput: () => 0,
      resolvePackageUsage: () => ({}),
    },
    "@/lib/search-email": { normalizeEmailForSearch: (email) => email },
    "@/lib/admin-alerts/formatters": Object.fromEntries([
      "buildItemSummary", "compactId", "formatOrderPickupLabel", "formatVisitReservation",
      "formatWon", "maskPhone", "previewText", "truthyField",
    ].map((name) => [name, () => ""])),
    "@/lib/admin-alerts/sendAdminOperationalAlert": { sendAdminOperationalAlert: async () => {} },
  });
  const { createOrder } = compileTsModule(handlerPath, stubs);
  const member = (id) => id === null ? cookies.delete("accessToken") : cookies.set("accessToken", id);
  const request = ({
    key = "order-request", guestProof, input = body, headers, payment,
  } = {}) => createOrder(new Request("http://internal/api/orders", {
    method: "POST",
    headers: {
      "Idempotency-Key": key,
      ...(guestProof ? { "Guest-Order-Recovery": guestProof } : {}),
      ...headers,
    },
    body: JSON.stringify(input),
  }), payment);
  return { orders, counts, cookies, viewer, member, request };
}

async function conflict(response) {
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("set-cookie"), null);
  const payload = await response.json();
  assert.equal(payload.code, "ORDER_IDEMPOTENCY_CONFLICT");
  assert.equal(payload.orderId, undefined);
  assert.equal(payload.stringingApplicationId, undefined);
}

test("회원 주문은 소유자와 같은 주문 의도로 복구하며 금액 및 표시용 메타 변경을 허용한다", async () => {
  const { request, member, counts } = fixture();
  member(memberId);
  const first = await request();
  assert.equal(first.status, 201);
  const { orderId } = await first.json();
  assert.equal(first.headers.get("set-cookie"), null);
  const replay = await request({ input: {
    ...body, totalPrice: 99999, expectedPayableAmount: 99999,
    items: [{ ...body.items[0], kind: "product", selectedColorLabel: "표시 이름" }],
  } });
  assert.deepEqual(await replay.json(), {
    success: true, orderId, stringingApplicationId: applicationId, stringingSubmitted: true, idempotent: true,
  });
  for (const input of [
    { ...body, items: [{ productId, quantity: 2 }] },
    { ...body, items: [{ productId, quantity: 1, selectedColor: "black" }] },
    { ...body, shippingInfo: { ...body.shippingInfo, deliveryRequest: "메모 변경" } },
    { ...body, paymentInfo: { bank: "woori" } },
  ]) await conflict(await request({ input }));
  member(otherId);
  await conflict(await request());
  member(null);
  await conflict(await request({ guestProof: proof }));
  assert.deepEqual(counts, { stock: 1, insert: 1, transaction: 1 });
});

test("비회원 응답 유실에서 독립 자격 또는 기존 주문 권한으로만 토큰을 재발급한다", async () => {
  const { request, orders, cookies, member, counts } = fixture();
  const first = await request({ guestProof: proof });
  assert.equal(first.status, 201);
  assert.match(first.headers.get("set-cookie"), /orderAccessToken=/);
  const order = orders.get("order-request");
  assert.equal(JSON.stringify(order.idemRecovery).includes(proof), false);

  for (const guestProof of [undefined, "b2".repeat(32)]) await conflict(await request({ guestProof }));
  cookies.set("orderAccessToken", auth.signOrderAccessToken({ orderId: otherId }));
  await conflict(await request());
  const replay = await request({ guestProof: proof });
  assert.equal(replay.status, 200);
  assert.match(replay.headers.get("set-cookie"), /orderAccessToken=/);

  order.idemRecovery.guestExpiresAt = new Date(0);
  await conflict(await request({ guestProof: proof }));
  cookies.set("guestOrderLookupToken", auth.signGuestOrderLookupAccessToken({
    scope: "guest_order_lookup", orderIds: [String(order._id)],
  }));
  assert.equal((await request()).status, 200);
  cookies.delete("guestOrderLookupToken");
  cookies.set("orderAccessToken", auth.signOrderAccessToken({ orderId: String(order._id) }));
  assert.equal((await request()).status, 200);
  member(memberId);
  await conflict(await request({ guestProof: proof }));

  member(null);
  delete order.idemRecovery;
  await conflict(await request({ guestProof: proof }));
  assert.deepEqual(counts, { stock: 1, insert: 1, transaction: 1 });
});

test("구버전 페이지는 같은 키로 주문을 한 번만 만들고 기존 주문 토큰으로 재시도할 수 있다", async () => {
  const { request, cookies, counts } = fixture();
  const first = await request();
  assert.equal(first.status, 201);
  const { orderId } = await first.json();
  await conflict(await request());
  cookies.set("orderAccessToken", auth.signOrderAccessToken({ orderId }));
  assert.equal((await request()).status, 200);
  assert.deepEqual(counts, { stock: 1, insert: 1, transaction: 1 });
});

test("중복 키 경합에서도 같은 자격만 복구하며 커밋된 재고 차감은 한 번이다", async () => {
  for (const guestProof of [proof, "b2".repeat(32)]) {
    const { request, counts } = fixture();
    const [first, retry] = await Promise.all([request({ guestProof: proof }), request({ guestProof })]);
    assert.equal(first.status, 201);
    if (guestProof === proof) {
      assert.equal(retry.status, 200);
      assert.equal((await first.json()).orderId, (await retry.json()).orderId);
    } else await conflict(retry);
    assert.deepEqual(counts, { stock: 1, insert: 1, transaction: 2 });
  }
});

test("PG 주문은 저장 세션에 귀속되며 요청 헤더, 로그인 쿠키 및 다른 거래의 영향을 받지 않는다", async () => {
  const { request, member, orders, viewer, counts } = fixture();
  member(otherId);
  await conflict(await request({ key: "nice:fixture", headers: { "X-User-Id": memberId } }));
  const payment = {
    provider: "nicepay", flow: "checkout_order", sessionId: memberId,
    orderId: "fixture", userId: null, paymentKey: "pg-trade", amount: 15000,
  };
  const first = await request({ payment });
  assert.equal(first.status, 201);
  assert.equal(first.headers.get("set-cookie"), null);
  assert.equal(orders.get("nice:fixture").userId, undefined);
  assert.equal(viewer[0], null);

  member(null);
  assert.equal((await request({ payment })).status, 200);
  await conflict(await request({ payment: { ...payment, paymentKey: "other-pg-trade" } }));
  await conflict(await request({ payment: { ...payment, sessionId: otherId } }));
  await conflict(await request({ payment: { ...payment, userId: memberId } }));

  const toss = { ...payment, provider: "toss", flow: "racket_order", userId: memberId };
  const confirmed = await request({ payment: toss });
  assert.equal(confirmed.status, 201);
  assert.equal(String(orders.get("toss:racket:fixture").userId), memberId);
  assert.equal(viewer.at(-1), memberId);
  assert.equal(counts.insert, 2);
});

test("NICE 승인 금액을 저장해 재진입을 복구하고 충돌·처리 불명 시 자동 취소나 재승인을 하지 않는다", async () => {
  const evidencePath = "lib/payments/nice/session-evidence";
  const evidence = compileTsModule(`${evidencePath}.ts`, {
    "@/lib/date/payment-event-date": compileTsModule("lib/date/payment-event-date.ts"),
  });
  const headers = { cookies: async () => ({ get: () => undefined }) };
  const returnPath = "lib/payments/nice/order-return-recovery";
  const returns = compileTsModule(`${returnPath}.ts`, {
    [`@/${recoveryPath.slice(0, -3)}`]: recovery,
    [`@/${evidencePath}`]: evidence,
    [`@/${accessPath.slice(0, -3)}`]: access,
    "@/lib/auth.utils": auth,
    "next/headers": headers,
  });
  const writeGuard = compileTsModule("lib/payments/nice/order-write-guard.ts", {
    "@/lib/status/flow-status": { isOrderCanceledStatus: () => false, isOrderRefundedStatus: () => false },
    "@/lib/orders/cancel-finalization": { isCancelFinalizedOrderStatus: () => false, isExternallyCanceledPayment: () => false },
  });
  const credentials = { NICEPAY_CLIENT_KEY: "contract-client", NICEPAY_SECRET_KEY: "contract-secret" };
  for (const [key, value] of Object.entries(credentials)) process.env[key] = value;
  try {
    for (const [path, flowType] of [["", "checkout_order"], ["racket/", "racket_order"]]) {
      for (const status of path ? [409, 500] : [201, 409, 500]) {
        const session = {
          _id: new ObjectId(), provider: "nicepay", userId: null, flowType,
          niceOrderId: "fixture", amount: 15000, status: "ready",
          nicePrepared: { orderId: "fixture", clientId: "contract-client" },
          expiresAt: new Date(Date.now() + 60_000),
          ...(path ? { racketPayload: { racketId: productId, items: body.items, shippingInfo: body.shippingInfo } } : {
            checkoutPayload: body, guardedProductIds: [new ObjectId(productId)],
            nicePurchaseIntent: { scope: "fixture", revision: "revision" },
          }),
        };
        const col = {
          findOne: async () => ({ ...session }),
          findOneAndUpdate: async (_filter, { $set }) => Object.assign(session, $set),
          updateOne: async (_filter, { $set }) => { Object.assign(session, $set); return { acknowledged: true, matchedCount: 1 }; },
        };
        const order = {
          _id: new ObjectId(), guestInfo: body.guestInfo, totalPrice: 15000,
          paymentStatus: "결제대기", paymentInfo: { total: 15000, niceSync: { source: "existing" } },
        };
        const db = { collection: () => ({
          findOne: async () => status === 201 ? order : status === 409 ? { _id: new ObjectId(), userId: otherId } : null,
          updateOne: async (_filter, [{ $set }]) => {
            const [, fields, nested] = $set.paymentInfo.$mergeObjects;
            order.paymentStatus = $set.paymentStatus.$literal;
            Object.assign(order.paymentInfo, Object.fromEntries(Object.entries(fields.$literal)));
            order.paymentInfo.rawSummary = nested.rawSummary.$mergeObjects[1].$literal;
            return { matchedCount: 1, modifiedCount: 1 };
          },
        }) };
        let cancels = 0;
        let approvals = 0;
        let creates = 0;
        const checkout = {};
        if (!path) {
          const sessions = { tossPaymentSessions: () => col };
          const tx = { withTransaction: fn => fn(), endSession: async () => {} };
          db.client = { startSession: () => tx };
          const product = { _id: new ObjectId(productId), paymentGuardRevision: 0 };
          const orders = db.collection;
          db.collection = name => name === "products" ? {
            findOne: async filter => product._id.equals(filter._id) ? product : null,
            updateOne: async (filter, update, options) => {
              assert.equal(options.session, tx);
              assert.ok(product._id.equals(filter._id));
              product.paymentGuardRevision += update.$inc.paymentGuardRevision;
              return { acknowledged: true, modifiedCount: 1 };
            },
          } : orders(name);
          col.findOneAndUpdate = async (filter, { $set }, options) => {
            assert.equal(options.session, tx);
            if (!session._id.equals(filter._id) || session.status !== "ready" || filter.status !== session.status ||
                session.paymentKey || session.expiresAt <= filter.expiresAt.$gt) return null;
            return { ...Object.assign(session, $set) };
          };
          let claimed = false;
          const intent = { claimNicePurchase: async (_, row, tid, transaction) => {
            if (claimed || transaction !== tx || row.status !== "processing" || row.paymentKey !== tid ||
                !row._id.equals(session._id) || product.paymentGuardRevision !== 1) return false;
            claimed = true;
            return true;
          } };
          checkout["@/lib/payments/nice/product-approval"] = compileTsModule("lib/payments/nice/product-approval.ts", {
            "./purchase-intent": intent,
            "./product-prepare": compileTsModule("lib/payments/nice/product-prepare.ts", {
              "./purchase-intent": intent, "@/lib/payments/toss/session": sessions,
            }),
            "@/lib/payments/toss/session": sessions,
            "@/lib/public-visibility": compileTsModule("lib/public-visibility.ts"),
            "@/lib/public-visibility-viewer": {},
            "@/app/features/rentals/api/rental-stringing-options": {},
          });
        }
        const { GET } = compileTsModule(`app/api/payments/nice/${path}return/route.ts`, {
          ...checkout,
          [`@/${recoveryPath.slice(0, -3)}`]: recovery,
          [`@/${returnPath}`]: returns,
          "@/lib/payments/nice/cancel-events": compileTsModule("lib/payments/nice/cancel-events.ts", {
            "@/lib/date/payment-event-date": compileTsModule("lib/date/payment-event-date.ts"),
          }),
          "@/lib/payments/nice/purchase-intent": {
            claimNicePurchase: async () => true,
            completeNicePurchase: async (_db, _session, _tid, _id, response) => response,
          },
          [`@/${evidencePath}`]: evidence,
          "@/lib/payments/nice/stringing-attempt": { verifyStringingNiceSignature: () => true },
          "@/lib/payments/nice/order-write-guard": writeGuard,
          "@/lib/orders/racket-standalone-policy": { ENABLE_RACKET_STANDALONE_ORDER: true },
          "@/app/features/orders/api/handlers": { createOrder: async (_req, payment) => {
            creates++;
            assert.equal(payment.userId, null);
            assert.equal(payment.flow, flowType);
            if (status === 201) return Response.json({ orderId: String(order._id) }, { status });
            return Response.json({ code: status === 409 ? recovery.ORDER_IDEMPOTENCY_CONFLICT : "INTERNAL_ERROR" }, { status });
          } },
          "@/lib/mongodb": { __esModule: true, default: Promise.resolve({ db: () => db }) },
          "@/lib/payments/nice/server": {
            approveNicePaymentByTid: async () => {
              approvals++;
              return { resultCode: "0000", tid: "fixture-tid", orderId: "fixture", amount: "15000" };
            },
            cancelNicePaymentByTid: () => { cancels++; assert.fail("PG 자동 취소"); },
            summarizeNiceCardRaw: () => ({}),
            extractNiceCardInfo: () => null,
            extractNiceEasyPayProvider: () => null,
          },
          "@/lib/payments/toss/session": { ensureTossPaymentSessionIndexes: async () => {}, tossPaymentSessions: () => col },
          "next/headers": headers,
          "next/server": { NextResponse },
          "@/lib/auth.utils": auth,
        });
        const callback = () => GET(new Request("https://example.invalid/return?" + new URLSearchParams({
          authResultCode: "0000", tid: "fixture-tid", clientId: "contract-client",
          orderId: "fixture", amount: "15000", authToken: "contract-token", signature: "contract-signature",
        })));
        const first = await callback();
        assert.equal(session.paymentKey, "fixture-tid");
        if (status === 201) {
          assert.equal(order.paymentInfo.rawSummary.totalAmount, 15000);
          assert.equal(order.paymentInfo.niceSync.source, "existing");
          assert.equal(session.status, "approved");
          for (const response of [first, await callback()]) {
            assert.equal(new URL(response.headers.get("location")).searchParams.get("orderId"), String(order._id));
            assert.match(response.headers.get("set-cookie"), /orderAccessToken=/);
          }
          assert.equal(cancels, 0);
          assert.equal(approvals, 1);
          assert.equal(creates, 1);
          continue;
        }
        assert.equal(new URL(first.headers.get("location")).searchParams.get("code"), "NICE_PAYMENT_STATE_CONFLICT");
        assert.equal(first.headers.get("set-cookie"), null);
        const retry = await callback();
        assert.equal(new URL(retry.headers.get("location")).searchParams.get("code"), "NICE_PAYMENT_STATE_CONFLICT");
        assert.equal(retry.headers.get("set-cookie"), null);
        assert.equal(session.niceApprovalEvidence.resultCode, "0000");
        assert.equal(session.status, "processing");
        assert.equal(cancels, 0);
        assert.equal(approvals, 1);
        assert.equal(creates, 1);
      }
    }
  } finally {
    for (const key of Object.keys(credentials)) delete process.env[key];
  }
});
