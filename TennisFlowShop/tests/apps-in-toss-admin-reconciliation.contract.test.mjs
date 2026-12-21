import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const helper = read("../app/api/admin/apps-in-toss/_lib/reconciliation.ts");
const route = read("../app/api/admin/apps-in-toss/reconciliation/route.ts");

const operations = read("../app/admin/operations/_components/OperationsClient.tsx");
const authenticatedFetcher = read("../lib/fetchers/authenticatedSWRFetcher.ts");
const runtimeIndexes = read("../lib/apps-in-toss-payments.indexes.ts");
const ensureIndexes = read("../scripts/db/ensure-runtime-indexes.mjs");
const checkIndexes = read("../scripts/db/check-runtime-indexes.mjs");

test("관리자 API는 인증 뒤 읽기 전용 GET만 제공한다", () => {
  assert.match(route, /export async function GET[\s\S]*requireAdmin\(req\)/);
  assert.doesNotMatch(route, /export async function (POST|PATCH|PUT|DELETE)/);
  assert.doesNotMatch(
    route,
    /toss-pay-client|executeAppsInTossPayment|finalizeAppsInTossPayment|refundAppsInToss/,
  );
});

test("분류기는 6종 우선순위와 5분 stale 정책을 고정한다", () => {
  assert.match(helper, /APPS_IN_TOSS_ADMIN_FINALIZATION_STALE_MS = 5 \* 60_000/);
  const priority = helper.slice(
    helper.indexOf("APPS_IN_TOSS_ATTENTION_PRIORITY"),
    helper.indexOf("const NEXT_ACTION"),
  );
  for (const type of [
    "state_inconsistent",
    "reconciliation_required",
    "compensation_refund_required",
    "execution_lease_expired",
    "refund_lease_expired",
    "finalization_stale",
  ])
    assert.match(priority, new RegExp(type));
  assert.match(helper, /state === "finalized" && !hasOrder/);
  assert.match(helper, /state !== "finalized" && hasOrder/);
  assert.match(
    helper,
    /state === "paid" && intent\.finalization\?\.failureCode != null && !hasOrder/,
  );
  assert.match(
    helper,
    /state === "executing" && \(!intent\.execution\?\.leaseUntil \|\| intent\.execution\.leaseUntil <= now\)/,
  );
  assert.match(
    helper,
    /state === "refunding" && \(!intent\.refund\?\.leaseUntil \|\| intent\.refund\.leaseUntil <= now\)/,
  );
  assert.match(
    helper,
    /intent\.updatedAt\.getTime\(\) <= now\.getTime\(\) - APPS_IN_TOSS_ADMIN_FINALIZATION_STALE_MS/,
  );
});

test("Mongo 후보 match, facet pagination과 집계를 사용하고 전체 문서 JS scan을 하지 않는다", () => {
  assert.match(route, /\{ \$match: base \}/);
  assert.match(route, /\$facet/);
  assert.match(route, /\$skip: \(page - 1\) \* limit/);
  assert.match(route, /\$limit: limit/);
  assert.match(route, /\$group/);
  assert.doesNotMatch(route, /find\(\{\}\)\.toArray|\.reduce\(/);
});

test("DTO는 snapshot만 명시적으로 직렬화하고 민감정보를 노출하지 않는다", () => {
  assert.match(route, /pricingSnapshot\?\.payableAmount/);
  assert.match(route, /itemSnapshot\) \? row\.itemSnapshot\[0\]/);
  assert.match(route, /maskPhone/);
  assert.match(route, /function maskEmail/);
  const serializer = route.slice(
    route.indexOf("function serialize"),
    route.indexOf("function emptySummary"),
  );
  for (const forbidden of [
    "payToken",
    "identityId",
    "orderNo",
    "refundNo",
    "transactionId",
    "approvalTime",
    "failureMessage",
  ])
    assert.doesNotMatch(serializer, new RegExp(forbidden));
  assert.doesNotMatch(route, /collection\(["']products|return intent|\.\.\.row/);
});

test("Operations 점검 카드는 인증된 조회의 건수와 미확정 상태를 구분한다", () => {
  const start = operations.indexOf('title: "Apps in Toss 결제 점검"');
  const end = operations.indexOf('title: "아카데미 상담"', start);

  assert.notEqual(start, -1, "Apps in Toss 결제 점검 항목을 찾지 못했습니다.");
  assert.notEqual(end, -1, "아카데미 상담 항목을 찾지 못했습니다.");

  const card = operations.slice(start, end);

  assert.match(
    operations,
    /import type \{ AppsInTossReconciliationResponse \} from "@\/types\/admin\/apps-in-toss-reconciliation"/,
  );
  assert.match(
    operations,
    /useSWR<AppsInTossReconciliationResponse>\(\s*"\/api\/admin\/apps-in-toss\/reconciliation\?issueType=all&environment=all&page=1&limit=1",\s*authenticatedSWRFetcher/,
  );
  assert.match(
    operations,
    /const\s*\{\s*data:\s*appsInTossReconciliation,\s*isLoading:\s*isAppsInTossLoading,\s*error:\s*appsInTossError\s*\}\s*=\s*useSWR<AppsInTossReconciliationResponse>/,
  );
  const request = authenticatedFetcher.match(/return fetch\(url,\s*\{([^}]+)\}\);/);
  assert.ok(request, "인증된 SWR 요청의 옵션을 찾지 못했습니다.");
  assert.match(request[1], /credentials:\s*"include"/);
  assert.doesNotMatch(request[1], /\b(?:method|body)\s*:/);

  assert.match(
    card,
    /count:\s*appsInTossError\s*\?\s*undefined\s*:\s*appsInTossReconciliation\?\.summary\.total\s*,/,
  );
  assert.match(
    card,
    /unavailable:\s*appsInTossError\s*\?\s*"조회 실패"\s*:\s*isAppsInTossLoading\s*\?\s*"조회 중"\s*:\s*"미조회"\s*,/,
  );
  const referenceList = operations.match(/referenceTasks\.map\(\(task\)\s*=>\s*\([\s\S]*?\)\)\}/);
  assert.ok(referenceList, "점검 항목을 표시하는 목록을 찾지 못했습니다.");
  assert.match(
    referenceList[0],
    /typeof task\.count === "number"\s*\?\s*dailySummaryValue\(task\.count\)\s*:\s*task\.unavailable\s*\?\?\s*operationCountStatus\s*\}/,
  );
  assert.match(
    operations,
    /const dailySummaryValue\s*=\s*\(value\?: number\)\s*=>\s*typeof value === "number"\s*\?\s*`\$\{value\.toLocaleString\("ko-KR"\)\}건`\s*:\s*"-";/,
  );
  assert.match(card, /href:\s*"\/admin\/operations\/apps-in-toss-reconciliation"/);
  assert.doesNotMatch(card, /\bonClick\s*:/);
  const linkBranch = referenceList[0].match(/"href" in task && task\.href\s*\?\s*\(([\s\S]*?)\)\s*:/);
  assert.ok(linkBranch, "점검 항목의 링크 분기를 찾지 못했습니다.");
  assert.match(linkBranch[1], /<Button\s+asChild[^>]*>\s*<Link href=\{task\.href\}>\{task\.action\}<\/Link>\s*<\/Button>/);
  assert.doesNotMatch(linkBranch[1], /\bonClick\s*=/);
});

test("신규 인덱스 2개는 runtime spec, ensure, check에 모두 일치한다", () => {
  for (const source of [runtimeIndexes, ensureIndexes, checkIndexes]) {
    assert.match(source, /apps_in_toss_payment_intents_state_updated_desc/);
    assert.match(source, /state: 1, updatedAt: -1/);
    assert.match(source, /apps_in_toss_payment_intents_state_refundLease_idx/);
    assert.match(source, /state: 1, "refund\.leaseUntil": 1/);
  }
});
