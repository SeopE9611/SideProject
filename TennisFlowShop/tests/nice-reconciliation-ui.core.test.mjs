import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const directory = "app/admin/payments/reconciliation";
const csrf = compileTsModule("lib/admin/adminCsrf.ts");
const view = compileTsModule(`${directory}/reconciliation-view.ts`, {
  "@/lib/admin/adminFetcher": compileTsModule("lib/admin/adminFetcher.ts", { "@/lib/admin/adminCsrf": csrf }),
  "@/lib/korean-date": { formatKoreanDateTime: (value) => value },
});
const page = {
  ok: true,
  items: [],
  coverage: { scanned: 30, hasMoreToScan: true, lookupLimited: false },
  nextCursor: "next+page",
};

test("후보 목록은 UTC 날짜 필터와 커서를 전달하고 초기화하면 제거한다", async (t) => {
  const mockFetch = t.mock.method(globalThis, "fetch", async () => Response.json(page));
  const aborter = new AbortController();
  const filters = { flow: "rental_order", reason: "approval_unknown", from: "2026-12-01", to: "2026-12-02" };
  const first = await view.fetchCandidates(filters, null, aborter.signal);
  await view.fetchCandidates(filters, first.nextCursor, aborter.signal);
  await view.fetchCandidates(view.emptyFilters, null, aborter.signal);
  const query = (index) => new URL(mockFetch.mock.calls[index].arguments[0], "https://example.test").searchParams;
  assert.deepEqual(Object.fromEntries(query(0)), filters);
  assert.deepEqual(Object.fromEntries(query(1)), { ...filters, cursor: "next+page" });
  assert.equal(query(2).size, 0);
  for (const call of mockFetch.mock.calls) assert.equal(call.arguments[1].method, undefined);
});

test("빈 목록에서 추가 검사, 조회 제한, 검사 완료를 구분한다", () => {
  const end = { ...page, nextCursor: null, coverage: { ...page.coverage, hasMoreToScan: false } };
  assert.match(view.emptyPageMessage(page, false, false), /다음 검사/);
  assert.match(view.emptyPageMessage(end, true, false), /추가 후보가 없습니다/);
  assert.match(view.emptyPageMessage(end, false, true), /마치지 못한/);
  assert.match(view.emptyPageMessage(end, false, false), /검사를 완료/);
});

test("선택한 거래만 CSRF가 있는 POST로 대조하며 중복 클릭과 늦은 응답을 차단한다", async (t) => {
  const sessionId = "a".repeat(24);
  const selection = view.compareSelection({ sessionId, workId: "invalid", flow: "rental_order", tid: "hidden", amount: 2000 });
  assert.equal(view.compareSelection({ workId: "invalid", flow: "rental_order" }), null);
  const gate = view.createRequestGate();
  const request = gate.begin();
  let resolveFirst;
  t.mock.method(globalThis, "fetch", () => new Promise((resolve) => { resolveFirst = resolve; }));
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { cookie: `${csrf.ADMIN_CSRF_COOKIE_KEY}=fixture` } });
  t.after(() => {
    if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument);
    else delete globalThis.document;
  });
  const pending = view.fetchComparison(selection, request.signal);
  assert.equal(gate.begin(), null);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/api/admin/payments/nice/reconciliation/compare");
  assert.equal(options.method, "POST");
  assert.equal(options.headers.get(csrf.ADMIN_CSRF_HEADER_KEY), "fixture");
  assert.deepEqual(JSON.parse(options.body), { sessionId, flow: "rental_order" });
  gate.cancel();
  assert.equal(request.signal.aborted, true);
  const replacement = gate.begin();
  resolveFirst(Response.json({ ok: true, result: "partial_cancel_matched", pg: {}, work: {}, reasons: [] }));
  const stale = await pending;
  gate.finish(request, () => assert.fail("닫힌 거래의 결과가 표시됨"));
  gate.finish(replacement, () => assert.equal(stale.result, "partial_cancel_matched"));
});

test("조회 실패, 거절, 부분 반환, 관리자 확인, 미확인 금액을 구분한다", async (t) => {
  const unavailable = { ok: true, result: "pg_unconfirmed", pg: { state: "unknown" }, work: null,
    reasons: ["pg_timeout"], adminReviewRequired: true };
  t.mock.method(globalThis, "fetch", async () => Response.json(unavailable));
  const result = await view.fetchComparison({ sessionId: "a".repeat(24) }, new AbortController().signal);
  assert.deepEqual(result, unavailable);
  assert.match(view.comparisonPresentation({ result: "pg_unconfirmed", adminReviewRequired: true }).label, /조회|확인 실패/);
  assert.match(view.comparisonPresentation({ result: "verified_declined", adminReviewRequired: false }).label, /거절/);
  assert.match(view.comparisonPresentation({ result: "partial_cancel_matched", adminReviewRequired: false }).label, /부분 취소/);
  assert.equal(view.depositLabels.matched, "보증금 부분 반환 일치");
  assert.equal(view.comparisonPresentation({ result: "full_cancel_work_matched", adminReviewRequired: true }).tone, "warning");
  assert.equal(view.moneyLabel(null), "미확인");
  assert.equal(view.moneyLabel(0), "0원");
  assert.notEqual(view.checkLabels.unconfirmed, view.checkLabels.not_applicable);
});

test("관리자 메뉴, Demo 차단, 상세 포커스 복원과 명시적 대조 버튼을 연결한다", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  assert.match(read("components/admin/sidebar-navigation.ts"), /결제 대사[\s\S]+?\/admin\/payments\/reconciliation/);
  assert.match(read(`${directory}/page.tsx`), /demoReadOnly=\{isPortfolioDemoReadOnly\(\)\}/);
  const client = read(`${directory}/ReconciliationClient.tsx`);
  assert.match(client, /if \(!candidate \|\| demoReadOnly\) return/);
  assert.match(client, /onCompare=\{\(\) => void compare\(\)\}/);
  assert.match(client, /disabled=\{!data\.nextCursor\}/);
  const details = read(`${directory}/ReconciliationDetails.tsx`);
  assert.match(details, /onCloseAutoFocus=/);
  assert.match(details, /onClick=\{onCompare\}/);
});

test("확인된 단일 복구 요청에 거래 식별자와 실행 유형만 전달한다", async (t) => {
  const mockFetch = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
  const selection = { sessionId: "a".repeat(24), flow: "checkout_order" };
  const offer = { action: "release_full_cancel_claim", version: "b".repeat(64) };
  await view.executeRecovery(selection, offer);
  const [url, options] = mockFetch.mock.calls[0].arguments;
  assert.equal(url, "/api/admin/payments/nice/reconciliation/recover");
  assert.equal(options.method, "POST");
  assert.deepEqual(JSON.parse(options.body), { ...selection, ...offer });
  const details = readFileSync(new URL(`../${directory}/ReconciliationDetails.tsx`, import.meta.url), "utf8");
  assert.match(details, /recoveryEnabled && !demoReadOnly/);
  assert.match(details, /AlertDialogAction onClick=\{onRecover\}/);
});
