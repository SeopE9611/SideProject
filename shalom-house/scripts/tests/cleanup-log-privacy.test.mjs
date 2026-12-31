import assert from "node:assert/strict";
import { Hash } from "node:crypto";
import test from "node:test";
import { cleanupObjectFields } from "../../src/lib/cleanup-log.mjs";
import { scanPdfStaging } from "../../src/lib/pdf-staging-cleanup.mjs";
import { compare } from "../db/check-storage.mjs";
import { parse as parseGalleryCleanup } from "../admin/gallery-orphan-cleanup.mjs";

const bucket = "synthetic-images";
const postId = "a".repeat(24), imageId = "b".repeat(24);
const path = `shalom-house/news/${postId}/body-images/${imageId}.webp`;

test("로그 지문은 C-02의 동일 객체와 일치하고 C-03 삭제 대상·승인값으로 사용할 수 없다", () => {
  const report = compare({
    gallery_items: [], facility_spaces: [], transparency_documents: [], program_posts: [],
    news_posts: [{ _id: postId, bodyImages: [{ id: imageId, bucket, state: "ready", expiresAt: new Date(0) }] }],
  }, new Map([[bucket + "/" + path, { bucket, path, size: 1 }]]), { images: bucket, documents: "docs" }, new Date(1));
  const { fingerprint } = report.findings[0];
  const fields = cleanupObjectFields("news", bucket, path);
  assert.deepEqual(fields, { domain: "news", fingerprint });
  assert.match(fingerprint, /^[a-f0-9]{16}$/);
  assert.deepEqual(cleanupObjectFields("news", bucket, path), fields);
  assert.notEqual(cleanupObjectFields("news", "other", path).fingerprint, fingerprint);
  assert.notEqual(cleanupObjectFields("news", bucket, path.replace(imageId, postId)).fingerprint, fingerprint);
  assert.notEqual(cleanupObjectFields("programs", bucket, path.replace("news", "programs")).fingerprint, fingerprint);
  assert.throws(() => parseGalleryCleanup(["--target", fingerprint]));
  assert.throws(() => parseGalleryCleanup(["--apply", "--target", "a".repeat(64), "--confirm", fingerprint]));
});

test("유효하지 않은 입력과 지문 생성 예외에 원문을 대신 반환하지 않는다", (t) => {
  const invalid = { toString() { throw new Error(path); } };
  const fallback = { domain: "unknown", reason: "fingerprint_unavailable" };
  for (const value of ["", " ", null, undefined, 42, [path], invalid]) {
    assert.deepEqual(cleanupObjectFields(path, value, path), fallback);
    assert.deepEqual(cleanupObjectFields(invalid, bucket, value), fallback);
  }
  t.mock.method(Hash.prototype, "digest", () => { throw new Error(path); });
  assert.deepEqual(cleanupObjectFields("news", bucket, path), { ...fallback, domain: "news" });
});

test("문서별 PDF 조회·삭제 오류에서 경로는 내부에만 남고 콘솔 실패에도 집계가 유지된다", async (t) => {
  const prefix = `shalom-house/programs/${postId}/attachment-staging/`;
  const paths = [1, 2, 3].map(i => prefix + "60000000" + String(i).padStart(16, "0") + ".pdf");
  const file = name => ({ name, id: "synthetic-id", created_at: "2021-01-01", updated_at: "2021-01-01" });
  const logs = [], lists = [], candidates = [], removals = [];
  const failure = new Error(prefix + "\nCookie: session=synthetic");
  for (const method of ["log", "warn", "error"]) {
    t.mock.method(console, method, (...args) => {
      logs.push([method, ...args]);
      throw failure;
    });
  }
  const storage = {
    listV2({ prefix, cursor, limit }) {
      lists.push([prefix, cursor, limit]);
      if (cursor === "second") throw failure;
      const names = cursor ? paths.slice(2) : [paths[0], paths[0], paths[1], paths[0].replace("attachment-staging", "attachments")];
      return { data: { objects: names.map(file), hasNext: true, nextCursor: cursor ? "second" : "first" } };
    },
    remove(names) {
      removals.push(names);
      return removals.length === 1 ? { data: [file(paths[0])] } : { error: failure };
    },
  };
  await assert.rejects(scanPdfStaging(storage, { domain: prefix }), /범위/);
  const result = await scanPdfStaging(storage, {
    domain: "programs", postId, apply: true, now: Date.UTC(2026, 0, 1), onCandidate: path => candidates.push(path),
  });
  assert.deepEqual(lists, [undefined, "first", "second"].map(cursor => [prefix, cursor, 20]));
  assert.deepEqual(candidates, paths);
  assert.deepEqual(removals, [paths.slice(0, 2), paths.slice(2)]);
  assert.deepEqual(result, { candidates: 3, deleted: 1, skipped: 2, failed: 1, listFailed: true, incomplete: true });
  assert.deepEqual(logs, [
    ["error", "PDF 임시 파일 삭제 결과 확인 필요", { domain: "programs", reason: "delete_unconfirmed", count: 1 }],
    ["error", "PDF 임시 파일 목록 조회 실패", { domain: "programs", reason: "list_failed" }],
  ]);
});
