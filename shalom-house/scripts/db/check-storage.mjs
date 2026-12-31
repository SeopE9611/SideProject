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

function requireValid(ok) {
  if (!ok) throw new Error("점검 데이터 또는 조회 범위를 확인할 수 없습니다.");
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
    refs.set(key, { status, kind, size: file.byteSize });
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
            state = asset.expiresAt <= now ? "expired" : "waiting";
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
  const objects = new Map();
  for (const bucket of Object.values(buckets)) {
    const info = await storage.getBucket(bucket);
    requireValid(!info.error && info.data?.public === false && info.data.id === bucket);
    const pending = [root];
    while (pending.length) {
      const prefix = pending.pop();
      const seen = new Set();
      for (let offset = 0; ; ) {
        const { data, error } = await storage.from(bucket).list(prefix, {
          limit: 100, offset, sortBy: { column: "name", order: "asc" },
        });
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
            requireValid(row.id && Number.isSafeInteger(row.metadata?.size) && row.metadata.size >= 0);
            objects.set(keyOf(bucket, path), { path, bucket, size: row.metadata.size, version: [row.id, row.updated_at] });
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
  const refs = references(data, buckets, now);
  requireValid(date(now));
  if (objects.size) requireValid([...refs.keys()].some(key => objects.has(key)));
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
    record(key, format?.kind ?? "unknown", format ? "unreferenced" : "unknown", object.size);
  }
  return { checkedAt: now.toISOString(), objects: objects.size, references: refs.size, counts, findings };
}

export async function inspect(db, storage, buckets, now = new Date()) {
  requireValid(buckets.images && buckets.documents && buckets.images !== buckets.documents);
  const before = await readDocuments(db);
  const objects = await inventory(storage, buckets);
  const again = await inventory(storage, buckets);
  const after = await readDocuments(db);
  requireValid(JSON.stringify(before) === JSON.stringify(after) &&
    JSON.stringify([...objects]) === JSON.stringify([...again]));
  return compare(after, objects, buckets, now);
}

async function main() {
  requireValid(process.argv.length === 3 && process.argv[2] === "--check");
  const env = process.env;
  const uri = env.SHALOM_MONGODB_URI;
  const url = env.SHALOM_SUPABASE_URL;
  const secret = env.SHALOM_SUPABASE_SECRET_KEY ?? env.SHALOM_SUPABASE_SERVICE_ROLE_KEY;
  requireValid(uri && url && secret && new URL(url).protocol === "https:");
  const { MongoClient } = await import("mongodb");
  const { createClient } = await import("@supabase/supabase-js");
  const client = new MongoClient(uri, { readPreference: "primary", serverSelectionTimeoutMS: 10000 });
  try {
    const db = client.db(env.SHALOM_MONGODB_DB || "shalom_house");
    const { storage } = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
    const report = await inspect(db, storage, {
      images: env.SHALOM_SUPABASE_GALLERY_PRIVATE_BUCKET,
      documents: env.SHALOM_SUPABASE_DOCUMENTS_PRIVATE_BUCKET,
    });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.findings.length ? 1 : 0;
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error("판정 보류 — --check 인수, 환경 설정, 읽기 권한, 참조 형식과 조회 중 변경 여부를 확인하세요.");
    process.exitCode = 2;
  });
}
