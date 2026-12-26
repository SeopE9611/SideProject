import assert from "node:assert/strict";
import test from "node:test";
import { ObjectId } from "mongodb";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const types = compileTsModule("types/admin/rentals.ts");
const linking = compileTsModule("lib/admin/rental-stringing-flow.server.ts");
const flowStatus = compileTsModule("lib/status/flow-status.ts");
const status = compileTsModule("app/features/rentals/utils/status.ts");
const stringing = compileTsModule("lib/rental-stringing-flow.ts", { "@/lib/status/flow-status": flowStatus });
const rentalWork = compileTsModule("lib/admin/rental-work.ts", {
  "@/lib/payments/payment-lifecycle-view": { resolvePaymentLifecycle: ({ record }) => record.lifecycle },
  "@/lib/rental-stringing-flow": stringing,
  "@/lib/status/flow-status": flowStatus,
});

const equalId = (left, right) =>
  typeof left === typeof right && String(left) === String(right);

function loadList(rentals, applications = []) {
  let linkQueries = 0;
  const db = {
    collection(name) {
      if (name === "stringing_applications") {
        return { find(query) {
          linkQueries++;
          return { toArray: async () => applications.filter((app) =>
            query.$or.some((condition) => Object.entries(condition).some(([key, value]) =>
              value.$in.some((id) => equalId(app[key], id)),
            )),
          ) };
        } };
      }
      assert.equal(name, "rental_orders");
      function matches(doc, query) {
        return Object.entries(query).every(([key, expected]) => {
          if (key === "$and") return expected.every((condition) => matches(doc, condition));
          if (key === "$or") return expected.some((condition) => matches(doc, condition));
          const value = key.split(".").reduce((item, part) => item?.[part], doc);
          if (expected instanceof RegExp) return expected.test(value ?? "");
          if (expected?.$in) return expected.$in.includes(value);
          return value === expected;
        });
      }
      return {
        countDocuments: async (query) => rentals.filter((doc) => matches(doc, query)).length,
        find(query) {
          let rows = rentals.filter((doc) => matches(doc, query));
          return {
            sort(spec) {
              assert.equal(spec._id, 1);
              rows = rows.toSorted((a, b) => String(a._id).localeCompare(String(b._id)));
              return this;
            },
            skip(offset) { rows = rows.slice(offset); return this; },
            limit(size) { rows = rows.slice(0, size); return this; },
            toArray: async () => rows,
            async *[Symbol.asyncIterator]() { yield* rows; },
          };
        },
      };
    },
  };
  const { GET } = compileTsModule("app/api/admin/rentals/route.ts", {
    "next/server": { NextResponse: { json: (value) => value } },
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true, db }) },
    "@/lib/portfolio-demo/tour.server": { getVerifiedPortfolioDemoTourContext: async () => null },
    "@/lib/portfolio-demo/data-kind.server": { classifyPortfolioDemoData: () => null },
    "@/lib/admin/rental-work": rentalWork,
    "@/types/admin/rentals": types,
    "@/lib/admin/rental-stringing-flow.server": linking,
    "@/app/features/rentals/utils/status": status,
    "@/lib/admin-ops-normalize": {
      normalizeRentalAmountBreakdown: (record) => record.amount,
      normalizeRentalPaymentMeta: () => ({ label: "", source: "explicit" }),
    },
    "@/lib/admin/rental-payment-filter": {},
    "@/lib/cancel-request/refund-account": {},
  });
  return {
    list: (query = "") => GET(new Request(`https://fixture.invalid/api/admin/rentals?${query}`)),
    linkQueries: () => linkQueries,
  };
}

const id = (number) => new ObjectId(number.toString(16).padStart(24, "0"));
const rental = (number, status, paymentState, extra = {}, lifecycle = {}) => ({
  _id: id(number), status, amount: { deposit: 5000 }, ...extra,
  lifecycle: {
    paymentState,
    needsPaymentCheck: paymentState === "checking",
    rentalDeposit: null,
    rentalDepositRefundStatus: null,
    ...lifecycle,
  },
});

test("인도 배치는 명시 ID와 양방향 연결을 확인하고 일치 건만 페이지에 남긴다", async () => {
  const rentals = Array.from({ length: 104 }, (_, index) =>
    rental(index + 1, "paid", "paid", index === 0 ? { stringingApplicationId: id(300) }
      : index === 3 ? { stringing: { requested: true } } : {}),
  );
  const apps = [
    { _id: id(300), status: "교체완료" },
    { _id: id(301), rentalId: id(2), status: "작업 중" },
    { _id: id(302), paymentSource: `rental:${id(3)}`, status: "교체완료" },
    { _id: id(303), rentalId: String(id(5)), status: "교체완료" },
    { _id: id(304), paymentSource: `rental:${id(5)}`, status: "작업 중" },
  ];
  const route = loadList(rentals, apps);
  const page1 = await route.list("view=handover&pageSize=2");
  assert.equal(page1.total, 101);
  assert.deepEqual(page1.items.map((row) => row.id), [String(id(1)), String(id(3))]);
  assert.equal(page1.items[1].stringingApplicationId, String(id(302)));
  assert.equal(route.linkQueries(), 2);

  const page2 = await route.list("view=handover&pageSize=2&page=2");
  assert.equal(page2.total, page1.total);
  assert.deepEqual(page2.items.map((row) => row.id), [String(id(6)), String(id(7))]);

  const beforeAll = route.linkQueries();
  const all = await route.list("pageSize=5");
  assert.equal(route.linkQueries() - beforeAll, 1);
  assert.equal(all.items[4].work.nextAction, "연결 신청서 불일치 확인 필요");
});

test("종료 거래의 결제 예외와 보증금 확인을 각각 해당 빠른 보기에 표시한다", async () => {
  const route = loadList([
    rental(1, "canceled", "canceled"),
    rental(2, "returned", "refunded"),
    rental(3, "canceled", "checking"),
    rental(4, "canceled", "checking", {}, { reason: "processing" }),
    rental(5, "paid", "checking", {}, { cancelRequestStatus: "requested" }),
    rental(6, "returned", "checking", {}, { rentalDepositRefundStatus: "checking" }),
    rental(7, "returned", "paid", { depositRefundedAt: "2026-01-01" }, { rentalDepositRefundStatus: "completed" }),
    rental(8, "returned", "partial_cancel"),
  ]);
  const all = await route.list("pageSize=20");
  assert.equal(all.items[0].work.nextAction, "후속 조치 없음");
  assert.equal(all.items[1].work.nextAction, "후속 조치 없음");
  assert.equal(all.items[4].work.nextAction, "취소 요청 확인");
  assert.equal(all.items[5].work.nextAction, "보증금 환불 처리 결과 확인");
  assert.equal(all.items[6].work.depositLabel, "환불 완료");
  assert.equal(all.items[6].work.nextAction, "후속 조치 없음");
  const payment = await route.list("view=payment&pageSize=20");
  assert.deepEqual(payment.items.map((row) => row.id), [3, 4, 8].map((number) => String(id(number))));
  assert.ok(payment.items.every((row) => row.work.nextAction === "결제·PG 처리 결과 확인"));
  const deposit = await route.list("view=deposit&pageSize=20");
  assert.deepEqual(deposit.items.map((row) => row.id), [String(id(6))]);
});
