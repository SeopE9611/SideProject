import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import ts from "typescript";
import * as cleanupLog from "../../src/lib/cleanup-log.mjs";

const root = resolve(import.meta.dirname, "../../src");
const require = createRequire(import.meta.url);
const { ObjectId } = require("mongodb");
const loaded = new Map();
const bucket = "test-private";
const env = { SHALOM_SUPABASE_DOCUMENTS_PRIVATE_BUCKET: bucket };
const actor = { id: new ObjectId().toHexString(), role: "admin", displayName: "테스트" };
let admin, post, events, failAudit;
const mocks = {
  "@/lib/cleanup-log.mjs": cleanupLog,
  "server-only": {},
  "@/lib/mongodb": { getMongoDatabase: async () => database, getMongoClient: async () => client },
  "@/features/admin-auth/admin-auth.service": { getCurrentAdmin: async () => admin,
    isSameOriginRequest: (request) => request.headers.get("origin") === new URL(request.url).origin },
  "@/features/gallery/gallery.repository": {
    findPublicGalleryCoversByIds: async () => new Map(), findPublicGalleryCoverById: async () => ({ altText: "활동" }),
  },
  "@/features/gallery/gallery.mongo-repository": { isValidStoredGalleryItem: () => true },
  "@/lib/supabase-admin": { getGalleryPrivateBucketName: () => bucket,
    getSupabaseAdminClient: () => ({ storage: { from: () => ({ upload: async (path) => ({ data: { path } }), download: async () => ({ data: new Blob(["test"]) }) }) } }) },
};

mocks["./admin-auth.service"] = mocks["@/features/admin-auth/admin-auth.service"];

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
    body: ["일반 본문"],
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
    const raw = field.split(".").reduce((value, key) => value?.[key], row);
    const actual = comparable(raw);
    if (condition === null) return actual == null;
    if (typeof condition !== "object" || condition instanceof Date || condition instanceof ObjectId) {
      return actual === comparable(condition);
    }
    return Object.entries(condition).every(([operator, operand]) => {
      const expected = comparable(operand);
      switch (operator) {
        case "$exists": return Object.hasOwn(row, field) === operand;
        case "$in": return operand.includes(actual);
        case "$type": return { date: raw instanceof Date, null: raw === null, objectId: raw instanceof ObjectId }[operand];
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

// 트랜잭션을 직렬화하고 실패하면 이전 문서와 감사 기록으로 복구한다.
let queue = Promise.resolve();
const client = { startSession: () => ({
  endSession() {},
  withTransaction(work) {
    const run = queue.then(async () => {
      const snapshot = post;
      const length = events.length;
      try { return await work(); }
      catch (error) { post = snapshot; events.length = length; throw error; }
    });
    queue = run.catch(() => {});
    return run;
  },
}) };
const database = { collection(name) {
  if (name === "gallery_items") return { findOne: async ({ _id }) => ({ _id }) };
  assert.ok(["news_posts", "news_audit_events"].includes(name));
  const rows = () => name === "news_posts" ? [post].filter(Boolean) : events;
  return {
    findOne: async (filter) => rows().find((item) => matches(item, filter)) ?? null,
    find(filter) {
      return { sort() { return this; }, limit() { return this; },
        toArray: async () => rows().filter((item) => matches(item, filter)) };
    },
    async updateOne(filter, update) {
      const { bodyImages, ...conditions } = filter;
      if (!matches(post, conditions)) return { matchedCount: 0 };
      if (update.$push) post.bodyImages.push(update.$push.bodyImages);
      else {
        const asset = post.bodyImages.find((item) => matches(item, bodyImages.$elemMatch));
        if (!asset) return { matchedCount: 0 };
        asset.state = update.$set["bodyImages.$.state"];
      }
      return { matchedCount: 1 };
    },
    async findOneAndUpdate(filter, update, options) {
      assert.equal(name, "news_posts");
      if (!post || !matches(post, filter)) return null;
      const previous = post;
      post = { ...post, ...update.$set };
      for (const key of Object.keys(update.$unset ?? {})) delete post[key];
      return options.returnDocument === "after" ? post : previous;
    },
    async insertOne(event, options) {
      assert.equal(name, "news_audit_events");
      assert.ok(options.session);
      if (failAudit) throw new Error("감사 기록 실패");
      events.push(event);
    },
  };
} };

const { publicGalleryFilter } = load(resolve(root, "features/gallery/gallery.mongo-repository"));
const repo = load(resolve(root, "features/news/news.admin-repository"));
const audit = load(resolve(root, "features/news/news.audit-repository"));
const publicModule = load(resolve(root, "features/news/news.mongo-repository"));
const publicRepo = new publicModule.MongoNewsRepository();
const { POST } = load(resolve(root, "app/api/admin/news/[id]/publication/route"));
const { serveBodyImage, uploadBodyImage } = load(resolve(root, "features/news/body-image-storage"));
const id = row(1)._id.toHexString();
const imageId = "a".repeat(24);
const kept = "b".repeat(24);
const body = (text, ...ids) => ({ version: 1, document: { type: "doc", content: [
  { type: "paragraph", content: [{ type: "text", text }] },
  ...ids.map((imageId) => ({ type: "bodyImage", attrs: { imageId, alt: "산책길" } })),
] } });
function reset() {
  admin = actor;
  events = [];
  failAudit = false;
  post = row(1, date, { category: "notice", coverGalleryItemId: new ObjectId(), viewCount: 7,
    bodyDocument: body("일반 본문", imageId, kept),
    bodyImages: [imageId, kept].map((id) => ({ id, state: "attached", bucket, width: 10, height: 10,
      subjectPresence: "non_identifiable", expiresAt: null })),
    attachment: { label: "안내", originalFileName: "test.pdf", bucket, byteSize: 2048,
      objectPath: "shalom-house/news/" + id + "/attachments/" + new ObjectId() + ".pdf",
      contentType: "application/pdf", storedAt: date } });
}
const input = () => ({ id, actor, expectedUpdatedAt: post.updatedAt });
const change = (action) => repo.changeAdminNewsPublicationState({ ...input(), action });
async function stopped() {
  reset();
  assert.equal((await change("unpublish")).ok, true);
}
const origin = "https://test.invalid";
function request(fields = {}, headers = {}, key = id) {
  return POST(new Request(origin + "/api/admin/news/" + key + "/publication", {
    method: "POST", headers: { origin, "content-type": "application/json", ...headers },
    body: JSON.stringify({ action: "revise", expectedUpdatedAt: post.updatedAt.toISOString(),
      transitionConfirmed: true, ...fields }),
  }), { params: Promise.resolve({ id: key }) });
}
const imageStatus = async () => (await serveBodyImage("news", post.slug, imageId, false)).status;
const success = async (promise) => assert.equal((await promise).ok, true);
const blocked = async (promise) => assert.equal((await promise).ok, false);

const patch = load(resolve(root, "app/api/admin/news/[id]/route")).PATCH;
const direct = load(resolve(root, "app/api/admin/news/[id]/direct-publish/route")).POST;
const publish = load(resolve(root, "app/api/admin/news/[id]/publish/route")).POST;
const updateFields = { title: "제목 변경", category: "notice", body: "일반 본문", contentSafetyConfirmed: true };
async function call(handler, fields) {
  const response = await handler(new Request(origin, {
    method: handler === patch ? "PATCH" : "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ expectedUpdatedAt: post.updatedAt.toISOString(), ...fields }),
  }), { params: Promise.resolve({ id }) });
  return response.status;
}

for (const throws of [false, true]) {
  test(`관리자 뉴스 검증 실패 시 상세·목록과 로그 보호 (콘솔 ${throws ? "예외" : "정상"})`, async (t) => {
    const logs = [], calls = [];
    const invalid = row(1, date, { summary: "", title: "비공개 제목", body: ["비공개 본문"] });
    const valid = row(2);
    if (throws) t.mock.method(invalid._id, "toString", () => { throw new Error("ID 변환 금지"); });
    for (const method of ["log", "warn", "error"]) {
      t.mock.method(console, method, (...args) => {
        logs.push([method, ...args]);
        if (throws) throw new Error("합성 출력 오류");
      });
    }
    t.mock.method(database, "collection", (name) => {
      assert.equal(name, "news_posts");
      return {
        findOne({ _id }) { calls.push("findOne"); return _id.equals(valid._id) ? valid : invalid; },
        countDocuments() { calls.push("count"); return 23; },
        find() { calls.push("find"); return this; },
        sort(order) { calls.push(order); return this; },
        skip(offset) { calls.push(["skip", offset]); return this; },
        limit(size) { calls.push(["limit", size]); return this; },
        toArray() { calls.push("toArray"); return [row(3), invalid, valid]; },
      };
    });
    assert.equal(await repo.findAdminNewsPostById(id), null);
    const detail = await repo.findAdminNewsPostById(valid._id.toHexString());
    assert.deepEqual([detail.title, detail.body, detail.isRevision], [valid.title, valid.body, false]);
    const { items, ...page } = await repo.listAdminNewsPosts({ page: 3, filters: {} });
    assert.deepEqual(page, { page: 2, pageSize: 20, totalItems: 23, totalPages: 2 });
    assert.deepEqual(items.map(item => [item.slug, item.isRevision]), [["post-3", false], ["post-2", false]]);
    assert.deepEqual(calls, ["findOne", "findOne", "count", "find", { updatedAt: -1, _id: -1 },
      ["skip", 20], ["limit", 20], "toArray"]);
    assert.deepEqual(logs, [
      ["error", "관리자 뉴스 상세 문서 검증 실패", { reason: "news_detail_document_invalid" }],
      ["error", "관리자 뉴스 문서 검증 실패", { reason: "news_list_document_invalid" }],
    ]);
  });
}

test("T01~05, T11~24, T28~39, T49~51, T53 수정용 초안에서 이미지 제거 후 재검토·재게시", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
  reset();
  const original = post;
  const gallery = { _id: post.coverGalleryItemId, publicationStatus: "published", approvalStatus: "approved",
    publishedAt: date, subjectPresence: "none", consentStatus: "not_required" };
  assert.ok(matches(gallery, publicGalleryFilter()));
  assert.equal(await imageStatus(), 200);
  assert.ok(await publicModule.findPublishedNewsAttachmentBySlug(post.slug));
  assert.equal(await call(patch, updateFields), 409);
  await blocked(repo.removeAdminNewsAttachment(input()));
  await success(change("unpublish"));
  assert.deepEqual(post.publishedAt, date);
  assert.equal(await call(patch, updateFields), 409);
  assert.equal((await repo.findAdminNewsPostById(id)).canStartRevision, true);
  assert.equal((await request()).status, 200);
  for (const key of ["_id", "slug", "title", "summary", "body", "bodyDocument", "bodyImages",
    "coverGalleryItemId", "attachment", "viewCount", "createdAt"]) assert.deepEqual(post[key], original[key]);
  assert.deepEqual([post.publicationStatus, post.approvalStatus, post.publishedAt, post.requiresReapproval],
    ["draft", "pending", null, true]);
  assert.equal(events.filter((event) => event.action === "revision_started").length, 1);
  assert.deepEqual(post.revisionPublishedAt, date);
  assert.doesNotMatch(JSON.stringify(events.at(-1)), /일반 본문|test\.pdf|shalom-house|제목/);
  assert.equal((await request()).status, 409);
  assert.equal(await call(direct, { publishConfirmed: true }), 409);
  assert.equal(await call(publish, { publicationConfirmed: true }), 409);
  for (const field of ["requiresReapproval", "revisionPublishedAt", "publicationStatus", "approvalStatus", "publishedAt"])
    assert.equal(await call(patch, { ...updateFields, [field]: false }), 400);
  assert.ok((await audit.listAdminNewsAuditHistory({ contentId: id })).some((item) => item.actionLabel === "수정용 초안 전환"));
  assert.ok(matches(gallery, publicGalleryFilter()));
  assert.deepEqual(await publicRepo.listPublished(), []);
  assert.deepEqual(await publicRepo.listPublishedSitemapEntries(), []);
  assert.equal(await publicRepo.findPublishedBySlug(post.slug), null);
  assert.equal(await publicModule.findPublishedNewsAttachmentBySlug(post.slug), null);
  assert.equal(await imageStatus(), 404);
  await blocked(repo.directPublishAdminNewsPost(input()));
  await blocked(repo.publishAdminNews(input()));
  assert.equal(await call(patch, { ...updateFields, publishImmediately: true }), 400);
  assert.equal(await call(patch, { ...updateFields, slug: "different" }), 400);
  assert.equal(await call(patch, { ...updateFields, bodyDocument: post.bodyDocument }), 200);
  assert.equal(post.requiresReapproval, true);
  await success(repo.removeAdminNewsCoverImage(input()));
  assert.equal(post.coverGalleryItemId, null);
  const cover = new ObjectId();
  await success(repo.setAdminNewsCoverImage({ ...input(), galleryItemId: cover.toHexString() }));
  assert.ok(post.coverGalleryItemId.equals(cover));
  assert.ok(matches(gallery, publicGalleryFilter()));
  await success(repo.removeAdminNewsAttachment(input()));
  assert.equal(post.attachment, null);
  const replacement = { ...original.attachment, objectPath: "shalom-house/news/" + id + "/attachments/" + new ObjectId() + ".pdf" };
  await success(repo.setAdminNewsAttachment({ ...input(), attachment: replacement }));
  assert.deepEqual(post.attachment, replacement);
  await success(repo.removeAdminNewsAttachment(input()));
  const response = await uploadBodyImage(new Request(origin, {
    method: "POST", headers: { "content-type": "image/webp", "x-expected-updated-at": post.updatedAt.toISOString(),
      "x-non-identifiable-image": "true" }, body: readFileSync(resolve(root, "content/fixtures/assets/square.webp")),
  }), "news", id);
  assert.equal(response.status, 201);
  const added = (await response.json()).id;
  const draft = { ...post, body: ["수정한 본문"], bodyDocument: body("수정한 본문", kept, added) };
  await blocked(repo.updateAdminNewsDraft({ ...input(), draft: { ...draft, bodyDocument: body("수정한 본문", "c".repeat(24)) } }));
  await blocked(repo.updateAdminNewsDraft({ ...input(), draft: { ...draft, slug: "new" } }));
  await success(repo.updateAdminNewsDraft({ ...input(), draft }));
  assert.deepEqual(post.body, draft.body);
  assert.deepEqual(post.bodyImages.map((asset) => asset.state), ["discarded", "attached", "attached"]);
  assert.deepEqual(post.bodyDocument.document.content.slice(1).map((node) => node.attrs.imageId), [kept, added]);
  await success(repo.requestAdminNewsReview(input()));
  await blocked(repo.updateAdminNewsDraft({ ...input(), draft }));
  await blocked(repo.directPublishAdminNewsPost(input()));
  await blocked(repo.removeAdminNewsCoverImage(input()));
  await success(repo.decideAdminNewsReview({ ...input(), decision: "reject" }));
  assert.equal(post.requiresReapproval, true);
  await blocked(repo.directPublishAdminNewsPost(input()));
  await success(repo.updateAdminNewsDraft({ ...input(), draft }));
  await success(repo.requestAdminNewsReview(input()));
  await success(repo.decideAdminNewsReview({ ...input(), decision: "approve" }));
  assert.equal(post.requiresReapproval, undefined);
  assert.deepEqual(post.revisionPublishedAt, date);
  assert.equal(post.publishedAt, null);
  assert.equal(await publicRepo.findPublishedBySlug(post.slug), null);
  await blocked(repo.updateAdminNewsDraft({ ...input(), draft }));
  await blocked(repo.directPublishAdminNewsPost(input()));
  const approved = await repo.findAdminNewsPostById(id);
  assert.ok(approved.canPublish && approved.isRevision && !approved.canAdminPublish && !approved.isEditable);
  assert.equal(await call(publish, { publicationConfirmed: true }), 200);
  assert.deepEqual(post.publishedAt, date);
  assert.equal(post.revisionPublishedAt, undefined);
  assert.equal(await publicModule.findPublishedNewsAttachmentBySlug(post.slug), null);
  assert.equal((await serveBodyImage("news", post.slug, kept, false)).status, 200);
  t.mock.timers.tick(1000);
  assert.equal((await publicRepo.findPublishedBySlug(original.slug)).slug, original.slug);
  assert.equal(await imageStatus(), 404);
});

test("T06~10, T40~43 인증·권한·요청 형식·버전·상태 보호", async () => {
  await stopped();
  admin = null;
  assert.equal((await request()).status, 401);
  for (const role of ["editor", "publisher", "reviewer"]) {
    admin = { ...actor, role };
    assert.equal((await request()).status, 403);
  }
  admin = actor;
  assert.equal((await request({}, { origin: "https://other.invalid" })).status, 403);
  assert.equal((await request({}, { "content-type": "text/plain" })).status, 415);
  assert.equal((await request({ extra: "x".repeat(65536) })).status, 413);
  assert.equal((await request({}, {}, "bad")).status, 404);
  for (const fields of [{ expectedUpdatedAt: "bad" }, { actor }, { transitionConfirmed: false }, { transitionConfirmed: undefined }])
    assert.equal((await request(fields)).status, 400);
  assert.equal((await request({ expectedUpdatedAt: date.toISOString() })).status, 409);
  assert.equal(events.length, 1);
  post = { ...post, updatedAt: new Date(post.updatedAt.getTime() + 1) };
  assert.equal((await request()).status, 409);
  events = [];
  assert.equal((await request()).status, 409);
  assert.equal((await repo.findAdminNewsPostById(id)).canStartRevision, false);
  post = { ...post, approvalStatus: "pending" };
  await blocked(change("revise"));
  reset();
  await blocked(change("revise"));
  await success(change("archive"));
  await blocked(change("revise"));
  await success(repo.softDeleteAdminNews(input()));
  await blocked(change("revise"));
  post = null;
  assert.equal((await repo.changeAdminNewsPublicationState({ id, actor, expectedUpdatedAt: date, action: "revise" })).reason, "not_found");
});

test("T25~27 일반 초안과 단순 재게시 유지, 휴지통 복구로 재승인 우회 차단", async () => {
  reset();
  post = { ...post, publicationStatus: "draft", approvalStatus: "pending", publishedAt: null };
  await blocked(change("revise"));
  await success(repo.directPublishAdminNewsPost(input()));
  await success(change("unpublish"));
  const originalDate = post.publishedAt;
  await success(repo.directPublishAdminNewsPost(input()));
  assert.deepEqual(post.publishedAt, originalDate);
  await success(change("unpublish"));
  await success(change("revise"));
  await success(repo.softDeleteAdminNews(input()));
  await success(repo.restoreAdminNews(input()));
  assert.equal(post.requiresReapproval, true);
  await blocked(repo.directPublishAdminNewsPost(input()));
  await blocked(repo.publishAdminNews(input()));
});

test("T44, T47 동일 버전 경합을 양방향으로 직렬 실행", async () => {
  for (const other of [() => change("revise"), () => repo.directPublishAdminNewsPost(input()), () => repo.publishAdminNews(input()),
    () => repo.softDeleteAdminNews(input()), () => change("archive")]) {
    for (const reverse of [false, true]) {
      await stopped();
      const calls = [() => change("revise"), other];
      const results = await Promise.all((reverse ? calls.reverse() : calls).map((call) => call()));
      assert.equal(results.filter((result) => result.ok).length, 1);
      assert.equal(events.length, 2);
    }
  }
});

test("T48 감사 기록 실패 시 전환 롤백", async () => {
  await stopped();
  const previous = post;
  failAudit = true;
  await assert.rejects(change("revise"), /감사 기록 실패/);
  assert.equal(post, previous);
  assert.equal(events.length, 1);
});

test("T45~46 본문·미디어 저장과 검토 요청, 승인과 반려 경합", async () => {
  for (const save of [
    () => repo.updateAdminNewsDraft({ ...input(), draft: { ...post, title: "수정" } }),
    () => repo.removeAdminNewsCoverImage(input()), () => repo.removeAdminNewsAttachment(input()),
  ]) {
    for (const reverse of [false, true]) {
      await stopped();
      await success(change("revise"));
      const calls = [save, () => repo.requestAdminNewsReview(input())];
      const results = await Promise.all((reverse ? calls.reverse() : calls).map((call) => call()));
      assert.equal(results.filter((result) => result.ok).length, 1);
      assert.equal(results[0].ok, true);
      if (!reverse) await success(repo.requestAdminNewsReview(input()));
      const decisions = reverse ? ["approve", "reject"] : ["reject", "approve"];
      const outcomes = await Promise.all(decisions.map((decision) => repo.decideAdminNewsReview({ ...input(), decision })));
      assert.deepEqual(outcomes.map((result) => result.ok), [true, false]);
      assert.equal(Boolean(post.requiresReapproval), !reverse);
    }
  }
});

test("T06, T13, T18, T25, T52 게시 담당자 중단과 최초 승인, 재승인 직후 복구 보호", async () => {
  reset();
  await success(repo.changeAdminNewsPublicationState({ ...input(), actor: { ...actor, role: "publisher" }, action: "unpublish" }));
  assert.equal(post.publishedAt, null);
  await success(change("revise"));
  assert.deepEqual(post.revisionPublishedAt, date);
  await success(repo.requestAdminNewsReview(input()));
  await success(repo.decideAdminNewsReview({ ...input(), decision: "approve" }));
  await success(repo.softDeleteAdminNews(input()));
  await success(repo.restoreAdminNews(input()));
  assert.equal(post.requiresReapproval, true);
  await blocked(repo.directPublishAdminNewsPost(input()));
  await success(repo.requestAdminNewsReview(input()));
  await success(repo.decideAdminNewsReview({ ...input(), decision: "approve" }));
  assert.equal(await call(publish, { publicationConfirmed: true }), 200);
  assert.deepEqual(post.publishedAt, date);
  reset();
  post = { ...post, publicationStatus: "review", approvalStatus: "pending", publishedAt: null };
  await blocked(repo.directPublishAdminNewsPost(input()));
  await success(repo.decideAdminNewsReview({ ...input(), decision: "approve" }));
  await blocked(change("revise"));
  await blocked(repo.updateAdminNewsDraft({ ...input(), draft: post }));
  await success(repo.publishAdminNews(input()));
});
