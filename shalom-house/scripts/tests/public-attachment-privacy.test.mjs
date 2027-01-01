import assert from "node:assert/strict";
import { Hash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import ts from "typescript";
import * as cleanupLog from "../../src/lib/cleanup-log.mjs";

const root = resolve(import.meta.dirname, "../../src");
const require = createRequire(import.meta.url);
const { ObjectId } = require("mongodb");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const loaded = new Map();
const mocks = {
  "server-only": {},
  "@/lib/cleanup-log.mjs": cleanupLog,
  "cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
  "@/lib/mongodb": { getMongoDatabase: async () => ({ collection: () => collection }) },
  "@/features/gallery/gallery.repository": {
    findPublicGalleryCoversByIds: async () => new Map(), findPublicGalleryCoverById: async () => null,
  },
};
let collection;

function load(path) {
  const file = [path + ".ts", path + ".tsx"].find(existsSync);
  if (loaded.has(file)) return loaded.get(file).exports;
  const entry = { exports: {} };
  loaded.set(file, entry);
  const localRequire = (name) => Object.hasOwn(mocks, name) ? mocks[name]
    : name.endsWith(".json") ? require(resolve(dirname(file), name))
    : name.startsWith("@/") ? load(resolve(root, name.slice(2)))
    : name.startsWith(".") ? load(resolve(dirname(file), name)) : require(name);
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  new Function("require", "module", "exports", "process", code)(localRequire, entry, entry.exports, { env });
  return entry.exports;
}

const date = new Date("2025-01-02");
const before = new Date("2025-01-01");
const after = new Date("2025-01-03");

function row(id, publishedAt = date, overrides = {}) {
  return {
    _id: new ObjectId(id.toString(16).padStart(24, "0")), slug: `post-${id}`, title: `제목 ${id}`,
    category: "notice", publishedAt, createdAt: before, updatedAt: after,
    publicationStatus: "published", approvalStatus: "approved", summary: "요약",
    body: ["일반 본문"], purpose: "목적", operationStatusLabel: null, sortOrder: 100,
    ...overrides,
  };
}

function comparable(value) {
  return value instanceof ObjectId ? value.toHexString() : value instanceof Date ? value.getTime() : value;
}

function matches(row, filter) {
  return Object.entries(filter).every(([field, condition]) => {
    if (field === "$and") return condition.every((item) => matches(row, item));
    if (field === "$or") return condition.some((item) => matches(row, item));
    const actual = comparable(row[field]);
    if (condition === null) return actual == null;
    if (typeof condition !== "object" || condition instanceof Date || condition instanceof ObjectId) {
      return actual === comparable(condition);
    }
    return Object.entries(condition).every(([operator, operand]) => {
      const expected = comparable(operand);
      switch (operator) {
        case "$exists": return Object.hasOwn(row, field) === operand;
        case "$type": assert.equal(operand, "objectId"); return row[field] instanceof ObjectId;
        case "$ne": return operand === null ? actual != null : actual !== expected;
        case "$lt": return actual < expected;
        case "$lte": return actual <= expected;
        case "$gt": return actual > expected;
        case "$regex": return typeof actual === "string" && operand.test(actual);
        default: throw new Error(`모의 조회에서 지원하지 않는 연산자: ${operator}`);
      }
    });
  });
}

function project(row, projection) {
  if (!projection) return row;
  return Object.fromEntries(Object.entries(row).filter(([field]) => field === "_id" || projection[field] === 1));
}
const env = {
  SHALOM_SUPABASE_DOCUMENTS_PRIVATE_BUCKET: "test-private",
  SHALOM_SUPABASE_URL: "https://storage.invalid",
  SHALOM_SUPABASE_SECRET_KEY: "mock",
};
let signed;
let failSigning;
const actor = { id: "synthetic-admin", role: "admin", displayName: "가상 관리자" };
const origin = "https://test.invalid";
let operations;
let removeError;
function captureAdminLogs(t, fail = false) {
  const logs = [];
  for (const method of ["log", "warn", "error"]) {
    t.mock.method(console, method, (...args) => {
      logs.push([method, ...args]);
      if (fail) throw removeError;
    });
  }
  return logs;
}

mocks["@supabase/supabase-js"] = { createClient: () => ({ storage: { from: (bucket) => ({
  async remove(paths) {
    operations.push(["remove", bucket, paths]);
    if (removeError) throw removeError;
    return { error: null };
  },
  async createSignedUrl(path, seconds) {
    signed = { bucket, path, seconds };
    if (failSigning) throw new Error(path);
    return { data: { signedUrl: "https://storage.invalid/" + path + "?token=mock" } };
  },
}) } }) };
mocks["@/lib/private-pdf-transfer"] = { handlePrivatePdfTransfer: () => new Response(null, { status: 204 }) };
mocks["@/features/admin-auth/admin-authorization"] = {
  async authorizeCurrentAdmin(permission) {
    assert.equal(permission, "content.update");
    return { ok: true, admin: actor };
  },
};
mocks["@/features/admin-auth/admin-auth.service"] = {
  getCurrentAdmin: async () => actor, isSameOriginRequest: (request) => request.headers.get("origin") === origin,
};

const { ContentAttachment } = load(resolve(root, "components/layout/content-attachment"));
const render = (attachment) => renderToStaticMarkup(createElement(ContentAttachment, { headingId: "files", attachment }));
const names = ["TEST_PERSON_001_상담기록.pdf", "내부검토용_TEST_USER_002.pdf",
  "TEST_PERSON_003 최종수정.PDF", "TEST_USER_004 (수정본).pdf"];
const label = "공개 안내";
const bucket = env.SHALOM_SUPABASE_DOCUMENTS_PRIVATE_BUCKET;

for (const [domain, type, idField, download] of [
  ["news", "News", "newsPostId", "news-attachment.pdf"],
  ["programs", "Program", "programId", "program-attachment.pdf"],
]) {
  const feature = "features/" + domain + "/" + type.toLowerCase();
  const repository = load(resolve(root, feature + ".mongo-repository"));
  const repo = new repository["Mongo" + type + "Repository"]();
  const find = repository["findPublished" + type + "AttachmentBySlug"];
  const route = load(resolve(root, "app/api/" + domain + "/[slug]/attachment/route"));
  const id = row(1)._id.toHexString();
  const objectPath = "shalom-house/" + domain + "/" + id + "/attachments/" + new ObjectId().toHexString() + ".pdf";
  const href = "/api/" + domain + "/post-1/attachment";
  let post;
  const adminRepository = {
    ["isValidAdmin" + type + "Id"]: (value) => value === id,
    ["inspectAdmin" + type + "MediaTarget"]: async () => ({ ok: true }),
    ["findAdmin" + type + "PostById"]: async () => post,
    ["removeAdmin" + type + "Attachment"]: async (input) => {
      operations.push(["unlink", input]);
      return { ok: true, previousAttachment: post.attachment };
    },
    ["setAdmin" + type + "Attachment"]: () => assert.fail("예상하지 않은 첨부"),
  };
  mocks["@/" + feature + ".admin-repository"] = adminRepository;
  const admin = load(resolve(root, "app/api/admin/" + domain + "/[id]/attachment/route"));
  function setup(fields = {}, changes = {}) {
    signed = null;
    failSigning = false;
    operations = [];
    removeError = null;
    post = row(1, date, { category: domain === "news" ? "notice" : "생활",
      attachment: { label, originalFileName: names[0], bucket, objectPath, byteSize: 2048,
        contentType: "application/pdf", storedAt: date, ...fields }, ...changes });
    collection = { async findOne(filter, options) {
      return matches(post, filter) ? project(post, options?.projection) : null;
    } };
  }
  const get = (slug = "post-1") => route.GET(null, { params: Promise.resolve({ slug }) });
  const detail = () => repo.findPublishedBySlug("post-1");
  const number = domain === "news" ? 1 : 2;

  const storage = load(resolve(root, feature + ".storage"));
  const removeMethod = "removePrivate" + type + "Attachment";
  const removeBody = JSON.stringify({ expectedUpdatedAt: after.toISOString(), removeConfirmed: true });
  const remove = ({ body = removeBody, headers = {}, target = id } = {}) => admin.DELETE(new Request(origin, {
    method: "DELETE", headers: { "content-type": "application/json", origin, ...headers }, body,
  }), { params: Promise.resolve({ id: target }) });

  test(domain + " 관리자 POST는 첨부 처리를 한 번 위임", async (t) => {
    setup();
    const logs = captureAdminLogs(t);
    const transfer = t.mock.method(mocks["@/lib/private-pdf-transfer"], "handlePrivatePdfTransfer");
    const request = new Request(origin, { method: "POST" });
    const response = await admin.POST(request, { params: Promise.resolve({ id }) });
    assert.equal(transfer.mock.callCount(), 1);
    const { arguments: [input, postId, options], result } = transfer.mock.calls[0];
    assert.equal(input, request);
    assert.equal(postId, id);
    assert.equal(response, result);
    assert.equal(options.domain, domain);
    assert.equal(options.remove, storage[removeMethod]);
    assert.equal(options.attach, adminRepository["setAdmin" + type + "Attachment"]);
    assert.deepEqual(operations, []);
    assert.deepEqual(logs, []);
  });

  for (const scenario of ["정상", "첨부 없음", "삭제 실패", "지문 오류", "콘솔 오류"]) {
    test(domain + " 관리자 DELETE " + scenario + " 시 로그·응답과 삭제 순서", async (t) => {
      setup({}, scenario === "첨부 없음" ? { attachment: null } : {});
      const logs = captureAdminLogs(t, scenario === "콘솔 오류");
      const failed = !["정상", "첨부 없음"].includes(scenario);
      if (failed) removeError = Object.assign(new Error("mongodb://test.invalid\n" + names[0]), {
        name: "Authorization: Bearer synthetic\nCookie: session=fake",
        stack: "test@example.invalid 010-0000-0000",
        response: { data: { actor, post, key: "fake-supabase-secret", url: "https://test.invalid/?token=fake" } },
        toJSON() { throw new Error(objectPath); },
        toString() { throw new Error(objectPath); },
      });
      const spy = t.mock.method(storage, removeMethod);
      const fields = { domain, reason: "attachment_delete_failed" };
      if (scenario === "지문 오류") {
        t.mock.method(Hash.prototype, "digest", () => { throw removeError; });
      } else if (failed) {
        fields.fingerprint = cleanupLog.cleanupObjectFields(domain, bucket, objectPath).fingerprint;
        assert.match(fields.fingerprint, /^[a-f0-9]{16}$/);
      }

      const response = await remove();
      assert.equal(response.status, failed ? 503 : 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), failed ? { ok: false, error: "attachment_cleanup_pending" }
        : { ok: true, redirectTo: `/admin/${domain}/${id}?mediaUpdated=1` });
      const expected = [["unlink", { id, expectedUpdatedAt: after, actor }]];
      if (post.attachment) expected.push(["remove", bucket, [objectPath]]);
      assert.deepEqual(operations, expected);
      assert.deepEqual(spy.mock.calls.map(call => call.arguments), post.attachment ? [[id, bucket, objectPath]] : []);
      const message = domain === "news" ? "기존 소식 PDF 삭제 실패" : "기존 프로그램 PDF 삭제 실패";
      assert.deepEqual(logs, failed ? [["error", message, fields]] : []);
    });
  }

  test(domain + " 관리자 DELETE 권한·입력·DB 오류 시 Storage 삭제 없음", async (t) => {
    setup();
    const logs = captureAdminLogs(t);
    const spy = t.mock.method(storage, removeMethod);
    async function rejected(status, error, input) {
      const response = await remove(input);
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), { ok: false, error });
    }
    await rejected(403, "forbidden", { headers: { origin: "https://other.invalid" } });
    await rejected(404, "not_found", { target: "invalid" });
    const auth = t.mock.method(mocks["@/features/admin-auth/admin-authorization"], "authorizeCurrentAdmin");
    for (const [status, reason] of [[401, "unauthorized"], [403, "forbidden"]]) {
      auth.mock.mockImplementationOnce(async () => ({ ok: false, reason }));
      await rejected(status, reason);
    }
    await rejected(415, "unsupported_media_type", { headers: { "content-type": "text/plain" } });
    await rejected(413, "payload_too_large", { headers: { "content-length": "16385" } });
    await rejected(413, "payload_too_large", { body: "x".repeat(16385) });
    await rejected(400, "invalid_json", { body: "{" });
    await rejected(400, "validation", { body: "{}" });
    const unlink = t.mock.method(adminRepository, "removeAdmin" + type + "Attachment");
    for (const [status, reason] of [[404, "not_found"], [409, "edit_conflict"], [503, "invalid_document"]]) {
      unlink.mock.mockImplementationOnce(async () => ({ ok: false, reason }));
      await rejected(status, reason);
    }
    unlink.mock.mockImplementationOnce(async () => { throw new Error(objectPath); });
    await rejected(503, "unavailable");
    assert.equal(spy.mock.callCount(), 0);
    assert.deepEqual(operations, []);
    assert.deepEqual(logs, []);
  });

  test("T0" + number + " " + domain + " 공개 상세", async () => {
    setup();
    const dto = await detail();
    assert.deepEqual(dto.attachment, { label, href, byteSize: 2048 });
    assert.ok(!JSON.stringify(dto).includes(names[0]));
  });
  test("T0" + (number + 2) + " " + domain + " 다운로드 조회", async () => {
    setup();
    assert.deepEqual(await find("post-1"), { [idField]: id, bucket, objectPath });
  });
  test("T0" + (number + 4) + " " + domain + " 서명과 리다이렉트", async () => {
    setup();
    const response = await get();
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.deepEqual(signed, { bucket, path: objectPath, seconds: 30 });
    assert.equal(new URL(response.headers.get("location")).searchParams.get("download"), download);
  });
  test("T08 " + domain + " 표시명 비교", async () => {
    for (const candidate of ["TEST_USER 01 .PDF", "TEST_USER 01", "TEST_USER 01.pdf", label]) {
      setup({ label: candidate, originalFileName: "TEST_USER 01 .PDF" });
      assert.equal((await detail()).attachment.label, candidate === label ? label : "첨부 문서");
    }
  });
  test("T09 " + domain + " 공개 조건 및 저장 검증", async () => {
    for (const changes of [{ publicationStatus: "draft" }, { approvalStatus: "pending" },
      { publishedAt: new Date("2999-01-01") }, { deletedAt: date }, { attachment: null }]) {
      setup({}, changes);
      assert.equal((await get()).status, 404);
      assert.equal(signed, null);
    }
    for (const fields of [{ bucket: "other" }, { byteSize: 0 }, { label: "" }, { originalFileName: "bad.exe" },
      { objectPath: "bad" }, { objectPath: objectPath.replace(id, new ObjectId().toHexString()) }]) {
      setup(fields);
      assert.equal((await get()).status, 404);
      assert.equal(signed, null);
    }
    setup();
    assert.equal((await get("absent")).status, 404);
    assert.equal((await get("../bad")).status, 404);
    assert.equal(signed, null);
  });
  test("T10 " + domain + " 관리자 다운로드 원본명 유지", async () => {
    setup();
    await detail();
    const response = await admin.GET(null, { params: Promise.resolve({ id }) });
    assert.equal(post.attachment.originalFileName, names[0]);
    assert.equal(new URL(response.headers.get("location")).searchParams.get("download"), names[0]);
  });
  test("T11 " + domain + " 가상 원본명 비노출", async () => {
    for (const originalFileName of names) {
      setup({ originalFileName, label: originalFileName });
      const dto = await detail();
      const response = await get();
      const location = new URL(response.headers.get("location"));
      assert.equal(location.searchParams.get("download"), download);
      const output = JSON.stringify([dto, render(dto.attachment), [...response.headers]]);
      assert.ok(!output.includes(originalFileName));
      assert.ok(!output.includes(encodeURIComponent(originalFileName)));
      assert.ok(!decodeURIComponent(output.replaceAll("+", " ")).includes(originalFileName));
    }
  });
  test("T12 " + domain + " 오류 정보 최소화", async () => {
    setup();
    failSigning = true;
    for (const [slug, status] of [["absent", 404], ["post-1", 503]]) {
      const response = await get(slug);
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("location"), null);
      assert.equal(await response.text(), "");
    }
  });
}

test("T07 첨부파일 HTML과 빈 상태", () => {
  for (const [byteSize, size] of [[2048, "2 KB"], [1572864, "1.5 MB"]]) {
    const html = render({ label, byteSize, href: "/file", originalFileName: names[0] });
    for (const value of [label, "PDF · " + size, "PDF 내려받기", 'href="/file"', 'aria-labelledby="files"']) {
      assert.ok(html.includes(value), value);
    }
    assert.ok(!html.includes(names[0]));
  }
  assert.equal(render(null), "");
});
