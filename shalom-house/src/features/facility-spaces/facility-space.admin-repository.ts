import { ObjectId, type ClientSession, type Db } from "mongodb";
import { hasAdminPermission } from "@/features/admin-auth/admin-authorization";
import { validateFacilitySpaceInput, type StoredPhotoConfirmation } from "./facility-space.validation";
import type { AdminPrincipal } from "@/features/admin-auth/admin-auth.types";
import { getMongoClient, getMongoDatabase } from "@/lib/mongodb";
import {
  createFacilitySpaceAuditSnapshot,
  getFacilitySpaceChangedFields,
  facilitySpaceAuditChangedFields,
} from "./facility-space.audit";
import { insertFacilitySpaceAuditEvent, listAdminFacilitySpaceAuditHistory } from "./facility-space.audit-repository";
import { FACILITY_SPACE_COLLECTION_NAME, type MongoFacilitySpaceDocument } from "./facility-space.mongo-schema";
import { isValidStoredFacilitySpace } from "./facility-space.document-validation";
import {
  isSpaceImageKind, spaceSafetyPolicy, type SpacePhotoReview,
  type FacilitySpaceMedia,
  type FacilitySpaceInput,
  type FacilitySpacePublicationStatus,
} from "./facility-space.types";
export type AdminFacilitySpaceListItem = {
  id: string;
  title: string;
  publicationStatus: FacilitySpacePublicationStatus;
  displayOrder: number;
  updatedAt: string;
};
export type AdminFacilitySpaceDetail = FacilitySpaceInput & {
  id: string;
  publishedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  media: FacilitySpaceMedia | null;
  auditHistory: Awaited<ReturnType<typeof listAdminFacilitySpaceAuditHistory>>;
};
export type SaveAdminFacilitySpaceResult =
  | { ok: true; id: string; created: boolean; updatedAt: string }
  | { ok: false; reason: "not_found" | "edit_conflict" | "invalid_transition" | "invalid_document" | "photo_confirmation" };
async function transaction<T>(work: (database: Db, session: ClientSession) => Promise<T>): Promise<T> {
  const client = await getMongoClient();
  const database = await getMongoDatabase();
  const session = client.startSession();
  try {
    return await session.withTransaction(() => work(database, session), {
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
    });
  } finally {
    await session.endSession();
  }
}
function statusDates(input: FacilitySpaceInput, before: MongoFacilitySpaceDocument | null, at: Date) {
  if (input.publicationStatus === "draft") return { publishedAt: null, archivedAt: null };
  if (input.publicationStatus === "archived")
    return { publishedAt: null, archivedAt: before?.publicationStatus === "archived" ? before.archivedAt : at };
  return { publishedAt: before?.publicationStatus === "published" ? before.publishedAt : at, archivedAt: null };
}
export async function listAdminFacilitySpaces(): Promise<readonly AdminFacilitySpaceListItem[]> {
  const docs = await (
    await getMongoDatabase()
  )
    .collection<MongoFacilitySpaceDocument>(FACILITY_SPACE_COLLECTION_NAME)
    .find({})
    .sort({ publicationStatus: 1, displayOrder: 1, updatedAt: -1, _id: -1 })
    .toArray();
  return docs.flatMap((d) =>
    isValidStoredFacilitySpace(d)
      ? [
          {
            id: d._id.toHexString(),
            title: d.title,
            publicationStatus: d.publicationStatus,
            displayOrder: d.displayOrder,
            updatedAt: d.updatedAt.toISOString(),
          },
        ]
      : [],
  );
}
export async function getAdminFacilitySpace(id: string): Promise<AdminFacilitySpaceDetail | null> {
  if (!ObjectId.isValid(id) || new ObjectId(id).toHexString() !== id.toLowerCase()) return null;
  const d = await (
    await getMongoDatabase()
  )
    .collection<MongoFacilitySpaceDocument>(FACILITY_SPACE_COLLECTION_NAME)
    .findOne({ _id: new ObjectId(id) });
  if (!d || !isValidStoredFacilitySpace(d)) return null;
  return {
    id,
    title: d.title,
    description: d.description,
    publicationStatus: d.publicationStatus,
    displayOrder: d.displayOrder,
    publishedAt: d.publishedAt?.toISOString() ?? null,
    archivedAt: d.archivedAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
    media: d.media ?? null,
    auditHistory: await listAdminFacilitySpaceAuditHistory(id),
  };
}

export type MutateAdminFacilitySpaceMediaResult =
  | { ok: true; id: string; updatedAt: string; previousMedia: FacilitySpaceMedia | null }
  | { ok: false; reason: "not_found" | "edit_conflict" | "invalid_document" | "media_not_found" | "photo_confirmation" };

function photoReview(actor: AdminPrincipal, checkedAt: Date, kind: SpacePhotoReview["kind"]): SpacePhotoReview {
  return { confirmed: true, checkedAt, checkedBy: new ObjectId(actor.id), policy: spaceSafetyPolicy, kind };
}

function versionFilter(before: MongoFacilitySpaceDocument) {
  return {
    _id: before._id, updatedAt: before.updatedAt, publicationStatus: before.publicationStatus,
    ...(before.media ? { "media.objectPath": before.media.objectPath } : { media: null }),
  };
}

export async function inspectFacilityPhotoTarget(id: string, expectedUpdatedAt: Date, publishConfirmed: boolean) {
  const before = await (await getMongoDatabase()).collection<MongoFacilitySpaceDocument>(FACILITY_SPACE_COLLECTION_NAME)
    .findOne({ _id: new ObjectId(id) });
  if (!before) return "not_found";
  if (!isValidStoredFacilitySpace(before)) return "invalid_document";
  if (before.updatedAt.getTime() !== expectedUpdatedAt.getTime()) return "edit_conflict";
  if (before.publicationStatus === "published" && !publishConfirmed) return "photo_confirmation";
  return null;
}

async function mutateAdminFacilitySpaceMedia(input: {
  id: string;
  expectedUpdatedAt: Date;
  actor: AdminPrincipal;
  media: FacilitySpaceMedia | null;
  confirmation?: StoredPhotoConfirmation;
  requireExisting: boolean;
  now: Date;
}): Promise<MutateAdminFacilitySpaceMediaResult> {
  if (!ObjectId.isValid(input.id) || new ObjectId(input.id).toHexString() !== input.id.toLowerCase())
    return { ok: false, reason: "not_found" };
  const objectId = new ObjectId(input.id);
  return transaction(async (database, session) => {
    const collection = database.collection<MongoFacilitySpaceDocument>(FACILITY_SPACE_COLLECTION_NAME);
    const before = await collection.findOne({ _id: objectId }, { session });
    if (!before) return { ok: false, reason: "not_found" };
    if (!isValidStoredFacilitySpace(before)) return { ok: false, reason: "invalid_document" };
    if (before.updatedAt.getTime() !== input.expectedUpdatedAt.getTime())
      return { ok: false, reason: "edit_conflict" };
    if (input.requireExisting && !before.media) return { ok: false, reason: "media_not_found" };
    const transitionAt = new Date(Math.max(input.now.getTime(), input.expectedUpdatedAt.getTime() + 1));
    if (!hasAdminPermission(input.actor, "site_content.manage") || !ObjectId.isValid(input.actor.id))
      return { ok: false, reason: "invalid_document" };
    const immediate = before.publicationStatus === "published";
    let media: FacilitySpaceMedia | null = null;
    if (input.media) {
      const check = input.confirmation;
      if (check?.contentSafetyConfirmed !== true || !isSpaceImageKind(check.kind) || (immediate && check.publishConfirmed !== true))
        return { ok: false, reason: "photo_confirmation" };
      const { bucket, objectPath, mimeType, byteSize, width, height, sha256, altText } = input.media;
      media = { bucket, objectPath, mimeType, byteSize, width, height, sha256, altText,
        review: photoReview(input.actor, transitionAt, check.kind) };
    } else if (!input.requireExisting) return { ok: false, reason: "invalid_document" };
    const after: MongoFacilitySpaceDocument = { ...before, media, updatedAt: transitionAt };
    if (!isValidStoredFacilitySpace(after)) return { ok: false, reason: "invalid_document" };
    const result = await collection.replaceOne(
      versionFilter(before),
      after,
      { session },
    );
    if (result.modifiedCount !== 1) return { ok: false, reason: "edit_conflict" };
    await insertFacilitySpaceAuditEvent({
      database,
      session,
      eventId: new ObjectId(),
      facilitySpaceId: objectId,
      action: !media ? "photo_removed" : before.media ? "photo_replaced" : "photo_added",
      actor: input.actor,
      occurredAt: transitionAt,
      fromVersionAt: input.expectedUpdatedAt,
      toVersionAt: transitionAt,
      before: createFacilitySpaceAuditSnapshot(before),
      after: createFacilitySpaceAuditSnapshot(after, immediate && !!media),
      changedFields: ["media"],
    });
    return { ok: true, id: input.id, updatedAt: transitionAt.toISOString(), previousMedia: before.media ?? null };
  });
}

export const setAdminFacilitySpaceMedia = (input: {
  id: string; expectedUpdatedAt: Date; actor: AdminPrincipal; media: FacilitySpaceMedia; now?: Date;
  confirmation: StoredPhotoConfirmation;
}) => mutateAdminFacilitySpaceMedia({ ...input, requireExisting: false, now: input.now ?? new Date() });

export const removeAdminFacilitySpaceMedia = (input: {
  id: string; expectedUpdatedAt: Date; actor: AdminPrincipal; now?: Date;
}) => mutateAdminFacilitySpaceMedia({ ...input, media: null, requireExisting: true, now: input.now ?? new Date() });
export async function createAdminFacilitySpace(
  input: FacilitySpaceInput,
  actor: AdminPrincipal,
  now = new Date(),
): Promise<SaveAdminFacilitySpaceResult> {
  if (!validateFacilitySpaceInput(input).ok || !hasAdminPermission(actor, "site_content.manage"))
    return { ok: false, reason: "invalid_document" };
  const id = new ObjectId();
  const document: MongoFacilitySpaceDocument = {
    _id: id,
    ...input,
    ...statusDates(input, null, now),
    createdAt: now,
    updatedAt: now,
  };
  return transaction(async (database, session) => {
    await database
      .collection<MongoFacilitySpaceDocument>(FACILITY_SPACE_COLLECTION_NAME)
      .insertOne(document, { session });
    await insertFacilitySpaceAuditEvent({
      database,
      session,
      eventId: new ObjectId(),
      facilitySpaceId: id,
      action: "created",
      actor,
      occurredAt: now,
      fromVersionAt: null,
      toVersionAt: now,
      before: null,
      after: createFacilitySpaceAuditSnapshot(document),
      changedFields: facilitySpaceAuditChangedFields.filter((field) => field !== "media"),
    });
    return { ok: true, id: id.toHexString(), created: true, updatedAt: now.toISOString() };
  });
}
export async function updateAdminFacilitySpace(
  id: string,
  input: FacilitySpaceInput,
  expectedUpdatedAt: Date,
  actor: AdminPrincipal,
  now = new Date(),
  photo?: StoredPhotoConfirmation,
): Promise<SaveAdminFacilitySpaceResult> {
  if (!validateFacilitySpaceInput(input).ok || !hasAdminPermission(actor, "site_content.manage") || !ObjectId.isValid(actor.id))
    return { ok: false, reason: "invalid_document" };
  if (!ObjectId.isValid(id)) return { ok: false, reason: "not_found" };
  const objectId = new ObjectId(id);
  return transaction(async (database, session) => {
    const collection = database.collection<MongoFacilitySpaceDocument>(FACILITY_SPACE_COLLECTION_NAME);
    const before = await collection.findOne({ _id: objectId }, { session });
    if (!before) return { ok: false, reason: "not_found" };
    if (!isValidStoredFacilitySpace(before)) return { ok: false, reason: "invalid_document" };
    if (before.updatedAt.getTime() !== expectedUpdatedAt.getTime()) return { ok: false, reason: "edit_conflict" };
    if (before.publicationStatus === "archived" && input.publicationStatus === "published")
      return { ok: false, reason: "invalid_transition" };
    const transitionAt = new Date(Math.max(now.getTime(), expectedUpdatedAt.getTime() + 1));
    const publishingPhoto = !!before.media && before.publicationStatus !== "published" && input.publicationStatus === "published";
    if (publishingPhoto && !photo) return { ok: false, reason: "photo_confirmation" };
    const after = { ...before, ...input, ...statusDates(input, before, transitionAt), updatedAt: transitionAt };
    let action: "updated" | "photo_reviewed" | "photo_reclassified" = "updated";
    if (photo) {
      if (!before.media || photo.contentSafetyConfirmed !== true || !isSpaceImageKind(photo.kind) ||
          (input.publicationStatus === "published" && photo.publishConfirmed !== true))
        return { ok: false, reason: "photo_confirmation" };
      if (before.media.review?.kind !== photo.kind) {
        action = before.media.review ? "photo_reclassified" : "photo_reviewed";
        after.media = { ...before.media, review: photoReview(actor, transitionAt, photo.kind) };
      }
    }
    if (!isValidStoredFacilitySpace(after)) return { ok: false, reason: "invalid_document" };
    const result = await collection.replaceOne(versionFilter(before), after, { session });
    if (result.modifiedCount !== 1) return { ok: false, reason: "edit_conflict" };
    await insertFacilitySpaceAuditEvent({
      database,
      session,
      eventId: new ObjectId(),
      facilitySpaceId: objectId,
      action,
      actor,
      occurredAt: transitionAt,
      fromVersionAt: expectedUpdatedAt,
      toVersionAt: transitionAt,
      before: createFacilitySpaceAuditSnapshot(before),
      after: createFacilitySpaceAuditSnapshot(after, !!photo && input.publicationStatus === "published"),
      changedFields: getFacilitySpaceChangedFields(before, after),
    });
    return { ok: true, id, created: false, updatedAt: transitionAt.toISOString() };
  });
}
export async function getAdminFacilitySpaceCounts() {
  const docs = await (
    await getMongoDatabase()
  )
    .collection<MongoFacilitySpaceDocument>(FACILITY_SPACE_COLLECTION_NAME)
    .find({})
    .toArray();
  const valid = docs.filter(isValidStoredFacilitySpace);
  return { total: valid.length, published: valid.filter((d) => d.publicationStatus === "published").length };
}
