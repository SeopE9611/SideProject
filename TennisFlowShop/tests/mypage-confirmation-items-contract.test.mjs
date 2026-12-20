import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const todo = read("lib/mypage/activity-todo.ts");
const summary = read("app/api/mypage/summary/route.ts");
const counts = read("app/api/mypage/activity/counts/route.ts");
const activity = read("app/api/mypage/activity/route.ts");
const flowList = read("app/mypage/tabs/TransactionFlowList.tsx");

test("shared resolver exposes structured confirmation item policy", () => {
  assert.match(todo, /export type MypageTodoReasonCode/);
  assert.match(todo, /export const MYPAGE_TODO_REASON_META/);
  assert.match(todo, /kind: "required"/);
  assert.match(todo, /kind: "optional"/);
  assert.match(todo, /rental_return_shipping_register/);
  assert.doesNotMatch(todo, /rental_return_shipping_edit/);
  assert.match(todo, /resolveApplicationTodoReason/);
  assert.match(todo, /resolveOrderTodoReason/);
  assert.match(todo, /resolveRentalTodoReason/);
  assert.match(
    todo,
    /isApplicationTodoActionable[\s\S]*resolveApplicationTodoReason\(app\) !== null/,
  );
  assert.match(todo, /isOrderTodoActionable[\s\S]*resolveOrderTodoReason\(params\) !== null/);
  assert.match(todo, /isRentalTodoActionable[\s\S]*resolveRentalTodoReason\(params\) !== null/);
});

test("rental projections include confirmation item fields", () => {
  for (const source of [summary, counts]) {
    assert.match(source, /collection\("rental_orders"\)[\s\S]*status: 1/);
    assert.match(source, /collection\("rental_orders"\)[\s\S]*userConfirmedAt: 1/);
    assert.match(source, /collection\("rental_orders"\)[\s\S]*dueAt: 1/);
    assert.match(source, /collection\("rental_orders"\)[\s\S]*returnedAt: 1/);
    assert.match(source, /collection\("rental_orders"\)[\s\S]*shipping: 1/);
  }
  assert.match(activity, /collection\("rental_orders"\)[\s\S]*dueAt: 1/);
  assert.match(activity, /collection\("rental_orders"\)[\s\S]*returnedAt: 1/);
});

test("APIs use resolver SSOT and KST date", () => {
  for (const source of [summary, counts, activity]) {
    assert.match(source, /resolve(?:Application|Order|Rental)TodoReason/);
    assert.match(source, /toKstYmd\(\)/);
  }
  assert.match(activity, /scope === "todo"[\s\S]*group\.todoReasonCode !== null/);
  assert.match(summary, /resolveOrderTodoReason\([\s\S]*!== null/);
  assert.match(counts, /resolveRentalTodoReason\([\s\S]*!== null/);
  assert.match(
    counts,
    /serviceReviewPending:\s*\(reviewBundlesByApplicationId\.get\(String\(app\._id\)\)\?\.counts\.remaining \?\? 0\) > 0/,
  );
});

test("client uses server reason codes and metadata instead of Korean string keys", () => {
  assert.doesNotMatch(flowList, /const getTodoPrimaryReason/);
  assert.doesNotMatch(flowList, /"반납 운송장 수정 필요"/);
  assert.doesNotMatch(flowList, /todoPrimaryReason === "상품 후기 작성 가능"/);
  assert.doesNotMatch(flowList, /todoPrimaryReason === "상품·교체서비스 후기 작성 가능"/);
  assert.match(flowList, /getMypageTodoReasonMeta/);
  assert.match(flowList, /todoReasonCode/);
  assert.match(flowList, /returnShippingWindowOpen/);
});

test("단독 카드 신청은 결과 확인과 승인 대기를 구분하고 거래 그룹을 중복 집계하지 않는다", () => {
  const { resolveApplicationTodoReason: resolve, resolveOrderTodoReason, resolveRentalTodoReason, getMypageTodoReasonMeta } =
    compileTsModule("lib/mypage/activity-todo.ts", {
      "@/lib/date/kst": {},
      "@/lib/status/flow-status": compileTsModule("lib/status/flow-status.ts"),
    });
  const app = { status: "검토 중", cardCheckoutState: "check_required" };
  assert.equal(resolve(app), "application_payment_check");
  assert.match(getMypageTodoReasonMeta(resolve(app)).message, /다시 결제하지 말고 신청 상세/);
  for (const [state, reason] of [
    ["available", "application_card_payment"],
    ["visit_required", "application_visit_change"],
    ["checking", null],
    ["paid", null],
    ["canceled", null],
  ]) assert.equal(resolve({ ...app, cardCheckoutState: state }), reason);
  for (const status of ["취소완료", "환불완료", "반려"]) assert.equal(resolve({ ...app, status }), null);
  assert.equal(resolveOrderTodoReason({ linkedApplications: [app] }), null);
  assert.equal(resolveRentalTodoReason({ linkedApplications: [app] }), null);
  for (const source of [summary, counts, activity]) {
    assert.match(source, /getStringingNiceCheckoutViews\(db, standaloneApps\)/);
    assert.match(source, /cardCheckoutState: checkoutViews\[index\]\?\.state/);
  }
  assert.match(flowList, /check_required: .*getMypageTodoReasonMeta\("application_payment_check"\)/);
});
