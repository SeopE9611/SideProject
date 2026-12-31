import test from "node:test";
import assert from "node:assert/strict";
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
  await assert.rejects(inspect(db, storage, buckets, now));
  assert.equal(reads, 2);
  await assert.rejects(inspect(db, mock(() => {
    data.facility_spaces.push({ _id: id(++reads) });
    return { data: [] };
  }), buckets, now));
});
