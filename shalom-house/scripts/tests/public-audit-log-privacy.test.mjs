import * as cleanupLog from "../../src/lib/cleanup-log.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

const root = resolve(import.meta.dirname, "../../src");
const require = createRequire(import.meta.url);
const { ObjectId } = require("mongodb");
const loaded = new Map();
const mocks = {
  "@/lib/cleanup-log.mjs": cleanupLog,
  "server-only": {},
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
  new Function("require", "module", "exports", code)(localRequire, entry, entry.exports);
  return entry.exports;
}

const news = new (load(resolve(root, "features/news/news.mongo-repository")).MongoNewsRepository)();
const programs = new (load(resolve(root, "features/programs/program.mongo-repository")).MongoProgramRepository)();
const histories = [
  ["gallery", "galleryItemId", load(resolve(root, "features/gallery/gallery.audit-repository")).listAdminGalleryAuditHistory],
  ["news", "newsPostId", load(resolve(root, "features/news/news.audit-repository")).listAdminNewsAuditHistory],
  ["programs", "programId", load(resolve(root, "features/programs/program.audit-repository")).listAdminProgramAuditHistory],
];
const date = new Date("2024-01-01");
const id = new ObjectId(), eventId = new ObjectId();
const row = { _id: id, slug: "test-news", title: "가상 제목", summary: "요약", category: "notice",
  publishedAt: date, updatedAt: date, createdAt: date, publicationStatus: "published", approvalStatus: "approved",
  purpose: "목적", operationStatusLabel: null, sortOrder: 2, body: ["가상 본문"] };
const invalid = { ...row, title: "", bodyDocument: {} };
const queries = [];
function data(rows) {
  queries.length = 0;
  collection = {
    findOne(filter) { queries.push({ filter }); return rows[0]; },
    countDocuments(filter) { queries.push({ filter }); return rows.length; },
    find(filter) {
      const q = { filter };
      queries.push(q);
      return { sort(value) { q.sort = value; return this; }, limit(n) { q.limit = n; return this; },
        skip(n) { q.skip = n; return this; }, toArray() { return rows; } };
    },
  };
}
async function capture(run, fail = false) {
  const logs = [], original = {};
  for (const method of ["log", "warn", "error"]) {
    original[method] = console[method];
    console[method] = (...args) => {
      logs.push([method, ...args]);
      if (fail) throw Error("synthetic");
    };
  }
  try { await run(); } finally { Object.assign(console, original); }
  return logs;
}

const sensitive = {
  documentId: String(id), auditEventId: String(eventId), adminId: String(new ObjectId()),
  account: "private-admin", email: "private@example.invalid", phone: "010-0000-0000",
  inquiry: "가상 문의", donor: "가상 후원자", donation: "가상 후원 내역",
  originalFileName: "가상 원본.pdf", bucket: "private-bucket", objectPath: "private/path.pdf",
  connectionString: "mongodb://private.invalid", secret: "synthetic-service-key",
  headers: { Authorization: "Bearer synthetic", Cookie: "private-session" },
  response: { data: [{ signedUrl: "https://private.invalid/file?token=private" }],
    error: new Error("가상 오류\n가상 스택", { cause: new Error("가상 내부 오류") }) },
};
const rich = { version: 1, document: { type: "doc", content: [
  { type: "paragraph", content: [{ type: "text", text: row.body[0] }] },
] } };
const badRow = { ...invalid, ...sensitive, slug: "", title: row.title };
const expected = [
  ["error", "소식 서식 문서 검증 실패", { reason: "public_news_body_document_invalid" }],
  ["error", "공개 뉴스 문서 검증에 실패했습니다.", { reason: "public_news_document_invalid" }],
  ["error", "공개 프로그램 문서 검증에 실패했습니다.", { reason: "public_program_document_invalid" }],
];
for (const fail of [false, true]) {
  test("B·C·F 공개 상세, 목록과 일반 본문 대체, 콘솔 예외 " + fail, async () => {
    const logs = await capture(async () => {
      data([{ ...row, bodyDocument: rich }]);
      const valid = await news.findPublishedBySlug(row.slug);
      assert.deepEqual(valid.bodyDocument, rich);
      assert.equal(queries.length, 1);
      data([{ ...row, ...sensitive, bodyDocument: {} }]);
      const fallback = await news.findPublishedBySlug(row.slug);
      assert.deepEqual(fallback.body, row.body);
      assert.equal(fallback.bodyDocument, undefined);
      assert.equal(queries.length, 1);
      for (const repo of [news, programs]) {
        data([badRow, row]);
        const items = await repo.listPublished({ limit: 4 });
        assert.deepEqual(items.map(x => [x.id, x.slug, x.title]), [[String(id), row.slug, row.title]]);
        assert.equal(queries.length, 1);
        const [{ filter, sort, limit }] = queries;
        assert.equal(filter.publicationStatus, "published");
        assert.equal(filter.approvalStatus, "approved");
        assert.ok(filter.publishedAt.$lte instanceof Date);
        assert.deepEqual(filter.$or, [{ deletedAt: { $exists: false } }, { deletedAt: null }]);
        assert.equal(limit, 4);
        assert.deepEqual(sort, { ...(repo === programs ? { sortOrder: 1 } : {}), publishedAt: -1, _id: -1 });
      }
      data([row, badRow]);
      const page = await news.searchPublished({ page: 2, pageSize: 1 });
      assert.deepEqual([page.page, page.total, page.items.length], [2, 2, 1]);
      assert.equal(queries.length, 2);
      assert.equal(queries[1].skip, 1);
      data([{ ...row, deletedAt: date }, { ...row, publicationStatus: "private" }]);
      assert.deepEqual(await programs.listPublished(), []);
    }, fail);
    assert.deepEqual(logs, [...expected, expected[1], expected[2], expected[2]]);
  });

  test("D·F 세 도메인의 감사 이력 혼합 조회, 콘솔 예외 " + fail, async () => {
    for (const [domain, field, list] of histories) {
      const event = { _id: eventId, [field]: id, schemaVersion: 1, occurredAt: date,
        action: domain === "gallery" ? "draft_created" : "revision_started",
        actor: { displayName: sensitive.account, adminId: id }, changedFields: ["title"],
        fromVersionAt: null, toVersionAt: date,
        before: { publicationStatus: "review", approvalStatus: "approved", requiresReapproval: false },
        after: { publicationStatus: "draft", approvalStatus: "pending", requiresReapproval: true } };
      data([event, { ...event, action: "bad", before: sensitive, after: sensitive, changedFields: [row.title] }]);
      const logs = await capture(async () => {
        const result = await list({ contentId: String(id), limit: 150 });
        assert.equal(result.length, 1);
        assert.equal(result[0].id, String(eventId));
        assert.equal(result[0].actorDisplayName, sensitive.account);
        assert.equal(result[0].occurredAt, date.toISOString());
        assert.ok(result[0].actionLabel);
        assert.equal(queries.length, 1);
        assert.deepEqual(queries[0], { filter: { [field]: id }, sort: { occurredAt: -1, _id: -1 }, limit: 100 });
      }, fail);
      assert.deepEqual(logs, [["error", "관리자 감사 이벤트 검증에 실패했습니다.", { domain, reason: "audit_event_invalid" }]]);
    }
  });
}

test("E 로그용 ID 변환·직렬화·추가 조회 방지 및 필드 구성 예외 격리", async () => {
  let calls = 0;
  const trap = () => { calls++; throw Error("접근 금지"); };
  const poison = Object.assign(new ObjectId(), { toString: trap, toHexString: trap, toJSON: trap });
  const rows = [{}, { _id: null }, { _id: 42 }, { _id: poison }].map(fields => ({ ...fields, toJSON: trap }));
  const logs = await capture(async () => {
    for (const repo of [news, programs]) {
      data([...rows, row]);
      assert.equal((await repo.listPublished()).length, 1);
      assert.equal(queries.length, 1);
    }
    for (const [, , list] of histories) {
      data(rows);
      assert.deepEqual(await list({ contentId: String(id) }), []);
      assert.equal(queries.length, 1);
    }
    assert.doesNotThrow(() => cleanupLog.writeCleanupLog(() => { throw sensitive.response.error; }));
  });
  assert.equal(logs.length, 20);
  assert.doesNotThrow(() => JSON.stringify(logs));
  assert.equal(calls, 0);
});

test("G 문의·후원 API 예외가 로그에 전달되지 않고 503 응답을 유지한다", async () => {
  const error = Object.assign(sensitive.response.error, { name: sensitive.account, data: sensitive });
  mocks["@/features/admin-auth/admin-authorization"] = { authorizeCurrentAdmin: async () => { throw error; } };
  mocks["@/features/admin-auth/admin-auth.service"] = { isSameOriginRequest: () => true };
  for (const domain of ["inquiries", "donors", "donations"]) {
    const key = domain === "inquiries" ? "inquiries/inquiry" : "donations/" + domain.slice(0, -1);
    mocks["@/features/" + key + ".admin-repository"] = {};
    mocks["@/features/" + key + ".validation"] = {};
    const route = load(resolve(root, "app/api/admin/" + domain + "/[id]/route"));
    for (const fail of [true, false]) {
      const logs = await capture(async () => {
        const response = await route.PUT(new Request("https://example.invalid", { method: "PUT" }),
          { params: Promise.resolve({ id: String(id) }) });
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), { ok: false, error: "unavailable" });
      }, fail);
      const label = { inquiries: "문의 수정 실패", donors: "donor update failed", donations: "donation update failed" };
      assert.deepEqual(logs, [["error", label[domain], { reason: "unavailable" }]]);
    }
  }
});
