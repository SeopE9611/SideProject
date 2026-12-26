import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

// UI 콜백·공통 fetcher·서버 CSRF 검증기를 격리 실행한다. 실제 네트워크와 PG는 제공하지 않는다.
function loadSecurityTs(source, dependencies = {}, globals = {}) {
  const compiledModule = { exports: {} };
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  vm.runInNewContext(`(function(require,module,exports){${outputText}\n})`, { Headers, Request, Response, URL, ...globals })((id) => {
    assert.ok(Object.hasOwn(dependencies, id), `미지정 의존성: ${id}`);
    return dependencies[id];
  }, compiledModule, compiledModule.exports);
  return compiledModule.exports;
}
test("회원 신청 의도 변경은 정확한 배포 출처와 개발 루프백만 허용한다", () => {
  const source = read("app/features/stringing-applications/api/member-submission-intent.ts");
  const primary = "https://www.dokkaebitennis.com";
  const demo = "https://demo.dokkaebitennis.com";
  const preview = "https://tennisflow-fixture.vercel.app";
  const policy = (env) => loadSecurityTs(source, {
    mongodb: {},
    "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => true },
  }, { process: { env } }).isMemberIntentMutation;
  const production = policy({ NODE_ENV: "production", STRINGING_MEMBER_INTENTS_ORIGIN: primary });
  const request = (target, origin, hints = {}, contentType = "application/json") => new Request(`${target}/api/applications/stringing/intents`, {
    method: "POST",
    headers: {
      Host: new URL(target).host, "Content-Type": contentType,
      ...(origin !== null ? { Origin: origin } : {}), ...hints,
    },
  });
  assert.equal(production(request(primary, primary, {}, "application/json; charset=utf-8")), true);
  assert.equal(production(request("http://internal.invalid", primary, {
    "X-Forwarded-Host": "www.dokkaebitennis.com", "X-Forwarded-Proto": "https", "X-Forwarded-Port": "443",
  })), true);
  const negative = [
    [primary, demo],
    [primary, preview],
    [primary, null],
    [primary, "null"],
    [primary, "https://www.dokkaebitennis.com/path"],
    [primary, "http://www.dokkaebitennis.com"],
    [primary, "https://www.dokkaebitennis.com:444"],
    [primary, "ftp://www.dokkaebitennis.com"],
    [primary, "https://dokkaebitennis.com"],
    [primary, `${primary}, ${demo}`],
    [primary, "http://localhost:4319"],
    [primary, "http://127.0.0.1:4319"],
    [primary, primary, { Host: "evil.invalid" }],
    ["http://internal.invalid", primary, { Host: "www.dokkaebitennis.com" }],
    [primary, "https://evil.invalid", { Host: "evil.invalid", "X-Forwarded-Host": "evil.invalid", "X-Forwarded-Proto": "https" }],
    [primary, primary, { "X-Forwarded-Host": "www.dokkaebitennis.com, evil.invalid" }],
    [primary, primary, { "X-Forwarded-Proto": "https, http" }],
    [primary, primary, { "X-Forwarded-Port": "443, 80" }],
    [primary, primary, {}, "text/plain"],
  ];
  for (const args of negative) assert.equal(production(request(...args)), false, JSON.stringify(args));

  const demoPolicy = policy({ NODE_ENV: "production", STRINGING_MEMBER_INTENTS_ORIGIN: demo });
  assert.equal(demoPolicy(request(demo, demo)), true);
  assert.equal(demoPolicy(request(demo, primary)), false);
  const previewPolicy = policy({ NODE_ENV: "production", VERCEL_ENV: "preview",
    STRINGING_MEMBER_INTENTS_ORIGIN: primary, VERCEL_URL: new URL(preview).host });
  assert.equal(previewPolicy(request(preview, preview)), true);
  assert.equal(previewPolicy(request(preview, primary)), false);
  assert.equal(previewPolicy(request("https://arbitrary.vercel.app", "https://arbitrary.vercel.app")), false);
  assert.equal(policy({ NODE_ENV: "production" })(request(primary, primary)), false);
  for (const unsafe of ["https://localhost", "https://127.0.0.1", "https://*.vercel.app", `${primary}/path`]) {
    assert.equal(policy({ NODE_ENV: "production", STRINGING_MEMBER_INTENTS_ORIGIN: unsafe })(
      request(unsafe, unsafe)), false);
  }

  const dev = policy({ NODE_ENV: "development" });
  const local = "http://localhost:4319";
  const numeric = "http://127.0.0.1:4319";
  assert.equal(dev(request(local, local)), true);
  assert.equal(dev(request(local, numeric, { Host: "127.0.0.1:4319", "X-Forwarded-Host": "127.0.0.1:4319" })), true);
  assert.equal(dev(request(local, numeric)), false);
  assert.equal(dev(request(local, numeric, { Host: "127.0.0.1:4319", "X-Forwarded-Host": "untrusted.invalid" })), false);
  assert.equal(dev(request(local, "http://127.0.0.1:4320", { Host: "127.0.0.1:4320" })), false);
  assert.equal(dev(request(primary, primary)), false);
});

function niceSyncSecurityFixture(options = {}) {
  const origin = "https://synthetic.invalid";
  const clientToken = options.clientToken ?? "synthetic-csrf";
  const serverToken = options.serverToken ?? clientToken;
  const csrfKeys = loadSecurityTs(read("lib/admin/adminCsrf.ts"));
  const csrf = loadSecurityTs(read("lib/admin/verifyAdminCsrf.ts"), {
    "next/server": { NextResponse: Response },
    "@/lib/admin/adminCsrf": csrfKeys,
    "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: () => null },
  }, { process: { env: { ADMIN_CSRF_ORIGIN_ALLOWLIST: origin } } });
  const calls = { requests: 0, syncs: 0, refreshes: 0, cacheRefreshes: 0, success: [], errors: [], loading: [] };
  const route = loadSecurityTs(read("app/api/payments/nice/sync/[orderId]/route.ts"), {
    "@/lib/admin.guard": { requireAdmin: async () => ({ ok: true }) },
    "@/lib/admin/verifyAdminCsrf": csrf,
    "@/lib/payments/nice/syncOrder": { syncNicePaymentByOrderId: async (id) => {
      assert.equal(id, "synthetic-order");
      calls.syncs++;
      return Response.json(options.payload ?? { success: true }, { status: options.status ?? 200 });
    } },
  });
  const fetcher = loadSecurityTs(read("lib/admin/adminFetcher.ts"), { "@/lib/admin/adminCsrf": csrfKeys }, {
    document: { cookie: clientToken ? `${csrfKeys.ADMIN_CSRF_COOKIE_KEY}=${clientToken}` : "" },
    fetch: async (path, init) => {
      calls.requests++;
      assert.equal(path, "/api/payments/nice/sync/synthetic-order");
      assert.equal(init.method, "POST");
      assert.equal(init.credentials, "include");
      assert.equal(init.headers.get(csrfKeys.ADMIN_CSRF_HEADER_KEY), clientToken || null);
      const headers = new Headers(init.headers);
      headers.set("origin", options.origin ?? origin);
      if (serverToken) headers.set("cookie", `${csrfKeys.ADMIN_CSRF_COOKIE_KEY}=${serverToken}`);
      return route.POST(new Request(`${origin}${path}`, { ...init, headers }), { params: Promise.resolve({ orderId: "synthetic-order" }) });
    },
  });
  const file = ts.createSourceFile("OrderDetailClient.tsx", read("app/features/orders/components/OrderDetailClient.tsx"), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  let callback;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === "handleNiceSync") callback = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.ok(callback, "실제 handleNiceSync 콜백을 검증해야 합니다.");
  const handler = loadSecurityTs(`export const run = ${callback.getText(file)};`, {}, {
    adminMutator: fetcher.adminMutator,
    readOnly: options.readOnly ?? false,
    orderDetail: options.missingOrder ? null : { _id: "synthetic-order" },
    isSyncingNice: options.isSyncingNice ?? false,
    setIsSyncingNice: (value) => calls.loading.push(value),
    mutateOrder: async () => { calls.refreshes++; },
    mutateGlobal: async (predicate) => {
      assert.equal(predicate("/api/orders/synthetic-order"), true);
      assert.equal(predicate("/api/admin/operations?limit=20"), true);
      assert.equal(predicate("/api/products"), false);
      calls.cacheRefreshes++;
    },
    showSuccessToast: (message) => calls.success.push(message),
    showErrorToast: (message) => calls.errors.push(message),
  });
  return { calls, run: handler.run };
}

test("주문 PG 재동기화는 adminMutator로 CSRF를 전달하고 기존 성공 처리를 유지한다", async () => {
  const { calls, run } = niceSyncSecurityFixture();
  await run();
  assert.equal(calls.requests, 1);
  assert.equal(calls.syncs, 1);
  assert.equal(calls.refreshes, 1);
  assert.equal(calls.cacheRefreshes, 1);
  assert.deepEqual(calls.success, ["PG 결제 상태를 확인했습니다."]);
  assert.deepEqual(calls.errors, []);
  assert.deepEqual(calls.loading, [true, false]);
  const sync = read("lib/payments/nice/syncOrder.ts");
  assert.ok(sync.includes("getNicePaymentByTid"));
  assert.doesNotMatch(sync, /cancelNicePaymentByTid|approveNicePaymentByTid/);
});
for (const options of [{ clientToken: "" }, { serverToken: "mismatch" }, { origin: "https://untrusted.invalid" }]) {
  test(`주문 PG 재동기화의 CSRF 실패는 조회 전에 차단한다: ${JSON.stringify(options)}`, async () => {
    const { calls, run } = niceSyncSecurityFixture(options);
    await run();
    assert.equal(calls.syncs, 0);
    assert.equal(calls.refreshes, 0);
    assert.equal(calls.cacheRefreshes, 0);
    assert.deepEqual(calls.success, []);
    assert.deepEqual(calls.errors, ["Forbidden"]);
    assert.deepEqual(calls.loading, [true, false]);
  });
}
for (const options of [{ status: 502, payload: { error: "모의 조회 오류" } }, { status: 200, payload: { success: false, error: "모의 동기화 실패" } }]) {
  test(`주문 PG 재동기화의 HTTP·업무 실패는 오류 토스트와 로딩 해제를 유지한다: ${options.status}`, async () => {
    const { calls, run } = niceSyncSecurityFixture(options);
    await run();
    assert.equal(calls.syncs, 1);
    assert.equal(calls.refreshes, 0);
    assert.equal(calls.cacheRefreshes, 0);
    assert.deepEqual(calls.success, []);
    assert.deepEqual(calls.errors, [options.payload.error]);
    assert.deepEqual(calls.loading, [true, false]);
  });
}
for (const options of [{ readOnly: true }, { isSyncingNice: true }, { missingOrder: true }]) {
  test(`주문 PG 재동기화의 읽기 전용·중복·주문 없음 차단을 유지한다: ${JSON.stringify(options)}`, async () => {
    const { calls, run } = niceSyncSecurityFixture(options);
    await run();
    assert.equal(calls.requests, 0);
    assert.deepEqual(calls.loading, []);
    assert.deepEqual(calls.errors, []);
  });
}

function stringingNiceSyncFixture(response) {
  const path = "app/features/stringing-applications/components/StringingApplicationDetailClient.tsx";
  const file = ts.createSourceFile(path, read(path), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const helpers = file.statements.filter((node) => ts.isFunctionDeclaration(node) &&
    ["getNiceLookupStatusLabel", "getNiceSyncFailure"].includes(node.name?.text));
  const component = file.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "AdminStringingNiceSync");
  const callback = component.body.statements.filter(ts.isVariableStatement)
    .flatMap((node) => [...node.declarationList.declarations])
    .find((node) => node.name.getText(file) === "handleNiceSync");
  const labels = loadSecurityTs(read("lib/status-labels/base.ts"));
  const csrfKeys = loadSecurityTs(read("lib/admin/adminCsrf.ts"));
  const calls = { requests: 0, refreshes: 0, result: null };
  const requestRef = { current: null };
  const fetcher = loadSecurityTs(read("lib/admin/adminFetcher.ts"), { "@/lib/admin/adminCsrf": csrfKeys }, {
    fetch: async (path, init) => {
      calls.requests++;
      assert.equal(path, "/api/applications/stringing/synthetic/payment-sync");
      assert.equal(init.method, "POST");
      assert.equal(init.credentials, "include");
      return response();
    },
  });
  const { run } = loadSecurityTs(
    `${helpers.map((node) => node.getText(file)).join("\n")}\nexport const run = ${callback.initializer.getText(file)};`, {}, {
      ...labels, ...fetcher, TypeError, AbortController, requestRef, applicationId: "synthetic",
      setIsSyncingNice: () => {},
      setResult: (value) => { calls.result = value; },
      mutate: async () => { calls.refreshes++; },
    },
  );
  return { run, calls, requestRef };
}

test("교체서비스 PG 조회 전용은 PG 상태만 안내하고 동기화 성공만 신청서를 갱신한다", async () => {
  for (const [pgStatus, label] of [["paid", "결제완료"], ["ready", "결제대기"], ["partialcanceled", "부분취소"], ["unrecognized", "확인 필요"]]) {
    const { run, calls } = stringingNiceSyncFixture(() => Response.json({ success: true, code: "PAYMENT_LOOKUP_ONLY", pgStatus }));
    await run();
    assert.equal(calls.result.title, `PG 거래 조회 완료 · ${label}`);
    assert.match(calls.result.description, /승인 반영과 환불 후처리는 실행하지 않았습니다/);
    assert.equal(calls.refreshes, 0);
  }
  const fixture = stringingNiceSyncFixture(() => Response.json({ success: true }));
  await fixture.run();
  assert.equal(fixture.calls.result.title, "결제 상태 동기화 완료");
  assert.equal(fixture.calls.refreshes, 1);
});

test("교체서비스 PG 오류는 구조화된 코드와 HTTP 상태로 구분한다", async () => {
  for (const [status, code, title] of [
    [409, "PAYMENT_CHECK_REQUIRED", "PG 결제 확인 필요"],
    [200, "PAYMENT_CHECK_REQUIRED", "PG 결제 확인 필요"],
    [401, undefined, "관리자 로그인 필요"],
    [403, "FORBIDDEN", "관리자 권한 확인 필요"],
    [403, undefined, "요청 권한 또는 보안 검증 오류"],
    [502, undefined, "PG 요청 실패"],
  ]) {
    const { run, calls } = stringingNiceSyncFixture(() => Response.json({
      success: false, code, error: "고객용 오류",
    }, { status }));
    await run();
    assert.equal(calls.result.title, title);
    assert.doesNotMatch(calls.result.description, /고객용 오류|결제실패/);
    if (code === "PAYMENT_CHECK_REQUIRED") assert.match(calls.result.description, /승인 여부가 확인되기 전까지 작업을 진행하지/);
    assert.equal(calls.refreshes, 0);
  }
  const { run, calls } = stringingNiceSyncFixture(() => { throw new TypeError("fetch failed"); });
  await run();
  assert.match(calls.result.description, /네트워크 연결/);
});

test("교체서비스 PG 조회 중 중복 요청과 화면 이탈 후 결과 표시를 막는다", async () => {
  let respond;
  const { run, calls, requestRef } = stringingNiceSyncFixture(() => new Promise((resolve) => { respond = resolve; }));
  const pending = run();
  await run();
  assert.equal(calls.requests, 1);
  requestRef.current.abort();
  respond(Response.json({ success: true }));
  await pending;
  assert.equal(calls.result, null);
  assert.equal(calls.refreshes, 0);
});

test("보안 계약: CSRF 실패, Origin 불일치, 토큰 오류, 재전송(멱등성) 케이스를 강제한다", () => {
  const verifyAdminCsrf = read("lib/admin/verifyAdminCsrf.ts");
  const adminGuard = read("lib/admin.guard.ts");
  const packageOrders = read("app/api/packages/orders/route.ts");

  // 단일 표준 키 계약: 서버/클라이언트 모두 공통 상수를 사용한다.
  const adminFetcher = read("lib/admin/adminFetcher.ts");
  const adminCsrf = read("lib/admin/adminCsrf.ts");
  assert.ok(adminCsrf.includes('export const ADMIN_CSRF_COOKIE_KEY = "adminCsrfToken";'));
  assert.ok(adminCsrf.includes('export const ADMIN_CSRF_HEADER_KEY = "x-admin-csrf-token";'));
  assert.ok(verifyAdminCsrf.includes("ADMIN_CSRF_COOKIE_KEY"));
  assert.ok(verifyAdminCsrf.includes("ADMIN_CSRF_HEADER_KEY"));
  assert.ok(adminFetcher.includes("ADMIN_CSRF_COOKIE_KEY"));
  assert.ok(adminFetcher.includes("ADMIN_CSRF_HEADER_KEY"));
  // CSRF 실패 + Origin allowlist 불일치 시 403
  assert.ok(verifyAdminCsrf.includes("if (!requestOrigin || !originAllowlist.has(requestOrigin))"));
  assert.ok(verifyAdminCsrf.includes("if (!headerToken || !cookieToken)"));
  assert.ok(verifyAdminCsrf.includes("if (headerToken !== cookieToken)"));
  assert.ok(verifyAdminCsrf.includes("return { ok: true };"));
  assert.ok(
    verifyAdminCsrf.includes(
      'return NextResponse.json({ message: "Forbidden" }, { status: 403 });',
    ),
  );
  assert.ok(verifyAdminCsrf.includes("return { ok: false, res: forbiddenResponse() };"));

  // 잘못된/만료 토큰은 401, 관리자 아님은 403
  assert.ok(adminGuard.includes("if (!at) return null;"));
  assert.ok(adminGuard.includes("if (!payload) return { ok: false, res: authError(401) };"));
  assert.ok(adminGuard.includes("payloadRaw = verifyAccessToken(at);"));
  assert.ok(
    adminGuard.includes("if (!parsedPayload || !ObjectId.isValid(parsedPayload.sub)) return null;"),
  );
  assert.ok(adminGuard.includes("return { ok: false, res: authError(401) };"));
  assert.ok(adminGuard.includes("if (!admin) {"));
  assert.ok(adminGuard.includes("return { ok: false, res: authError(403) };"));

  // 재전송 멱등성: Idempotency-Key로 기존 주문 재사용
  assert.ok(packageOrders.includes('const idem = req.headers.get("Idempotency-Key") || "";'));
  assert.ok(packageOrders.includes('"meta.idemKey": idem'));
  assert.ok(packageOrders.includes("reused: true"));
});

test("관리자 결제 동기화/정산 변경 API는 표준 CSRF 검증을 사용한다", () => {
  const adminNiceOrderSync = read("app/api/admin/payments/nice/sync/[orderId]/route.ts");
  const niceOrderSync = read("app/api/payments/nice/sync/[orderId]/route.ts");
  const niceRentalSync = read("app/api/payments/nice/rental/sync/[rentalId]/route.ts");
  const nicePackageSync = read("app/api/payments/nice/package/sync/[packageOrderId]/route.ts");
  const settlementMonth = read("app/api/settlements/[yyyymm]/route.ts");
  const settlementBulkDelete = read("app/api/settlements/bulk-delete/route.ts");
  const nicePrepare = read("app/api/payments/nice/prepare/route.ts");
  const niceReturn = read("app/api/payments/nice/return/route.ts");
  const niceRentalPrepare = read("app/api/payments/nice/rental/prepare/route.ts");
  const niceRentalReturn = read("app/api/payments/nice/rental/return/route.ts");
  const nicePackagePrepare = read("app/api/payments/nice/package/prepare/route.ts");
  const nicePackageReturn = read("app/api/payments/nice/package/return/route.ts");

  for (const [label, src] of [
    ["admin nice order sync", adminNiceOrderSync],
    ["nice order sync", niceOrderSync],
    ["nice rental sync", niceRentalSync],
    ["nice package sync", nicePackageSync],
    ["settlement month", settlementMonth],
    ["settlement bulk delete", settlementBulkDelete],
  ]) {
    assert.ok(src.includes("requireAdmin("), `${label}: 관리자 표준 인증을 사용해야 합니다.`);
    assert.ok(src.includes("verifyAdminCsrf("), `${label}: 관리자 CSRF 검증을 사용해야 합니다.`);
  }

  assert.ok(!settlementMonth.includes(".startsWith(allow)"));
  assert.ok(!settlementBulkDelete.includes(".startsWith(allow)"));

  for (const [label, src] of [
    ["nice prepare", nicePrepare],
    ["nice return", niceReturn],
    ["nice rental prepare", niceRentalPrepare],
    ["nice rental return", niceRentalReturn],
    ["nice package prepare", nicePackagePrepare],
    ["nice package return", nicePackageReturn],
  ]) {
    assert.ok(
      !src.includes("verifyAdminCsrf("),
      `${label}: 고객/PG 플로우에 관리자 CSRF를 요구하면 안 됩니다.`,
    );
  }
});

test("운영 카운트 계약: 배송완료 주문은 terminal 제외가 아니라 구매확정 대기 모니터링 대상으로 유지한다", () => {
  const flowStatus = read("lib/status/flow-status.ts");
  const operationCounts = read("app/api/admin/_lib/adminOperationCounts.ts");
  const operationsGetHandler = read("app/api/admin/operations/lib/operationsGetHandler.ts");
  const nextActionGuidance = read("lib/admin/next-action-guidance.ts");
  const stringingConfirm = read("app/api/applications/stringing/[id]/confirm/route.ts");
  const orderConfirm = read("app/api/orders/[id]/confirm/route.ts");
  const orderRoute = read("app/api/orders/[id]/route.ts");
  const stringingHandlers = read("app/features/stringing-applications/api/handlers.ts");
  const orderList = read("app/mypage/tabs/OrderList.tsx");
  const activityFeed = read("app/mypage/tabs/ActivityFeed.tsx");
  const transactionFlowList = read("app/mypage/tabs/TransactionFlowList.tsx");
  const activityRoute = read("app/api/mypage/activity/route.ts");
  const activityCounts = read("app/api/mypage/activity/counts/route.ts");
  const summaryRoute = read("app/api/mypage/summary/route.ts");
  const activityTodo = read("lib/mypage/activity-todo.ts");

  assert.ok(flowStatus.includes("export const normalizeStatusText = (status?: unknown) =>"));
  assert.ok(
    flowStatus.includes(
      'export const ORDER_DELIVERED_MONITORING_VALUES = ["배송완료", "delivered"] as const;',
    ),
  );

  const flowTerminalBlocks = [
    "ORDER_CONFIRMED_TERMINAL_VALUES",
    "ORDER_CANCELED_TERMINAL_VALUES",
    "ORDER_REFUNDED_TERMINAL_VALUES",
  ];
  for (const blockName of flowTerminalBlocks) {
    const blockMatch = flowStatus.match(
      new RegExp(`export const ${blockName} = \\[([\\s\\S]*?)\\] as const;`),
    );
    assert.ok(blockMatch, `${blockName} 상수를 찾아야 합니다.`);
    assert.ok(
      !blockMatch[1].includes('"배송완료"'),
      `${blockName}: 배송완료는 terminal이 아니어야 합니다.`,
    );
    assert.ok(
      !blockMatch[1].includes('"delivered"'),
      `${blockName}: delivered는 terminal이 아니어야 합니다.`,
    );
  }
  assert.ok(flowStatus.includes('"구매확정"'));
  assert.ok(flowStatus.includes('"confirmed"'));
  assert.ok(flowStatus.includes('"purchase_confirmed"'));
  assert.ok(flowStatus.includes('"work_done"'));
  assert.ok(flowStatus.includes('"반납완료"'));

  const terminalValuesMatch = operationCounts.match(
    /const TERMINAL_STATUS_VALUES = \[([\s\S]*?)\];/,
  );
  assert.ok(terminalValuesMatch, "TERMINAL_STATUS_VALUES 상수를 찾아야 합니다.");

  const terminalValuesBody = terminalValuesMatch[1];
  assert.ok(!terminalValuesBody.includes('"배송완료"'));
  assert.ok(!terminalValuesBody.includes('"delivered"'));
  assert.ok(terminalValuesBody.includes("...ORDER_CONFIRMED_TERMINAL_VALUES"));
  assert.ok(terminalValuesBody.includes("...ORDER_CANCELED_TERMINAL_VALUES"));
  assert.ok(terminalValuesBody.includes("...ORDER_REFUNDED_TERMINAL_VALUES"));
  assert.ok(operationCounts.includes("ORDER_DELIVERED_MONITORING_VALUES"));
  assert.ok(operationCounts.includes("...ORDER_DELIVERED_MONITORING_VALUES"));

  const orderTerminalMatch = operationsGetHandler.match(
    /function isOrderTerminalStatus[\s\S]*?function isClosedForNicePaymentSync/,
  );
  assert.ok(orderTerminalMatch, "isOrderTerminalStatus helper를 찾아야 합니다.");
  assert.ok(orderTerminalMatch[0].includes("isSharedOrderTerminalStatus(status)"));
  assert.ok(!orderTerminalMatch[0].includes("delivered"));
  assert.ok(!orderTerminalMatch[0].includes("배송완료"));
  assert.ok(operationsGetHandler.includes("isStringingCompletedStatus"));
  assert.ok(operationsGetHandler.includes("isStringingCanceledStatus"));
  assert.match(operationsGetHandler, /if \(item\.kind === "rental"\) return isRentalWorkTerminal\(item\);/);
  const rentalTerminalMatch = nextActionGuidance.match(
    /export function isRentalWorkTerminal\([^)]*\)\s*\{([^}]+)\}/,
  );
  assert.ok(rentalTerminalMatch, "공통 대여 종료 판정 함수를 찾아야 합니다.");
  assert.match(rentalTerminalMatch[1], /isRentalReturnedStatus\(item\.statusLabel\)/);

  for (const [label, src] of [
    ["mypage OrderList", orderList],
    ["mypage ActivityFeed", activityFeed],
    ["mypage TransactionFlowList", transactionFlowList],
  ]) {
    assert.ok(
      src.includes('from "@/lib/status/flow-status"'),
      `${label}: 고객 화면은 공통 상태 유틸을 import해야 합니다.`,
    );
  }

  assert.ok(orderList.includes("isOrderDeliveredStatus(order.status)"));
  assert.ok(orderList.includes("isOrderConfirmedStatus(order.status)"));
  assert.ok(activityFeed.includes("isOrderDeliveredStatus(status)"));
  assert.ok(activityFeed.includes("isOrderConfirmedStatus(status)"));
  assert.ok(activityFeed.includes("isStringingCompletedStatus(app.status)"));
  assert.ok(activityFeed.includes("isRentalReturnedStatus(s)"));
  assert.ok(transactionFlowList.includes("isOrderDeliveredStatus(g.order?.status)"));
  assert.ok(transactionFlowList.includes("isOrderConfirmedStatus(g.order?.status)"));

  for (const [label, src] of [
    ["mypage activity route", activityRoute],
    ["mypage activity counts", activityCounts],
    ["mypage summary", summaryRoute],
  ]) {
    assert.ok(
      src.includes("isOrderConfirmedStatus"),
      `${label}: 리뷰 가능 주문 판정은 공통 구매확정 유틸을 사용해야 합니다.`,
    );
  }

  assert.ok(activityTodo.includes("isOrderConfirmedStatus(params.status)"));
  assert.ok(activityTodo.includes("isOrderDeliveredStatus(params.status)"));
  assert.ok(activityTodo.includes("isStringingCompletedStatus(app.status)"));
  assert.ok(activityTodo.includes("isRentalReturnedStatus(params.status)"));

  for (const [label, src] of [
    ["stringing confirm", stringingConfirm],
    ["order confirm", orderConfirm],
  ]) {
    assert.ok(
      src.includes('from "@/lib/status/flow-status"'),
      `${label}: 공통 상태 유틸을 import해야 합니다.`,
    );
    assert.ok(
      src.includes("isOrderConfirmedStatus"),
      `${label}: 주문 구매확정 판정은 공통 유틸을 사용해야 합니다.`,
    );
    assert.ok(
      !src.includes('status === "구매확정"'),
      `${label}: 구매확정 직접 비교를 두면 안 됩니다.`,
    );
    assert.ok(
      !src.includes("const normalizeStatusText ="),
      `${label}: 로컬 normalize helper를 두면 안 됩니다.`,
    );
    assert.ok(
      !src.includes("const isStringingCompletedStatus ="),
      `${label}: 로컬 완료 helper를 두면 안 됩니다.`,
    );
    assert.ok(
      !src.includes("const isStringingCanceledStatus ="),
      `${label}: 로컬 취소 helper를 두면 안 됩니다.`,
    );
  }

  assert.ok(orderRoute.includes("isOrderConfirmedStatus(existing.status)"));
  assert.ok(orderRoute.includes("isOrderCanceledStatus(existing.status)"));
  assert.ok(!orderRoute.includes('existing.status === "구매확정"'));
  assert.ok(!orderRoute.includes('existing.status === "취소"'));
  assert.ok(stringingHandlers.includes("isStringingCompletedStatus(appDoc.status)"));
  assert.ok(stringingHandlers.includes("isStringingCanceledStatus(appDoc.status)"));
  assert.ok(!stringingHandlers.includes('appDoc.status === "교체완료"'));
  assert.ok(!stringingHandlers.includes('appDoc.status === "취소"'));
});

function cancelApprovalSecurityFixture(options = {}) {
  const origin = "https://synthetic.invalid";
  const orderId = "507f1f77bcf86cd799439011";
  const keys = loadSecurityTs(read("lib/admin/adminCsrf.ts"));
  const demoBlock = () => options.demo ? new Response("Demo read only", { status: 403 }) : null;
  const csrf = loadSecurityTs(read("lib/admin/verifyAdminCsrf.ts"), {
    "next/server": { NextResponse: Response },
    "@/lib/admin/adminCsrf": keys,
    "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: demoBlock },
  }, { process: { env: { ADMIN_CSRF_ORIGIN_ALLOWLIST: origin } } });
  const calls = { reads: 0, writes: 0, pg: 0 };
  const unexpectedWrite = () => { calls.writes++; assert.fail("예상하지 않은 업무 쓰기"); };
  const unexpectedPg = () => { calls.pg++; assert.fail("예상하지 않은 PG 호출"); };
  const db = {
    collection: () => ({
      findOne: async () => { calls.reads++; return null; },
      updateOne: unexpectedWrite,
    }),
  };
  const route = loadSecurityTs(read("app/api/orders/[id]/cancel-approve/route.ts"), {
    "node:crypto": {}, jsonwebtoken: {},
    mongodb: { ObjectId: class {
      static isValid(value) { return value === orderId; }
    } },
    "next/server": { NextResponse: Response },
    "next/headers": { cookies: async () => ({
      get: (name) => name === "accessToken" && options.role !== null ? { value: "fixture" } : undefined,
    }) },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => db, startSession: unexpectedWrite }) },
    "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: orderId, role: options.role ?? "admin" }) },
    "@/lib/admin/verifyAdminCsrf": csrf,
    "@/lib/admin/portfolio-demo-readonly.server": { getPortfolioDemoAdminMutationBlock: demoBlock },
    "@/lib/payments/nice/server": { getNicePaymentByTid: unexpectedPg, cancelNicePaymentByTid: unexpectedPg },
    "@/lib/product-stock-audit": {}, "@/lib/orders/cancel-write-guard": {},
    "@/lib/admin/appendAdminAudit": {}, "@/lib/orders/cancel-finalization": {},
    "@/lib/orders/cancel-refund-policy": {}, "@/lib/passes.service": {},
    "@/lib/points.service": {}, "@/lib/risk/recordCancelRefundSignal": {},
  }, { process: { env: {} } });
  const run = async () => {
    const headers = new Headers();
    if (options.origin !== null) headers.set("origin", options.origin ?? origin);
    if (options.header !== null) headers.set(keys.ADMIN_CSRF_HEADER_KEY, options.header ?? "fixture");
    if (options.cookie !== null) headers.set("cookie", `${keys.ADMIN_CSRF_COOKIE_KEY}=${options.cookie ?? "fixture"}`);
    return route.POST(new Request(`${origin}/api/orders/${orderId}/cancel-approve`, { method: "POST", headers }), {
      params: Promise.resolve({ id: orderId }),
    });
  };
  return { calls, run };
}

for (const [label, options, status] of [
  ["정상 관리자", {}, 404],
  ["헤더 누락", { header: null }, 403],
  ["쿠키 누락", { cookie: null }, 403],
  ["토큰 불일치", { header: "different" }, 403],
  ["허용되지 않은 Origin", { origin: "https://untrusted.invalid" }, 403],
  ["Origin 누락", { origin: null }, 403],
  ["비관리자", { role: "user" }, 403],
  ["미인증", { role: null }, 401],
  ["데모 변경", { demo: true }, 403],
]) {
  test(`주문 취소 승인 접근 계약: ${label}`, async () => {
    const { calls, run } = cancelApprovalSecurityFixture(options);
    const response = await run();
    assert.equal(response.status, status);
    assert.deepEqual(calls, { reads: status === 404 ? 1 : 0, writes: 0, pg: 0 });
  });
}

function cancelApprovalClientFixture(name, callbackName, response) {
  const source = ts.createSourceFile(name, read(`app/features/orders/components/${name}.tsx`), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  let callback;
  let formatter;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === callbackName) callback = node.initializer;
    if (ts.isFunctionDeclaration(node) && node.name?.text === "getCancelApproveErrorMessage") formatter = node;
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(callback && formatter);
  const calls = { request: 0, refresh: 0, completed: 0, success: [], errors: [], loading: [] };
  const keys = loadSecurityTs(read("lib/admin/adminCsrf.ts"));
  const fetcher = loadSecurityTs(read("lib/admin/adminFetcher.ts"), { "@/lib/admin/adminCsrf": keys }, {
    Error,
    document: { cookie: `${keys.ADMIN_CSRF_COOKIE_KEY}=fixture` },
    fetch: async (path, init) => {
      calls.request++;
      assert.equal(path, "/api/orders/fixture-order/cancel-approve");
      assert.equal(init.method, "POST");
      assert.equal(init.credentials, "include");
      assert.equal(init.headers.get("content-type"), "application/json");
      assert.equal(init.headers.get(keys.ADMIN_CSRF_HEADER_KEY), "fixture");
      assert.deepEqual(JSON.parse(init.body), { reasonCode: "기타", reasonText: "합성 사유", force: true });
      return response();
    },
  });
  const refresh = async () => { calls.refresh++; };
  const onLoading = (value) => calls.loading.push(value);
  const { run } = loadSecurityTs(`${formatter.getText(source)}\nexport const run = ${callback.getText(source)};`, {}, {
    ...fetcher, Error,
    readOnly: false, orderId: "fixture-order", isCancelableByPolicy: true,
    orderDetail: { cancelRequest: { reasonCode: "기타", reasonText: "합성 사유" } },
    isForceCancelRequired: true, forceRequired: true, selectedReason: "기타", detail: "합성 사유",
    setLoading: onLoading, setIsProcessingCancelRequest: onLoading,
    mutate: refresh, mutateOrder: refresh, mutateHistory: refresh,
    setLocalStatus: () => { calls.completed++; }, setOpen: () => { calls.completed++; },
    onCancelSuccess: async () => { calls.completed++; },
    window: { dispatchEvent: () => {} }, Event,
    showSuccessToast: (message) => calls.success.push(message),
    showErrorToast: (message) => calls.errors.push(message),
    console: { error: () => {} },
  });
  return { calls, run };
}

for (const [name, callback] of [
  ["OrderDetailClient", "handleApproveCancelRequest"],
  ["AdminCancelOrderDialog", "handleSubmit"],
]) {
  for (const [label, response, error] of [
    ["성공", () => Response.json({ ok: true }), null],
    ["표준 차단", () => new Response("Forbidden", { status: 403 }), /Forbidden/],
    ["강제 취소 확인", () => new Response("관리자 강제 취소 확인이 필요합니다.", { status: 409 }), /강제 취소 확인/],
    ["NICE 조치 안내", () => Response.json({
      ok: false, errorCode: "NICE_UNSETTLED_AMOUNT_SHORTAGE",
      adminGuide: { nextActions: ["입금 후 재확인"], diagnostics: { resultCode: "2026" } },
    }, { status: 409 }), /NICE 미정산금액 부족.*입금 후/],
    ["구조화 오류", () => Response.json({ errorCode: "FIXTURE", detail: "상세 정보" }, { status: 409 }), /상세 정보/],
    ["업무 실패", () => Response.json({ ok: false, message: "합성 취소 실패" }), /합성 취소 실패/],
  ]) {
    test(`${name} 취소 승인 요청·응답 계약: ${label}`, async () => {
      const { calls, run } = cancelApprovalClientFixture(name, callback, response);
      await run();
      assert.equal(calls.request, 1);
      assert.deepEqual(calls.loading, [true, false]);
      if (error) {
        assert.equal(calls.errors.length, 1);
        assert.match(calls.errors[0], error);
        assert.equal(calls.success.length, 0);
        assert.equal(calls.refresh, 0);
        assert.equal(calls.completed, 0);
      } else {
        assert.equal(calls.success.length, 1);
        assert.equal(calls.errors.length, 0);
        assert.equal(calls.refresh, name === "OrderDetailClient" ? 2 : 4);
        assert.equal(calls.completed, name === "OrderDetailClient" ? 1 : 2);
      }
    });
  }
}
