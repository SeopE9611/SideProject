import { ObjectId } from "mongodb";
import { getMongoClient, getMongoDatabase } from "@/lib/mongodb";
import type { AdminPrincipal } from "@/features/admin-auth/admin-auth.types";
import { insertInquiryAuditEvent, listInquiryAuditEvents } from "./inquiry.audit-repository";
import type { AdminInquiryContactRecord, InquiryContactRecord, InquiryDocument, InquiryKind, InquiryStatus } from "./inquiry.types";
import { isInquiryContactRequestId, isPublicInquiryEmail, isPublicInquiryPhone, isValidInquiryContactNote } from "./inquiry.validation";
import {
  inquiryContactRecordLimit,
  isInquiryContactMethod,
  isInquiryContactResult,
  requiresInquiryContactNote,
  inquiryPrivacyConsentVersion,
  inquiryKinds,
  inquiryRetentionDays,
  inquiryStatuses,
  isInquiryKind,
  isInquiryReference,
  isInquiryStatus,
  isValidInquiryDate,
} from "./inquiry.types";
const allowed: Record<InquiryStatus, InquiryStatus[]> = {
  received: ["in_review", "completed"],
  in_review: ["contacted", "completed"],
  contacted: ["in_review", "completed"],
  completed: ["in_review", "archived"],
  archived: ["in_review"],
};
export function canTransitionInquiryStatus(from: InquiryStatus, to: InquiryStatus) {
  return from === to || allowed[from].includes(to);
}
const visible = (now: Date) => ({ $or: [{ deleteAfter: null }, { deleteAfter: { $gt: now } }] });
function isValidStoredInquiryDocument(value: unknown): value is InquiryDocument {
  if (typeof value !== "object" || value === null) return false;
  const document = value as Partial<InquiryDocument>;
  if (
    !(document._id instanceof ObjectId) ||
    !isInquiryReference(document.reference) ||
    !isInquiryKind(document.kind) ||
    !isInquiryStatus(document.status) ||
    typeof document.name !== "string" ||
    document.name.trim().length < 1 ||
    document.name.trim().length > 80 ||
    typeof document.phone !== "string" ||
    typeof document.email !== "string" ||
    (!document.phone.trim() && !document.email.trim()) ||
    typeof document.message !== "string" ||
    document.message.length < 10 ||
    document.message.length > 2000 ||
    typeof document.internalNote !== "string" ||
    document.internalNote.length > 2000 ||
    document.privacyConsentVersion !== inquiryPrivacyConsentVersion ||
    !isValidInquiryDate(document.createdAt) ||
    !isValidInquiryDate(document.updatedAt) ||
    !isValidInquiryDate(document.privacyConsentedAt) ||
    document.updatedAt.getTime() < document.createdAt.getTime() ||
    document.privacyConsentedAt.getTime() !== document.createdAt.getTime()
  )
    return false;
  if (document.status === "received" || document.status === "in_review" || document.status === "contacted")
    return document.completedAt === null && document.archivedAt === null && document.deleteAfter === null;
  if (
    !isValidInquiryDate(document.completedAt) ||
    !isValidInquiryDate(document.deleteAfter) ||
    document.deleteAfter.getTime() <= document.completedAt.getTime()
  )
    return false;
  if (document.status === "completed") return document.archivedAt === null;
  return isValidInquiryDate(document.archivedAt) && document.archivedAt.getTime() >= document.completedAt.getTime();
}
function toCanonicalObjectId(value: string): ObjectId | null {
  if (!/^[0-9a-fA-F]{24}$/.test(value)) return null;
  const id = new ObjectId(value);
  return id.toHexString() === value.toLowerCase() ? id : null;
}
export async function listAdminInquiries(input: {
  status?: InquiryStatus;
  kind?: InquiryKind;
  page: number;
  pageSize: 20;
}) {
  const db = await getMongoDatabase();
  const filter = {
    ...visible(new Date()),
    ...(input.status ? { status: input.status } : {}),
    ...(input.kind ? { kind: input.kind } : {}),
  };
  const documents = await db
    .collection<InquiryDocument>("inquiries")
    .find(filter, { projection: { contactHistory: 0 } })
    .sort({ createdAt: -1, _id: -1 })
    .toArray();
  const validDocuments = documents.filter(isValidStoredInquiryDocument);
  const total = validDocuments.length;
  const totalPages = Math.max(1, Math.ceil(total / input.pageSize));
  const page = Math.min(input.page, totalPages);
  const items = validDocuments.slice((page - 1) * input.pageSize, page * input.pageSize);
  return {
    total,
    page,
    items: items.map((d) => ({
      id: d._id.toHexString(),
      reference: d.reference,
      kind: d.kind,
      status: d.status,
      name: d.name,
      contactChannels: d.phone && d.email ? "전화·이메일" : d.phone ? "전화" : "이메일",
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
    })),
  };
}
export async function countReceivedAdminInquiries(): Promise<number> {
  const db = await getMongoDatabase();
  // Mirror isValidStoredInquiryDocument for received inquiries without fetching personal data.
  // MongoDB counts code points; JavaScript string.length counts UTF-16 code units.
  const stringValue = (field: string) => ({
    $cond: [{ $eq: [{ $type: `$${field}` }, "string"] }, `$${field}`, ""],
  });
  const length = (value: unknown) => ({
    $add: [
      { $strLenCP: value },
      { $size: { $regexFindAll: { input: value, regex: "[\\x{10000}-\\x{10FFFF}]" } } },
    ],
  });
  // ECMAScript String.trim whitespace, including BOM and excluding NUL.
  const trim = (field: string) => ({
    $trim: { input: stringValue(field), chars: "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff" },
  });
  return db.collection<InquiryDocument>("inquiries").countDocuments({
    ...visible(new Date()),
    status: "received",
    $expr: {
      $and: [
        { $eq: [{ $type: "$status" }, "string"] },
        { $eq: ["$status", "received"] },
        { $eq: [{ $type: "$_id" }, "objectId"] },
        { $regexMatch: { input: stringValue("reference"), regex: "^INQ-[A-Z0-9]{12}\\z" } },
        { $in: ["$kind", inquiryKinds] },
        ...["name", "phone", "email", "message", "internalNote"].map((field) => ({
          $eq: [{ $type: `$${field}` }, "string"],
        })),
        { $gte: [length(trim("name")), 1] },
        { $lte: [length(trim("name")), 80] },
        { $or: [{ $ne: [trim("phone"), ""] }, { $ne: [trim("email"), ""] }] },
        { $gte: [length(stringValue("message")), 10] },
        { $lte: [length(stringValue("message")), 2000] },
        { $lte: [length(stringValue("internalNote")), 2000] },
        { $eq: ["$privacyConsentVersion", inquiryPrivacyConsentVersion] },
        ...["createdAt", "updatedAt", "privacyConsentedAt"].map((field) => ({
          $and: [
            { $eq: [{ $type: `$${field}` }, "date"] },
            { $gte: [`$${field}`, new Date(-8_640_000_000_000_000)] },
            { $lte: [`$${field}`, new Date(8_640_000_000_000_000)] },
          ],
        })),
        { $gte: ["$updatedAt", "$createdAt"] },
        { $eq: ["$privacyConsentedAt", "$createdAt"] },
        ...["completedAt", "archivedAt", "deleteAfter"].map((field) => ({
          $eq: [{ $type: `$${field}` }, "null"],
        })),
      ],
    },
  });
}

export async function getAdminInquiryCounts() {
  const db = await getMongoDatabase();
  const documents = await db
    .collection<InquiryDocument>("inquiries")
    .find(visible(new Date()), { projection: { contactHistory: 0 } })
    .toArray();
  const validDocuments = documents.filter(isValidStoredInquiryDocument);
  const result = Object.fromEntries(inquiryStatuses.map((status) => [status, 0])) as Record<InquiryStatus, number>;
  for (const document of validDocuments) result[document.status] += 1;
  return { ...result, total: validDocuments.length };
}
export async function getAdminInquiry(id: string) {
  const objectId = toCanonicalObjectId(id);
  if (!objectId) return null;
  const db = await getMongoDatabase();
  const document = await db.collection<InquiryDocument>("inquiries").findOne({ _id: objectId, ...visible(new Date()) });
  if (!isValidStoredInquiryDocument(document)) return null;
  const audit = await listInquiryAuditEvents(db, document._id);
  const { contactHistory, ...inquiry } = document;
  const history = readContactHistory(contactHistory);
  return {
    ...inquiry,
    contactHistory: [...new Map(history.records.map((record) => [record.id, record])).values()]
      .reverse()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(toAdminContactRecord),
    contactHistoryInvalid: !history.valid,
    id: objectId.toHexString(),
    _id: undefined,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
    privacyConsentedAt: document.privacyConsentedAt.toISOString(),
    completedAt: document.completedAt?.toISOString() ?? null,
    archivedAt: document.archivedAt?.toISOString() ?? null,
    deleteAfter: document.deleteAfter?.toISOString() ?? null,
    audit,
  };
}
export type UpdateResult =
  { ok: true } | { ok: false; reason: "not_found" | "invalid_document" | "edit_conflict" | "invalid_transition" };
export async function updateAdminInquiry(input: {
  id: string;
  expectedUpdatedAt: Date;
  status: InquiryStatus;
  internalNote: string;
  actor: AdminPrincipal;
  now?: Date;
}): Promise<UpdateResult> {
  const objectId = toCanonicalObjectId(input.id);
  if (!objectId) return { ok: false, reason: "not_found" };
  const client = await getMongoClient();
  const db = await getMongoDatabase();
  const session = client.startSession();
  try {
    return await session.withTransaction(
      async () => {
        const existing = await db
          .collection<InquiryDocument>("inquiries")
          .findOne({ _id: objectId, ...visible(input.now ?? new Date()) }, { session, projection: { contactHistory: 0 } });
        if (!existing) return { ok: false, reason: "not_found" };
        if (!isValidStoredInquiryDocument(existing)) return { ok: false, reason: "invalid_document" };
        if (existing.updatedAt.getTime() !== input.expectedUpdatedAt.getTime())
          return { ok: false, reason: "edit_conflict" };
        if (!canTransitionInquiryStatus(existing.status, input.status))
          return { ok: false, reason: "invalid_transition" };
        const at = new Date(Math.max((input.now ?? new Date()).getTime(), input.expectedUpdatedAt.getTime() + 1));
        let completedAt = existing.completedAt,
          archivedAt = existing.archivedAt,
          deleteAfter = existing.deleteAfter;
        if (input.status === "completed" && existing.status !== "completed") {
          completedAt = at;
          archivedAt = null;
          deleteAfter = new Date(at.getTime() + inquiryRetentionDays * 86400000);
        } else if (
          input.status === "in_review" &&
          (existing.status === "completed" || existing.status === "archived")
        ) {
          completedAt = null;
          archivedAt = null;
          deleteAfter = null;
        } else if (existing.status === "completed" && input.status === "archived") archivedAt = at;
        const changedFields = [
          ...(existing.status !== input.status ? ["status" as const] : []),
          ...(existing.internalNote !== input.internalNote ? ["internalNote" as const] : []),
        ];
        const updated = await db
          .collection<InquiryDocument>("inquiries")
          .updateOne(
            { _id: objectId, updatedAt: input.expectedUpdatedAt, ...visible(at) },
            {
              $set: {
                status: input.status,
                internalNote: input.internalNote,
                updatedAt: at,
                completedAt,
                archivedAt,
                deleteAfter,
              },
            },
            { session },
          );
        if (!updated.matchedCount) return { ok: false, reason: "edit_conflict" };
        await db
          .collection("inquiry_audit_events")
          .updateMany({ inquiryId: objectId }, { $set: { deleteAfter } }, { session });
        await insertInquiryAuditEvent(
          db,
          {
            _id: new ObjectId(),
            inquiryId: objectId,
            action: "updated",
            actor: {
              adminId: new ObjectId(input.actor.id),
              displayName: input.actor.displayName,
              role: input.actor.role,
            },
            occurredAt: at,
            fromVersionAt: existing.updatedAt,
            toVersionAt: at,
            fromStatus: existing.status,
            toStatus: input.status,
            changedFields,
            deleteAfter,
          },
          session,
        );
        return { ok: true };
      },
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
    );
  } finally {
    await session.endSession();
  }
}

function isStoredInquiryContactRecord(value: unknown): value is InquiryContactRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<InquiryContactRecord>;
  return typeof record.id === "string" && /^[0-9a-f]{24}$/.test(record.id) &&
    isInquiryContactRequestId(record.requestId) &&
    isInquiryContactMethod(record.method) && isInquiryContactResult(record.method, record.result) &&
    isValidInquiryContactNote(record.note) && (!requiresInquiryContactNote(record.result) || !!record.note.trim()) &&
    typeof record.adminId === "string" && /^[0-9a-f]{24}$/.test(record.adminId) &&
    typeof record.adminName === "string" && !!record.adminName.trim() &&
    isValidInquiryDate(record.createdAt);
}

function readContactHistory(value: unknown) {
  if (value === undefined) return { records: [], valid: true };
  if (!Array.isArray(value)) return { records: [], valid: false };
  const records = value.filter(isStoredInquiryContactRecord);
  return {
    records,
    valid: records.length === value.length &&
      new Set(records.map(({ id }) => id)).size === records.length &&
      new Set(records.map(({ requestId }) => requestId)).size === records.length,
  };
}

function toAdminContactRecord(record: InquiryContactRecord): AdminInquiryContactRecord {
  const { id, method, result, note, adminName, createdAt } = record;
  return { id, method, result, note, adminName, createdAt: createdAt.toISOString() };
}

type ContactResult = { ok: true } | {
  ok: false;
  reason: "not_found" | "invalid_document" | "invalid_history" | "edit_conflict" |
    "request_conflict" | "closed" | "limit_reached" | "invalid_contact";
};

export async function appendAdminInquiryContact(input: Pick<InquiryContactRecord, "requestId" | "method" | "result" | "note"> & {
  id: string;
  expectedUpdatedAt: Date;
  actor: AdminPrincipal;
}): Promise<ContactResult> {
  const objectId = toCanonicalObjectId(input.id);
  if (!objectId) return { ok: false, reason: "not_found" };
  const db = await getMongoDatabase();
  const collection = db.collection<InquiryDocument>("inquiries");
  const existing = await collection.findOne({ _id: objectId, ...visible(new Date()) });
  if (!existing) return { ok: false, reason: "not_found" };
  if (!isValidStoredInquiryDocument(existing)) return { ok: false, reason: "invalid_document" };
  const history = readContactHistory(existing.contactHistory);
  if (!history.valid) return { ok: false, reason: "invalid_history" };

  function replay(previous: InquiryContactRecord): ContactResult {
    return previous.adminId === input.actor.id && previous.method === input.method &&
      previous.result === input.result && previous.note === input.note
      ? { ok: true }
      : { ok: false, reason: "request_conflict" };
  }

  const previous = history.records.find((record) => record.requestId === input.requestId);
  if (previous) return replay(previous);
  if (existing.status === "completed" || existing.status === "archived") return { ok: false, reason: "closed" };
  if (history.records.length >= inquiryContactRecordLimit) return { ok: false, reason: "limit_reached" };
  if (existing.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) return { ok: false, reason: "edit_conflict" };
  const validContact = input.method === "phone"
    ? isPublicInquiryPhone(existing.phone)
    : isPublicInquiryEmail(existing.email.trim());
  if (!validContact) return { ok: false, reason: "invalid_contact" };

  const now = new Date();
  const updatedAt = new Date(Math.max(now.getTime(), existing.updatedAt.getTime() + 1));
  const record: InquiryContactRecord = {
    id: new ObjectId().toHexString(),
    requestId: input.requestId,
    method: input.method,
    result: input.result,
    note: input.note,
    adminId: input.actor.id,
    adminName: input.actor.displayName,
    createdAt: now,
  };
  const updated = await collection.updateOne(
    {
      _id: objectId,
      updatedAt: input.expectedUpdatedAt,
      status: existing.status,
      [input.method]: existing[input.method],
      ...visible(now),
      contactHistory: existing.contactHistory === undefined ? { $exists: false } : { $type: "array" },
      [`contactHistory.${inquiryContactRecordLimit - 1}`]: { $exists: false },
      "contactHistory.requestId": { $ne: input.requestId },
    },
    { $push: { contactHistory: record }, $set: { updatedAt } },
  );
  if (updated.matchedCount) return { ok: true };

  const latest = await collection.findOne({ _id: objectId, ...visible(new Date()) });
  if (!latest) return { ok: false, reason: "not_found" };
  const latestHistory = readContactHistory(latest.contactHistory);
  if (!latestHistory.valid) return { ok: false, reason: "invalid_history" };
  const concurrentRecord = latestHistory.records.find((record) => record.requestId === input.requestId);
  return concurrentRecord ? replay(concurrentRecord) : { ok: false, reason: "edit_conflict" };
}
