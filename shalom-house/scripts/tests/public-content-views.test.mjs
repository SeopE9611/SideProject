import * as cleanupLog from "../../src/lib/cleanup-log.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { MongoServerError, ObjectId } from "mongodb";
import { NextRequest } from "next/server.js";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, "../../src");
const loaded = new Map();
const env = {};
let now;
let database;
let client;
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static [Symbol.hasInstance](value) { return value instanceof Date; }
}
const mocks = {
  "@/lib/cleanup-log.mjs": cleanupLog,
  "server-only": {},
  "cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
  "next/link": ({ children, ...props }) => createElement("a", props, children),
  "@/lib/mongodb": { getMongoClient: async () => client, getMongoDatabase: async () => database },
  "@/features/gallery/gallery.repository": {},
};
function load(path) {
  const file = [path + ".ts", path + ".tsx"].find(existsSync);
  assert.ok(file, path);
  if (loaded.has(file)) return loaded.get(file).exports;
  const entry = { exports: {} };
  loaded.set(file, entry);
  const localRequire = (name) => Object.hasOwn(mocks, name) ? mocks[name]
    : name.endsWith(".json") ? require(resolve(dirname(file), name))
    : name.startsWith("@/") ? load(resolve(root, name.slice(2)))
    : name.startsWith(".") ? load(resolve(dirname(file), name)) : require(name);
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  new Function("require", "module", "exports", "Date", "process", code)(
    localRequire, entry, entry.exports, file.endsWith("content-views.repository.ts") ? Clock : Date, { env },
  );
  return entry.exports;
}

const { countPublicContentView } = load(resolve(root, "features/content-views/content-views.repository"));
const { CONTENT_VIEW_WINDOW_MS, CONTENT_VIEW_COOKIE, parseContentViewTarget, readStoredContentViewCount, toContentViewDetails } = load(resolve(root, "features/content-views/content-views.contract"));
const countRoute = load(resolve(root, "app/api/content-views/route"));
const visitorRoute = load(resolve(root, "app/api/content-views/visitor/route"));
const time = Date.parse("2026-01-04T01:00:00Z");
const publishedAt = new Date("2026-01-02T01:00:00Z");
const updatedAt = new Date("2026-01-03T01:00:00Z");
const visitor = "a".repeat(64);
const otherVisitor = "b".repeat(64);
const typeToCollection = { news: "news_posts", program: "program_posts", gallery: "gallery_items", transparency: "transparency_documents" };
const row = (overrides = {}) => ({
  _id: new ObjectId(), slug: "public-example", title: "제목", summary: "요약", body: ["본문"],
  category: "notice", publicationStatus: "published", approvalStatus: "approved", publishedAt, updatedAt, createdAt: publishedAt,
  ...overrides,
});
const target = (document, contentType = "news") => ({
  contentType, slug: document.slug, contentId: document._id.toHexString(),
});

function comparable(value) {
  return value instanceof ObjectId ? value.toHexString() : value instanceof Date ? value.getTime() : value;
}
function matches(document, filter) {
  return Object.entries(filter).every(([field, condition]) => {
    if (field === "$or") return condition.some((part) => matches(document, part));
    if (field === "$and") return condition.every((part) => matches(document, part));
    const actual = comparable(document[field]);
    if (condition === null) return actual == null;
    if (typeof condition !== "object" || condition instanceof ObjectId) return actual === comparable(condition);
    return Object.entries(condition).every(([operator, operand]) => {
      switch (operator) {
        case "$lte": return actual <= comparable(operand);
        case "$gte": return actual >= comparable(operand);
        case "$ne": return operand === null ? actual != null : actual !== comparable(operand);
        case "$in": return operand.includes(actual);
        case "$exists": return Object.hasOwn(document, field) === operand;
        case "$type": return operand === "date" ? document[field] instanceof Date : typeof actual === operand;
        default: throw new Error(`지원하지 않는 조회 연산자: ${operator}`);
      }
    });
  });
}

// 스냅샷과 커밋 충돌을 모의합니다. 실제 MongoDB의 재시도 동작은 통합 검증 대상입니다.
function setup(rows, faults = {}) {
  now = time;
  let version = 0;
  let transactions = 0;
  let store = { content_view_dedup: [], ...Object.fromEntries(
    Object.entries(rows).map(([type, documents]) => [typeToCollection[type], documents]),
  ) };
  const copy = () => Object.fromEntries(Object.entries(store).map(([name, documents]) => [
    name, documents.map((document) => ({ ...document })),
  ]));
  client = {
    startSession() {
      return {
        async withTransaction(work, options) {
          assert.equal(options.readConcern.level, "snapshot");
          assert.equal(options.writeConcern.w, "majority");
          transactions++;
          for (let attempt = 0; attempt < 3; attempt++) {
            this.snapshot = copy();
            this.dirty = false;
            const snapshotVersion = version;
            const result = await work();
            if (!this.dirty) return result;
            if (version !== snapshotVersion) continue;
            store = this.snapshot;
            version++;
            return result;
          }
          throw new Error("모의 트랜잭션 충돌 한도");
        },
        async endSession() {},
      };
    },
  };
  database = {
    collection(name) {
      assert.ok(Object.hasOwn(store, name), name);
      return {
        async findOne(filter, { session, projection } = {}) {
          const document = (session?.snapshot ?? store)[name].find((item) => matches(item, filter));
          if (!document) return null;
          return projection ? Object.fromEntries(Object.entries(document).filter(([key]) =>
            key === "_id" || projection[key] === 1 || Object.keys(projection).some((field) => field.startsWith(key + ".")),
          )) : document;
        },
        async insertOne(document, { session }) {
          assert.equal(name, "content_view_dedup");
          if (faults.insert) throw faults.insert;
          if (faults.race) {
            faults.race = false;
            const committed = faults.concurrentRecord?.(document);
            if (committed) {
              store[name].push(committed);
              version++;
            }
            throw new MongoServerError({ message: "중복 키", code: 11000 });
          }
          session.snapshot[name].push(document);
          session.dirty = true;
        },
        async updateOne(filter, update, { session }) {
          if (name !== "content_view_dedup" && faults.increment) return { matchedCount: 0, modifiedCount: 0 };
          const document = session.snapshot[name].find((item) => matches(item, filter));
          if (!document) return { matchedCount: 0, modifiedCount: 0 };
          session.dirty = true;
          if (update.$inc) {
            assert.deepEqual(update, { $inc: { viewCount: 1 } });
            document.viewCount = (document.viewCount ?? 0) + 1;
          } else {
            Object.assign(document, update.$set);
          }
          return { matchedCount: 1, modifiedCount: 1 };
        },
      };
    },
  };
  return {
    get dedup() { return store.content_view_dedup; },
    get transactions() { return transactions; },
    documents: (type = "news") => store[typeToCollection[type]],
  };
}

const count = (target, visitor) => countPublicContentView(target, visitor).then(({ result }) => result);

test("조회수 누락 문서의 최초 요청과 TTL이 남은 24시간 경계", async () => {
  const document = row();
  const db = setup({ news: [document] });
  assert.deepEqual(await countPublicContentView(target(document), visitor), { result: "counted", viewCount: 1 });
  assert.deepEqual(db.documents()[0], { ...document, viewCount: 1 });
  const first = db.dedup[0];
  assert.match(first._id, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(first).includes(visitor), false);
  now += CONTENT_VIEW_WINDOW_MS - 1;
  assert.deepEqual(await countPublicContentView(target(document), visitor), { result: "duplicate", viewCount: 1 });
  assert.deepEqual(db.dedup, [first]);
  now++;
  assert.equal(await count(target(document), visitor), "counted");
  assert.equal(db.documents()[0].viewCount, 2);
  assert.equal(db.dedup[0].expiresAt.getTime(), now + CONTENT_VIEW_WINDOW_MS);
});

test("브라우저와 문서를 구분하며 slug 변경과 재사용에 원본 ID를 적용한다", async () => {
  const first = row();
  const second = row({ slug: "second" });
  const db = setup({ news: [first, second] });
  assert.equal(await count(target(first), visitor), "counted");
  assert.equal(await count(target(first), otherVisitor), "counted");
  assert.equal(await count(target(second), visitor), "counted");
  const old = target(first);
  db.documents()[0].slug = "renamed";
  db.documents()[1].slug = old.slug;
  assert.equal(await count(old, visitor), "not_found");
  assert.equal(await count(target(db.documents()[0]), visitor), "duplicate");
  assert.equal(await count(target(db.documents()[1]), otherVisitor), "counted");
  assert.equal(db.dedup.length, 4);
});

test("동시 최초 요청과 동시 만료 갱신에서 한 건만 증가한다", async () => {
  const document = row();
  const db = setup({ news: [document] });
  const concurrent = () => Promise.all([
    countPublicContentView(target(document), visitor), countPublicContentView(target(document), visitor),
  ]);
  assert.deepEqual((await concurrent()).sort((a, b) => a.result.localeCompare(b.result)), [
    { result: "counted", viewCount: 1 }, { result: "duplicate", viewCount: 1 },
  ]);
  now += CONTENT_VIEW_WINDOW_MS;
  assert.deepEqual((await concurrent()).sort((a, b) => a.result.localeCompare(b.result)), [
    { result: "counted", viewCount: 2 }, { result: "duplicate", viewCount: 2 },
  ]);
  assert.equal(db.documents()[0].viewCount, 2);
  assert.equal(db.dedup.length, 1);
});

test("중복 키는 새 트랜잭션에서 기록을 확인한다", async () => {
  const document = row();
  let db = setup({ news: [document] }, { race: true, concurrentRecord: (record) => record });
  assert.equal(await count(target(document), visitor), "duplicate");
  assert.equal(db.transactions, 2);
  db = setup({ news: [document] }, { race: true });
  assert.equal(await count(target(document), visitor), "counted");
  assert.equal(db.transactions, 2);
});

test("중복 기록 저장 실패와 증가 실패에서 두 변경을 함께 롤백한다", async () => {
  const document = row();
  const failure = new Error("저장 실패");
  let db = setup({ news: [document] }, { insert: failure });
  await assert.rejects(count(target(document), visitor), (error) => error === failure);
  assert.equal(db.documents()[0].viewCount, undefined);
  assert.deepEqual(db.dedup, []);
  const faults = {};
  db = setup({ news: [document] }, faults);
  await count(target(document), visitor);
  const prior = db.dedup[0];
  now += CONTENT_VIEW_WINDOW_MS;
  faults.increment = true;
  await assert.rejects(count(target(document), visitor), /갱신에 실패/);
  await assert.rejects(count(target(document), otherVisitor), /갱신에 실패/);
  assert.deepEqual(db.dedup, [prior]);
  assert.deepEqual(db.documents()[0], { ...document, viewCount: 1 });
});

test("잘못된 카운터와 안전 정수 범위 초과를 거절한다", async () => {
  for (const viewCount of [-1, null, "2", 1.5, Number.MAX_SAFE_INTEGER]) {
    const document = row({ viewCount });
    const db = setup({ news: [document] });
    await assert.rejects(count(target(document), visitor), /증가 범위/);
    assert.equal(db.documents()[0].viewCount, viewCount);
    assert.deepEqual(db.dedup, []);
  }
});

test("공개 필터와 콘텐츠별 상세 문서 검증을 함께 적용한다", async () => {
  const news = row();
  const program = row({ category: "활동", purpose: "목적", operationStatusLabel: null, sortOrder: 1,
    createdAt: publishedAt });
  const gallery = row({ activityDate: "2026-01-02", description: "설명", altText: "설명",
    archivedAt: null, consentWithdrawnAt: null, displayStartOn: null, displayEndOn: null,
    media: { width: 100, height: 100 }, subjectPresence: "identifiable", consentStatus: "confirmed",
    consentCheckedOn: "2026-01-01", consentReferenceCode: "동의" });
  const transparency = row({ category: "operations", periodLabel: "2026년", documentDate: "2026-01-01",
    file: { mimeType: "application/pdf", byteSize: 100 }, privacyReviewStatus: "confirmed",
    finalDocumentStatus: "final", archivedAt: null, deletedAt: null });
  const db = setup({ news: [news], program: [program], gallery: [gallery], transparency: [transparency] });
  for (const [type, document] of Object.entries({ news, program, gallery, transparency })) {
    assert.equal(await count(target(document, type), visitor), "counted");
  }
  const cases = [
    ["news", { publicationStatus: "draft" }],
    ["news", { approvalStatus: "pending" }],
    ["news", { body: [123] }],
    ["program", { body: [] }],
    ["gallery", { consentWithdrawnAt: publishedAt }],
    ["gallery", { displayStartOn: "2026-01-05" }],
    ["gallery", { displayEndOn: "2026-01-03" }],
    ["gallery", { consentCheckedOn: "잘못된 날짜" }],
    ["transparency", { privacyReviewStatus: "pending" }],
    ["transparency", { finalDocumentStatus: "draft" }],
    ["transparency", { file: { mimeType: "text/plain", byteSize: 100 } }],
  ];
  for (const [type, patch] of cases) {
    const document = db.documents(type)[0];
    const restore = { ...document };
    Object.assign(document, patch);
    assert.equal(await count(target(document, type), otherVisitor), "not_found");
    Object.assign(document, restore);
  }
  assert.equal(db.dedup.length, 4);
  const repositories = {
    news: load(resolve(root, "features/news/news.mongo-repository")).MongoNewsRepository,
    program: load(resolve(root, "features/programs/program.mongo-repository")).MongoProgramRepository,
    gallery: load(resolve(root, "features/gallery/gallery.mongo-repository")).MongoGalleryRepository,
    transparency: load(resolve(root, "features/transparency/transparency.mongo-repository")).MongoTransparencyRepository,
  };
  for (const [type, Repository] of Object.entries(repositories)) {
    const detail = await new Repository().findPublishedBySlug(db.documents(type)[0].slug);
    assert.equal(detail.id, db.documents(type)[0]._id.toHexString());
    assert.equal(detail.viewCount, 1);
  }
});

test("POST는 기본 비활성화와 동일 출처, 크기, 입력 및 식별자 계약을 지킨다", async () => {
  const document = row();
  const faults = {};
  const db = setup({ news: [document] }, faults);
  const origin = "https://shalom-house.vercel.app";
  const request = (body, { cookie, source = origin, path = "" } = {}) => new NextRequest(origin + "/api/content-views" + path, {
    method: "POST",
    headers: {
      origin: source,
      "content-type": "application/json",
      ...(cookie ? { cookie: `${CONTENT_VIEW_COOKIE}=${cookie}` } : {}),
    },
    body,
  });
  const json = JSON.stringify(target(document));
  Object.assign(env, { NODE_ENV: "production", VERCEL_ENV: "production", SHALOM_CONTENT_SOURCE: "mongodb" });
  assert.equal((await countRoute.POST(request(json, { cookie: visitor }))).status, 404);
  env.SHALOM_CONTENT_VIEWS_ENABLED = "1";
  for (const [key, value] of [["NODE_ENV", "development"], ["VERCEL_ENV", "preview"], ["SHALOM_CONTENT_SOURCE", "fixture"], ["SHALOM_CONTENT_SOURCE", "empty"]]) {
    const previous = env[key];
    env[key] = value;
    assert.equal((await countRoute.POST(request(json, { cookie: visitor }))).status, 404);
    env[key] = previous;
  }
  assert.equal((await countRoute.POST(request(json, { source: "https://other.invalid" }))).status, 403);
  assert.equal((await countRoute.POST(request(" ".repeat(513)))).status, 400);
  assert.equal((await countRoute.POST(request("{"))).status, 400);
  assert.equal(parseContentViewTarget({ ...target(document), increment: 5 }), null);
  assert.equal(parseContentViewTarget({ ...target(document), contentType: "admin_users" }), null);
  assert.equal(parseContentViewTarget({ ...target(document), contentId: "잘못된 ID" }), null);
  assert.equal((await countRoute.POST(request(json))).status, 409);
  assert.equal((await countRoute.POST(request(json, { cookie: "invalid" }))).status, 409);
  const issued = visitorRoute.POST(request(undefined, { path: "/visitor" }));
  assert.equal(issued.status, 200);
  assert.match(issued.headers.get("set-cookie"), /Path=\/api\/content-views;.*HttpOnly;.*SameSite=lax/i);
  assert.match(issued.headers.get("set-cookie"), /; Secure(?:;|$)/i);
  const token = issued.cookies.get(CONTENT_VIEW_COOKIE).value;
  assert.match(token, /^[a-f0-9]{64}$/);
  const confirmed = visitorRoute.POST(request(undefined, { path: "/visitor", cookie: token }));
  assert.equal(confirmed.cookies.get(CONTENT_VIEW_COOKIE).value, token);
  assert.equal(db.transactions, 0);
  assert.deepEqual(await (await countRoute.POST(request(json, { cookie: token }))).json(), { result: "counted", viewCount: 1 });
  assert.deepEqual(await (await countRoute.POST(request(json, { cookie: token }))).json(), { result: "duplicate", viewCount: 1 });
  faults.increment = true;
  const failed = await countRoute.POST(request(json, { cookie: otherVisitor }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { result: "unavailable" });
  assert.equal(db.dedup.length, 1);
  db.documents()[0].publicationStatus = "draft";
  const hidden = await countRoute.POST(request(json, { cookie: token }));
  assert.equal(hidden.status, 404);
  assert.deepEqual(await hidden.json(), { result: "not_found" });
});

test("조회수 표시 계약은 실제 0과 잘못된 값, 비활성 상태를 구분한다", () => {
  const { ContentDetailHeader } = load(resolve(root, "components/layout/content-detail-header"));
  const details = { slug: "public-example", id: new ObjectId().toHexString() };
  const header = (views, isDemo) => renderToStaticMarkup(createElement(ContentDetailHeader, {
    title: "공개 글", category: "공지", backHref: "/news", backLabel: "목록",
    metadata: [], views, isDemo,
  }));
  assert.equal(readStoredContentViewCount(undefined), 0);
  for (const invalid of [null, -1, 1.5, "0", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(readStoredContentViewCount(invalid), null);
    assert.equal(toContentViewDetails("news", { ...details, viewCount: invalid }), undefined);
  }
  env.SHALOM_CONTENT_VIEWS_ENABLED = "0";
  assert.doesNotMatch(header(toContentViewDetails("news", { ...details, viewCount: 0 })), /조회수/);
  Object.assign(env, {
    NODE_ENV: "production", VERCEL_ENV: "production", SHALOM_CONTENT_SOURCE: "mongodb",
    SHALOM_CONTENT_VIEWS_ENABLED: "1",
  });
  assert.equal(toContentViewDetails("news", details), undefined);
  assert.match(header(toContentViewDetails("news", { ...details, viewCount: 0 })), /조회수<\/dt><dd[^>]*>0</);
  const views = toContentViewDetails("news", { ...details, viewCount: 1284 });
  assert.equal(views.target.contentId, details.id);
  assert.match(header(views), /1,284/);
  assert.doesNotMatch(header(views, true), /조회수/);
});

test("브라우저 대역은 잠금과 표시 상태를 확인하고 서버의 정상 값만 수용한다", async () => {
  const { isVisibleContentView, requestVisibleContentView } =
    load(resolve(root, "features/content-views/content-views.client"));
  const controller = new AbortController();
  const payload = target(row());
  const events = [];
  let visible = false;
  let hideOnVisitor = false;
  let viewCount = 9;
  const browser = {
    isVisible: () => visible,
    locks: {
      async request(name, options, work) {
        assert.equal(name, "shalom-content-view-visitor");
        assert.equal(options.signal, controller.signal);
        events.push("lock");
        const result = await work();
        events.push("unlock");
        return result;
      },
    },
    async fetch(path, options) {
      events.push(path);
      assert.equal(options.credentials, "same-origin");
      if (path.endsWith("/visitor")) {
        if (hideOnVisitor) visible = false;
        return Response.json({ result: "visitor_ready" });
      }
      assert.deepEqual(JSON.parse(options.body), payload);
      return Response.json({ result: "duplicate", viewCount });
    },
  };
  assert.equal(isVisibleContentView({ visibilityState: "visible", prerendering: true }), false);
  assert.equal(await requestVisibleContentView(payload, controller.signal, browser), "deferred");
  assert.deepEqual(events, []);
  visible = true;
  hideOnVisitor = true;
  assert.equal(await requestVisibleContentView(payload, controller.signal, browser), "deferred");
  assert.deepEqual(events, ["lock", "/api/content-views/visitor", "unlock"]);
  events.length = 0;
  visible = true;
  hideOnVisitor = false;
  assert.equal(await requestVisibleContentView(payload, controller.signal, browser), 9);
  assert.deepEqual(events, ["lock", "/api/content-views/visitor", "unlock", "/api/content-views"]);
  viewCount = -1;
  assert.equal(await requestVisibleContentView(payload, controller.signal, browser), null);
  events.length = 0;
  controller.abort();
  assert.equal(await requestVisibleContentView(payload, controller.signal, browser), null);
  assert.deepEqual(events, []);
});
