import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compare, inventory, inspect } from "../db/check-storage.mjs";

const buckets = { images: "img", documents: "pdf" };
const now = new Date("2026-12-31T00:00:00Z");
const id = n => String(n).padStart(24, "0");
const gallery = n => "shalom-house/gallery/" + id(n) + "/image.webp";
function fixture() {
  const data = {
    gallery_items: [{ _id: id(1), deletedAt: now, media: { bucket: "img", objectPath: gallery(1), byteSize: 7 } }],
    facility_spaces: [], transparency_documents: [], program_posts: [],
    news_posts: [{ _id: id(2), coverGalleryItemId: id(1),
      bodyDocument: { version: 1, document: { type: "doc", content: [{ type: "bodyImage", attrs: { imageId: id(3) } }] } },
      bodyImages: ["attached", "discarded", "ready"].map((state, i) => ({
        id: id(i + 3), bucket: "img", state, expiresAt: [null, now, new Date(+now + 1)][i],
      })) }],
  };
  const paths = [gallery(1), gallery(7), "shalom-house/other", ...[3, 4, 5].map(n =>
    "shalom-house/news/" + id(2) + "/body-images/" + id(n) + ".webp")];
  const objects = new Map(paths.map(path => ["img/" + path, { bucket: "img", path, size: 7 }]));
  return { data, objects, run: () => compare(data, objects, buckets, now) };
}

test("휴지통과 비공개 참조를 보존하고 만료 경계와 미확인 경로를 구분한다", () => {
  const result = fixture().run();
  assert.deepEqual(result.counts, {
    gallery: { trash: 1, unreferenced: 1 }, newsImage: { retained: 1, expired: 1, waiting: 1 }, unknown: { unknown: 1 },
  });
  assert.equal(result.findings.length, 3);
  assert.doesNotMatch(JSON.stringify(result), /shalom-house|000000000000000000000001/);
});

test("크기 불일치와 누락을 구분한다", () => {
  const { objects, run } = fixture();
  objects.get("img/" + gallery(1)).size++;
  assert.equal(run().counts.gallery.sizeMismatch, 1);
  objects.delete("img/" + gallery(1));
  assert.equal(run().counts.gallery.missing, 1);
});

test("본문 불일치, 대표 사진 누락, 버킷 오류, 공통 참조 부재 시 보류한다", () => {
  for (const change of [
    d => d.news_posts[0].bodyDocument.document.content.pop(),
    d => d.news_posts[0].coverGalleryItemId = id(9),
    d => d.gallery_items[0].media.bucket = "pdf",
    d => { d.gallery_items = []; d.news_posts = []; },
  ]) {
    const { data, run } = fixture();
    change(data);
    assert.throws(run);
  }
});

function mock(list) {
  return { getBucket: id => ({ data: { id, public: false } }), from: bucket => ({
    list: (prefix, opts) => bucket === "img" ? list(prefix, opts) : { data: [] },
  }) };
}
test("짧은 페이지 뒤에도 하위 폴더를 끝까지 조회한다", async () => {
  const storage = mock((prefix, { offset }) => ({ data: prefix === "shalom-house"
    ? [{ name: "gallery", id: null, metadata: null }].slice(offset)
    : offset < 2 ? [{ name: String(offset), id: id(offset), metadata: { size: 7 } }] : [] }));
  assert.equal((await inventory(storage, buckets)).size, 2);
});

test("조회 실패와 페이지 반복은 판정을 중단한다", async () => {
  await assert.rejects(inventory(mock(() => ({ error: true })), buckets));
  await assert.rejects(inventory(mock(() => ({ data: [{ name: "a", id: "a", metadata: { size: 1 } }] })), buckets));
});

test("두 번 읽은 문서 또는 객체가 달라지면 결과를 내지 않는다", async () => {
  const { data } = fixture();
  let reads = 0;
  const db = {
    listCollections: () => ({ toArray: () => Object.keys(data).map(name => ({ name })) }),
    collection: name => ({ find: () => ({ sort: () => ({ toArray: () => structuredClone(data[name]) }) }) }),
  };
  const storage = mock((prefix, { offset }) => {
    if (offset) return { data: [] };
    if (prefix === "shalom-house") reads++;
    const name = ["gallery", id(1), "image.webp"][prefix.split("/").length - 1];
    return { data: [name === "image.webp" ? { name, id: id(reads), metadata: { size: 7 } }
      : { name, id: null, metadata: null }] };
  });
  await assert.rejects(inspect(db, storage, buckets, now), /조회 중 변경/);
  assert.equal(reads, 2);
  await assert.rejects(inspect(db, mock(() => {
    data.facility_spaces.push({ _id: id(++reads) });
    return { data: [] };
  }), buckets, now), /조회 중 변경/);
});

const pdf = n => "shalom-house/transparency/" + id(n) + "/document.pdf";
const file = (bucket, objectPath) => ({ bucket, objectPath, byteSize: 7 });
function put(objects, bucket, path) {
  objects.set(bucket + "/" + path, { bucket, path, size: 7 });
}
function sample(images = true, documents = true) {
  const f = fixture();
  f.data.news_posts = [];
  f.objects.clear();
  if (images) put(f.objects, "img", gallery(1));
  else f.data.gallery_items = [];
  if (documents) {
    f.data.transparency_documents.push({ _id: id(6), file: file("pdf", pdf(6)) });
    put(f.objects, "pdf", pdf(6));
  }
  return f;
}

test("T01~T10 양방향 불일치와 미사용 버킷을 구분한다", () => {
  assert.equal(sample().run().findings.length, 0);
  for (const [role, collection, path] of [
    ["images", "gallery_items", gallery], ["documents", "transparency_documents", pdf],
  ]) {
    const bucket = buckets[role];
    const f = sample();
    for (const [key, obj] of f.objects) if (obj.bucket === bucket) f.objects.delete(key);
    assert.throws(f.run, /전체 누락/);
    put(f.objects, bucket, path(9));
    assert.throws(f.run, /공통 참조 없음/);
    f.data[collection] = [];
    assert.throws(f.run, /버킷 참조 없음/);
    f.objects.delete(bucket + "/" + path(9));
    assert.equal(f.run().byBucket[role].status, "unused");
  }
  assert.throws(sample(false, false).run, /전체 대상/);
});

test("T11~T15 부분 일치 집계와 다른 버킷의 동일 경로 보호", () => {
  const f = sample();
  f.data.gallery_items.push({ _id: id(2), media: file("img", gallery(2)) });
  put(f.objects, "pdf", gallery(2));
  put(f.objects, "img", gallery(3));
  const r = f.run();
  assert.deepEqual([r.objects, r.references], [4, 3]);
  assert.deepEqual(r.byBucket, {
    images: { objects: 2, references: 2, matched: 1, unreferenced: 1, missing: 1, status: "matched" },
    documents: { objects: 2, references: 1, matched: 1, unreferenced: 0, missing: 0, status: "matched" },
  });
  assert.deepEqual(r.findings.map(x => x.status).sort(), ["missing", "unknown", "unreferenced"]);
  f.objects.delete("pdf/" + pdf(6));
  assert.throws(f.run, /공통 참조 없음/);
});

test("T16~T24 설정, 조회 범위, 메타데이터와 미확인 경로", async () => {
  const empty = mock(() => ({ data: [] }));
  await assert.rejects(inventory(mock(() => { throw Error("hidden-secret"); }), buckets),
    { message: "조회 실패" });
  for (const role of Object.keys(buckets)) {
    for (const value of [undefined, "", "  ", role === "images" ? "pdf" : "img"]) {
      await assert.rejects(inventory(empty, { ...buckets, [role]: value }), /설정/);
    }
  }
  for (const info of [{ public: true }, { id: "other" }, { name: "other" }, null]) {
    await assert.rejects(inventory({ ...empty, getBucket: id => info
      ? { data: { id, public: false, ...info } } : { error: true } }, buckets));
  }
  for (const size of [-1, 1.5, "7", undefined]) {
    await assert.rejects(inventory(mock(() => ({ data: [{ name: "a", id: "a", metadata: { size } }] })), buckets),
      /데이터/);
  }
  const f = sample();
  put(f.objects, "img", "shalom-house/other");
  assert.deepEqual(f.run().findings.map(x => x.status), ["unknown"]);
  put(f.objects, "other", gallery(7));
  assert.throws(f.run);
});

for (const domain of ["news", "programs"]) {
  const collection = domain === "news" ? "news_posts" : "program_posts";
  const kind = domain + "Image";
  function body(state, delta, trash) {
    const f = sample();
    const asset = { id: id(3), bucket: "img", state, expiresAt: state === "attached" ? null : new Date(+now + delta) };
    const post = { _id: id(2), deletedAt: trash ? now : null, bodyImages: [asset] };
    if (state === "attached") post.bodyDocument = fixture().data.news_posts[0].bodyDocument;
    f.data[collection].push(post);
    const path = "shalom-house/" + domain + "/" + id(2) + "/body-images/" + id(3) + ".webp";
    put(f.objects, "img", path);
    return { ...f, post, asset, path };
  }
  test(domain + " T25~T40 휴지통 우선, 복구와 만료 경계", () => {
    for (const state of ["attached", "ready", "uploading", "discarded"]) {
      for (const delta of [-1, 0, 1]) {
        const f = body(state, delta, true);
        const r = f.run();
        assert.deepEqual(r.counts[kind], { trash: 1 });
        assert.equal(r.byBucket.images.matched, 2);
        assert.deepEqual(r.findings, []);
        f.post.deletedAt = null;
        const expected = state === "attached" ? "retained" : delta > 0 ? "waiting" : "expired";
        assert.deepEqual(f.run().counts[kind], { [expected]: 1 });
        f.post.deletedAt = now;
        f.objects.delete("img/" + f.path);
        assert.equal(f.run().counts[kind].missing, 1);
      }
    }
    for (const change of [{ state: "invalid" }, { expiresAt: new Date(NaN) }, { expiresAt: null },
      { id: "bad" }, { bucket: "pdf" }]) {
      const f = body("ready", -1, true);
      Object.assign(f.asset, change);
      assert.throws(f.run);
    }
    const f = body("attached", 0, true);
    f.asset.expiresAt = now;
    assert.throws(f.run);
  });
  test(domain + " T44~T47 첨부, 대표 사진, 본문 연결과 중복 검증", () => {
    const f = body("attached", 0, true);
    const path = "shalom-house/" + domain + "/" + id(2) + "/attachments/" + id(4) + ".pdf";
    f.post.attachment = file("pdf", path);
    put(f.objects, "pdf", path);
    assert.equal(f.run().counts[domain + "Pdf"].trash, 1);
    f.post.bodyImages.push({ ...f.asset });
    assert.throws(f.run);
    f.post.bodyImages.pop();
    f.post.bodyDocument.document.content = [];
    assert.throws(f.run);
    const g = body("ready", 1, false);
    g.post.coverGalleryItemId = id(9);
    assert.throws(g.run);
    delete g.post.coverGalleryItemId;
    g.post.bodyImages.push({ ...g.asset });
    assert.throws(g.run);
  });
}

test("T41~T43, T47~T49 원본과 보관 참조, 중복, 소유자 및 크기 보호", () => {
  const f = sample();
  const space = "shalom-house/facility-spaces/" + id(3) + "/images/" + id(4) + ".webp";
  f.data.facility_spaces.push({ _id: id(3), media: file("img", space), publicationStatus: "private" });
  put(f.objects, "img", space);
  const doc = f.data.transparency_documents[0];
  Object.assign(doc, { archivedAt: now, publicationStatus: "published", approvalStatus: "approved", publishedAt: now });
  assert.deepEqual(f.run().counts, { gallery: { trash: 1 }, transparency: { retained: 1 }, spaces: { retained: 1 } });
  doc.deletedAt = now;
  assert.equal(f.run().counts.transparency.trash, 1);
  f.objects.get("pdf/" + pdf(6)).size++;
  assert.equal(f.run().counts.transparency.sizeMismatch, 1);
  f.data.gallery_items.push(f.data.gallery_items[0]);
  assert.throws(f.run);
  f.data.gallery_items.pop();
  doc.file.objectPath = pdf(7);
  assert.throws(f.run);
});

// T50~T53은 위의 반복 조회, 짧은 페이지, 조회 실패 및 페이지 반복 테스트로 검증한다.
// 실제 CLI를 별도 프로세스에서 실행하고 동적 SDK import만 합성 데이터로 대체한다.
function cli(f, args = ["--check"], fail = false) {
  const moduleUrl = source => "data:text/javascript," + encodeURIComponent(source);
  const loader = moduleUrl(`
    export function resolve(name, context, next) {
      if (name === "mongodb" || name === "@supabase/supabase-js")
        return { shortCircuit: true, url: "data:text/javascript,export const {MongoClient,createClient}=globalThis.sdk" };
      if (!name.startsWith("node:") && !name.startsWith("file:")) throw Error();
      return next(name, context);
    }`);
  const setup = moduleUrl(`
    import { register } from "node:module";
    register("${loader}");
    const data = JSON.parse(${JSON.stringify(JSON.stringify(f.data))}, (key, value) =>
      key.endsWith("At") && value ? new Date(value) : value);
    const objects = ${JSON.stringify([...f.objects.values()])};
    let writes = 0, reads = 0;
    const guard = obj => new Proxy(obj, { get(target, key) {
      if (!(key in target) && key !== "then") return () => { writes++; throw Error(); };
      return target[key];
    } });
    const db = guard({
      listCollections: () => ({ toArray: () => Object.keys(data).map(name => ({ name })) }),
      collection: name => guard({ find: () => ({ sort: () => ({ toArray: () => data[name] }) }) }),
    });
    const storage = guard({
      getBucket: id => ({ data: { id, public: false } }),
      from: bucket => guard({ list(prefix, { offset }) {
        reads++;
        if (${fail}) throw Error("hidden-secret " + bucket + prefix);
        const rows = new Map();
        for (const obj of objects) {
          if (bucket !== obj.bucket || !obj.path.startsWith(prefix + "/")) continue;
          const [name, ...rest] = obj.path.slice(prefix.length + 1).split("/");
          rows.set(name, rest.length ? { name, id: null, metadata: null }
            : { name, id: "mock", metadata: { size: obj.size } });
        }
        return { data: [...rows.values()].slice(offset, offset + 100) };
      } }),
    });
    globalThis.sdk = {
      MongoClient: class { db() { return db } close() {} },
      createClient: () => ({ storage })
    };
    process.on("exit", () => { if (writes || Boolean(reads) !== ${args.length === 1 && args[0] === "--check"}) process.exitCode = 99; });
  `);
  const result = spawnSync(process.execPath, ["--import", setup,
    fileURLToPath(new URL("../db/check-storage.mjs", import.meta.url)), ...args], {
    encoding: "utf8", timeout: 10000, env: {
      SHALOM_MONGODB_URI: "mongodb://hidden.invalid", SHALOM_SUPABASE_URL: "https://hidden.invalid",
      SHALOM_SUPABASE_SECRET_KEY: "hidden-secret", SHALOM_SUPABASE_GALLERY_PRIVATE_BUCKET: "img",
      SHALOM_SUPABASE_DOCUMENTS_PRIVATE_BUCKET: "pdf",
    },
  });
  assert.ifError(result.error);
  assert.doesNotMatch(result.stdout + result.stderr, /img|pdf|hidden|shalom-house|\d{24}|\bat file:/);
  if (result.status === 2) {
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /판정 보류/);
  } else assert.equal(result.stderr, "");
  return result;
}

test("T54~T59 실제 CLI 종료 코드, 출력 보호와 쓰기 차단", () => {
  assert.equal(cli(sample()).status, 0);
  const f = sample();
  put(f.objects, "img", gallery(7));
  assert.equal(cli(f).status, 1);
  assert.equal(cli(f, ["--check"], true).status, 2);
  f.data.transparency_documents = [];
  assert.equal(cli(f).status, 2);
  for (const args of [[], ["--delete"], ["--check", "--apply"]]) assert.equal(cli(f, args).status, 2);
});

test("T60 합성 문서 41건과 객체 19개를 집계한다", () => {
  const f = sample(false, false);
  const { data, objects } = f;
  const published = { publicationStatus: "published", approvalStatus: "approved", publishedAt: new Date(0) };
  for (let n = 1; n <= 10; n++) {
    put(objects, "img", gallery(n));
    if (n <= 5) data.gallery_items.push({ _id: id(n), ...published, media: file("img", gallery(n)) });
  }
  for (let n = 11; n <= 14; n++) {
    const space = { _id: id(n) };
    if (n <= 13) {
      const path = "shalom-house/facility-spaces/" + id(n) + "/images/" + id(n + 20) + ".webp";
      space.media = file("img", path);
      put(objects, "img", path);
    }
    data.facility_spaces.push(space);
    const owner = n + 10;
    data.transparency_documents.push({ _id: id(owner), file: file("pdf", pdf(owner)),
      ...(n === 11 ? published : {}), deletedAt: n >= 13 ? now : null });
    put(objects, "pdf", pdf(owner));
  }
  for (const [domain, posts, total, start] of [["news", data.news_posts, 17, 40], ["programs", data.program_posts, 11, 60]]) {
    for (let i = 0; i < total; i++) posts.push({ _id: id(start + i) });
    const image = id(start + 50);
    posts[0].bodyImages = [{ id: image, state: "ready", bucket: "img", expiresAt: new Date("2100-01-01") }];
    put(objects, "img", "shalom-house/" + domain + "/" + id(start) + "/body-images/" + image + ".webp");
  }
  const r = f.run();
  assert.equal(Object.values(data).flat().length, 41);
  assert.deepEqual([r.objects, r.references], [19, 14]);
  assert.deepEqual(r.byBucket, {
    images: { objects: 15, references: 10, matched: 10, unreferenced: 5, missing: 0, status: "matched" },
    documents: { objects: 4, references: 4, matched: 4, unreferenced: 0, missing: 0, status: "matched" },
  });
  assert.deepEqual(r.counts, {
    gallery: { published: 5, unreferenced: 5 }, spaces: { retained: 3 },
    transparency: { published: 1, retained: 1, trash: 2 }, newsImage: { waiting: 1 }, programsImage: { waiting: 1 },
  });
  assert.equal(r.findings.length, 5);
  const result = cli(f);
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout).counts, r.counts);
});
