import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const read = (path) => fs.readFileSync(path, "utf8");

test("single 신청은 패키지 미사용 시 보유 스트링 장착비와 일반 결제수단을 유지한다", () => {
  const page = read("app/services/apply/page.tsx");
  const payment = read(
    "app/features/stringing-applications/components/apply-shared/PaymentInfoSection.tsx",
  );
  const submitCore = read("app/features/stringing-applications/api/submit-core.ts");

  assert.match(page, /mode === "single" && !isOrderBased && !isRentalBased/);
  assert.match(page, /CUSTOM_STRING_MOUNTING_FEE \* Math\.max\(1, requiredPassCount\)/);
  assert.match(payment, /value="bank_transfer"/);
  assert.match(payment, /value="nicepay"/);
  assert.match(submitCore, /serviceFeeBeforeRaw[\s\S]*calcStringingTotal\(db, stringTypes\)/);
  assert.match(submitCore, /paymentStatus: standalonePaymentInfo\.status/);
});

test("single 신청 NicePay는 신청서 금액을 검증하고 결제 완료 상태를 기록한다", () => {
  const prepare = read("app/api/payments/nice/stringing/prepare/route.ts");
  const returned = read("app/api/payments/nice/stringing/return/route.ts");
  const attempt = read("lib/payments/nice/stringing-attempt.ts");

  assert.match(attempt, /app\.paymentMethod === "nicepay"/);
  assert.match(attempt, /flowType: "stringing_application"/);
  assert.match(prepare, /canStartStringingNiceAttempt\(application\)/);
  assert.match(returned, /application\.totalPrice !== attempt\.amount/);
  assert.match(returned, /paymentStatus: "결제완료"/);
  assert.match(returned, /servicePaid: true/);
  assert.doesNotMatch(returned, /niceAuthRaw|niceApprovedRaw/);
});

test("단독 신청 결제 오류 화면은 결과 확인 전 재결제를 안내하지 않는다", () => {
  const apply = read("app/services/apply/page.tsx");
  const success = read("app/services/success/page.tsx");
  assert.match(apply, /결과를 확인할 때까지 중복 결제하지 마세요/);
  assert.match(success, /isNicePaymentConfirmed = isNicePayment && application\.servicePaid === true/);
  assert.match(success, /isNicePaymentConfirmed \? "카드\/간편결제 완료"/);
  assert.match(success, /결제 결과를 확인할 때까지 같은 신청을 다시 결제하지 마세요/);
  assert.match(success, /isNicePaymentConfirmed \|\| application.status === "취소" \? \(\s*<CompletedNiceSubmission/);
  assert.match(success, /cardCanContinue && niceCheckout \? \([\s\S]*<PaymentDeadline[\s\S]*<ApplicationNiceCheckoutButton/);
  assert.match(success, /visitChangeRequired=\{niceCheckout.state === "visit_required"\}/);
  assert.match(success, /<PaymentLifecycleSummary view=\{paymentLifecycleView\}/);
});

test("신청 결과는 결제 상태에 따라 제목과 주요 행동을 구분한다", () => {
  const success = read("app/services/success/page.tsx");
  const presentation = success.slice(success.indexOf("  const paymentState ="), success.indexOf("  const sectionClass ="));
  const stateFor = (state, overrides = {}) => vm.runInNewContext(
    `${presentation} ({ resultTitle, statusLabel, cardCanContinue, cardNeedsReview, trackingAction })`,
    {
      application: { status: "검토 중", packageApplied: false }, isCanceledStandaloneCard: false,
      isNicePayment: true, isNicePaymentConfirmed: state === "paid", needsStandaloneCardPaymentCheck: state !== "paid",
      niceCheckout: state ? { state } : null, canContinueNicePayment: ["available", "visit_required"].includes(state),
      nicePaymentLabel: state === "visit_required" ? "방문 시간 변경 필요" : null,
      isStringingCanceledStatus: (status) => status === "취소", bankInfo: null,
      paymentLifecycleView: { paymentState: state === "paid" ? "paid" : "waiting", amount: 12000 },
      hasLinkedPayment: false, rental: null, order: null, needsInboundTracking: false,
      hasTracking: false, progressGuide: { status: "접수 완료" }, ...overrides,
    },
  );
  for (const state of ["checking", "check_required"]) {
    const view = stateFor(state);
    assert.equal(view.resultTitle, "신청서가 저장되었습니다");
    assert.equal(view.cardNeedsReview, true);
    assert.equal(view.cardCanContinue, false);
  }
  assert.equal(stateFor("checking").statusLabel, "승인 결과 확인 중");
  assert.equal(stateFor("check_required").statusLabel, "결제 확인 필요");
  assert.equal(stateFor("available").cardCanContinue, true);
  assert.equal(stateFor("visit_required").statusLabel, "방문 시간 변경 필요");
  assert.equal(stateFor("paid", { needsInboundTracking: true }).trackingAction, true);
  assert.equal(stateFor("paid").statusLabel, "카드/간편결제 완료");
  assert.equal(stateFor("canceled", { application: { status: "취소" } }).resultTitle, "신청이 취소되었습니다");
  const nonCard = { isNicePayment: false, needsStandaloneCardPaymentCheck: false };
  assert.equal(stateFor(null, { ...nonCard, bankInfo: {}, paymentLifecycleView: { paymentState: "transfer", amount: 12000 } }).statusLabel, "입금 대기");
  assert.equal(stateFor(null, {
    ...nonCard, application: { packageApplied: true }, paymentLifecycleView: { paymentState: "package_applied" },
  }).statusLabel, "패키지 적용");
  const paidParent = {
    ...nonCard, hasLinkedPayment: true, paymentLifecycleView: { paymentState: "paid", amount: 12000 },
  };
  assert.equal(stateFor(null, {
    ...paidParent, application: { orderId: "order", paymentSource: "order:order" }, order: { _id: "order" },
  }).statusLabel, "구매 연계");
  assert.equal(stateFor(null, {
    ...paidParent, application: { rentalId: "rental", paymentSource: "rental:rental" }, rental: { _id: "rental" },
  }).statusLabel, "대여 연계");
});

test("결제 모델을 통과한 입금 대기에서만 계좌와 기한을 렌더링한다", () => {
  const success = read("app/services/success/page.tsx");
  const date = compileTsModule("lib/date/payment-event-date.ts");
  const flowStatus = compileTsModule("lib/status/flow-status.ts");
  const { resolvePaymentLifecycle } = compileTsModule("lib/payments/payment-lifecycle-view.ts", {
    "@/lib/date/payment-event-date": date,
    "@/lib/orders/cancel-finalization": compileTsModule("lib/orders/cancel-finalization.ts"),
    "@/lib/status/flow-status": flowStatus,
    "@/lib/payments/nice/session-evidence": compileTsModule("lib/payments/nice/session-evidence.ts", {
      "@/lib/date/payment-event-date": date,
    }),
    "@/lib/payments/nice/stringing-payment-policy": compileTsModule("lib/payments/nice/stringing-payment-policy.ts", {
      "@/lib/date/payment-event-date": date,
    }),
  });
  const lifecycle = success.slice(success.indexOf("  const rentalBankPending ="), success.indexOf("  const nicePaymentLabel ="));
  const presentation = success.slice(success.indexOf("  const paymentState ="), success.indexOf("  const sectionClass ="));
  const sectionStart = success.indexOf('<section aria-labelledby="service-next-title"');
  const section = success.slice(sectionStart, success.indexOf("</section>", sectionStart) + "</section>".length);
  const { outputText } = ts.transpileModule(
    `${lifecycle}
${presentation}
exports.result = { paymentState, statusLabel, trackingAction, section: (${section}) };`,
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } },
  );
  const render = (application, parent = {}) => {
    const exports = {};
    const fields = [];
    const links = [];
    const text = [];
    const collect = (value) => {
      if (Array.isArray(value)) value.forEach(collect);
      else if (typeof value === "string") text.push(value);
      else if (value && typeof value === "object") {
        if (value.type === "ResultField") fields.push(value.props.label);
        if (value.type === "Link") links.push(value.props.href);
        collect(value.children);
      }
    };
    vm.runInNewContext(outputText, {
      exports, resolvePaymentLifecycle, isStringingCanceledStatus: flowStatus.isStringingCanceledStatus,
      React: { createElement: (type, props, ...children) => ({ type, props, children }) },
      ResultField: "ResultField", Button: "Button", Link: "Link",
      application, ownerUserId: application.userId, hasLinkedPayment: Boolean(application.orderId || application.rentalId),
      order: null, rental: null, orderHasRacket: false, ...parent,
      niceCheckout: null, isNicePayment: false, isNicePaymentConfirmed: false,
      isCanceledStandaloneCard: false, canContinueNicePayment: false, needsStandaloneCardPaymentCheck: false,
      bankInfo: { label: "은행", account: "계좌", holder: "예금주" }, depositDateLabel: "2026. 12. 20.",
      depositor: null, needsInboundTracking: true, hasTracking: false, sectionClass: "", headingClass: "",
      mypageFlowHref: "/mypage", progressGuide: { status: "접수 완료", primaryHref: "/shipping" },
    });
    collect(exports.result.section);
    return { ...exports.result, fields, links, content: text.join("") };
  };
  const app = { _id: "app", userId: "member", totalPrice: 12000, status: "검토 중",
    paymentMethod: "bank_transfer", paymentStatus: "결제대기" };
  const transfer = render(app);
  assert.equal(transfer.paymentState, "transfer");
  assert.ok(transfer.fields.includes("계좌번호"));
  assert.ok(transfer.fields.includes("입금 금액"));
  assert.match(transfer.content, /입금 기한/);
  assert.equal(transfer.links.includes("/shipping"), false);

  const paid = render({ ...app, paymentStatus: "입금완료" });
  assert.equal(paid.paymentState, "paid");
  assert.equal(paid.links.includes("/shipping"), true);
  const order = { _id: "order", userId: "member", totalPrice: 12000, paymentStatus: "입금완료",
    paymentInfo: { method: "무통장 입금", status: "paid", total: 12000 } };
  const rental = { _id: "rent", userId: "member", amount: { total: 12000 },
    payment: { method: "bank_transfer" }, status: "paid", paymentStatus: "결제완료" };
  const linkedOrder = { ...app, orderId: "order", paymentSource: "order:order" };
  const linkedRental = { ...app, rentalId: "rent", paymentSource: "rental:rent" };
  const paidOrder = render(linkedOrder, { order });
  const paidRental = render(linkedRental, { rental });
  assert.equal(paidOrder.paymentState, "paid");
  assert.equal(paidRental.paymentState, "paid");
  assert.equal(render(linkedRental, { rental: { ...rental, status: "pending", paymentStatus: undefined } }).paymentState, "transfer");

  const missingParent = render(linkedOrder);
  const wrongOwner = render(linkedOrder, { order: { ...order, userId: "other" } });
  const uncertain = render({ ...app, paymentInfo: { status: "입금완료" } });
  for (const result of [missingParent, wrongOwner, uncertain]) {
    assert.equal(result.paymentState, "checking");
    assert.equal(result.statusLabel, "결제 확인 필요");
    assert.equal(result.links.includes("/shipping"), false);
    assert.equal(result.links.includes("/support"), true);
  }
  const reversals = ["환불완료", "취소", "부분취소"].map((status) => render({ ...app, status, paymentStatus: status }));
  assert.deepEqual(reversals.map((result) => result.paymentState), ["refunded", "canceled", "partial_cancel"]);
  assert.ok(reversals.every((result) => !result.links.includes("/shipping")));
  for (const result of [paid, paidOrder, paidRental, missingParent, wrongOwner, uncertain, ...reversals]) {
    assert.equal(result.fields.includes("계좌번호"), false);
    assert.doesNotMatch(result.content, /입금 기한/);
  }
});

test("카드 재시도는 저장된 신청서를 사용하고 슬롯 오류에서만 시간을 초기화한다", () => {
  const apply = read("app/services/apply/page.tsx");
  const button = read("app/services/apply/_components/ApplicationNiceCheckoutButton.tsx");
  const request = read("app/features/stringing-applications/components/apply-shared/FinalRequestSection.tsx");
  assert.match(button, /savedId \?\? await submitApplication/);
  assert.match(button, /fnError: \(\) => \{[\s\S]*setAttemptId\(preparedId\)/);
  assert.match(apply, /recoverNiceSubmission: true/);
  assert.match(apply, /res\.status === 409 && data\?\.code === "VISIT_SLOT_UNAVAILABLE"\) \{[\s\S]*preferredTime: ""/);
  assert.match(apply, /paymentLabel=\{[\s\S]*showCardCheckout \? "카드\/간편결제" : "무통장 입금"/);
  assert.match(request, /패키지 잔여 부족으로 \$\{paymentLabel\}/);
});

test("브라우저 재요청 키는 계정별로 공유하고 종료 후 오래된 응답으로 되살리지 않는다", async () => {
  const storage = new Map();
  const locks = new Map();
  let sequence = 0;
  const { outputText } = ts.transpileModule(read("app/services/apply/_components/nice-submission.client.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const tab = () => {
    const exports = {};
    vm.runInNewContext(outputText, {
      exports,
      crypto: { randomUUID: () => `key-${++sequence}` },
      localStorage: { getItem: (name) => storage.get(name), setItem: (name, value) => storage.set(name, value), removeItem: (name) => storage.delete(name) },
      navigator: { locks: { request: (name, action) => {
        const current = (locks.get(name) ?? Promise.resolve()).then(action);
        locks.set(name, current);
        return current;
      } } },
    });
    return exports;
  };
  const first = tab();
  const second = tab();
  const [keyA, secondKeyA, keyB, guestKey] = await Promise.all([
    first.getNiceSubmissionKey("member:A"), second.getNiceSubmissionKey("member:A"),
    second.getNiceSubmissionKey("member:B"), second.getNiceSubmissionKey("guest"),
  ]);
  assert.equal(keyA, secondKeyA);
  assert.equal(new Set([keyA, keyB, guestKey]).size, 3);
  assert.equal(await first.rememberNiceSubmission("member:A", keyA, "app-A"), true);
  assert.equal(await second.getNiceSubmissionKey("member:A"), null);
  await second.clearCompletedNiceSubmission("member:A", "different-app");
  assert.equal(second.readNiceSubmission("member:A").key, keyA);
  await second.clearCompletedNiceSubmission("member:A", "app-A");
  assert.equal(first.readNiceSubmission("member:A"), null);
  const next = await first.getNiceSubmissionKey("member:A");
  assert.notEqual(next, keyA);
  assert.equal(await second.rememberNiceSubmission("member:A", keyA, "app-A"), false);
  assert.equal(second.readNiceSubmission("member:A").key, next);
  assert.equal(second.readNiceSubmission("member:B").key, keyB);
});

test("단독 신청 폼은 확인된 신청자 변경에서만 새 세대로 전환한다", async () => {
  const apply = read("app/services/apply/page.tsx");
  const boundary = apply.slice(apply.indexOf("function SingleApplicantBoundary"), apply.indexOf("function StringServiceApplyForm"));
  const { outputText } = ts.transpileModule(`${boundary}
exports.render = SingleApplicantBoundary;`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
  });
  const hooks = [];
  let cursor = 0;
  let pendingEffects = [];
  const listeners = new Map();
  const replies = [];
  const exports = {};
  const eventTarget = {
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
  };
  vm.runInNewContext(outputText, {
    exports, AbortController, window: eventTarget, document: eventTarget,
    useAuthStore: () => ({ user: null, authChecked: true }),
    getNiceSubmissionOwner: () => new Promise((resolve) => replies.push(resolve)),
    useState: (initial) => {
      const slot = hooks[cursor++] ??= { value: initial };
      return [slot.value, (value) => { slot.value = typeof value === "function" ? value(slot.value) : value; }];
    },
    useRef: (initial) => hooks[cursor++] ??= { current: initial },
    useEffect: (effect, deps) => {
      const slot = hooks[cursor++] ??= {};
      if (!slot.deps || deps.some((value, i) => value !== slot.deps[i])) {
        pendingEffects.push(() => { slot.cleanup?.(); slot.cleanup = effect(); slot.deps = deps; });
      }
    },
    React: { createElement: (type, props, ...children) => ({ type, props, children }) },
    StringServiceApplyForm: "form", SiteContainer: "container", Button: "button",
  });
  const render = () => {
    cursor = 0; pendingEffects = [];
    const tree = exports.render();
    pendingEffects.forEach((effect) => effect());
    return tree.children.find((child) => child?.type === "div")?.children[0].props.applicant;
  };
  render();
  replies.shift()("member:A");
  await new Promise((resolve) => setImmediate(resolve));
  const first = render();
  const recheck = async (owner) => {
    const check = listeners.get("focus")();
    assert.equal(render().isCurrent(), false);
    replies.shift()(owner);
    await check;
    return render();
  };
  assert.equal((await recheck("member:A")).scope, first.scope);
  assert.equal((await recheck(null)).scope, first.scope);

  const late = listeners.get("focus")();
  const newer = listeners.get("storage")();
  const answerLate = replies.shift();
  replies.shift()("member:B");
  await newer;
  const second = render();
  assert.equal(second.scope.owner, "member:B");
  assert.equal(first.scope.signal.aborted, true);
  const third = await recheck("member:A");
  answerLate("member:A");
  await late;
  assert.equal(render().scope, third.scope);
  assert.notEqual(third.scope.generation, first.scope.generation);
  assert.equal(first.isCurrent(), false);
  const guest = await recheck("guest");
  assert.equal(guest.scope.owner, "guest");
  assert.equal(third.scope.signal.aborted, true);
  assert.equal((await recheck("member:B")).scope.owner, "member:B");
  assert.match(boundary, /StringServiceApplyForm key=\{scope.generation\}/);
});

test("회원 신청 모드는 명시적 비활성만 레거시로 처리하고 최신 서버 의도를 사용한다", async () => {
  let reply;
  const requests = [];
  const exports = {};
  const source = ts.transpileModule(read("app/services/apply/_components/member-nice-intent.client.ts"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { exports, fetch: async (url, init) => { requests.push({ url, init }); return reply; }, encodeURIComponent });
  const owner = "member:A";
  const signal = new AbortController().signal;
  const send = (data, status) => { reply = Response.json(data, { status }); };
  send({ code: "INTENT_DISABLED" }, 404);
  assert.equal((await exports.readMemberNiceSnapshot(owner, signal)).mode, "legacy");
  for (const status of [401, 403, 404, 500]) {
    send({ code: "UNKNOWN" }, status);
    await assert.rejects(exports.readMemberNiceSnapshot(owner, signal));
  }
  const state = { owner, version: 2, intent: { id: "507f1f77bcf86cd799439001", status: "editing", applicationId: null } };
  send({ ...state, mode: "paused", applications: [{ id: "legacy", state: "check_required" }] }, 200);
  assert.equal((await exports.readMemberNiceSnapshot(owner, signal)).applications[0].id, "legacy");
  send({ ...state, started: false }, 200);
  assert.equal((await exports.startMemberNiceIntent(owner, 1, signal)).intent.id, state.intent.id);
  send({ ...state, started: true }, 201);
  assert.equal((await exports.startMemberNiceIntent(owner, 1, signal)).started, true);
  send({ ...state, version: 0, started: false }, 200);
  await assert.rejects(exports.startMemberNiceIntent(owner, 1, signal));
  send({ ...state, owner: "member:B", started: false }, 200);
  await assert.rejects(exports.startMemberNiceIntent(owner, 1, signal));
  send({ ...state, intent: { ...state.intent, status: "submitted", applicationId: state.intent.id } }, 200);
  assert.equal((await exports.readSavedMemberIntent(owner, state.intent.id, signal)).applicationId, state.intent.id);
  assert.ok(requests.every(({ url }) => url.startsWith("/api/applications/stringing/intents")));
  const apply = read("app/services/apply/page.tsx");
  const modernSave = apply.slice(apply.indexOf("if (usesMemberCard && serverMemberState?.intent?.status"), apply.indexOf("const owner = showCardCheckout"));
  assert.match(modernSave, /niceSubmissionIntentId: intent.id/);
  assert.doesNotMatch(modernSave, /getNiceSubmissionKey|requestNicePay|\/prepare/);
});

test("일반 신청 화면의 기존 카드 복구는 저장된 신청 상태 확인으로 시작한다", () => {
  const apply = read("app/services/apply/page.tsx");
  assert.match(apply, /resolveCheckout=\{continueNiceSubmission\}/);
  assert.match(read("app/services/apply/_components/ApplicationNiceCheckoutButton.tsx"), /저장된 신청 상태 확인/);
  assert.doesNotMatch(apply, /niceSubmissionKeyRef|router\.replace\(`\/services\/success/);
});

test("신청 화면과 마이페이지는 권한을 확인한 기존 신청서 결제로 진입한다", () => {
  const apply = read("app/services/apply/page.tsx");
  const recovery = apply.slice(apply.indexOf("const continueNiceSubmission"), apply.indexOf("// 2) 주문 상세"));
  const detail = read("app/features/stringing-applications/components/StringingApplicationDetailClient.tsx");
  const status = read("lib/payments/nice/stringing-checkout-view.ts");
  assert.match(recovery, /recoverNiceSubmission\(owner, saved.key, signal\)/);
  assert.match(recovery, /result.id !== id/);
  assert.doesNotMatch(recovery, /router\.(push|replace)|checkoutTotal|doSubmit/);
  assert.match(detail, /niceCheckout\?\.state === "available"[\s\S]*payableAmount=\{data.niceCheckout.amount\}/);
  assert.match(status, /canStartStringingNiceAttempt\(app\)/);
  assert.match(status, /isStringingCanceledStatus\(app.status\)/);
});

function runCheckoutClick({ checkout, activeAttempt, preparation, resolveLater, scriptReady = true, cardPaymentsEnabled = true } = {}) {
  const path = "app/services/apply/_components/ApplicationNiceCheckoutButton.tsx";
  const file = ts.createSourceFile(path, read(path), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const component = file.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "ApplicationNiceCheckoutButton");
  const handler = component.body.statements.filter(ts.isVariableStatement)
    .flatMap((node) => [...node.declarationList.declarations])
    .find((node) => node.name.getText(file) === "handleClick");
  const calls = { prepare: [], sdk: [], blocked: false, observed: null };
  const requestRef = { current: null };
  const busy = { current: false };
  const { outputText } = ts.transpileModule(`exports.click = ${handler.initializer.getText(file)};`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const noop = () => {};
  const context = {
    exports, AbortController, requestRef, busy, cardPaymentsEnabled,
    isCheckoutCurrent: undefined, verifyCheckoutOwner: undefined, disabled: false, scriptReady, retryBlocked: false, amountChanged: false, terminal: false, slotUnavailable: false, payableAmount: 30000,
    onPaymentFlowStart: noop, setLoading: noop, setMessage: noop, setSlotUnavailable: noop, setAmountChanged: noop, setVerifiedVisitChange: noop,
    setStored: ({ id, niceCheckout }) => {
      context.savedId = id;
      context.expectedAmount = niceCheckout.amount;
      context.terminal = niceCheckout.state !== "available";
    },
    setAttemptId: (id) => { calls.observed = id; context.attemptId = id; },
    onCheckoutResolved: noop,
    setReleaseAttemptId: noop, setRetryBlocked: (flag) => { calls.blocked = flag; context.retryBlocked = flag; },
    stringingPaymentMessage: (code) => code, PAYMENT_MESSAGES: {},
    finish: () => { busy.current = false; },
    resolveCheckout: checkout ? async () => { await resolveLater; return { id: "stored-id", niceCheckout: checkout }; } : undefined,
    savedId: checkout ? undefined : "mypage-id", applicationId: checkout ? undefined : "mypage-id",
    expectedAmount: 12000, attemptId: activeAttempt,
    submitApplication: () => { assert.fail("저장된 신청을 다시 제출할 수 없습니다."); },
    prepare: async (...args) => { calls.prepare.push(args); return preparation; },
    requestNicePayWithRootScrollGuard: (params) => { calls.sdk.push(params); },
  };
  vm.runInNewContext(outputText, context);
  return { click: exports.click, calls, requestRef, context };
}

test("기존 신청 이어가기는 저장 금액을 비교하며 권한 확인·종료 상태에서는 결제 준비를 호출하지 않는다", async () => {
  const preparation = { success: true, nice: { attemptId: "created", amount: 12000 } };
  const fixture = runCheckoutClick({ checkout: { state: "available", amount: 12000 }, preparation });
  await fixture.click();
  assert.equal(fixture.calls.prepare.length, 0);
  assert.equal(fixture.calls.sdk.length, 0);
  await fixture.click();
  assert.deepEqual(fixture.calls.prepare, [["stored-id", undefined]]);
  assert.equal(fixture.calls.sdk[0].amount, 12000);
  const mismatch = runCheckoutClick({ checkout: { state: "available", amount: 11000 }, preparation });
  await mismatch.click();
  await mismatch.click();
  assert.equal(mismatch.calls.prepare.length, 1);
  assert.equal(mismatch.calls.sdk.length, 0);
  for (const state of ["paid", "canceled", "checking", "check_required", "visit_required"]) {
    const denied = runCheckoutClick({ checkout: { state, amount: 12000, visit: state === "visit_required" }, preparation });
    await denied.click();
    await denied.click();
    assert.equal(denied.calls.prepare.length, 0);
  }
});

test("결제 SDK가 준비되지 않아도 저장된 신청을 조회하고 결제는 시작하지 않는다", async () => {
  const fixture = runCheckoutClick({ checkout: { state: "available", amount: 12000 }, scriptReady: false });
  await fixture.click();
  assert.equal(fixture.calls.observed, undefined);
  await fixture.click();
  assert.equal(fixture.calls.prepare.length, 0);
  assert.equal(fixture.calls.sdk.length, 0);
});

test("승인 확인 중인 신청은 나중에 다시 조회하더라도 조회 동작으로 결제를 시작하지 않는다", async () => {
  const checkout = { state: "checking", amount: 12000 };
  const fixture = runCheckoutClick({ checkout });
  await fixture.click();
  await fixture.click();
  assert.equal(fixture.calls.prepare.length, 0);
  checkout.state = "paid";
  await fixture.click(true);
  await fixture.click();
  assert.equal(fixture.calls.prepare.length, 0);
  assert.equal(fixture.calls.sdk.length, 0);
});

test("결제 이어가기는 명시적으로 확인한 ready만 교체하고 연속 클릭과 늦은 결과를 막는다", async () => {
  const checkout = { state: "available", amount: 12000, readyAttemptId: "ready-id" };
  const pending = runCheckoutClick({ checkout });
  await pending.click();
  assert.equal(pending.calls.prepare.length, 0);
  assert.equal(pending.calls.observed, "ready-id");

  const stale = runCheckoutClick({ activeAttempt: "old", preparation: { code: "PAYMENT_CHECK_REQUIRED" } });
  await stale.click();
  assert.deepEqual(stale.calls.prepare, [["mypage-id", "old"]]);
  assert.equal(stale.calls.sdk.length, 0);
  assert.equal(stale.calls.blocked, true);

  let release;
  const delayed = runCheckoutClick({ checkout: { state: "available", amount: 12000 }, resolveLater: new Promise((resolve) => { release = resolve; }) });
  const first = delayed.click();
  await delayed.click();
  delayed.requestRef.current.abort();
  release();
  await first;
  assert.equal(delayed.calls.prepare.length, 0);
});

// DOM 없이 실제 버튼의 상태 초기화, effect 정리, 비동기 콜백을 실행한다.
// 렌더러는 전달된 React key가 달라질 때 상태와 effect를 새로 만든다.
function checkoutLifecycle() {
  const apply = ts.createSourceFile("apply.tsx", read("app/services/apply/page.tsx"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let identityExpression;
  const find = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(apply) === "resumeNiceIdentity") identityExpression = node.initializer.getText(apply);
    ts.forEachChild(node, find);
  };
  find(apply);
  const { outputText } = ts.transpileModule(read("app/services/apply/_components/ApplicationNiceCheckoutButton.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
  });
  let instance;
  let cursor;
  let frame;
  const requests = [];
  const opened = [];
  const hook = (initial) => instance.hooks[cursor++] ??= initial();
  const react = {
    useRef: (current) => hook(() => ({ current })),
    useState: (initial) => {
      const entry = hook(() => ({ value: initial }));
      return [entry.value, (value) => { entry.value = value; }];
    },
    useEffect: (run, deps) => {
      const entry = hook(() => ({}));
      if (!entry.deps || deps.some((value, index) => value !== entry.deps[index])) {
        frame.push(() => { entry.cleanup?.(); entry.cleanup = run(); entry.deps = deps; });
      }
    },
  };
  const node = (type, props) => ({ type, props });
  const imports = {
    react, "react/jsx-runtime": { jsx: node, jsxs: node },
    "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => true },
    "@/components/ui/button": { Button: "button" },
    "@/components/ui/badge": { Badge: "badge" },
    "@/lib/payments/nice/client-scroll-lock": { requestNicePayWithRootScrollGuard: (payment) => opened.push(payment.amount) },
    "lucide-react": { Loader2: "loader" }, "next/link": "link", "next/navigation": { useRouter: () => ({ refresh() {} }) },
    "./stringing-payment-copy": { PAYMENT_MESSAGES: {}, stringingPaymentMessage: (code) => code,
      stringingCheckoutLabel: (state) => state, stringingCheckoutCheckReason: (view) => view.reason },
    "./nice-submission.client": {},
  };
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, require: (name) => { assert.ok(Object.hasOwn(imports, name)); return imports[name]; },
    AbortController, document: { querySelector: () => ({ addEventListener() {}, removeEventListener() {} }) },
    window: { AUTHNICE: { requestPay() {} } },
    fetch: (_url, init) => new Promise((respond) => requests.push({ ...JSON.parse(init.body), signal: init.signal, respond })),
  });
  const renderControl = (owner, pending, legacy, props, match) => {
    const key = vm.runInNewContext(identityExpression, { niceOwner: owner, resumeNice: pending ?? legacy });
    if (instance?.key !== key) {
      instance?.hooks.forEach((entry) => entry.cleanup?.());
      instance = { key, hooks: [] };
    }
    const draw = () => { cursor = 0; frame = []; const tree = exports.default(props); frame.forEach((run) => run()); return tree; };
    draw();
    const tree = draw();
    const findControl = (child) => {
      if (Array.isArray(child)) return child.map(findControl).find(Boolean);
      if (child && match(child)) return child.props;
      return child?.props?.children ? findControl(child.props.children) : undefined;
    };
    return findControl(tree);
  };
  const renderButton = (owner, pending, legacy, props, label) => renderControl(owner, pending, legacy, props,
    (child) => child.type === "button" && child.props.onClick &&
      (!label || [child.props.children].flat().includes(label)));
  const render = (...args) => renderButton(...args)?.onClick;
  return { render, renderButton, renderControl, requests, opened };
}

test("최종 카드결제 푸터만 상태 안내와 버튼 행을 분리한다", async () => {
  const { renderControl, requests } = checkoutLifecycle();
  const reason = "기존 카드 신청의 결제 결과를 확인해 주세요.";
  const renderNotice = (props) => renderControl("member", null, null, props,
    (child) => child.type === "p" && child.props.role === "status");
  let footerActions;
  let footerNotices;
  const props = { disabled: true, disabledReason: reason, payableAmount: 12000,
    renderActions: (actions, notices) => {
      footerActions = actions;
      footerNotices = notices;
      return { type: "footer", props: { children: [notices, actions] } };
    },
  };
  assert.equal(renderNotice(props).children, reason);
  const payment = footerActions.props.children[0].props;
  assert.equal(payment.disabled, true);
  await payment.onClick();
  assert.equal(requests.length, 0);
  assert.equal(footerNotices.props.children.filter((node) => node?.type === "p").length, 1);

  const footer = read("app/services/apply/_components/steps/ApplyStepFooter.tsx");
  assert.match(footer, /\{notices\}[\s\S]*bp-lg:justify-end[\s\S]*\{secondaryAction\}[\s\S]*\{actions\}/);
  assert.match(footer, /ResizeObserver\(measure\)/);
  assert.match(read("app/services/apply/page.tsx"), /finalAction=\{[\s\S]*renderActions=\{renderActions\}/);
});

test("카드 버튼 생명주기는 계정·신청 키로 구분하고 레거시 이전은 같은 요청을 유지한다", async () => {
  const { render, requests, opened } = checkoutLifecycle();
  const a = { key: "key-a" };
  const b = { key: "key-b" };
  let current = a.key;
  const props = (id, amount, key) => ({
    resolveCheckout: async () => ({ id, niceCheckout: { state: "available", amount } }),
    isCheckoutCurrent: () => current === key,
  });
  await render("member-a", null, a, props("app-a", 12000, a.key))();
  assert.equal(requests.length, 0);
  const old = render("member-a", null, a, props("app-a", 12000, a.key))();
  await new Promise((resolve) => setImmediate(resolve));
  render("member-a", { ...a, applicationId: "app-a" }, a, props("app-a", 12000, a.key));
  assert.equal(requests[0].signal.aborted, false);

  current = b.key;
  requests[0].respond({ json: async () => ({ success: true, nice: { amount: 12000 } }) });
  await old;
  assert.equal(opened.length, 0, "리렌더 전 도착한 이전 Prepare 응답도 결제창을 열 수 없다");
  await render("member-a", b, a, props("app-b", 24000, b.key))();
  const next = render("member-a", b, a, props("app-b", 24000, b.key))();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests[1].applicationId, "app-b");
  render("member-b", b, null, props("account-b-app", 32000, b.key));
  assert.equal(requests[1].signal.aborted, true);
  requests[1].respond({ json: async () => ({ success: true, nice: { amount: 24000 } }) });
  await next;
  assert.equal(opened.length, 0);
  await render("member-b", b, null, props("account-b-app", 32000, b.key))();
  const newest = render("member-b", b, null, props("account-b-app", 32000, b.key))();
  await new Promise((resolve) => setImmediate(resolve));
  requests[2].respond({ json: async () => ({ success: true, nice: { amount: 32000 } }) });
  await newest;
  assert.deepEqual(opened, [32000]);
});

test("Prepare 차단과 금액 불일치 뒤 렌더링된 재조회 버튼은 안전한 최신 상태에서만 결제를 다시 활성화한다", async () => {
  const { renderButton, requests, opened } = checkoutLifecycle();
  const saved = { key: "saved", applicationId: "stored-id" };
  const checkout = { state: "available", amount: 12000, readyAttemptId: "original" };
  let lookupError;
  let loseAccessDuringLookup = false;
  let current = true;
  const props = {
    resolveCheckout: async () => {
      if (lookupError) throw new Error(lookupError);
      if (loseAccessDuringLookup) current = false;
      return { id: saved.applicationId, niceCheckout: { ...checkout } };
    },
    isCheckoutCurrent: () => current,
  };
  const button = (label) => renderButton("member", saved, null, props, label);
  const pay = () => button("카드 결제 이어가기");
  const review = () => button("신청 상태 다시 확인");
  const respondToPayment = async (payload) => {
    const index = requests.length;
    const payment = pay().onClick();
    assert.equal(requests.length, index + 1);
    requests[index].respond({ json: async () => payload });
    await payment;
  };

  await button("저장된 신청 상태 확인").onClick();
  assert.equal(review(), undefined);
  await respondToPayment({ code: "PAYMENT_CHECK_REQUIRED" });
  assert.equal(pay().disabled, true);
  assert.equal(review().disabled, false);

  for (const state of ["checking", "check_required"]) {
    checkout.state = state;
    await review().onClick();
    assert.equal(pay(), undefined);
    assert.equal(review().disabled, false);
  }
  checkout.state = "available";
  checkout.readyAttemptId = "latest";
  for (const failure of ["PAYMENT_CHECK_REQUIRED", "APPLICATION_ACCESS_REQUIRED"]) {
    lookupError = failure;
    await review().onClick();
    assert.equal(pay(), undefined);
    assert.equal(review().disabled, false);
  }
  lookupError = undefined;
  loseAccessDuringLookup = true;
  await review().onClick();
  assert.equal(pay(), undefined);
  loseAccessDuringLookup = false;
  current = true;
  checkout.amount = null;
  await review().onClick();
  assert.equal(pay(), undefined);
  checkout.amount = 12000;
  assert.equal(requests.length, 1);
  assert.deepEqual(opened, []);

  await review().onClick();
  assert.equal(pay().disabled, false);
  assert.equal(review(), undefined);
  assert.equal(requests.length, 1);
  await respondToPayment({ success: true, nice: { amount: 13000, attemptId: "prepared" } });
  assert.equal(requests[1].expectedAttemptId, "latest");
  assert.equal(pay().disabled, true);
  assert.equal(review().disabled, false);
  assert.deepEqual(opened, []);

  checkout.amount = 13000;
  checkout.readyAttemptId = "prepared";
  await review().onClick();
  assert.equal(requests.length, 2);
  assert.deepEqual(opened, []);
  await respondToPayment({ success: true, nice: { amount: 13000, attemptId: "new-attempt" } });
  assert.equal(requests[2].expectedAttemptId, "prepared");
  assert.deepEqual(opened, [13000]);
});

test("재조회로 검증된 방문 시간만 변경하며 저장 후 결제 가능 상태를 다시 확인한다", async () => {
  for (const blockedPrepare of [
    { code: "PAYMENT_CHECK_REQUIRED" },
    { success: true, nice: { attemptId: "ready", amount: 13000 } },
  ]) {
    const { renderButton, renderControl, requests, opened } = checkoutLifecycle();
    const saved = { key: "saved", applicationId: "stored-id" };
    const checkout = { state: "available", visit: true, amount: 12000, readyAttemptId: "ready" };
    const props = { resolveCheckout: async () => ({ id: saved.applicationId, niceCheckout: { ...checkout } }) };
    const args = ["member", saved, null, props];
    const button = (label) => renderButton(...args, label);
    const review = () => button("신청 상태 다시 확인").onClick();
    const respond = (payload, ok = true) => requests.at(-1).respond({ ok, json: async () => payload });
    const visitTime = "2030-11-20T11:00";

    await button("저장된 신청 상태 확인").onClick();
    const payment = button("카드 결제 이어가기").onClick();
    respond(blockedPrepare);
    await payment;
    checkout.state = "visit_required";
    await review();
    assert.equal(button("카드 결제 이어가기"), undefined);
    const saveWithRelease = () => button("이전 결제창을 닫고 방문 시간 저장");
    assert.equal(saveWithRelease().disabled, true);
    const beforeVisit = requests.length;
    await saveWithRelease().onClick();
    assert.equal(requests.length, beforeVisit);
    renderControl(...args, (child) => child.type === "input" && child.props.type === "datetime-local")
      .onChange({ target: { value: visitTime } });
    assert.equal(saveWithRelease().disabled, false);

    const rejectedRelease = saveWithRelease().onClick();
    assert.equal(requests.at(-1).expectedAttemptId, "ready");
    assert.equal(requests.at(-1).releaseOnly, true);
    respond({ code: "PAYMENT_CHECK_REQUIRED" });
    await rejectedRelease;
    assert.equal(saveWithRelease().disabled, true);
    await saveWithRelease().onClick();
    assert.equal(requests.length, beforeVisit + 1);

    await review();
    const failedSave = saveWithRelease().onClick();
    respond({ released: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests.at(-1).stringDetails.desiredDateTime, visitTime);
    respond({ error: "예약 시간을 다시 확인해주세요." }, false);
    await failedSave;
    assert.equal(button("방문 시간 저장").disabled, true);
    assert.equal(button("카드/간편결제 이어가기"), undefined);
    assert.deepEqual(opened, []);

    checkout.readyAttemptId = undefined;
    checkout.state = "check_required";
    await review();
    assert.equal(button("방문 시간 저장"), undefined);
    assert.equal(button("카드/간편결제 이어가기"), undefined);
    checkout.state = "visit_required";
    await review();
    assert.equal(button("방문 시간 저장").disabled, false);
    const savedVisit = button("방문 시간 저장").onClick();
    respond({ success: true });
    await savedVisit;
    assert.equal(button("카드/간편결제 이어가기"), undefined);
    assert.deepEqual(opened, []);

    const beforeReview = requests.length;
    checkout.state = "available";
    await review();
    assert.equal(requests.length, beforeReview);
    assert.deepEqual(opened, []);
    const resumed = button("카드/간편결제 이어가기").onClick();
    assert.equal(requests.at(-1).expectedAttemptId, undefined);
    respond({ success: true, nice: { attemptId: "new", amount: 12000 } });
    await resumed;
    assert.deepEqual(opened, [12000]);
  }
});

test("최초 신청 버튼은 제출 도중 applicationId가 채워져도 준비 요청을 이어간다", async () => {
  const { render, requests, opened } = checkoutLifecycle();
  let submit;
  const props = { payableAmount: 12000, submitApplication: () => new Promise((resolve) => { submit = resolve; }) };
  const pending = render("member-a", null, null, props)();
  render("member-a", null, null, { ...props, applicationId: "new-app" });
  submit("new-app");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests[0].applicationId, "new-app");
  assert.equal(requests[0].signal.aborted, false);
  requests[0].respond({ json: async () => ({ success: true, nice: { amount: 12000 } }) });
  await pending;
  assert.deepEqual(opened, [12000]);
});

test("종료된 신청의 상태는 같은 계정에서 새 키가 관측되면 초기화된다", async () => {
  for (const state of ["paid", "canceled"]) {
    const { render, requests, opened } = checkoutLifecycle();
    let checkoutState = "checking";
    let current = true;
    const closed = {
      resolveCheckout: async () => {
        if (checkoutState !== "checking") current = false;
        return { id: "closed-app", niceCheckout: { state: checkoutState, amount: 12000 } };
      },
      isCheckoutCurrent: () => current,
    };
    await render("member-a", { key: "closed" }, null, closed)();
    checkoutState = state;
    await render("member-a", { key: "closed" }, null, closed)();
    assert.equal(render("member-a", { key: "closed" }, null, closed), undefined);
    assert.equal(requests.length, 0);
    const next = { resolveCheckout: async () => ({ id: "next-app", niceCheckout: { state: "available", amount: 24000 } }) };
    await render("member-a", { key: "next" }, null, next)();
    const pending = render("member-a", { key: "next" }, null, next)();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests[0].applicationId, "next-app");
    requests[0].respond({ json: async () => ({ success: true, nice: { amount: 24000 } }) });
    await pending;
    assert.deepEqual(opened, [24000]);
  }
});

test("결제 조회는 세션 누락과 방문 시간 경과를 구분하며 진행 중 승인을 다시 준비하지 않는다", async () => {
  const { compileTsModule } = await import("./helpers/compile-ts-module.mjs");
  const { ObjectId } = await import("mongodb");
  const id = new ObjectId();
  const dates = compileTsModule("lib/date/payment-event-date.ts");
  const collection = { normalizeCollection: (method) => method };
  const sessions = { tossPaymentSessions: (db) => db };
  const attemptModule = compileTsModule("lib/payments/nice/stringing-attempt.ts", {
    "@/app/features/stringing-applications/lib/collection": collection,
    "@/app/features/stringing-applications/lib/visitReservationGuard": {},
    "@/lib/date/payment-event-date": dates,
    "@/lib/payments/toss/session": sessions,
  });
  const { getStringingNiceCheckoutView: view, getStringingNiceCheckoutViews: views } = compileTsModule(
    "lib/payments/nice/stringing-checkout-view.ts", {
      "@/lib/payments/toss/session": sessions,
      "@/lib/date/payment-event-date": dates,
      "@/app/features/stringing-applications/lib/collection": collection,
      "@/lib/status/flow-status": { isStringingCanceledStatus: (status) => status === "취소" },
      "./stringing-attempt": attemptModule,
      "./stringing-payment-policy": { isStandaloneNiceStringing: () => true, needsStringingNicePaymentCheck: () => true },
    },
  );
  const application = {
    _id: id, totalPrice: 12000, status: "검토 중", paymentMethod: "nicepay", servicePaid: false,
    paymentStatus: "결제대기", paymentInfo: { provider: "nicepay", status: "ready" },
    collectionMethod: "visit", stringDetails: { preferredDate: "2020-01-01", preferredTime: "10:00" },
    nicePaymentAttempt: { id: String(id), orderId: "stored-order", status: "ready", amount: 12000, expiresAt: new Date(0) },
  };
  const prior = {
    _id: id, applicationId: String(id), stringingAttemptId: String(id), niceOrderId: "stored-order",
    status: "ready", amount: 12000, expiresAt: new Date(0),
  };
  let calls = 0;
  const readSession = (docs) => ({
    find: () => { calls++; return { toArray: async () => docs }; },
    distinct: async () => { calls++; return []; },
  });
  assert.equal((await view(readSession([]), application)).reason, "missing_session");
  assert.equal((await view(readSession([prior]), application)).state, "visit_required");
  const nonVisit = { ...application, collectionMethod: "self_ship" };
  assert.equal((await view(readSession([prior]), nonVisit)).state, "available");
  assert.equal((await view(readSession([prior]), nonVisit)).paymentDeadline, undefined);
  assert.equal((await view(readSession([prior]), nonVisit)).paymentWindow, "expired");
  assert.equal((await view(readSession([]), { ...nonVisit, nicePaymentAttempt: { status: "unstarted" } })).paymentWindow, "unstarted");
  const openedAt = new Date();
  const expiresAt = new Date(openedAt.getTime() + 60_000);
  const openSession = { ...prior, expiresAt, createdAt: openedAt };
  const openApplication = { ...nonVisit, nicePaymentAttempt: { ...nonVisit.nicePaymentAttempt, expiresAt } };
  const open = await view(readSession([openSession]), openApplication);
  assert.equal(open.paymentWindow, "open");
  assert.equal(open.paymentDeadline?.expiresAt, expiresAt.toISOString());
  assert.equal(open.paymentDeadline?.openedAt, openedAt.toISOString());
  assert.equal((await view(readSession([{ ...openSession, paymentKey: "approval-started" }]), openApplication)).paymentDeadline, undefined);

  assert.equal((await view(readSession([{ ...prior, paymentKey: "approval-started" }]), nonVisit)).reason, "session_mismatch");
  assert.equal((await view({ find: () => { throw new Error("read failed"); } }, nonVisit)).reason, "session_unavailable");
  calls = 0;
  assert.equal((await views(readSession([prior]), [application, nonVisit])).length, 2);
  assert.equal(calls, 2);
  assert.equal((await view({}, {
    ...application, nicePaymentAttempt: { status: "approving" },
  })).state, "checking");
});

test("관리자와 고객 목록은 단독 교체서비스 결제 근거를 일괄 조회해 표시 모델에 전달한다", () => {
  const admin = read("app/features/orders/api/db.ts");
  const customer = read("app/api/mypage/activity/route.ts");
  for (const source of [admin, customer]) {
    assert.equal((source.match(/await getStringingNiceCheckoutViews\(db,/g) ?? []).length, 1);
    assert.match(source, /kind: "stringing", record: \w+, stringingCheckout: checkoutViews\[index\]/);
  }
  assert.match(admin, /getStringingNiceCheckoutViews\(db, rawApps\)[\s\S]*rawApps\.map\(async \(app, index\)/);
});

test("결제 타이머는 기기 시각과 무관하며 동일 기한의 최신 서버 시각을 반영한다", () => {
  const source = ts.transpileModule(read("components/payments/PaymentDeadline.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  let elapsed = 0;
  let remaining;
  let dependencies;
  let tick;
  let cleanup;
  const exports = {};
  class SkewedDate extends Date {
    static now() { throw new Error("기기의 절대 시각을 읽었습니다."); }
  }
  vm.runInNewContext(source, {
    exports, Date: SkewedDate, performance: { now: () => elapsed },
    window: { setInterval: (handler) => { tick = handler; return handler; }, clearInterval: () => { tick = undefined; } },
    require: (name) => {
      if (name === "react/jsx-runtime") return { jsx: () => ({}), jsxs: () => ({}) };
      if (name === "lucide-react") return {};
      assert.equal(name, "react");
      return {
        useState: (initial) => [remaining ?? initial, (value) => { remaining = value; }],
        useEffect: (effect, next) => {
          if (!dependencies || next.some((value, index) => value !== dependencies[index])) {
            cleanup?.();
            dependencies = next;
            cleanup = effect();
          }
        },
      };
    },
  });
  const props = { expiresAt: "2030-01-01T00:02:00Z", serverTime: "2030-01-01T00:00:00Z" };
  exports.PaymentDeadline(props);
  assert.equal(remaining, 120_000);
  elapsed += 20_000;
  tick();
  assert.equal(remaining, 100_000);
  const refreshed = { ...props, serverTime: "2030-01-01T00:01:00Z" };
  exports.PaymentDeadline(refreshed);
  assert.equal(remaining, 60_000);
  elapsed += 61_000;
  tick();
  assert.equal(remaining, 0);
  assert.equal(exports.PaymentDeadline(refreshed), null);
});


test("카드결제가 꺼져도 저장된 신청을 조회하고 결제 실행은 차단한다", async () => {
  const fixture = runCheckoutClick({ checkout: { state: "available", amount: 12000 }, cardPaymentsEnabled: false });
  await fixture.click();
  assert.equal(fixture.context.savedId, "stored-id");
  await fixture.click();
  assert.deepEqual(fixture.calls.prepare, []);
  assert.deepEqual(fixture.calls.sdk, []);
  assert.match(read("app/services/apply/_components/MemberCardRecovery.tsx"),
    /cardPaymentsEnabled && snapshot.mode === "enabled" && !editing/);
});
