import { createHash, randomUUID } from "node:crypto";
import { inspectSnapshot, inventory } from "../db/check-storage.mjs";

const policy = "gallery-orphan-v1";
const history = ["gallery_audit_events", "news_audit_events", "program_audit_events"];
const ledger = "gallery_orphan_cleanup_runs";
const retention = 7 * 24 * 60 * 60 * 1000;
const validity = 15 * 60 * 1000;
const read = { readPreference: "primary", readConcern: { level: "local" }, maxTimeMS: 10000 };
const write = { writeConcern: { w: "majority", wtimeoutMS: 10000 } };
const hash = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
class Block extends Error {}
function check(ok, reason = "invalid") {
  if (!ok) throw new Block(reason);
}
const reason = error => error instanceof Block ? error.message : "lookup_failed";

export function parse(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    check(["--dry-run", "--apply", "--target", "--confirm"].includes(key) && !Object.hasOwn(options, key), "arguments");
    if (key === "--target" || key === "--confirm") {
      const value = args[++i];
      check(typeof value === "string" && (key === "--target" ? /^[a-f0-9]{64}$/ : /^\d{13}\.[a-f0-9]{64}$/).test(value), "arguments");
      options[key] = value;
    } else options[key] = true;
  }
  const apply = Boolean(options["--apply"]), target = options["--target"], confirm = options["--confirm"];
  check(apply ? target && confirm && !options["--dry-run"] : !confirm, "arguments");
  return { apply, target, confirm };
}

export function galleryId(path) {
  return /^shalom-house\/gallery\/([a-f0-9]{24})\/image\.webp$/.exec(path)?.[1];
}

function timestamp(value) {
  check(typeof value === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value), "date");
  const time = Date.parse(value);
  check(Number.isFinite(time) && new Date(value.slice(0, 10)).toISOString().startsWith(value.slice(0, 10)) &&
    Number(value.slice(11, 13)) < 24, "date");
  return time;
}

async function identify(storage, obj, now) {
  const { data, error } = await storage.from(obj.bucket).info(obj.path);
  check(error === null && data?.name === obj.path && data.bucketId === obj.bucket &&
    data.id === obj.version[0] && typeof data.version === "string" && data.version.trim() &&
    data.size === obj.size && obj.size > 0, "identity");
  const created = timestamp(obj.createdAt), updated = timestamp(obj.version[1]);
  check(timestamp(data.createdAt) === created && timestamp(data.updatedAt ?? data.lastModified) === updated &&
    created <= updated && updated <= now, "date");
  check(data.etag == null || typeof data.etag === "string", "identity");
  const latest = data.lastModified == null ? updated : Math.max(updated, timestamp(data.lastModified));
  check(latest <= now, "date");
  check(now - latest >= retention, "retention");
  return hash(obj.bucket, obj.path, data.id, obj.createdAt, obj.version[1], data.createdAt,
    data.updatedAt, data.lastModified, obj.size, data.version, data.etag);
}

async function requireCollections(db, names) {
  const rows = await db.listCollections({}, { nameOnly: true, authorizedCollections: true }).toArray();
  check(names.every(name => rows.some(row => row.name === name && row.type === "collection")), "collection");
}

async function protect({ db, ObjectId }, obj) {
  const id = galleryId(obj.path);
  const match = { $in: [new ObjectId(id), new RegExp("^" + id + "$", "i")] };
  const location = field => ({ [field + ".bucket"]: obj.bucket, [field + ".objectPath"]: obj.path });
  const cover = { $or: [{ coverGalleryItemId: match }, location("attachment")] };
  const past = { $or: [{ "before.coverGalleryItemId": match }, { "after.coverGalleryItemId": match }] };
  await requireCollections(db, [...history, "gallery_items", "facility_spaces", "transparency_documents", "news_posts", "program_posts"]);
  for (const [name, filter] of [
    ["gallery_items", { $or: [{ _id: match }, location("media")] }],
    ["facility_spaces", location("media")], ["transparency_documents", location("file")],
    ["news_posts", cover], ["program_posts", cover],
    [history[0], { galleryItemId: match }], [history[1], past], [history[2], past],
  ]) {
    const hit = await db.collection(name).findOne(filter, { ...read, projection: { _id: 1 } });
    check(hit === null, hit?._id ? (history.includes(name) ? "history" : "referenced") : "uncertain");
  }
}

function approval(env, target, version, start) {
  return start + "." + hash(policy, env, "gallery", target, version, start, start + validity);
}
function validTime(start, now) {
  check(Number.isSafeInteger(start) && start <= now && now < start + validity, "expired");
}

function result(code, status, fields = {}) {
  return { code, status, processed: 0, deleted: 0, failed: code === 2 || code === 3 ? 1 : 0, ...fields };
}

async function removeOnce(storage, buckets, obj) {
  let response = "response_lost";
  try {
    const { data, error } = await storage.from(obj.bucket).remove([obj.path]);
    if (error) response = "remove_error";
    else if (!Array.isArray(data) || !data.length) response = "empty_response";
    else if (data.length !== 1 || data[0].name !== obj.path ||
      (data[0].bucket_id != null && data[0].bucket_id !== obj.bucket)) response = "wrong_path";
    else if (data[0].id !== obj.version[0]) response = "wrong_id";
    else if (error === null) response = "matched";
  } catch { /* 응답 유실 시에도 재시도 없이 상태만 확인한다. */ }
  let post = "unknown";
  try {
    const objects = await inventory(storage, buckets);
    const remaining = objects.get(obj.bucket + "/" + obj.path);
    if (remaining) post = remaining.version[0] === obj.version[0] ? "present" : "replaced";
    else {
      const { data, error } = await storage.from(obj.bucket).info(obj.path);
      if (data) post = data.id === obj.version[0] ? "present" : "replaced";
      else if (data === null && error?.status === 404 && error.code === "NoSuchKey") post = "absent";
    }
  } catch { /* 조회 실패는 미존재 증거가 아니다. */ }
  return { response, post, confirmed: response === "matched" && post === "absent" };
}

async function execute(ctx, obj, target, version, start, environment) {
  const { db, storage, buckets, clock } = ctx;
  await requireCollections(db, [ledger]);
  const runs = db.collection(ledger);
  const indexes = await runs.listIndexes().toArray();
  check(indexes.some(i => i.name === "_id_" && i.key._id === 1) &&
    indexes.every(i => i.expireAfterSeconds === undefined), "indexes");
  const users = (await db.command({ connectionStatus: 1 })).authInfo?.authenticatedUsers;
  check(Array.isArray(users) && users.length === 1 && typeof users[0].user === "string" &&
    users[0].user.trim() && typeof users[0].db === "string" && users[0].db.trim(), "actor");
  const runId = randomUUID();
  // 같은 경로의 교체 객체도 미확인 선점을 자동 승계하지 않는다.
  const claim = { _id: target, runId, policy, environment, version, bytes: obj.size,
    actor: hash(users[0].db, users[0].user), startedAt: new Date(clock()),
    retainedSevenDays: true, references: "clear", state: "claimed" };
  validTime(start, clock());
  try {
    const saved = await runs.insertOne(claim, write);
    check(saved.acknowledged === true && saved.insertedId === target);
  } catch (error) {
    return error?.code === 11000 ? result(4, "duplicate") : result(2, "claim_unknown", { runId });
  }
  const owner = { _id: target, runId, version, environment, policy };
  let expected = "claimed";
  async function transition(state, fields) {
    const saved = await runs.updateOne({ ...owner, state: expected }, { $set: { state, ...fields } }, write);
    check(saved?.acknowledged === true && saved.matchedCount === 1 && saved.modifiedCount === 1);
    expected = state;
  }

  let state, outcome, failure, attempted = false;
  try {
    validTime(start, clock());
    try {
      // 조건부 갱신으로 선점 소유권과 쓰기 권한을 함께 확인한다.
      await transition("deleting", { deletingAt: new Date(clock()) });
    } catch {
      // 응답이 유실되면 이미 전환됐을 수 있어 재시도하거나 되돌리지 않는다.
      return result(3, "verify_audit", { runId, processed: 1, phase: "before_delete", failure: "transition_unknown" });
    }
    const owned = await runs.findOne({ ...owner, state: expected }, { ...read, projection: { runId: 1 } });
    check(owned?.runId === runId, "claim_lost");
    await protect(ctx, obj);
    const info = await storage.getBucket(obj.bucket);
    check(!info.error && info.data?.id === obj.bucket && info.data.public === false &&
      (info.data.name === undefined || info.data.name === obj.bucket), "bucket");
    check(await identify(storage, obj, clock()) === version, "changed");
    validTime(start, clock());
    attempted = true;
    outcome = await removeOnce(storage, buckets, obj);
    state = outcome.confirmed ? "deleted" : "verify_delete";
  } catch (error) {
    state = attempted ? "verify_delete" : "blocked";
    failure = reason(error);
  }
  const summary = { runId, processed: 1, deleted: Number(Boolean(outcome?.confirmed)), outcome, failure };
  try {
    await transition(state, { outcome: outcome ?? null, failure: failure ?? null, checkedAt: new Date(clock()) });
  } catch {
    return result(3, "verify_audit", { ...summary, phase: attempted ? "after_request" : "before_delete" });
  }
  return result(state === "deleted" ? 0 : attempted ? 3 : 2, state, summary);
}

export function selectCandidates(objects, refs, buckets, project) {
  const candidates = new Map();
  for (const [key, obj] of objects) {
    if (obj.bucket !== buckets.images || !galleryId(obj.path) || refs.has(key)) continue;
    const fingerprint = hash(project, obj.bucket, obj.path);
    check(!candidates.has(fingerprint), "collision");
    candidates.set(fingerprint, obj);
  }
  return candidates;
}

export async function cleanup(ctx, args) {
  try {
    const { db, storage, buckets, clock, mongoHost, project } = ctx;
    const { apply, target, confirm } = parse(args);
    const now = clock();
    const start = apply ? Number(confirm.split(".")[0]) : now;
    validTime(start, now);
    check(mongoHost && db.databaseName && project, "environment");
    const environment = hash(mongoHost, db.databaseName, project, buckets.images, buckets.documents);
    await requireCollections(db, history);
    const { report, objects, refs } = await inspectSnapshot(db, storage, buckets, new Date(now));
    check(report.byBucket.images.matched && report.findings.every(f =>
      f.status === "expired" || f.status === "unreferenced"), "inventory");
    const candidates = selectCandidates(objects, refs, buckets, project);
    if (target && !candidates.has(target)) {
      const exists = [...objects.values()].some(o => hash(project, o.bucket, o.path) === target);
      return exists ? result(2, "protected") : result(4, "not_found");
    }
    const items = [];
    if (!apply) await requireCollections(db, [ledger]);
    for (const [fingerprint, obj] of candidates) {
      if (target && target !== fingerprint) continue;
      const item = { fingerprint, bytes: obj.size, retainedSevenDays: null };
      items.push(item);
      if (!apply) {
        // 조회 오류는 전체 점검을 중단한다. 기존 이력은 상태나 버전에 관계없이 보호한다.
        const prior = await db.collection(ledger).findOne({ _id: fingerprint }, { ...read, projection: { _id: 1 } });
        check(prior === null || prior?._id === fingerprint, "ledger_uncertain");
        if (prior !== null) {
          Object.assign(item, { status: "existing_run", reason: "manual_review" });
          continue;
        }
      }
      try {
        const version = await identify(storage, obj, now);
        item.retainedSevenDays = true;
        const token = approval(environment, fingerprint, version, start);
        if (apply) check(token === confirm, "confirmation");
        await protect(ctx, obj);
        validTime(start, clock());
        if (apply) return await execute(ctx, obj, fingerprint, version, start, environment);
        Object.assign(item, { status: "review", confirm: token });
      } catch (error) {
        if (reason(error) === "retention") item.retainedSevenDays = false;
        item.status = "protected";
        item.reason = reason(error);
      }
    }
    validTime(start, clock());
    const failed = items.filter(i => i.status === "protected").length;
    const existing = items.filter(i => i.status === "existing_run").length;
    const reviewable = items.length - failed - existing;
    const code = failed ? 2 : reviewable ? 1 : existing ? 4 : 0;
    return result(code, apply ? "blocked" : "preview", {
      reviewable, protected: existing,
      environment, expiresAt: new Date(start + validity).toISOString(), processed: items.length, failed,
      bytes: items.reduce((sum, item) => sum + item.bytes, 0), items,
    });
  } catch (error) {
    return result(2, "blocked", { failure: reason(error) });
  }
}
