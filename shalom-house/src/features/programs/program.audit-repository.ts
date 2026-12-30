import { getMongoDatabase } from "@/lib/mongodb";
import type { AdminAuditHistoryItem } from "../admin-audit/admin-audit.types";
import { ObjectId, type ClientSession, type Db } from "mongodb";
import { isAdminRole, type AdminPrincipal } from "../admin-auth/admin-auth.types";
import {
  programAuditActions,
  programAuditChangedFields,
  type ProgramAuditAction,
  type ProgramAuditActor,
  type ProgramAuditChangedField,
  type ProgramAuditSnapshot,
} from "./program.audit";
import { isProgramApprovalStatus, isProgramPublicationStatus, isValidProgramSlug } from "./program.types";
import { ADMIN_PROGRAM_ATTACHMENT_MAX_BYTES, isValidProgramAttachmentLabel, normalizeProgramAttachmentFileName } from "./program.media-validation";
export const PROGRAM_AUDIT_COLLECTION_NAME = "program_audit_events";
type RevisionState = Pick<ProgramAuditSnapshot, "publicationStatus" | "approvalStatus"> & {
  requiresReapproval: boolean;
};

function validRevisionState(value: unknown, after: boolean) {
  return typeof value === "object" && value !== null &&
    "publicationStatus" in value && value.publicationStatus === (after ? "draft" : "review") &&
    "approvalStatus" in value && value.approvalStatus === (after ? "pending" : "approved") &&
    "requiresReapproval" in value && value.requiresReapproval === after;
}

export type MongoProgramAuditEventDocument = {
  _id: ObjectId;
  schemaVersion: 1;
  programId: ObjectId;
  action: ProgramAuditAction;
  actor: ProgramAuditActor;
  occurredAt: Date;
  fromVersionAt: Date | null;
  toVersionAt: Date;
  before: ProgramAuditSnapshot | RevisionState | null;
  after: ProgramAuditSnapshot | RevisionState;
  changedFields: ProgramAuditChangedField[];
};
const validDate = (v: unknown): v is Date => v instanceof Date && !Number.isNaN(v.getTime());
function validSnapshot(value: unknown): value is ProgramAuditSnapshot {
  if (!value || typeof value !== "object") return false;
  const snapshot = value as Record<string, unknown>;
  const cover = snapshot.coverGalleryItemId;
  const coverValid = cover === undefined || cover === null ||
    typeof cover === "string" && /^[a-f0-9]{24}$/.test(cover) && ObjectId.isValid(cover) &&
    new ObjectId(cover).toHexString() === cover;
  const attachment = snapshot.attachment;
  const attachmentValid = attachment === undefined || attachment === null || (() => {
    if (!attachment || typeof attachment !== "object") return false;
    const item = attachment as Record<string, unknown>;
    const keys = ["present", "originalFileName", "label", "byteSize", "contentType"];
    return Object.keys(item).length === keys.length && keys.every((key) => key in item) &&
      item.present === true && typeof item.originalFileName === "string" &&
      normalizeProgramAttachmentFileName(item.originalFileName) === item.originalFileName &&
      /\.pdf$/i.test(item.originalFileName) && isValidProgramAttachmentLabel(item.label) &&
      Number.isSafeInteger(item.byteSize) && Number(item.byteSize) >= 1 &&
      Number(item.byteSize) <= ADMIN_PROGRAM_ATTACHMENT_MAX_BYTES && item.contentType === "application/pdf";
  })();
  const text = (item: unknown) => typeof item === "string" && item.trim().length > 0;
  if (snapshot.bodyDocumentHash !== undefined &&
      (typeof snapshot.bodyDocumentHash !== "string" || !/^[a-f0-9]{64}$/.test(snapshot.bodyDocumentHash))) return false;
  if (!coverValid || !attachmentValid || !isValidProgramSlug(snapshot.slug) ||
      !text(snapshot.category) || !text(snapshot.title) || !text(snapshot.summary) || !text(snapshot.purpose) ||
      !Array.isArray(snapshot.body) || snapshot.body.length === 0 || !snapshot.body.every(text) ||
      !(snapshot.operationStatusLabel === null || text(snapshot.operationStatusLabel)) ||
      !Number.isInteger(snapshot.sortOrder) || Number(snapshot.sortOrder) < 0 || Number(snapshot.sortOrder) > 9999 ||
      !isProgramPublicationStatus(snapshot.publicationStatus) || !isProgramApprovalStatus(snapshot.approvalStatus) ||
      !(snapshot.deletedAt === null || validDate(snapshot.deletedAt))) return false;
  const publishedAt = snapshot.publishedAt;
  const deletedAt = snapshot.deletedAt;
  if (snapshot.publicationStatus === "draft")
    return (snapshot.approvalStatus === "pending" || snapshot.approvalStatus === "rejected") && publishedAt === null && deletedAt === null;
  if (snapshot.publicationStatus === "review")
    return (snapshot.approvalStatus === "pending" || snapshot.approvalStatus === "approved") && publishedAt === null && deletedAt === null;
  if (snapshot.publicationStatus === "published")
    return snapshot.approvalStatus === "approved" && validDate(publishedAt) && deletedAt === null;
  if (snapshot.publicationStatus === "archived" && snapshot.approvalStatus === "approved")
    return validDate(publishedAt) && deletedAt === null;
  return snapshot.publicationStatus === "archived" && snapshot.approvalStatus === "pending" &&
    publishedAt === null && validDate(deletedAt);
}
function actor(value: AdminPrincipal): ProgramAuditActor {
  if (
    !ObjectId.isValid(value.id) ||
    new ObjectId(value.id).toHexString() !== value.id.toLowerCase() ||
    !value.displayName.trim() ||
    !isAdminRole(value.role)
  )
    throw new Error("감사 이벤트 관리자 정보가 유효하지 않습니다.");
  return {
    adminId: new ObjectId(value.id),
    displayName: value.displayName,
    role: value.role,
  };
}
export async function insertProgramAuditEvent(input: {
  database: Db;
  session: ClientSession;
  eventId: ObjectId;
  programId: ObjectId;
  action: ProgramAuditAction;
  actor: AdminPrincipal;
  occurredAt: Date;
  fromVersionAt: Date | null;
  toVersionAt: Date;
  before: ProgramAuditSnapshot | null;
  after: ProgramAuditSnapshot;
  changedFields: readonly ProgramAuditChangedField[];
}): Promise<void> {
  const changedFields = Array.from(input.changedFields);
  if (
    !(input.eventId instanceof ObjectId) ||
    !(input.programId instanceof ObjectId) ||
    !programAuditActions.includes(input.action) ||
    !validDate(input.occurredAt) ||
    (input.fromVersionAt !== null && !validDate(input.fromVersionAt)) ||
    !validDate(input.toVersionAt) ||
    input.occurredAt.getTime() !== input.toVersionAt.getTime() ||
    (input.before !== null && !validSnapshot(input.before)) ||
    !validSnapshot(input.after) ||
    changedFields.some((f) => !programAuditChangedFields.includes(f)) ||
    new Set(changedFields).size !== changedFields.length
  )
    throw new Error("감사 이벤트 데이터가 유효하지 않습니다.");
  const revision = input.action === "revision_started";
  const before = revision && input.before ? {
    publicationStatus: input.before.publicationStatus, approvalStatus: input.before.approvalStatus, requiresReapproval: false,
  } : input.before;
  const after = revision ? {
    publicationStatus: input.after.publicationStatus, approvalStatus: input.after.approvalStatus, requiresReapproval: true,
  } : input.after;
  if (revision && (!validRevisionState(before, false) || !validRevisionState(after, true)))
    throw new Error("수정용 초안 전환 상태가 유효하지 않습니다.");
  await input.database.collection<MongoProgramAuditEventDocument>(PROGRAM_AUDIT_COLLECTION_NAME).insertOne(
    {
      _id: input.eventId,
      schemaVersion: 1,
      programId: input.programId,
      action: input.action,
      actor: actor(input.actor),
      occurredAt: input.occurredAt,
      fromVersionAt: input.fromVersionAt,
      toVersionAt: input.toVersionAt,
      before,
      after,
      changedFields,
    },
    { session: input.session },
  );
}

const adminAuditActionLabels: Record<string, string> = {
  draft_created: "초안 생성",
  draft_updated: "초안 수정",
  review_requested: "검토 요청",
  review_approved: "승인",
  review_rejected: "반려",
  published: "게시",
  direct_published: "바로 게시",
  unpublished: "게시 중단",
  revision_started: "수정용 초안 전환",
  archived: "보관",
  soft_deleted: "삭제",
  restored: "복구",
  consent_withdrawn: "공개 동의 철회",
};
const adminAuditFieldLabels: Record<string, string> = {
  slug: "주소 식별자",
  category: "분류",
  title: "제목",
  summary: "요약",
  purpose: "목적",
  body: "본문",
  bodyDocument: "본문 서식",
  operationStatusLabel: "운영 상태",
  sortOrder: "표시 순서",
  deletedAt: "삭제일",
  requiresReapproval: "재검토 필요 여부",
  publicationStatus: "게시 상태",
  approvalStatus: "승인 상태",
  publishedAt: "게시일",
  coverImage: "대표 활동사진",
  attachment: "PDF 첨부파일",
};

type AdminAuditProjection = {
  _id?: unknown;
  action?: unknown;
  actor?: { displayName?: unknown };
  occurredAt?: unknown;
  changedFields?: unknown;
  programId?: unknown;
  schemaVersion?: unknown;
  before?: unknown;
  after?: unknown;
  fromVersionAt?: unknown;
  toVersionAt?: unknown;
};

// 최초 승인과 게시 중단은 동일한 상태이므로 현재 버전의 중단 기록만 인정한다.
export async function hasProgramUnpublishEvent(database: Db, programId: ObjectId, updatedAt: Date, session?: ClientSession) {
  const event = await database.collection<MongoProgramAuditEventDocument>(PROGRAM_AUDIT_COLLECTION_NAME).findOne({
    programId, schemaVersion: 1, action: "unpublished", toVersionAt: updatedAt, occurredAt: updatedAt,
    "before.publicationStatus": "published", "before.approvalStatus": "approved",
    "before.publishedAt": { $type: "date" },
    "after.publicationStatus": "review", "after.approvalStatus": "approved", "after.publishedAt": { $type: "null" },
  }, { session, projection: { _id: 1 } });
  return event !== null;
}

export async function listAdminProgramAuditHistory(input: {
  contentId: string;
  limit?: number;
}): Promise<AdminAuditHistoryItem[]> {
  if (!/^[a-fA-F0-9]{24}$/.test(input.contentId) || !ObjectId.isValid(input.contentId)) return [];
  const contentId = new ObjectId(input.contentId);
  if (contentId.toHexString() !== input.contentId.toLowerCase()) return [];
  const limit = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 50)));
  const documents = await (
    await getMongoDatabase()
  )
    .collection<AdminAuditProjection>(PROGRAM_AUDIT_COLLECTION_NAME)
    .find(
      { programId: contentId },
      {
        projection: {
          _id: 1,
          action: 1,
          "actor.displayName": 1,
          occurredAt: 1,
          changedFields: 1,
          programId: 1,
          schemaVersion: 1, before: 1, after: 1, fromVersionAt: 1, toVersionAt: 1,
        },
      },
    )
    .sort({ occurredAt: -1, _id: -1 })
    .limit(limit)
    .toArray();
  return documents.flatMap((event) => {
    const valid =
      event.schemaVersion === 1 && event._id instanceof ObjectId && event.programId instanceof ObjectId && event.programId.equals(contentId) &&
      event.occurredAt instanceof Date &&
      !Number.isNaN(event.occurredAt.getTime()) &&
      typeof event.action === "string" &&
      programAuditActions.includes(event.action as never) &&
      typeof event.actor?.displayName === "string" && event.actor.displayName.trim().length > 0 &&
      (event.fromVersionAt === null || validDate(event.fromVersionAt)) && validDate(event.toVersionAt) &&
      (event.occurredAt as Date).getTime() === (event.toVersionAt as Date).getTime() &&
      (event.action === "revision_started"
        ? validRevisionState(event.before, false) && validRevisionState(event.after, true)
        : (event.before === null || validSnapshot(event.before)) && validSnapshot(event.after)) &&
      Array.isArray(event.changedFields) &&
      event.changedFields.every((field) => typeof field === "string" && programAuditChangedFields.includes(field as never)) &&
      new Set(event.changedFields).size === event.changedFields.length;
    if (!valid) {
      console.error("관리자 감사 이벤트 검증에 실패했습니다.", {
        auditEventId: event._id instanceof ObjectId ? event._id.toHexString() : "unknown",
        domain: "programs",
        errorName: "InvalidAuditEvent",
      });
      return [];
    }
    return [
      {
        id: event._id.toHexString(),
        actionLabel: adminAuditActionLabels[event.action as string] ?? "기타 변경",
        actorDisplayName: (event.actor!.displayName as string).trim(),
        occurredAt: (event.occurredAt as Date).toISOString(),
        changedFieldLabels: event.action === "revision_started"
          ? ["게시 상태 (게시 중단 → 수정용 초안)", "승인 상태 (승인 완료 → 승인 대기)", "재검토 필요"]
          : (event.changedFields as string[])
          .map((field) => adminAuditFieldLabels[field])
          .filter((label): label is string => Boolean(label)),
      },
    ];
  });
}
