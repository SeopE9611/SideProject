// node --env-file=.env.local scripts/db/check-storage.mjs --check
// 0: 이상 없음, 1: 검토 필요, 2: 판정 보류. 출력은 삭제 허가가 아니다.
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const collections = ["gallery_items", "facility_spaces", "transparency_documents", "news_posts", "program_posts"];
const root = "shalom-house";
const id = "[a-f0-9]{24}";
const formats = [
  ["gallery", "images", "gallery/" + id + "/image[.]webp"],
  ["spaces", "images", "facility-spaces/" + id + "/images/" + id + "[.]webp"],
  ["transparency", "documents", "transparency/" + id + "/document[.]pdf"],
  ...["news", "programs"].flatMap(domain => [
    [domain + "Image", "images", domain + "/" + id + "/body-images/" + id + "[.]webp"],
    [domain + "Pdf", "documents", domain + "/" + id + "/attachments/" + id + "[.]pdf"],
  ]),
].map(([kind, bucket, pattern]) => ({ kind, bucket, pattern: new RegExp("^" + root + "/" + pattern + "$") }));

class CheckError extends Error {}
async function readSafely(read) {
  try {
    return await read();
  } catch {
    throw new CheckError("조회 실패");
  }
}
function requireValid(ok, reason = "데이터 또는 조회 범위 확인 필요") {
  if (!ok) throw new CheckError(reason);
}
function validateBuckets(buckets) {
  requireValid([buckets.images, buckets.documents].every(name =>
    typeof name === "string" && name.length && name.trim() === name && !name.includes("/")) &&
    buckets.images !== buckets.documents, "버킷 설정 확인 필요");
}
function oid(value) {
  const key = String(value);
  requireValid(/^[a-f0-9]{24}$/.test(key));
  return key;
}
const keyOf = (bucket, path) => bucket + "/" + path;
const tag = key => createHash("sha256").update(key).digest("hex").slice(0, 16);
const date = value => value instanceof Date && Number.isFinite(value.getTime());

function references(data, buckets, now) {
  const refs = new Map();
  const covers = new Set();
  function add(kind, owner, file, status) {
    const format = formats.find(f => f.kind === kind);
    const path = file.objectPath;
    requireValid(typeof path === "string" && format.pattern.test(path) &&
      path.split("/")[2] === owner && file.bucket === buckets[format.bucket]);
    const key = keyOf(file.bucket, path);
    requireValid(!refs.has(key));
    refs.set(key, { status, kind, size: file.byteSize, role: format.bucket });
  }

  for (const collection of collections) {
    for (const d of data[collection]) {
      const owner = oid(d._id);
      const status = d.deletedAt != null ? "trash" : d.publicationStatus === "published" &&
        (collection === "facility_spaces" || d.approvalStatus === "approved") &&
        d.archivedAt == null && date(d.publishedAt) && d.publishedAt <= now ? "published" : "retained";
      if (collection === "gallery_items") add("gallery", owner, d.media, status);
      else if (collection === "transparency_documents") add("transparency", owner, d.file, status);
      else if (collection === "facility_spaces") {
        if (d.media != null) add("spaces", owner, d.media, status);
      } else {
        const domain = collection === "news_posts" ? "news" : "programs";
        if (d.attachment != null) add(domain + "Pdf", owner, d.attachment, status);
        if (d.coverGalleryItemId != null) covers.add(oid(d.coverGalleryItemId));
        const linked = new Set();
        if (d.bodyDocument !== undefined) {
          const doc = d.bodyDocument.document;
          requireValid(d.bodyDocument.version === 1 && doc.type === "doc" && Array.isArray(doc.content));
          for (const node of doc.content) {
            if (node.type === "bodyImage") {
              const image = oid(node.attrs.imageId);
              requireValid(!linked.has(image));
              linked.add(image);
            }
          }
        }
        requireValid(d.bodyImages === undefined || Array.isArray(d.bodyImages));
        for (const asset of d.bodyImages ?? []) {
          const image = oid(asset.id);
          const attached = asset.state === "attached";
          requireValid(attached === linked.delete(image));
          let state = status;
          if (attached) requireValid(asset.expiresAt === null);
          else {
            requireValid(["ready", "uploading", "discarded"].includes(asset.state) && date(asset.expiresAt));
            if (status !== "trash") state = asset.expiresAt <= now ? "expired" : "waiting";
          }
          add(domain + "Image", owner, {
            bucket: asset.bucket, objectPath: [root, domain, owner, "body-images", image + ".webp"].join("/"),
          }, state);
        }
        requireValid(linked.size === 0);
      }
    }
  }
  for (const cover of covers) requireValid(refs.has(keyOf(buckets.images, root + "/gallery/" + cover + "/image.webp")));
  return refs;
}

export async function inventory(storage, buckets) {
  validateBuckets(buckets);
  const objects = new Map();
  for (const bucket of [buckets.images, buckets.documents]) {
    const info = await readSafely(() => storage.getBucket(bucket));
    requireValid(!info.error && info.data?.public === false && info.data.id === bucket &&
      (info.data.name === undefined || info.data.name === bucket), "비공개 버킷 조회 확인 필요");
    const pending = [root];
    while (pending.length) {
      const prefix = pending.pop();
      const seen = new Set();
      for (let offset = 0; ; ) {
        const { data, error } = await readSafely(() => storage.from(bucket).list(prefix, {
          limit: 100, offset, sortBy: { column: "name", order: "asc" },
        }));
        requireValid(!error && Array.isArray(data));
        if (!data.length) break;
        for (const row of data) {
          requireValid(typeof row.name === "string" && row.name && !row.name.includes("/") &&
            ![".", ".."].includes(row.name) && !seen.has(row.name));
          seen.add(row.name);
          const path = prefix + "/" + row.name;
          if (row.id === null && row.metadata === null) {
            requireValid(path.split("/").length <= 5);
            pending.push(path);
          } else {
            requireValid(typeof row.id === "string" && row.id.trim() &&
              Number.isSafeInteger(row.metadata?.size) && row.metadata.size >= 0);
            objects.set(keyOf(bucket, path), { path, bucket, size: row.metadata.size,
              version: [row.id, row.updated_at], createdAt: row.created_at });
          }
        }
        offset += data.length;
      }
    }
  }
  return objects;
}

async function readDocuments(db) {
  const data = {};
  const names = await db.listCollections({}, { nameOnly: true, authorizedCollections: true }).toArray();
  for (const name of collections) {
    requireValid(names.some(item => item.name === name));
    const projection = { publicationStatus: 1, approvalStatus: 1, archivedAt: 1, publishedAt: 1,
      deletedAt: 1, updatedAt: 1, coverGalleryItemId: 1, "bodyImages.id": 1, "bodyImages.bucket": 1,
      "bodyImages.state": 1, "bodyImages.expiresAt": 1, "bodyDocument.version": 1,
      "bodyDocument.document.type": 1, "bodyDocument.document.content.type": 1,
      "bodyDocument.document.content.attrs.imageId": 1 };
    for (const field of ["file", "media", "attachment"]) {
      for (const key of ["objectPath", "bucket", "byteSize"]) projection[field + "." + key] = 1;
    }
    data[name] = await db.collection(name).find({}, { projection, maxTimeMS: 30000 }).sort({ _id: 1 }).toArray();
  }
  return data;
}

export function compare(data, objects, buckets, now) {
  validateBuckets(buckets);
  requireValid(date(now));
  return compareReferences(references(data, buckets, now), objects, buckets, now);
}

function compareReferences(refs, objects, buckets, now) {
  const summary = () => ({ objects: 0, references: 0, matched: 0, unreferenced: 0, missing: 0, status: "unused" });
  const byBucket = { images: summary(), documents: summary() };
  const stats = new Map([[buckets.images, byBucket.images], [buckets.documents, byBucket.documents]]);
  for (const [key, object] of objects) {
    requireValid(stats.has(object.bucket) && typeof object.path === "string" &&
      object.path.startsWith(root + "/") && key === keyOf(object.bucket, object.path) &&
      Number.isSafeInteger(object.size) && object.size >= 0);
    stats.get(object.bucket).objects++;
  }
  for (const [key, ref] of refs) {
    const bucket = byBucket[ref.role];
    bucket.references++;
    if (objects.has(key)) bucket.matched++;
    else bucket.missing++;
  }
  requireValid(objects.size || refs.size, "전체 대상 비어 있음");
  for (const bucket of stats.values()) {
    if (!bucket.objects && !bucket.references) continue;
    requireValid(bucket.objects, "버킷 참조 객체 전체 누락");
    requireValid(bucket.references, "버킷 참조 없음");
    requireValid(bucket.matched, "버킷 공통 참조 없음");
    bucket.status = "matched";
  }
  const counts = {};
  const findings = [];
  function record(key, kind, status, size) {
    counts[kind] ??= {};
    counts[kind][status] = (counts[kind][status] ?? 0) + 1;
    if (["unreferenced", "expired", "missing", "sizeMismatch", "unknown"].includes(status))
      findings.push({ kind, status, bytes: size, fingerprint: tag(key) });
  }
  for (const [key, ref] of refs) {
    const object = objects.get(key);
    const status = !object ? "missing" : ref.size != null && object.size !== ref.size ? "sizeMismatch" : ref.status;
    record(key, ref.kind, status, object?.size);
  }
  for (const [key, object] of objects) {
    if (refs.has(key)) continue;
    const format = formats.find(f => f.pattern.test(object.path) && buckets[f.bucket] === object.bucket);
    if (format) stats.get(object.bucket).unreferenced++;
    record(key, format?.kind ?? "unknown", format ? "unreferenced" : "unknown", object.size);
  }
  return { checkedAt: now.toISOString(), objects: objects.size, references: refs.size, counts, findings, byBucket };
}

export async function inspectSnapshot(db, storage, buckets, now = new Date()) {
  validateBuckets(buckets);
  const before = await readSafely(() => readDocuments(db));
  const objects = await inventory(storage, buckets);
  const again = await inventory(storage, buckets);
  const after = await readSafely(() => readDocuments(db));
  requireValid(JSON.stringify(before) === JSON.stringify(after) &&
    JSON.stringify([...objects]) === JSON.stringify([...again]), "조회 중 변경 감지");
  requireValid(date(now));
  const refs = references(after, buckets, now);
  return { report: compareReferences(refs, objects, buckets, now), objects, refs };
}

export async function inspect(db, storage, buckets, now = new Date()) {
  return (await inspectSnapshot(db, storage, buckets, now)).report;
}

async function main() {
  requireValid(process.argv.length === 3 && process.argv[2] === "--check", "--check 인수 확인 필요");
  const env = process.env;
  const uri = env.SHALOM_MONGODB_URI;
  const url = env.SHALOM_SUPABASE_URL;
  const secret = env.SHALOM_SUPABASE_SECRET_KEY ?? env.SHALOM_SUPABASE_SERVICE_ROLE_KEY;
  requireValid(uri && url && secret && new URL(url).protocol === "https:", "환경 설정 확인 필요");
  const { MongoClient } = await import("mongodb");
  const { createClient } = await import("@supabase/supabase-js");
  const client = new MongoClient(uri, { readPreference: "primary", serverSelectionTimeoutMS: 10000 });
  let report;
  try {
    const db = client.db(env.SHALOM_MONGODB_DB || "shalom_house");
    const { storage } = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
    report = await inspect(db, storage, {
      images: env.SHALOM_SUPABASE_GALLERY_PRIVATE_BUCKET,
      documents: env.SHALOM_SUPABASE_DOCUMENTS_PRIVATE_BUCKET,
    });
  } finally {
    await client.close();
  }
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.findings.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error("판정 보류 —", error instanceof CheckError ? error.message : "환경 설정 또는 조회 실패");
    process.exitCode = 2;
  });
}
