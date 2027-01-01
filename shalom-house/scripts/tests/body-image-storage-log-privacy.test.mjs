import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ObjectId } from "mongodb";
import ts from "typescript";
import * as cleanupLog from "../../src/lib/cleanup-log.mjs";

const webp = readFileSync(new URL("./fixtures/chromium-canvas-jpeg.webp", import.meta.url));
const postId = "a".repeat(24), bucket = "test-private";
const first = "b".repeat(24), second = "c".repeat(24);
const pathFor = (domain, id) => `shalom-house/${domain}/${postId}/body-images/${id}.webp`;
const expired = id => ({ id, state: "ready", bucket, expiresAt: new Date(0) });
const failure = Object.assign(new Error("mongodb://test.invalid\n가상원본.webp"), {
  name: "Authorization: Bearer secret\nadmin", stack: "Cookie: session=private",
  response: { data: { url: "https://test.invalid/?token=private", email: "test@example.invalid" } },
  toString: () => "private-string", toJSON: () => "private-json",
});

// 실제 WebP·문서 검증기를 사용하고 DB와 Storage는 메모리 대역으로만 연결한다.
function compile(path) {
  const source = readFileSync(new URL("../../src/" + path + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  return new Function("require", "exports", "process", "fetch", outputText);
}
function load(run, modules) {
  const exports = {};
  run(name => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports, { env: {} }, () => assert.fail("network"));
  return exports;
}
const modules = { "server-only": {}, "node:crypto": crypto, mongodb: { ObjectId }, "@/lib/cleanup-log.mjs": cleanupLog };
for (const name of ["./body-image-reference", "./news.rich-text", "./body-image-assets", "./news.mongo-schema",
  "@/features/programs/program.mongo-schema", "@/lib/server-webp-validation"]) {
  const path = name.startsWith("@/") ? name.slice(2) : "features/news/" + name.slice(2);
  modules[name] = load(compile(path), modules);
}
const storage = compile("features/news/body-image-storage");

async function runUpload(t, domain, { mode, bodyImages = [expired(first)], bodyDocument } = {}) {
  const logs = [], calls = [];
  for (const level of ["log", "warn", "error"]) {
    t.mock.method(console, level, (...args) => {
      logs.push([level, ...args]);
      if (mode === "console") throw failure;
    });
  }
  const post = { _id: new ObjectId(postId), updatedAt: new Date(0), bodyImages, bodyDocument };
  if (mode === "path") post._id.toHexString = () => { throw failure; };
  const collection = {
    findOne: () => post,
    updateOne(query, update) {
      if (update.$set) {
        const { id } = query.bodyImages.$elemMatch;
        calls.push([update.$set["bodyImages.$.state"], id]);
        if (id === first && mode === "claim") throw failure;
        if (id === first && mode === "unmatched") return { matchedCount: 0 };
      } else if (update.$pull) {
        calls.push(["pull", update.$pull.bodyImages]);
        if (update.$pull.bodyImages.id === first && mode === "pull") throw failure;
      } else {
        const { id, state } = update.$push.bodyImages;
        calls.push([state, id]);
      }
      return { matchedCount: 1 };
    },
  };
  const from = selected => ({
    remove(...args) {
      calls.push(["remove", selected, ...args]);
      if (args[0][0] === pathFor(domain, first)) {
        if (mode === "console") throw failure;
        if (mode === "fingerprint") t.mock.method(crypto.Hash.prototype, "digest", () => { throw failure; });
        if (mode === "remove" || mode === "fingerprint") return { error: failure };
      }
      return { error: null };
    },
    upload(...args) {
      calls.push(["upload", selected, ...args]);
      return { data: { path: args[0] } };
    },
  });
  const { uploadBodyImage } = load(storage, {
    ...modules,
    "@/lib/mongodb": { getMongoDatabase: () => ({ collection: () => collection }) },
    "@/lib/supabase-admin": { getGalleryPrivateBucketName: () => bucket,
      getSupabaseAdminClient: () => ({ storage: { from } }) },
  });
  const request = new Request("https://example.invalid", {
    method: "POST", body: webp, headers: { "content-type": "image/webp",
      "x-non-identifiable-image": "true", "x-expected-updated-at": post.updatedAt.toISOString() },
  });
  const response = await uploadBodyImage(request, domain, postId);
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const json = await response.json(), id = json.id;
  assert.match(id, /^[a-f0-9]{24}$/);
  assert.deepEqual(json, { ok: true, id });
  assert.deepEqual(calls.slice(-3), [
    ["uploading", id],
    ["upload", bucket, pathFor(domain, id), webp, { contentType: "image/webp", cacheControl: "0", upsert: false }],
    ["ready", id],
  ]);
  return { logs, cleanup: calls.slice(0, -3) };
}

const cleanupSteps = (domain, id) => [
  ["discarded", id], ["remove", bucket, [pathFor(domain, id)]], ["pull", { id, state: "discarded" }],
];
const message = "본문 이미지 임시 객체 정리 실패";
for (const [domain, mode, steps] of [
  ["news", "remove", 2], ["programs", "remove", 2], ["programs", "console", 2],
  ["news", "claim", 1], ["news", "unmatched", 1], ["news", "pull", 3],
]) {
  test(`${domain} 본문 이미지 정리 ${mode} 시 전체 로그 인수, 다음 후보와 업로드 순서 유지`, async t => {
    const { logs, cleanup } = await runUpload(t, domain, { mode, bodyImages: [expired(first), expired(second)] });
    assert.deepEqual(cleanup, [...cleanupSteps(domain, first).slice(0, steps), ...cleanupSteps(domain, second)]);
    const { fingerprint } = cleanupLog.cleanupObjectFields(domain, bucket, pathFor(domain, first));
    assert.match(fingerprint, /^[a-f0-9]{16}$/);
    assert.deepEqual(logs, mode === "unmatched" ? [] : [["error", message, {
      domain, fingerprint, reason: "body_image_cleanup_failed",
    }]]);
  });
}

for (const mode of ["path", "fingerprint"]) {
  test(`본문 이미지 ${mode} 구성 실패 시 도메인만 기록하고 업로드를 계속한다`, async t => {
    const { logs, cleanup } = await runUpload(t, "news", { mode });
    assert.deepEqual(logs, [["error", message, { domain: "news" }]]);
    const expected = [["discarded", first]];
    if (mode === "fingerprint") expected.push(["remove", bucket, [pathFor("news", first)]]);
    assert.deepEqual(cleanup, expected);
  });
}

test("첨부·본문 참조·만료 전 객체를 보존하고 만료 후보 최대 8개만 순서대로 정리한다", async t => {
  const bodyDocument = { version: 1, document: { type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "합성 본문" }] },
    { type: "bodyImage", attrs: { imageId: first, alt: "합성 설명" } },
  ] } };
  const ids = Array.from({ length: 9 }, (_, i) => String(i).repeat(24));
  const bodyImages = [
    expired(first), { ...expired(second), state: "attached" },
    expired("invalid"), { ...expired("e".repeat(24)), bucket: "other" },
    { ...expired("d".repeat(24)), expiresAt: new Date(8e15) }, ...ids.map(expired),
  ];
  const { logs, cleanup } = await runUpload(t, "news", { bodyImages, bodyDocument });
  assert.deepEqual(logs, []);
  assert.deepEqual(cleanup, ids.slice(0, 8).flatMap(id => cleanupSteps("news", id)));
});

test("손상된 본문은 정리를 건너뛴다", async t => {
  const result = await runUpload(t, "programs", { bodyDocument: { version: 0 } });
  assert.deepEqual(result, { logs: [], cleanup: [] });
});
