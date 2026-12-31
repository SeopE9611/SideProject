import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ObjectId } from "mongodb";
import ts from "typescript";
import * as cleanupLog from "../../src/lib/cleanup-log.mjs";
import * as staging from "../../src/lib/pdf-staging-cleanup.mjs";

const code = ts.transpileModule(readFileSync(new URL("../../src/lib/private-pdf-transfer.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const id = "a".repeat(24);
const bucket = "test-documents";
const previous = { bucket: "test-previous", objectPath: `shalom-house/news/${id}/attachments/${"b".repeat(24)}.pdf` };
const name = "가상 원본 문서.pdf";
const signedUrl = "https://synthetic.invalid/test?token=signed-secret";
const type = "application/pdf";
const secret = "test-supabase-secret";
const failure = Object.assign(new Error(`mongodb://test.invalid\n${name} ${signedUrl}`), {
  name: "Authorization: Bearer test-credential", stack: "Cookie: session=test-session",
  response: { data: { email: "test@example.invalid", phone: "010-0000-0000", secret } },
});
const fingerprint = (bucket, path) => crypto.createHash("sha256").update(bucket + "/" + path).digest("hex").slice(0, 16);

function setup(t, mode) {
  const logs = [], calls = [];
  for (const method of ["log", "warn", "error"]) {
    t.mock.method(console, method, (...args) => {
      logs.push([method, ...args]);
      if (mode === "console") throw failure;
    });
  }
  const run = { logs, calls };
  const storage = {
    listV2: () => ({ data: { objects: [], hasNext: false } }),
    createSignedUploadUrl(path) { run.stage = path; return { data: { signedUrl } }; },
    info: () => ({ data: { size: 5, contentType: type } }),
    createSignedUrl: () => ({ data: { signedUrl } }),
    remove(paths) {
      calls.push(["stage", paths]);
      return { error: mode === "cancel" || mode === "console" ? failure : null };
    },
  };
  // 모의 환경과 명시한 모듈만 주입한다. SDK나 실제 fetch로 대체하지 않는다.
  const modules = {
    "server-only": {}, "node:crypto": crypto, mongodb: { ObjectId },
    "@/lib/cleanup-log.mjs": cleanupLog, "@/lib/pdf-staging-cleanup.mjs": staging,
    "@/lib/supabase-admin": { getSupabaseAdminClient: () => ({ storage: { from: () => storage } }) },
    "@/features/admin-auth/admin-auth.service": { isSameOriginRequest: () => true },
    "@/features/admin-auth/admin-authorization": { authorizeCurrentAdmin: () => ({ ok: true, admin: { id: "fake-admin" } }) },
  };
  const load = (key) => { assert.ok(Object.hasOwn(modules, key), key); return modules[key]; };
  const exports = {};
  new Function("require", "exports", "process", "fetch", code)(load, exports,
    { env: { SHALOM_SUPABASE_SECRET_KEY: secret } }, () => new Response("%PDF-", { headers: { "content-type": type } }));
  const date = new Date();
  const options = {
    domain: "news", maxBytes: 100, bucket: () => bucket,
    find: () => ({ updatedAt: date.toISOString(), isEditable: true }),
    validateMetadata: () => ({ expectedUpdatedAt: date, label: "가상 제목" }),
    validateFile: (file) => ({ buffer: Buffer.from("%PDF-"), originalFileName: file.name, byteSize: file.size }),
    upload(postId, path) {
      calls.push(["upload", postId, path]);
      run.final = path;
      if (mode === "compensation") throw failure;
      return { bucket, objectPath: path };
    },
    attach({ attachment }) {
      calls.push(["attach", attachment.objectPath, attachment.originalFileName]);
      if (mode === "uncertain") throw failure;
      if (mode === "conflict") return { ok: false, reason: "edit_conflict" };
      return { ok: true, previousAttachment: previous };
    },
    remove(...args) {
      calls.push(["remove", ...args]);
      if (mode === "compensation" || mode === "previous") throw failure;
    },
  };
  run.send = async (body, status) => {
    const request = new Request("https://example.invalid", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const response = await exports.handlePrivatePdfTransfer(request, id, options);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    return response.json();
  };
  run.options = options;
  return run;
}

for (const [mode, status, error] of [
  ["success", 200], ["cancel", 503, "staging_cleanup_pending"], ["console", 503, "staging_cleanup_pending"],
  ["compensation", 503, "staging_cleanup_pending"], ["uncertain", 503, "attachment_outcome_unknown"],
  ["conflict", 409, "edit_conflict"], ["previous", 503, "attachment_cleanup_pending"],
]) {
  test(`PDF 전송 ${mode} 시 응답·처리 순서와 전체 콘솔 인수 확인`, async (t) => {
    const run = setup(t, mode);
    const prepared = await run.send({ action: "prepare", name, size: 5, type }, 200);
    assert.deepEqual(prepared, { ok: true, uploadUrl: signedUrl, intent: prepared.intent });
    const cancel = mode === "cancel" || mode === "console";
    const result = await run.send({ action: cancel ? "cancel" : "finalize", intent: prepared.intent }, status);
    assert.deepEqual(result, error ? { ok: false, error } : { ok: true, redirectTo: `/admin/news/${id}?mediaUpdated=1` });

    const expected = [["stage", [run.stage]]];
    if (!cancel) {
      assert.match(run.final, new RegExp(`^shalom-house/news/${id}/attachments/[a-f0-9]{24}\\.pdf$`));
      expected.push(["upload", id, run.final]);
      if (mode !== "compensation") expected.push(["attach", run.final, name]);
      if (mode === "compensation" || mode === "conflict") expected.push(["remove", id, bucket, run.final]);
      if (mode === "previous" || mode === "success") expected.push(["remove", id, previous.bucket, previous.objectPath]);
    }
    assert.deepEqual(run.calls, expected);
    if (cancel) {
      assert.deepEqual(run.logs, [["error", "PDF 임시 파일 정리 실패", {
        domain: "news", reason: "staging_cleanup_failed", fingerprint: fingerprint(bucket, run.stage),
      }]]);
    } else if (status === 503) {
      assert.deepEqual(run.logs, [["error", "PDF 첨부 확정 결과 확인 필요", {
        domain: "news", reason: "attachment_outcome_unknown",
        fingerprint: mode === "previous" ? fingerprint(previous.bucket, previous.objectPath) : fingerprint(bucket, run.final),
      }]]);
    } else assert.deepEqual(run.logs, []);
  });
}

test("이전 첨부의 로그 필드 구성에 실패해도 기존 503 응답과 삭제 횟수를 유지", async (t) => {
  const run = setup(t, "previous");
  let reads = 0;
  run.options.attach = () => ({ ok: true, previousAttachment: {
    objectPath: previous.objectPath,
    get bucket() {
      if (++reads > 1) throw failure;
      return previous.bucket;
    },
  } });
  const { intent } = await run.send({ action: "prepare", name, size: 5, type }, 200);
  assert.deepEqual(await run.send({ action: "finalize", intent }, 503), { ok: false, error: "attachment_cleanup_pending" });
  assert.deepEqual(run.calls.filter(([op]) => op === "remove"), [["remove", id, previous.bucket, previous.objectPath]]);
  assert.deepEqual(run.logs, []);
});

test("일반 PDF 오류와 잘못된 도메인은 고정된 값만 기록", async (t) => {
  const run = setup(t);
  run.options.bucket = () => { throw failure; };
  for (const domain of ["programs", failure.name]) {
    run.options.domain = domain;
    assert.deepEqual(await run.send({ action: "prepare" }, 503), { ok: false, error: "unavailable" });
  }
  assert.deepEqual(run.calls, []);
  assert.deepEqual(run.logs, ["programs", "unknown"].map((domain) =>
    ["error", "PDF 처리 실패", { domain, reason: "transfer_failed" }]));
});
