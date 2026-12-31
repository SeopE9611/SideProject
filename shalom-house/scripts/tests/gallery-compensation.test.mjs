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
const { MongoServerError, MongoNetworkError } = require("mongodb");
const env = {};
const bytes = readFileSync(resolve(root, "content/fixtures/assets/square.webp"));
const actor = { id: new ObjectId().toHexString(), role: "admin", displayName: "테스트" };
const origin = "https://example.invalid";
const draft = {
  slug: "sample-photo", title: "활동 안내", category: "활동", description: "공동 생활", altText: "빈 의자",
  activityDate: "2025-01-01", subjectPresence: "none", consentStatus: "not_required",
  consentCheckedOn: null, consentReferenceCode: null, displayStartOn: null, displayEndOn: null,
};
const input = { draft, actor, originalFileName: "private-name.png",
  image: { buffer: bytes, byteSize: bytes.length, width: 32, height: 32, sha256: "a".repeat(64) } };
let run;
const auth = { getCurrentAdmin: async () => run.admin,
  isSameOriginRequest: (request) => request.headers.get("origin") === origin };
const mocks = {
  "server-only": {},
  "@/lib/cleanup-log.mjs": cleanupLog,
  "@/lib/mongodb": { getMongoDatabase: async () => database, getMongoClient: async () => client },
  "@/features/admin-auth/admin-auth.service": auth, "./admin-auth.service": auth,
  "@/lib/supabase-admin": { getGalleryPrivateBucketName: () => bucket,
    getSupabaseAdminClient: () => ({ storage: { from: () => storage } }) },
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


const repo = load(resolve(root, "features/gallery/gallery.admin-repository"));
const { POST } = load(resolve(root, "app/api/admin/gallery/route"));
const galleryStorage = load(resolve(root, "features/gallery/gallery.storage"));
const secret = "mongodb://secret@internal";
const failure = () => new Error(secret);
const duplicate = (field) => new MongoServerError({ code: 11000, keyPattern: { [field]: 1 }, message: secret });
const labeled = (label) => {
  const error = new MongoServerError({ message: secret });
  error.addErrorLabel(label);
  return error;
};
const previous = "shalom-house/gallery/" + new ObjectId() + "/image.webp";
function reset(options = {}) {
  run = { admin: actor, uploads: 0, attempts: 0, reads: [], removes: [], ended: false,
    files: new Map([[previous, "기존 사진"]]), documents: [], audits: [], ...options };
}
const storage = {
  async upload(path, buffer, options) {
    run.uploads++;
    run.path = path;
    run.options = options;
    if (run.upload === "failed") return { error: failure() };
    run.files.set(path, buffer);
    if (run.upload === "lost") throw failure();
    return { data: { path: run.upload === "wrong" ? previous : path, id: "new-object" } };
  },
  async info(path) {
    if (run.infoError) throw failure();
    return { data: { name: path, bucketId: bucket, id: run.replaced ? "replacement" : "new-object" } };
  },
  async download(path) {
    return { data: new Blob([run.changed ? "변경됨" : run.files.get(path)]) };
  },
  async remove([path]) {
    run.removes.push(path);
    if (run.deleteError) return { error: failure() };
    run.files.delete(path);
    return { data: [{ id: "new-object" }] };
  },
};

const client = { startSession() {
  if (run.startError) throw run.startError;
  const session = {
    inTransaction: () => { if (run.stateError) throw failure(); return run.active; },
    async withTransaction(work, options) {
      run.transactionOptions = options;
      if (run.beforeCallback) throw failure();
      for (;;) {
        run.attempts++;
        run.active = true;
        const docs = run.documents.slice(), events = run.audits.slice();
        let result;
        try {
          result = await work();
        } catch (error) {
          run.documents = docs;
          run.audits = events;
          run.active = !!run.abortUnknown;
          if (run.attempts === 1 && error.hasErrorLabel?.("TransientTransactionError")) continue;
          throw error;
        }
        run.active = false;
        if (run.commitRetry && run.attempts === 1) {
          run.documents = docs;
          run.audits = events;
          continue;
        }
        if (run.noResult) { run.documents = docs; run.audits = events; }
        if (run.commitError) throw run.commitError;
        return result;
      }
    },
    async endSession() {
      run.ended = true;
      if (run.endError) throw run.endError;
    },
  };
  run.session = session;
  return session;
} };
const database = { collection(name) {
  return {
    async insertOne(item, options) {
      assert.equal(options.session, run.session);
      assert.ok(run.active);
      if (name === "gallery_items") {
        if (run.retry && run.attempts === 1) throw labeled("TransientTransactionError");
        if (run.insertError) throw run.insertError;
        run.documents.push(item);
      } else {
        assert.equal(name, "gallery_audit_events");
        if (run.auditError) throw run.auditError;
        run.audits.push(item);
      }
    },
    async findOne(filter, options) {
      run.reads.push({ name, filter, options, ended: run.ended });
      if (run.readError) throw run.readError;
      if (run.ambiguous) return undefined;
      const reference = run.reference?.(filter.$or[0]._id);
      return [...run.documents, reference].find((row) => row && filter.$or.some((clause) =>
        clause._id ? clause._id.equals(row._id) : clause["media.bucket"] === row.media?.bucket &&
          clause["media.objectPath"] === row.media?.objectPath)) ?? null;
    },
    async findOneAndUpdate(filter, update, options) {
      assert.equal(options.session, run.session);
      const before = run.documents[0];
      assert.ok(filter._id.equals(before._id));
      assert.equal(filter.publicationStatus, before.publicationStatus);
      run.documents[0] = { ...before, ...update.$set };
      return before;
    },
    find(filter) {
      return { sort() { return this; }, limit() { return this; }, async toArray() {
        return run.documents.filter((item) => item.publicationStatus === filter.publicationStatus);
      } };
    },
  };
} };
const create = () => repo.createAdminGalleryDraft(input);
function api(fields = {}, source = origin) {
  const form = new FormData();
  form.set("metadata", JSON.stringify({ ...draft, originalFileName: input.originalFileName, contentSafetyConfirmed: true, ...fields }));
  form.set("image", new File([bytes], "image.webp", { type: "image/webp" }));
  return POST(new Request(origin, { method: "POST", headers: { origin: source }, body: form }));
}
function check(removes = 0, uploads = 1) {
  assert.equal(run.uploads, uploads);
  if (uploads) assert.equal(run.options.upsert, false);
  assert.deepEqual(run.removes, removes ? [run.path] : []);
  assert.equal(run.files.get(previous), "기존 사진");
}
const silent = (t) => {
  const logs = [];
  for (const key of ["warn", "error"]) t.mock.method(console, key, (...args) => logs.push(args));
  return logs;
};

test("대표 이미지 옵션은 손상 문서 ID를 읽어 출력하지 않고 콘솔 실패에도 정상 옵션을 유지한다", async (t) => {
  reset();
  const { id } = await create();
  const now = new Date();
  const valid = { ...run.documents[0], publicationStatus: "published", approvalStatus: "approved", publishedAt: now, updatedAt: now };
  const invalid = { ...valid, _id: new ObjectId(), slug: "", title: "합성 비공개 제목", altText: "합성 비공개 설명" };
  const convert = t.mock.method(invalid._id, "toHexString", () => { throw failure(); });
  const { publicGalleryFilter } = load(resolve(root, "features/gallery/gallery.mongo-repository"));
  const calls = [], logs = [];
  t.mock.method(database, "collection", name => ({
    find(filter) {
      assert.equal(name, "gallery_items");
      assert.deepEqual(filter, publicGalleryFilter(filter.publishedAt.$lte));
      calls.push("find");
      return this;
    },
    sort(order) { calls.push(order); return this; },
    limit(size) { calls.push(size); return this; },
    toArray() { return [invalid, valid]; },
  }));
  for (const method of ["log", "warn", "error"]) {
    t.mock.method(console, method, (...args) => {
      logs.push([method, ...args]);
      if (logs.length > 1) throw failure();
    });
  }
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await repo.listAdminPublicGalleryCoverOptions(), [{
      id, slug: draft.slug, title: draft.title, activityDate: draft.activityDate, altText: draft.altText,
      mediaUrl: `/api/gallery/${draft.slug}/media`,
    }]);
    assert.deepEqual(calls.splice(0), ["find", { activityDate: -1, publishedAt: -1, _id: -1 }, 100]);
  }
  assert.equal(convert.mock.callCount(), 0);
  assert.deepEqual(logs, Array(2).fill(["error", "대표 이미지 option 활동사진 검증 실패", { reason: "gallery_cover_document_invalid" }]));
});

test("T01~02, T36~40 등록 API와 감사, 검토 전환 및 대표 이미지 조회", async () => {
  reset();
  const response = await api();
  assert.equal(response.status, 201);
  const result = await response.json();
  const [doc] = run.documents;
  assert.deepEqual(result, { ok: true, id: doc._id.toHexString(), redirectTo: "/admin/gallery/" + doc._id + "?created=1" });
  assert.equal(doc.media.objectPath, run.path);
  assert.ok(!("storageId" in doc.media));
  assert.equal(run.audits[0].action, "draft_created");
  assert.ok(run.audits[0].galleryItemId.equals(doc._id));
  assert.deepEqual(run.transactionOptions, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
  assert.equal((await repo.requestAdminGalleryReview({ id: result.id, actor, expectedUpdatedAt: doc.updatedAt })).ok, true);
  assert.equal(run.documents[0].publicationStatus, "review");
  assert.equal(run.audits[1].action, "review_requested");
  assert.deepEqual(await repo.listAdminPublicGalleryCoverOptions(), []);
  const now = new Date();
  run.documents[0] = { ...doc, publicationStatus: "published", approvalStatus: "approved", publishedAt: now, updatedAt: now };
  assert.equal((await repo.listAdminPublicGalleryCoverOptions())[0].id, result.id);
  check();
});

test("T03~05, T38 업로드 전 검증·권한 거부와 응답 유실", async (t) => {
  silent(t);
  reset();
  assert.equal((await api({}, "https://other.invalid")).status, 403);
  run.admin = null;
  assert.equal((await api()).status, 401);
  run.admin = { ...actor, role: "reviewer" };
  assert.equal((await api()).status, 403);
  run.admin = actor;
  assert.equal((await api({ contentSafetyConfirmed: false })).status, 400);
  check(0, 0);
  for (const upload of ["failed", "lost", "wrong"]) {
    reset({ upload });
    await assert.rejects(create());
    assert.equal(run.attempts, 0);
    check();
  }
});

test("T06~09, T28, T37, T39 명확한 실패와 독립 참조 조회", async () => {
  for (const key of ["startError", "auditError"]) {
    const error = failure();
    reset({ [key]: error });
    await assert.rejects(create(), (cause) => cause === error);
    assert.equal(run.documents.length + run.audits.length, 0);
    check(1);
  }
  for (const [field, reason] of [["slug", "slug_conflict"], ["media.sha256", "image_duplicate"]]) {
    reset({ insertError: duplicate(field), documents: [{ _id: new ObjectId(), media: { bucket, objectPath: previous } }] });
    const response = await api();
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, reason);
    check(1);
    const [{ filter, options, ended, name }] = run.reads;
    assert.equal(name, "gallery_items");
    assert.ok(ended);
    assert.deepEqual(filter, { $or: [{ _id: new ObjectId(run.path.split("/")[2]) },
      { "media.bucket": bucket, "media.objectPath": run.path }] });
    assert.equal(options.session, undefined);
    assert.equal(options.readPreference, "primary");
    assert.deepEqual(options.readConcern, { level: "local" });
    assert.deepEqual(options.projection, { _id: 1 });
  }
});

test("T10~16, T19 커밋·세션 종료 및 처리 단계 불명확 시 보존", async (t) => {
  silent(t);
  for (const options of [
    { commitError: failure() }, { commitError: labeled("UnknownTransactionCommitResult"), noResult: true },
    { commitError: new MongoNetworkError(secret) }, { commitError: new MongoServerError({ code: 50, message: secret }) },
    { endError: failure() }, { beforeCallback: true }, { insertError: failure(), abortUnknown: true },
    { auditError: labeled("UnknownTransactionCommitResult") },
  ]) {
    reset(options);
    assert.equal((await api()).status, 503);
    check();
    assert.equal(run.reads.length, 0);
    assert.ok(run.files.has(run.path));
  }
  reset({ insertError: duplicate("slug"), stateError: true });
  assert.equal((await create()).reason, "slug_conflict");
  check();
  reset({ insertError: duplicate("slug"), endError: failure() });
  assert.equal((await create()).reason, "slug_conflict");
  check();
  reset();
  const toHexString = ObjectId.prototype.toHexString;
  t.mock.method(ObjectId.prototype, "toHexString", function () {
    if (run.ended) throw failure();
    return toHexString.call(this);
  });
  await assert.rejects(create());
  check();
});

test("T17~18, T36 재시도 시 업로드 한 번, 이전 커밋 가능성 유지", async (t) => {
  silent(t);
  reset({ retry: true });
  assert.ok((await create()).ok);
  assert.equal(run.attempts, 2);
  assert.equal(run.audits.length, 1);
  check();
  reset({ retry: true, commitError: failure() });
  await assert.rejects(create());
  check();
  reset({ commitRetry: true, reference: () => null });
  const insert = database.collection;
  t.mock.method(database, "collection", (name) => {
    if (run.attempts === 2) run.insertError = duplicate("slug");
    return insert(name);
  });
  assert.equal((await create()).reason, "slug_conflict");
  check();
});

test("T20~29 모든 상태의 참조와 조회 장애 보호", async (t) => {
  silent(t);
  for (const state of [{ publicationStatus: "draft" }, { publicationStatus: "review", approvalStatus: "pending" },
    { publicationStatus: "review", approvalStatus: "approved" }, { publicationStatus: "published" },
    { publicationStatus: "archived", archivedAt: new Date() }, { consentStatus: "withdrawn", consentWithdrawnAt: new Date() },
    { deletedAt: new Date() }]) {
    for (const sameId of [true, false]) {
      reset({ insertError: duplicate("slug"), reference: (id) => ({ ...state, _id: sameId ? id : new ObjectId(),
        media: { bucket, objectPath: sameId ? previous : run.path } }) });
      assert.equal((await create()).reason, "slug_conflict");
      check();
    }
  }
  for (const readError of [failure(), new MongoNetworkError(secret), new MongoServerError({ code: 50, message: secret }), new MongoServerError({ code: 13, message: secret }), null]) {
    reset({ insertError: duplicate("slug"), readError, ambiguous: !readError });
    assert.equal((await create()).reason, "slug_conflict");
    check();
  }
});

test("T30~32 소유권·버킷·경로·다른 객체 보호", async (t) => {
  silent(t);
  for (const options of [{ infoError: true }, { replaced: true }, { changed: true }]) {
    reset({ insertError: duplicate("slug"), ...options });
    assert.equal((await create()).reason, "slug_conflict");
    check();
  }
  const upload = galleryStorage.uploadPrivateGalleryImage;
  for (const override of [{ bucket: "outside" }, { objectPath: previous }, { objectPath: "../invalid" }, { storageId: "" }]) {
    reset({ insertError: duplicate("slug") });
    const mock = t.mock.method(galleryStorage, "uploadPrivateGalleryImage", async (...args) => ({ ...await upload(...args), ...override }));
    assert.equal((await create()).reason, "slug_conflict");
    check();
    mock.mock.restore();
  }
});

test("T33~35 삭제 실패 시 기존 오류 유지 및 로그 최소화", async (t) => {
  const logs = silent(t);
  reset({ insertError: duplicate("media.sha256"), deleteError: true });
  const response = await api();
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "image_duplicate");
  check(1);
  reset({ auditError: failure(), deleteError: true });
  await assert.rejects(create(), (error) => error === run.auditError);
  check(1);
  reset({ commitError: failure() });
  assert.equal((await api()).status, 503);
  assert.match(JSON.stringify(logs), /보상 삭제 실패/);
  assert.match(JSON.stringify(logs), /보상 삭제 보류/);
  for (const value of [secret, bucket, "shalom-house/", input.originalFileName, actor.id, "stack", "https://"])
    assert.ok(!JSON.stringify(logs).includes(value));
});
