import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cleanup, galleryId, parse, selectCandidates } from "../admin/gallery-orphan-cleanup.mjs";
import { inspect } from "../db/check-storage.mjs";

function fixture() {
  const now = Date.parse("2030-04-20T00:00:00Z");
  const old = new Date(now - 8 * 86400000).toISOString();
  const id = n => n.toString(16).padStart(24, "a");
  const buckets = { images: "private-i", documents: "private-d" };
  const rows = { gallery_items: [], facility_spaces: [], transparency_documents: [], news_posts: [],
    program_posts: [], gallery_audit_events: [], news_audit_events: [], program_audit_events: [] };
  const ledger = "gallery_orphan_cleanup_runs";
  const objects = new Map(), claims = new Map(), calls = [], writes = [];
  class ObjectId {
    constructor(value) { this.value = value; }
    toString() { return this.value; }
  }
  function add(bucket, path) {
    objects.set(path, { name: path, bucketId: bucket, id: "private-id-" + objects.size,
      size: 17, createdAt: old, updatedAt: old, version: "original", etag: "private-tag" });
    return { bucket, objectPath: path, byteSize: 17 };
  }
  const gallery = n => "shalom-house/gallery/" + id(n) + "/image.webp";
  for (let n = 1; n <= 10; n++) {
    const media = add(buckets.images, gallery(n));
    if (n <= 5) {
      rows.gallery_items.push({ _id: id(n), media, deletedAt: n <= 2 ? new Date(now) : null });
      rows.gallery_audit_events.push({ _id: id(n), galleryItemId: new ObjectId(id(n)) });
    }
  }
  for (let n = 11; n <= 14; n++) {
    const space = { _id: id(n) };
    if (n < 14) space.media = add(buckets.images, "shalom-house/facility-spaces/" + id(n) + "/images/" + id(n + 20) + ".webp");
    rows.facility_spaces.push(space);
    rows.transparency_documents.push({ _id: id(n), file: add(buckets.documents, "shalom-house/transparency/" + id(n) + "/document.pdf") });
  }
  for (const [domain, posts, count] of [["news", rows.news_posts, 17], ["programs", rows.program_posts, 11]]) {
    for (let i = 0; i < count; i++) posts.push({ _id: id(i + 40) });
    posts[0].bodyImages = [{ id: id(70), state: "ready", bucket: buckets.images, expiresAt: new Date(now - 1) }];
    add(buckets.images, "shalom-house/" + domain + "/" + id(40) + "/body-images/" + id(70) + ".webp");
  }
  const f = { rows, objects, claims, id, gallery, now, time: now, calls, writes, ledger, buckets,
    ObjectId, clock: () => f.time, mongoHost: "private-host", project: "https://private.invalid" };
  function matches(doc, query) {
    return Object.entries(query).every(([field, value]) => {
      if (field === "$or") return value.some(q => matches(doc, q));
      const actual = field.split(".").reduce((obj, k) => obj?.[k], doc);
      if (value.$in) return value.$in.some(v => v instanceof RegExp ? typeof actual === "string" && v.test(actual)
        : actual instanceof ObjectId && String(v) === String(actual));
      return actual === value;
    });
  }
  const runs = {
    listIndexes: () => ({ toArray: () => [{ name: "_id_", key: { _id: 1 } }] }),
    insertOne(doc, opts) {
      if (claims.has(doc._id)) throw Object.assign(Error(), { code: 11000 });
      claims.set(doc._id, { ...doc });
      writes.push(["claim", opts]);
      f.claimed?.();
      return { acknowledged: true, insertedId: doc._id };
    },
    findOne: query => [...claims.values()].find(c => matches(c, query)) ?? null,
    updateOne(query, change, opts) {
      const doc = [...claims.values()].find(c => matches(c, query));
      if (!doc) throw Error();
      writes.push([change.$set.state, opts, query]);
      calls.push(change.$set.state);
      Object.assign(doc, change.$set);
      if (doc.state === "deleting") f.deleting?.(doc);
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    },
  };
  f.runs = runs;
  f.db = {
    databaseName: "private-db",
    command: () => ({ authInfo: { authenticatedUsers: [{ user: "private-user", db: "private-db" }] } }),
    listCollections: () => ({ toArray: () => [...Object.keys(rows), ledger].filter(n => n !== f.missing)
      .map(name => ({ name, type: "collection" })) }),
    collection: name => name === ledger ? runs : {
      find: () => ({ sort: () => ({ toArray: () => structuredClone(rows[name]) }) }),
      findOne(query, options) {
        calls.push(name);
        if (options.readPreference !== "primary" || options.projection._id !== 1) throw Error();
        if (f.fail === name) throw Error("private-secret");
        if (f.uncertain === name) return undefined;
        return rows[name].find(row => matches(row, query)) ?? null;
      },
    },
  };
  f.storage = {
    getBucket: id => ({ data: { id, public: Boolean(f.public) }, error: null }),
    from: bucket => ({
      list(prefix, { offset }) {
        if (f.listError) throw Error("private-secret");
        const entries = new Map();
        for (const obj of objects.values()) {
          if (obj.bucketId !== bucket || !obj.name.startsWith(prefix + "/")) continue;
          const [name, ...rest] = obj.name.slice(prefix.length + 1).split("/");
          entries.set(name, rest.length ? { name, id: null, metadata: null } :
            { name, id: obj.id, metadata: { size: obj.size }, created_at: obj.createdAt, updated_at: obj.updatedAt });
        }
        f.onList?.();
        return { data: [...entries.values()].slice(offset), error: null };
      },
      info(path) {
        calls.push("info");
        if (f.infoError) throw Error("private-secret");
        const obj = objects.get(path);
        return obj ? { data: { ...obj }, error: null } : { data: null, error: { status: 404, code: "NoSuchKey" } };
      },
      remove(paths) {
        calls.push("remove");
        f.removed ??= [];
        f.removed.push(paths);
        const obj = objects.get(paths[0]);
        objects.delete(paths[0]);
        return f.response ? f.response(obj) : { data: [obj], error: null };
      },
    }),
  };
  return f;
}

const plan = f => cleanup(f, []);
const apply = item => ["--target", item.fingerprint, "--apply", "--confirm", item.confirm];
async function first(f) {
  const entry = ["key", { bucket: f.buckets.images, path: f.gallery(6) }];
  const [target] = selectCandidates([entry], new Map(), f.buckets, f.project).keys();
  return (await plan(f)).items.find(item => item.fingerprint === target);
}
async function block(change, after = false) {
  const f = fixture(), args = apply(await first(f));
  if (after) f.claimed = () => change(f);
  else change(f);
  const r = await cleanup(f, args);
  assert.ok([2, 4].includes(r.code) || (r.status === "verify_audit" && !r.deleted), JSON.stringify(r));
  assert.equal(f.removed, undefined);
  return r;
}
const obj = f => f.objects.get(f.gallery(6));
const secret = /private-|private\.invalid|shalom-house|a{22}|Error:|\bat file:/;

test("T01~T12 읽기 전용 전체·단일 점검 및 잘못된 인수", async () => {
  const f = fixture(), r = await plan(f);
  assert.equal(r.code, 1);
  assert.equal(r.processed, 5);
  assert.equal(r.bytes, 85);
  assert.deepEqual(await cleanup(f, ["--dry-run"]), r);
  const item = r.items[0], t = ["--target", item.fingerprint];
  assert.deepEqual((await cleanup(f, t)).items, [item]);
  assert.equal(f.writes.length, 0);
  for (const args of [["--apply"], ["--apply", "--confirm", item.confirm], [...t, "--apply"],
    [...t, "--apply", "--confirm", "bad"], [...t, ...t], ["--all"], ["--force"], ["--prefix"],
    ["--dry-run", ...apply(item)], ["--dry-run", "--dry-run"], ["--other"], [""],
    ...["", " ", "*", "?", "a,b", f.gallery(6), f.project].map(x => ["--target", x])]) {
    assert.throws(() => parse(args));
  }
  assert.equal(f.removed, undefined);
});

test("T13~T24 경로, 공개·타 버킷과 복수 일치 차단", async () => {
  const f = fixture(), path = f.gallery(6);
  assert.equal(galleryId(path), f.id(6));
  for (const other of [...f.objects.keys()].filter(p => !p.includes("/gallery/")).concat([
    "news/attachments/x.pdf", "programs/attachments/x.pdf", "staging/x.pdf", path + "?x", path + "/",
    path.replace("gallery", ".."), path.replace("gallery", "%67allery"), path.replace("/", "\\"),
    path.replace("shalom-house", "other"), path.toUpperCase(), path.replace("image.webp", "image.jpg"),
    path.replace(f.id(6), "123"), path.replace("image.webp", "other.webp")])) assert.equal(galleryId(other), undefined);
  await block(f => { f.public = true; });
  await block(f => { obj(f).bucketId = f.buckets.documents; });
  assert.throws(() => selectCandidates([["a", obj(f)], ["b", obj(f)]].map(([k, v]) =>
    [k, { bucket: v.bucketId, path: v.name }]), new Map(), f.buckets, f.project), /collision/);
});

test("T25~T32 필수 조회, 참조 일치와 환경 변경", async () => {
  for (const missing of ["news_posts", "news_audit_events", "gallery_orphan_cleanup_runs"])
    await block(f => { f.missing = missing; });
  for (const change of [f => f.fail = "gallery_items", f => f.listError = true,
    f => f.rows.transparency_documents = [], f => { f.rows.gallery_items = []; f.rows.facility_spaces = []; f.rows.news_posts = []; f.rows.program_posts = []; },
    f => { f.objects.clear(); for (const name in f.rows) f.rows[name] = []; },
    f => f.onList = () => f.rows.gallery_items[0].updatedAt = "changed",
    f => f.mongoHost = "other", f => f.project = "other"]) await block(change);
  await block(f => {
    let reads = 0;
    f.onList = () => { if (++reads === 2) obj(f).id = "changed"; };
  });
});

test("T33~T44 생성·변경 7일 경계 및 최종 교체 보호", async () => {
  const f = fixture(), a = obj(f);
  const boundary = f.now - 7 * 86400000;
  for (const delta of [1, 0, -1]) {
    a.updatedAt = new Date(boundary + delta).toISOString();
    assert.equal((await first(f)).retainedSevenDays, delta <= 0);
  }
  for (const edit of [a => a.createdAt = a.updatedAt = new Date(f.now).toISOString(),
    a => delete a.createdAt, a => delete a.updatedAt, a => a.createdAt = "bad",
    a => a.updatedAt = new Date(f.now + 1).toISOString(), a => a.createdAt = new Date(f.now - 1).toISOString()]) {
    await block(f => edit(obj(f)));
  }
  for (const edit of [a => a.id = "replacement", a => a.size++, a => a.updatedAt = new Date(boundary).toISOString(),
    a => a.version = "replacement", a => a.etag = "changed"]) {
    await block(f => edit(obj(f)), true);
    await block(f => edit(obj(f)));
  }
  await block(f => f.infoError = true, true);
});

test("T45~T53 모든 문서 상태 및 삭제 직전 새 참조 보호", async () => {
  for (const status of ["draft", "review", "rejected", "approved", "published", "private", "archived", "withdrawn", "trash"]) {
    const r = await block(f => f.rows.gallery_items.push({ _id: new f.ObjectId(f.id(6)),
      publicationStatus: status, approvalStatus: status, consentStatus: status,
      deletedAt: status === "trash" ? new Date() : null }), true);
    assert.equal(r.failure, "referenced");
  }
  await block(f => f.rows.gallery_items.push({ _id: f.id(80), media: { bucket: f.buckets.images, objectPath: f.gallery(6) } }), true);
  for (const name of ["news_posts", "program_posts"])
    await block(f => f.rows[name][0].coverGalleryItemId = f.id(6), true);
  await block(f => f.uncertain = "news_posts");
  await block(f => f.rows.gallery_items[0].media.objectPath = "bad");
});

test("T54~T62 과거 감사 스냅샷 및 삭제 직전 이력 재확인", async () => {
  for (const name of ["gallery_audit_events", "news_audit_events", "program_audit_events"]) {
    for (const key of ["before", "after"]) {
      for (const object of [true, false]) {
        const add = f => {
          const ref = object ? new f.ObjectId(f.id(6)) : f.id(6);
          for (const action of ["delete", "restore", "withdraw"]) f.rows[name].push({ _id: f.id(90), action,
            ...(name === "gallery_audit_events" ? { galleryItemId: ref } :
              { before: null, after: null, [key]: { coverGalleryItemId: ref } }) });
        };
        assert.equal((await block(add)).items[0].reason, "history");
        assert.equal((await block(add, true)).failure, "history");
      }
    }
    await block(f => f.fail = name, true);
  }
});

test("T63~T66 대상·환경 및 15분 확인 경계", async () => {
  const f = fixture(), [a, b] = (await plan(f)).items;
  for (const item of [{ ...a, confirm: b.confirm }, { ...a, confirm: "0000000000000." + "0".repeat(64) }])
    assert.equal((await cleanup(f, apply(item))).code, 2);
  await block(f => f.db.databaseName = "other");
  for (const delta of [-1, 900000, 900001]) await block(f => f.time += delta);
  await block(f => f.time += 900000, true);
  assert.equal(f.removed, undefined);
  f.time += 899999;
  assert.equal((await cleanup(f, apply(a))).code, 0);
});

test("T67~T72 독립 실행 경합, 미완료 선점 및 재실행", async () => {
  const f = fixture(), args = apply(await first(f));
  const results = await Promise.all([cleanup({ ...f }, args), cleanup({ ...f }, args)]);
  assert.deepEqual(results.map(r => r.code).sort(), [0, 4]);
  assert.equal(f.claims.size, 1);
  assert.equal((await cleanup(f, args)).code, 4);
  f.objects.set(f.gallery(6), { ...f.objects.get(f.gallery(7)), name: f.gallery(6), id: "new" });
  assert.equal((await cleanup(f, args)).code, 2);
  const protectedItem = await first(f);
  assert.equal(protectedItem.status, "existing_run");
  assert.ok(!("confirm" in protectedItem));
  assert.equal(f.removed.length, 1);
  for (const insert of [() => { throw Error(); }, () => ({ acknowledged: false }), () => ({ acknowledged: true })])
    await block(f => f.runs.insertOne = insert);
  await block(f => f.runs.findOne = () => null);
  await block(f => f.db.command = () => ({}));
  await block(f => f.runs.listIndexes = () => ({ toArray: () => [] }));
});

test("T73~T74, T87, T92~T95 합성 41건에서 단일 객체 삭제 및 18개 보존", async () => {
  const f = fixture(), before = JSON.stringify(f.rows);
  const scan = () => inspect(f.db, f.storage, f.buckets, new Date(f.now));
  const r = await scan();
  assert.equal(Object.values(f.rows).slice(0, 5).flat().length, 41);
  assert.deepEqual([r.objects, r.references, r.byBucket.images.objects, r.byBucket.documents.objects,
    r.counts.gallery.trash, r.counts.gallery.unreferenced, r.counts.newsImage.expired, r.counts.programsImage.expired],
    [19, 14, 15, 4, 2, 5, 1, 1]);
  const candidates = await plan(f);
  assert.equal(candidates.items.length, 5);
  const item = await first(f);
  f.calls.length = 0;
  const result = await cleanup(f, apply(item));
  assert.deepEqual([result.code, result.processed, result.deleted, result.failed], [0, 1, 1, 0]);
  assert.deepEqual(f.removed, [[f.gallery(6)]]);
  assert.deepEqual(f.calls.slice(-5), ["program_audit_events", "info", "remove", "info", "deleted"]);
  assert.equal(f.calls.filter(c => c === "gallery_items").length, 2);
  const after = await scan();
  assert.deepEqual([after.objects, after.references, after.counts.gallery.unreferenced, after.byBucket.documents.objects],
    [18, 14, 4, 4]);
  assert.equal(JSON.stringify(f.rows), before);
  assert.deepEqual(f.writes.map(([action, opts]) => [action, opts.writeConcern.w]), [["claim", "majority"], ["deleting", "majority"], ["deleted", "majority"]]);
  const audit = [...f.claims.values()][0];
  assert.equal(audit.state, "deleted");
  const output = JSON.stringify([audit, result]);
  assert.doesNotMatch(output, secret);
  assert.ok(!output.includes(item.confirm));
});

test("T75~T84 응답 유실, 잔존, 교체, 사후 조회 및 감사 실패", async () => {
  await block(f => f.objects.delete(f.gallery(6)));
  await block(f => f.objects.delete(f.gallery(6)), true);
  for (const [expected, response] of [
    ["empty_response", () => ({ data: [], error: null })],
    ["wrong_path", o => ({ data: [{ ...o, name: "other" }], error: null })],
    ["wrong_id", o => ({ data: [{ ...o, id: "other" }], error: null })],
    ["remove_error", () => ({ error: Error("private-secret") })],
    ["response_lost", () => { throw Error("timeout"); }],
    ["present", (o, f) => f.objects.set(o.name, o)],
    ["replaced", (o, f) => f.objects.set(o.name, { ...o, id: "other" })],
    ["unknown", (o, f) => f.listError = true],
    ["verify_audit", (o, f) => f.runs.updateOne = () => { throw Error(); }],
  ]) {
    const f = fixture(), args = apply(await first(f));
    f.response = o => {
      const data = response(o, f);
      return data?.data || data?.error ? data : { data: [o], error: null };
    };
    const r = await cleanup(f, args);
    assert.equal(r.code, 3);
    assert.ok([r.status, r.outcome.response, r.outcome.post].includes(expected));
    assert.equal(r.deleted, expected === "verify_audit" ? 1 : 0);
    assert.doesNotMatch(JSON.stringify(r), secret);
    if (expected === "verify_audit") {
      assert.equal(r.phase, "after_request");
      assert.equal([...f.claims.values()][0].state, "deleting");
    } else assert.equal([...f.claims.values()][0].state, "verify_delete");
    await cleanup(f, args);
    assert.equal(f.removed.length, 1);
  }
  const f = fixture(), args = apply(await first(f));
  f.claimed = () => { throw Error(); };
  assert.equal((await cleanup(f, args)).code, 2);
  assert.equal((await cleanup(f, args)).code, 4);
  assert.equal(f.removed, undefined);
});

// 실제 프로세스에서 두 SDK 모듈을 대체한다. 다른 패키지로의 대체 경로는 허용하지 않는다.
function cli(args, mode = "") {
  const url = source => "data:text/javascript," + encodeURIComponent(source);
  const loader = url(`
    export function resolve(name, context, next) {
      if (name === "mongodb" || name === "@supabase/supabase-js")
        return { shortCircuit: true, url: "data:text/javascript,export const {MongoClient,ObjectId,createClient}=globalThis.sdk" };
      if (name !== "./gallery-orphan-cleanup.mjs" && name !== "../db/check-storage.mjs" && !name.startsWith("node:") && !name.startsWith("file:")) throw Error();
      return next(name, context);
    }`);
  const setup = url(`
    import { register } from "node:module";
    register("${loader}");
    globalThis.fetch = () => { process.exit(98); };
    const f = (${fixture.toString()})();
    Date.now = f.clock;
    if ("${mode}" === "fail") f.listError = true;
    if ("${mode}" === "lost") f.response = () => { throw Error("private-secret"); };
    globalThis.sdk = {
      MongoClient: class {
        options = { srvHost: f.mongoHost };
        db() { return f.db; }
        close() {}
      },
      ObjectId: f.ObjectId,
      createClient: () => ({ storage: f.storage }),
    };
  `);
  const p = spawnSync(process.execPath, ["--import", setup, fileURLToPath(
    new URL("../admin/cleanup-gallery-orphans.mjs", import.meta.url)), ...args], {
    encoding: "utf8", timeout: 10000, env: { SHALOM_MONGODB_URI: "mongodb://private-host",
      SHALOM_SUPABASE_URL: "https://private.invalid", SHALOM_SUPABASE_SECRET_KEY: "private-secret",
      SHALOM_SUPABASE_GALLERY_PRIVATE_BUCKET: "private-i", SHALOM_SUPABASE_DOCUMENTS_PRIVATE_BUCKET: "private-d" },
  });
  assert.ifError(p.error);
  assert.doesNotMatch(p.stdout + p.stderr, secret);
  return p;
}
test("T85~T88 실제 CLI 모의 SDK 종료 코드 및 출력", () => {
  const preview = cli([]);
  assert.equal(preview.status, 1);
  const item = JSON.parse(preview.stdout).items[0];
  for (const [args, mode, expected] of [[apply(item), "", 0], [[], "fail", 2], [["--apply"], "", 2],
    [apply(item), "lost", 3], [["--target", "0".repeat(64)], "", 4]]) {
    const p = cli(args, mode);
    assert.equal(p.status, expected);
    assert.ok(!p.stdout.includes(item.confirm));
    if (p.stdout) assert.equal(JSON.parse(p.stdout).code, expected);
  }
});

test("A02 B01~B10 B16~B19 감사 갱신 거부 및 응답 유실 시 원본 유지", async () => {
  const ok = { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  for (const response of ["denied", "error", "timeout", "writeConcern", "lost", undefined, null, {},
    { ...ok, acknowledged: false }, { ...ok, acknowledged: 1 }, { ...ok, matchedCount: 0 }, { ...ok, modifiedCount: 0 }]) {
    const f = fixture(), item = await first(f);
    let updates = 0;
    const save = f.runs.updateOne;
    f.runs.updateOne = (...args) => {
      updates++;
      if (response === "lost") save(...args);
      if (typeof response === "string") throw Error("private-" + response);
      return response;
    };
    const r = await cleanup(f, apply(item));
    assert.deepEqual([r.code, r.status, r.phase, r.deleted], [3, "verify_audit", "before_delete", 0]);
    assert.equal(f.claims.get(item.fingerprint).state, response === "lost" ? "deleting" : "claimed");
    assert.equal((await cleanup(f, apply(item))).code, 4);
    assert.equal(updates, 1);
    assert.equal(f.removed, undefined);
    assert.equal(f.objects.size, 19);
    assert.doesNotMatch(JSON.stringify(r), secret);
  }
});

test("B11~B15 C08 F10 다른 실행의 기록을 덮어쓰지 않는다", async () => {
  for (const field of ["runId", "version", "environment", "policy", "state", "missing"]) {
    const f = fixture(), item = await first(f);
    f.claimed = () => {
      if (field === "missing") f.claims.clear();
      else f.claims.get(item.fingerprint)[field] = "deleting";
    };
    const r = await cleanup(f, apply(item));
    assert.equal(r.failure, "transition_unknown");
    assert.equal(f.removed, undefined);
    assert.equal(f.writes.length, 1);
  }
  const f = fixture(), item = await first(f);
  f.response = o => {
    f.claims.get(item.fingerprint).runId = "other";
    return { data: [o], error: null };
  };
  const r = await cleanup(f, apply(item));
  assert.deepEqual([r.code, r.status, r.deleted, r.phase], [3, "verify_audit", 1, "after_request"]);
  assert.equal(f.claims.get(item.fingerprint).state, "deleting");
  assert.equal(f.removed.length, 1);
});

test("C01~C10 갱신 중 변경, 차단 이력 실패 및 승인 만료", async () => {
  const changes = [
    f => f.rows.news_posts[0].coverGalleryItemId = f.id(6),
    f => f.rows.gallery_audit_events.push({ _id: f.id(80), galleryItemId: f.id(6) }),
    f => obj(f).id = "new", f => obj(f).size++, f => obj(f).version = "new",
    f => f.public = true, f => f.time += 900000, f => f.fail = "gallery_items",
    (f, doc) => doc.runId = "other",
    f => { f.public = true; f.runs.updateOne = () => { throw Error(); }; },
  ];
  for (const [index, change] of changes.entries()) {
    const f = fixture(), item = await first(f);
    f.deleting = doc => change(f, doc);
    const r = await cleanup(f, apply(item));
    const doc = f.claims.get(item.fingerprint);
    const lost = index >= 8;
    assert.deepEqual([r.code, r.status, r.deleted, doc.state], lost
      ? [3, "verify_audit", 0, "deleting"] : [2, "blocked", 0, "blocked"]);
    const preview = await cleanup(f, ["--target", item.fingerprint]);
    assert.equal(preview.code, [0, 5, 9].includes(index) ? 2 : 4);
    assert.ok(!JSON.stringify(preview).includes("confirm"));
    assert.equal(f.removed, undefined);
  }
  const f = fixture(), item = await first(f);
  f.claimed = () => f.time += 900000;
  assert.equal((await cleanup(f, apply(item))).status, "blocked");
  assert.deepEqual(f.writes.map(w => w[0]), ["claim", "blocked"]);
  assert.equal(f.removed, undefined);
});

test("A04 D01~D11 D16~D18 E04~E10 전체·단일 점검에서 모든 과거 선점 보호", async () => {
  for (const state of ["claimed", "deleting", "blocked", "deleted", "verify_delete", "verify_audit", "other", undefined]) {
    const f = fixture(), item = await first(f), key = item.fingerprint;
    const prior = { _id: key, environment: "private-env", version: "old", confirm: item.confirm };
    if (state) prior.state = state;
    f.claims.set(key, { ...prior });
    const single = await cleanup(f, ["--target", key]);
    assert.deepEqual([single.code, single.status, single.reviewable, single.protected], [4, "preview", 0, 1]);
    for (const entry of [single.items[0], await first(f)]) {
      assert.equal(entry.status, "existing_run");
      assert.ok(!("confirm" in entry));
    }
    assert.doesNotMatch(JSON.stringify(single), secret);
    assert.ok(!JSON.stringify(single).includes(item.confirm));
    assert.equal((await cleanup(f, apply(item))).code, 4);
    assert.deepEqual(f.claims.get(key), prior);
    assert.equal(f.writes.length, 0);
    assert.equal(f.removed, undefined);
  }
});

test("D12~D15 G06 이력 확인 실패 시 부분 확인값 미출력", async () => {
  for (const error of ["missing", "denied", "timeout", undefined, {}]) {
    const f = fixture();
    if (error === "missing") f.missing = f.ledger;
    let reads = 0;
    f.runs.findOne = (filter, options) => {
      assert.deepEqual(Object.keys(filter), ["_id"]);
      assert.deepEqual(options.projection, { _id: 1 });
      if (++reads < 3) return null;
      if (typeof error === "string") throw Error("private-" + error);
      return error;
    };
    const r = await plan(f);
    assert.equal(r.code, 2);
    assert.equal(r.items, undefined);
    assert.equal(reads, error === "missing" ? 0 : 3);
    assert.doesNotMatch(JSON.stringify(r), secret);
    assert.equal(f.writes.length, 0);
    assert.equal(f.removed, undefined);
  }
});

test("B01~B02 B18~B19 E01~E03 F01~F02 G01~G10 혼합 후보와 단일 승인 순서", async () => {
  const f = fixture(), initial = await plan(f);
  for (const [i, state] of ["claimed", "verify_delete"].entries()) {
    const key = initial.items[i].fingerprint;
    f.claims.set(key, { _id: key, state });
  }
  const r = await plan(f);
  assert.deepEqual([r.code, r.processed, r.reviewable, r.protected, r.failed], [1, 5, 3, 2, 0]);
  assert.equal(r.items.filter(i => "confirm" in i).length, 3);
  assert.ok(r.items.slice(0, 2).every(i => !("confirm" in i)));
  assert.equal(f.writes.length, 0);
  assert.equal(f.removed, undefined);
  const item = r.items[2];
  f.calls.length = 0;
  assert.equal((await cleanup(f, apply(item))).code, 0);
  assert.equal((await cleanup(f, apply(initial.items[2]))).code, 4);
  assert.equal(f.objects.size, 18);
  assert.equal(f.removed.length, 1);
  const doc = f.claims.get(item.fingerprint);
  assert.ok(doc.deletingAt instanceof Date);
  assert.deepEqual(f.writes.map(w => w[0]), ["claim", "deleting", "deleted"]);
  for (const [index, state] of [[1, "claimed"], [2, "deleting"]]) {
    const [, opts, filter] = f.writes[index];
    assert.deepEqual(opts, { writeConcern: { w: "majority", wtimeoutMS: 10000 } });
    assert.deepEqual(filter, { _id: doc._id, runId: doc.runId, policy: doc.policy,
      version: doc.version, environment: doc.environment, state });
  }
  assert.ok(f.calls.indexOf("deleting") < f.calls.lastIndexOf("gallery_items"));
  assert.ok(f.calls.lastIndexOf("program_audit_events") < f.calls.indexOf("remove"));
  assert.ok(f.calls.indexOf("remove") < f.calls.indexOf("deleted"));
});
