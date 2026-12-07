import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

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
  assert.match(success, /isNicePaymentConfirmed \? "카드\/간편결제 완료" : "카드\/간편결제 상태 확인 필요"/);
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

test("일반 신청 화면의 기존 카드 복구는 고객의 이어가기 동작으로 시작한다", () => {
  const apply = read("app/services/apply/page.tsx");
  assert.match(apply, /onClick=\{\(\) => void continueNiceSubmission\(\)\}/);
  assert.doesNotMatch(apply, /niceSubmissionKeyRef|router\.replace\(`\/services\/success/);
});
