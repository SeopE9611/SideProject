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
const bucket = "test-private";
const env = { SHALOM_CONTENT_SOURCE: "mongodb" };
const actor = { id: new ObjectId().toHexString(), role: "admin", displayName: "테스트" };
const { renderToStaticMarkup } = require("react-dom/server");
const origin = "https://example.invalid";
const bytes = readFileSync(resolve(root, "content/fixtures/assets/square.webp"));
const files = new Map();
let admin, doc, events, fault, afterUpload;
const auth = { getCurrentAdmin: async () => admin,
  isSameOriginRequest: (request) => request.headers.get("origin") === new URL(request.url).origin };
const storage = {
  async upload(path, data, options) {
    assert.equal(options.upsert, false);
    if (fault === "upload" || files.has(path)) return { error: true };
    files.set(path, data);
    if (afterUpload) await afterUpload();
    return { data: { path } };
  },
  async remove([path]) {
    if (fault === "remove") return { error: true };
    files.delete(path);
    return {};
  },
  async download(path) {
    return fault === "download" || !files.has(path) ? { error: true } : { data: new Blob([files.get(path)]) };
  },
};
const mocks = {
  "@/lib/cleanup-log.mjs": cleanupLog,
  "server-only": {},
  "@/lib/mongodb": { getMongoDatabase: async () => database, getMongoClient: async () => client },
  "@/features/admin-auth/admin-auth.service": auth, "./admin-auth.service": auth,
  "@/lib/supabase-admin": { getGalleryPrivateBucketName: () => bucket,
    getSupabaseAdminClient: () => ({ storage: { from: () => storage } }) },
  "@/content/fixtures/visual.fixture": { isVisualFixtureEnabled: () => false },
  "@/features/seo/metadata": { createPublicPageMetadata: () => ({}) },
  "@/components/ui/empty-state": { EmptyState: () => null },
  "@/components/ui/line-icon": { LineIcon: () => null },
  "@/components/admin/public-admin-edit-link": { PublicAdminEditLink: () => null },
  "@/components/layout/section-page-header": { SectionPageHeader: () => null },
  "./spaces-v2.module.css": {}, "next/link": "a",
};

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


const comparable = (value) => value instanceof Date ? value.getTime()
  : value instanceof ObjectId ? value.toHexString() : value ?? null;
function matches(row, filter) {
  return row && Object.entries(filter).every(([key, expected]) =>
    comparable(key.split(".").reduce((obj, field) => obj?.[field], row)) === comparable(expected));
}
let queue = Promise.resolve();
const client = { startSession: () => ({
  endSession() {},
  withTransaction(work) {
    const run = queue.then(async () => {
      const before = doc;
      const count = events.length;
      try { return await work(); }
      catch (error) { doc = before; events.length = count; throw error; }
    });
    queue = run.catch(() => {});
    return run;
  },
}) };
const database = { collection(name) {
  assert.ok(["facility_spaces", "facility_space_audit_events"].includes(name));
  return {
    async findOne(filter) { return matches(doc, filter) ? doc : null; },
    find(filter) {
      return { sort() { return this; }, limit() { return this; },
        toArray: async () => (name === "facility_spaces" ? [doc] : events).filter((row) => matches(row, filter)) };
    },
    async replaceOne(filter, next, options) {
      assert.ok(options.session);
      if (fault === "database") throw new Error("저장 실패");
      if (!matches(doc, filter)) return { modifiedCount: 0 };
      doc = next;
      return { modifiedCount: 1 };
    },
    async insertOne(item, options) {
      assert.ok(options.session);
      if (name === "facility_spaces") doc = item;
      else {
        if (fault === "audit") throw new Error("감사 기록 실패");
        events.push(item);
      }
    },
  };
} };

const feature = (name) => load(resolve(root, "features/facility-spaces/facility-space." + name));
const api = (path) => load(resolve(root, "app/api/" + path + "/route"));
const spaces = "admin/site-content/spaces";
const media = api(spaces + "/[id]/media");
const edit = api(spaces + "/[id]");
const create = api(spaces);
const publicMedia = api("facility-spaces/[id]/media");
const page = load(resolve(root, "app/(public)/about/spaces/page")).default;
const html = async () => renderToStaticMarkup(await page());
const adminRepo = feature("admin-repository");
const { listPublicFacilitySpaces } = feature("repository");
const { isValidStoredFacilitySpace } = feature("document-validation");
const id = () => doc._id.toHexString();
const context = (key = id()) => ({ params: Promise.resolve({ id: key }) });
const version = () => doc.updatedAt.toISOString();
const read = (key = id()) => publicMedia.GET(new Request(origin), context(key));
const base = { title: "공용 공간", description: "여러 사람이 함께 휴식하는 공간입니다.", displayOrder: 1 };
const photo = { contentSafetyConfirmed: true, publishConfirmed: true, kind: "staged" };
const json = (method, body) => new Request(origin, {
  method, headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
});
const save = (publicationStatus, confirmation, expectedUpdatedAt = version()) => edit.PUT(json("PUT", {
  expectedUpdatedAt, saveConfirmed: true, space: { ...base, description: "수정된 공간 안내입니다.", publicationStatus },
  photo: confirmation,
}), context());
const drop = (expectedUpdatedAt = version(), removeConfirmed = true) =>
  media.DELETE(json("DELETE", { expectedUpdatedAt, removeConfirmed }), context());
function put(fields = {}, source = origin) {
  const data = new FormData();
  for (const [key, value] of Object.entries({ expectedUpdatedAt: version(), altText: "창가의 의자", ...photo, ...fields }))
    if (value !== undefined) data.set(key, String(value));
  data.set("image", new File([bytes], "private-name.webp", { type: "image/webp" }));
  return media.PUT(new Request(origin, { method: "PUT", headers: { origin: source }, body: data }), context());
}
function reset(status = "published", legacy = true) {
  admin = actor;
  fault = null;
  afterUpload = null;
  events = [];
  files.clear();
  const date = new Date("2025-01-01");
  doc = { ...base, _id: new ObjectId(), publicationStatus: status, createdAt: date, updatedAt: date,
    publishedAt: status === "published" ? date : null, archivedAt: status === "archived" ? date : null };
  if (legacy) {
    const objectPath = "shalom-house/facility-spaces/" + id() + "/images/" + new ObjectId() + ".webp";
    doc.media = { bucket, objectPath, altText: "창가를 표현한 연출 이미지", originalFileName: "legacy.jpg",
      sha256: "a".repeat(64), mimeType: "image/webp", byteSize: 3, width: 5, height: 5 };
    files.set(objectPath, "old");
  }
}
const status = async (promise, expected) => assert.equal((await promise).status, expected);
const caption = "이해를 돕기 위한 연출 이미지입니다.";

test("T01~03, T09~10, T32, T37, T40~41 기존 사진 공개와 정보 최소화", async () => {
  reset();
  assert.ok((await adminRepo.getAdminFacilitySpace(id())).media);
  const response = await read();
  assert.equal(response.status, 200);
  for (const [key, value] of Object.entries({ "content-type": "image/webp", "cache-control": "no-store",
    "x-content-type-options": "nosniff" })) assert.equal(response.headers.get(key), value);
  const output = await html();
  assert.ok(output.includes(caption) && output.includes(doc.media.altText));
  assert.doesNotMatch(output, /legacy.jpg|test-private|images\//);
  await status(save("published"), 200);
  assert.equal(doc.media.review, undefined);
  doc.media.altText = "연출 이미지에 관한 설명이 있는 의자";
  assert.ok(!(await html()).includes(caption));
  await status(read("bad"), 404);
  await status(read(new ObjectId().toHexString()), 404);
  fault = "download";
  await status(read(), 503);
});

test("T04~08, T10~13, T27, T31~36 신규 검수와 잘못된 입력 차단", async () => {
  reset("draft", false);
  for (const fields of [{ contentSafetyConfirmed: undefined }, { contentSafetyConfirmed: false }, { kind: undefined },
    { kind: "unknown" }, { checkedBy: actor.id }, { checkedAt: version() }, { policy: "fake" }, { originalFileName: "test" }])
    await status(put(fields), 400);
  assert.equal(files.size, 0);
  await status(put({ publishConfirmed: undefined }), 200);
  const review = doc.media.review;
  assert.ok(review.confirmed && review.checkedBy.equals(actor.id));
  assert.deepEqual(review.checkedAt, doc.updatedAt);
  assert.equal(review.policy, "facility-photo-v1");
  assert.equal(review.kind, "staged");
  assert.ok(!("originalFileName" in doc.media));
  for (const bad of [null, {}, { ...review, checkedAt: "bad" }, { ...review, policy: "fake" },
    { ...review, checkedBy: "fake" }, { ...review, confirmed: false }, { ...review, kind: null }])
    assert.equal(isValidStoredFacilitySpace({ ...doc, media: { ...doc.media, review: bad } }), false);
  await status(read(), 404);
  await status(save("draft"), 200);
  assert.deepEqual(doc.media.review, review);
  await status(save("published", photo), 200);
  assert.deepEqual(doc.media.review, review);
  const output = JSON.stringify(await listPublicFacilitySpaces()) + await html();
  for (const value of [actor.id, review.policy, doc.media.objectPath, doc.media.sha256, bucket, "private-name", version()])
    assert.ok(!output.includes(value));
  assert.doesNotMatch(JSON.stringify(events), /originalFileName|objectPath|private-name|test-private/);
});

test("T14~19, T29~30, T34~39, T54 공개 생성과 사진 등록·교체·제거", async () => {
  reset("draft", false);
  await status(create.POST(json("POST", { expectedUpdatedAt: null, saveConfirmed: true,
    space: { ...base, publicationStatus: "published" } })), 201);
  assert.equal((await listPublicFacilitySpaces())[0].media, null);
  await status(read(), 404);
  for (const publishConfirmed of [undefined, false]) await status(put({ publishConfirmed }), 400);
  assert.equal(files.size, 0);
  await status(put(), 200);
  const src = (await listPublicFacilitySpaces())[0].media.src;
  const old = doc.media;
  files.set(old.objectPath, "previous");
  assert.ok((await html()).includes(caption));
  for (const publishConfirmed of [undefined, false]) await status(put({ publishConfirmed }), 400);
  await status(put({ contentSafetyConfirmed: false }), 400);
  assert.equal(files.size, 1);
  assert.equal(await (await read()).text(), "previous");
  await status(put({ kind: "actual" }), 200);
  assert.equal(doc.media.review.kind, "actual");
  assert.ok(doc.media.review.checkedAt > old.review.checkedAt);
  assert.equal(files.has(old.objectPath), false);
  assert.equal((await listPublicFacilitySpaces())[0].media.src, src);
  assert.deepEqual(Buffer.from(await (await read()).arrayBuffer()), bytes);
  assert.ok(!(await html()).includes(caption));
  assert.equal(events.at(-1).after.media.publishConfirmed, true);
  await status(drop(), 200);
  await status(read(), 404);
  assert.equal(doc.media, null);
  assert.ok(!(await html()).includes(caption));
  assert.deepEqual(events.map((event) => event.action), ["created", "photo_added", "photo_replaced", "photo_removed"]);
});

test("T20, T28, T45, T54 기존 사진 공개 전환·재분류·보관 보호", async () => {
  reset("draft");
  const old = version();
  for (const check of [undefined, { ...photo, contentSafetyConfirmed: false }, { ...photo, publishConfirmed: false },
    { ...photo, checkedBy: actor.id }]) await status(save("published", check), 400);
  await status(save("published", photo), 200);
  assert.equal(events[0].action, "photo_reviewed");
  assert.equal(doc.media.review.checkedBy.toHexString(), actor.id);
  await status(save("published", { ...photo, kind: "actual" }), 200);
  assert.equal(events[1].action, "photo_reclassified");
  assert.ok(!(await html()).includes(caption));
  await status(drop(old), 409);
  await status(save("archived"), 200);
  await status(read(), 404);
  await status(save("published", photo), 409);
  await status(save("draft"), 200);
  await status(put({ publishConfirmed: false }), 200);
  await status(save("published", photo, old), 409);
  await status(save("published"), 400);
});

test("T23~26, T42~44, T52 권한 검사와 삭제 실패 후에도 연결 해제", async () => {
  reset();
  await status(put({}, "https://other.invalid"), 403);
  admin = null;
  await status(put(), 401);
  for (const role of ["editor", "reviewer", "publisher"]) {
    admin = { ...actor, role };
    await status(put(), 403);
    await status(drop(), 403);
  }
  admin = actor;
  await status(media.DELETE(json("DELETE", { expectedUpdatedAt: version() }), context()), 400);
  await status(drop(version(), false), 400);
  fault = "remove";
  const response = await drop();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).cleanupPending, true);
  assert.equal(files.size, 1);
  await status(read(), 404);
  await status(drop(), 404);
});

test("T45~48, T53 동일 버전 경합과 업로드 이후 게시 상태 재검사", async () => {
  for (const other of [() => put(), () => drop(), () => save("archived")]) {
    reset();
    const results = await Promise.all([put(), other()]);
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
    assert.equal(events.length, 1);
    assert.equal(files.size, doc.media ? 1 : 0);
    if (doc.media) assert.ok(files.has(doc.media.objectPath));
  }
  reset("draft", false);
  afterUpload = async () => status(save("published"), 200);
  await status(put({ publishConfirmed: false }), 409);
  assert.equal(files.size, 0);
  reset("draft", false);
  afterUpload = () => { doc = { ...doc, publicationStatus: "published", publishedAt: doc.updatedAt }; };
  await status(put({ publishConfirmed: false }), 400);
  assert.equal(files.size, 0);
});

test("T49~51 업로드·DB·감사 실패 시 기존 사진 보존 및 보상 삭제", async () => {
  for (const error of ["upload", "database", "audit"]) {
    reset();
    const before = doc;
    fault = error;
    await status(put(), 503);
    assert.equal(doc, before);
    assert.equal(events.length, 0);
    assert.deepEqual([...files.keys()], [before.media.objectPath]);
    assert.equal(await (await read()).text(), "old");
  }
});
