import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

// Load only the pure TypeScript URL helpers and their enum dependencies; no server or DB code.
const root = resolve(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const loaded = { exports: {} };
  cache.set(file, loaded);
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const localRequire = (name) => name.startsWith("@/")
    ? load(resolve(root, "src", name.slice(2)) + ".ts")
    : name.startsWith(".") ? load(resolve(dirname(file), name) + ".ts") : require(name);
  new Function("require", "module", "exports", code)(localRequire, loaded, loaded.exports);
  return loaded.exports;
}
const { validatePublicInquiryInput: validate } = load(resolve(root, "src/features/inquiries/inquiry.validation.ts"));

const inquiry = {
  kind: "general",
  name: "김하늘",
  phone: "01012345678",
  email: "",
  message: "시설 방문을 문의합니다.\n가능한 시간을 알려주세요.",
  privacyConsent: true,
};

test("신규 문의의 정상적인 이름과 연락처를 허용한다", () => {
  for (const name of ["김하늘", "김", "Ana María O’Neil", "Jean-Luc", "山田・太郎"]) {
    assert.equal(validate({ ...inquiry, name }).ok, true, name);
  }
  const normalized = validate({ ...inquiry, name: "  김하늘  ".normalize("NFD") });
  assert.equal(normalized.value?.name, "김하늘");

  for (const phone of ["01012345678", "07012345678", "021234567", "0212345678",
    "0311234567", "0441234567", "06412345678", "05012345678", "050123456789",
    "14123456", "15123456", "16123456", "18123456"]) {
    assert.equal(validate({ ...inquiry, phone }).ok, true, phone);
  }
  for (const phone of ["", inquiry.phone]) {
    assert.equal(validate({ ...inquiry, phone, email: "  A_B+tag@sub.example-site.com  " }).value?.email,
      "a_b+tag@sub.example-site.com");
  }
});

test("유효하지 않은 신규 문의는 필드별로 거절한다", () => {
  for (const [field, values] of Object.entries({
    name: ["우ㅠㄴ허섭", "123", "이름1", "ㄱ", "  ", "김😀", "<b>김</b>", "김\n씨"],
    phone: ["010344412131414144", "0101234567", "0451234567", "12345678", "010-1234-5678",
      "01012345678\n", "010 12345678", "010ABCD5678", 1012345678, null],
    email: ["foo..bar@example.com", "a@b@example.com", "a b@example.com", "a@bad-.com",
      "a@sub..com", "a@example", "a\u0001@example.com", false, {}],
    message: ["  ", "<b>시설 방문을 문의합니다.</b>", "시설 방문을\t문의합니다.", 12345678901],
    privacyConsent: [false, "true"],
  })) {
    for (const value of values) {
      const result = validate({ ...inquiry, email: "contact@example.com", [field]: value });
      assert.equal(result.ok, false, field);
      assert.ok(result.fieldErrors?.[field], field);
    }
  }
  assert.ok(validate({ ...inquiry, phone: "", email: "" }).fieldErrors?.contact);
});
