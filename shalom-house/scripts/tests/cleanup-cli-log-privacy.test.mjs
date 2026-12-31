import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";

const body = "body-images", pdf = "pdf-staging";
const postId = "a".repeat(24), imageId = "b".repeat(24), orphanId = "c".repeat(24);
const pdfId = "60000000" + "d".repeat(16);
const imageBucket = "fixture-image", pdfBucket = "fixture-doc";
const domains = ["news", "programs"];
const imagePath = (domain, id = imageId) => `shalom-house/${domain}/${postId}/body-images/${id}.webp`;
const pdfPath = domain => `shalom-house/${domain}/${postId}/attachment-staging/${pdfId}.pdf`;
const fingerprint = (bucket, path) => createHash("sha256").update(bucket + "/" + path).digest("hex").slice(0, 16);

// 별도 CLI 프로세스에 선로드한다. 두 SDK 외의 패키지와 네트워크 접근은 즉시 중단한다.
async function setup({ mode, postId, imageId, orphanId, pdfId, imageBucket, root }) {
  const { registerHooks } = await import("node:module");
  const { writeFileSync } = await import("node:fs");
  const { inspect } = await import("node:util");
  const logs = [], writes = [], mocked = new Set();
  globalThis.fetch = () => process.exit(98);
  registerHooks({
    resolve(name, context, next) {
      if (name === "mongodb" || name === "@supabase/supabase-js") {
        mocked.add(name);
        return { shortCircuit: true, url: "data:text/javascript,export const {MongoClient,ObjectId,createClient}=globalThis.sdk" };
      }
      if (name === "node:module" || name === "node:crypto") return next(name, context);
      if (!name.startsWith(".") && !name.startsWith("file:")) process.exit(98);
      const resolved = next(name, context);
      if (!resolved.url.startsWith(root) || resolved.url.includes("/node_modules/")) process.exit(98);
      // 실제 스캔이 CLI 콜백을 호출할 때만 잘못된 필드와 새 민감 필드를 주입한다.
      if (mode === "hostile" && name === "./body-image-cleanup.mts") {
        const proxy = `
          import { parseBodyImageCleanupArgs, scanBodyImageCleanup as scan } from "${resolved.url}";
          export { parseBodyImageCleanupArgs };
          export function scanBodyImageCleanup(db, storage, text, options) {
            return scan(db, storage, text, { ...options, onCandidate: candidate => options.onCandidate({
              ...candidate, domain: "fixture-domain", state: "fixture-state", expiresAt: "fixture-date",
              bytes: "fixture-bytes", exists: "fixture-exists", originalFileName: "비공개-원본.webp",
              personal: { email: "fixture@invalid.test", phone: "010-0000-9876", admin: "fixture-admin" },
              toJSON: () => "fixture-serialization",
            }) });
          }`;
        return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(proxy) };
      }
      return resolved;
    },
  });
  for (const level of ["log", "warn", "error"]) {
    const print = console[level];
    console[level] = (...args) => {
      logs.push(args);
      if (mode === "sink" && level === "log") throw new Error("fixture-sink");
      print(...args);
    };
  }
  process.on("exit", () => {
    if (mocked.size !== 2) process.exitCode = 98;
    const inspected = inspect(logs, {
      depth: null, showHidden: true, customInspect: false, maxArrayLength: null, maxStringLength: null,
    });
    writeFileSync(3, JSON.stringify({ logs, writes, inspected }));
  });

  class ObjectId {
    constructor(value) { this.value = value; }
    toHexString() { return this.value; }
    getTimestamp() { return new Date(parseInt(this.value.slice(0, 8), 16) * 1000); }
  }
  const post = {
    _id: new ObjectId(postId), updatedAt: new Date(0), title: "fixture-title", body: ["fixture-body"],
    bodyImages: [{ id: imageId, bucket: imageBucket, subjectPresence: "non_identifiable", state: "ready", expiresAt: new Date(0) }],
  };
  const collection = {
    find: () => ({ toArray: () => [post] }),
    findOne: () => post,
    updateOne(_, update) {
      writes.push(Object.keys(update)[0]);
      return { acknowledged: true, matchedCount: 1 };
    },
  };
  const id = "fixture-storage-id", date = new Date(0).toISOString();
  const error = new Error("fixture-error\nAuthorization: Bearer fixture-key\nCookie: session=fixture-cookie");
  error.details = { url: "https://fixture.invalid/doc?token=fixture-signed" };
  const storage = {
    getBucket: id => ({ data: { id, public: mode === "public" } }),
    from: bucket => ({
      listV2({ prefix }) {
        if (mode === "list") throw error;
        const key = bucket === imageBucket ? "body-images/" + orphanId + ".webp" : "attachment-staging/" + pdfId + ".pdf";
        const object = { name: prefix + postId + "/" + key, id, created_at: date, updated_at: date };
        return { data: { objects: [object], hasNext: false } };
      },
      info: name => mode === "absent" ? { error: { status: 404, code: "NoSuchKey" } }
        : { data: { name, id, bucketId: bucket, size: 123 } },
      remove(paths) {
        writes.push(paths);
        if (mode === "lost") throw error;
        if (mode === "delete") return { error };
        return { data: paths.map(name => ({ name, id })) };
      },
    }),
  };
  globalThis.sdk = {
    ObjectId, createClient: () => ({ storage }),
    MongoClient: class {
      connect() { return this; }
      db() { return { collection: () => collection }; }
      close() {}
    },
  };
}

function cli(tool, args, expected = 0, mode = "") {
  const config = { mode, postId, imageId, orphanId, pdfId, imageBucket, root: new URL("../../", import.meta.url).href };
  const preload = "data:text/javascript," + encodeURIComponent(`await (${setup})(${JSON.stringify(config)})`);
  const entry = fileURLToPath(new URL(`../admin/cleanup-${tool}.mjs`, import.meta.url));
  const result = spawnSync(process.execPath, ["--import", preload, entry, ...args], {
    encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "pipe", "pipe"],
    env: {
      SHALOM_MONGODB_URI: "mongodb://fixture.invalid", SHALOM_SUPABASE_URL: "https://fixture.invalid",
      SHALOM_SUPABASE_SECRET_KEY: "fixture-key",
      ...(mode === "missing" ? {} : {
        SHALOM_SUPABASE_GALLERY_PRIVATE_BUCKET: imageBucket, SHALOM_SUPABASE_DOCUMENTS_PRIVATE_BUCKET: pdfBucket,
      }),
    },
  });
  assert.ifError(result.error);
  assert.notEqual(result.status, 98, "모의 SDK 또는 네트워크 차단 위반");
  assert.equal(result.status, expected);
  const { logs, writes, inspected } = JSON.parse(result.output[3]);
  const forbidden = /fixture|shalom-house\/(news|programs)|비공개-원본|010-0000-9876|Authorization|Cookie|mongodb:|\?token=/i;
  for (const output of [result.stdout, result.stderr, inspected]) {
    const compact = output.replace(/[\s\\]/g, "");
    assert.doesNotMatch(compact, forbidden);
    for (const id of [postId, imageId, orphanId, pdfId]) assert.ok(!compact.includes(id));
  }
  if (!args.includes("--apply")) assert.deepEqual(writes, []);
  const fields = message => logs.filter(([label]) => label === message).map(([, value]) => value);
  return { stdout: result.stdout, stderr: result.stderr, fields, writes };
}

test("도움말, 잘못된 인수, 설정 누락과 비공개 버킷 검사", () => {
  for (const tool of [body, pdf]) {
    const help = cli(tool, ["--help"]);
    assert.match(help.stdout, /사용법[\s\S]*--dry-run/);
    assert.ok(cli(tool, ["--fixture-invalid"], 1).stderr.includes(help.stdout));
    assert.match(cli(tool, [], 1, "missing").stderr, /설정|환경 변수/);
  }
  assert.match(cli(body, ["--apply"], 1).stderr, /사용법/);
  assert.deepEqual(cli(body, ["--apply", "--all"], 1, "public").writes, []);
});

test("본문 이미지 미리보기와 소유 레코드 확인 로그에는 허용 필드만 남긴다", () => {
  const preview = cli(body, []);
  assert.match(preview.stdout, /삭제 대상 미리보기/);
  const identities = domains.map(domain => ({ domain, fingerprint: fingerprint(imageBucket, imagePath(domain)) }));
  assert.deepEqual(preview.fields("정리 후보").map(value => JSON.parse(value)), identities.map(identity => ({
    ...identity, state: "ready", expiresAt: new Date(0).toISOString(), bytes: 123, exists: true,
  })));
  assert.deepEqual(preview.fields("소유 레코드 확인 필요"), domains.map(domain => ({
    domain, fingerprint: fingerprint(imageBucket, imagePath(domain, orphanId)), reason: "owner_unconfirmed",
  })));
  const hostile = cli(body, ["--dry-run"], 0, "hostile");
  assert.deepEqual(hostile.fields("정리 후보").map(value => JSON.parse(value)), identities);
  const absent = cli(body, ["--dry-run"], 0, "absent");
  assert.deepEqual(absent.fields("정리 후보").map(value => JSON.parse(value)), identities.map(identity => ({
    ...identity, state: "ready", expiresAt: new Date(0).toISOString(), bytes: null, exists: false,
  })));
  for (const domain of domains) assert.equal(absent.fields(domain)[0].객체없음, 1);
});

test("PDF 미리보기와 모의 적용 분기의 도메인별 지문, 집계와 삭제 인수", () => {
  for (const args of [[], ["--dry-run"], ["--apply"]]) {
    const run = cli(pdf, args), apply = args[0] === "--apply";
    assert.match(run.stdout, apply ? /삭제 실행/ : /삭제 대상 미리보기/);
    assert.deepEqual(run.fields("PDF 임시 파일 정리 후보"), domains.map(domain => ({
      domain, fingerprint: fingerprint(pdfBucket, pdfPath(domain)),
    })));
    for (const domain of domains) {
      assert.deepEqual(run.fields(domain), [{
        대상: 1, 삭제: apply ? 1 : 0, 건너뜀: 0, 삭제결과미확인: 0, 목록조회실패: false, 조회미완료: false,
      }]);
    }
    if (apply) assert.deepEqual(run.writes, domains.map(domain => [pdfPath(domain)]));
  }
});

test("본문 이미지 전체 및 단일 적용은 원본 경로로 한 번씩 처리한다", () => {
  const all = cli(body, ["--apply", "--all"]);
  assert.deepEqual(all.writes, domains.flatMap(domain => ["$set", [imagePath(domain)], "$pull"]));
  for (const domain of domains) assert.equal(all.fields(domain)[0].삭제, 1);
  const one = cli(body, ["--apply", "--domain", "news", "--post-id", postId, "--image-id", imageId]);
  assert.deepEqual(one.writes, ["$set", [imagePath("news")], "$pull"]);
  assert.deepEqual(one.fields("programs"), []);
});

test("출력 예외가 모의 적용의 삭제 순서와 집계를 바꾸지 않는다", () => {
  const images = cli(body, ["--apply", "--all"], 0, "sink");
  const staging = cli(pdf, ["--apply"], 0, "sink");
  assert.deepEqual(images.writes, domains.flatMap(domain => ["$set", [imagePath(domain)], "$pull"]));
  assert.deepEqual(staging.writes, domains.map(domain => [pdfPath(domain)]));
  for (const domain of domains) {
    assert.equal(images.fields(domain)[0].삭제, 1);
    assert.equal(staging.fields(domain)[0].삭제, 1);
  }
});

test("목록 실패, 삭제 실패, 응답 유실은 종료 코드 1과 실패 집계를 유지한다", () => {
  for (const tool of [body, pdf]) {
    const failed = cli(tool, ["--apply", ...(tool === body ? ["--all"] : [])], 1, "list");
    assert.deepEqual(failed.writes, []);
    for (const domain of domains) assert.equal(failed.fields(domain)[0].조회미완료, true);
  }
  for (const mode of ["delete", "lost"]) {
    const images = cli(body, ["--apply", "--all"], 1, mode);
    assert.deepEqual(images.writes, domains.flatMap(domain => ["$set", [imagePath(domain)]]));
    assert.match(images.stderr, /정리 결과 확인 필요/);
    assert.deepEqual(images.fields("정리 결과 확인 필요"), domains.map(domain => ({
      domain, fingerprint: fingerprint(imageBucket, imagePath(domain)), reason: "cleanup_failed",
    })));
    const staging = cli(pdf, ["--apply"], 1, mode);
    assert.deepEqual(staging.writes, domains.map(domain => [pdfPath(domain)]));
    assert.match(staging.stderr, /PDF 임시 파일 삭제 결과 확인 필요/);
    for (const domain of domains) {
      assert.equal(images.fields(domain)[0].실패, 1);
      assert.equal(staging.fields(domain)[0].삭제결과미확인, 1);
    }
  }
});
