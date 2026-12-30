import { createHash } from "node:crypto";
import { parseNewsBodyDocument, sameNewsDocument } from "../news/news.rich-text";
import type { ObjectId } from "mongodb";
import type { AdminRole } from "../admin-auth/admin-auth.types";
import type { ValidatedAdminProgramDraft } from "./program.admin-validation";
import type { MongoProgramDocument } from "./program.mongo-schema";
import type { ProgramApprovalStatus, ProgramPublicationStatus } from "./program.types";
export const programAuditActions = [
  "draft_created",
  "draft_updated",
  "review_requested",
  "review_approved",
  "review_rejected",
  "published",
  "direct_published",
  "unpublished",
  "revision_started",
  "archived",
  "soft_deleted",
  "restored",
] as const;
export type ProgramAuditAction = (typeof programAuditActions)[number];
export const programAuditChangedFields = [
  "slug",
  "category",
  "title",
  "summary",
  "purpose",
  "body",
  "bodyDocument",
  "operationStatusLabel",
  "sortOrder",
  "publicationStatus",
  "approvalStatus",
  "publishedAt",
  "deletedAt",
  "requiresReapproval",
  "coverImage",
  "attachment",
] as const;
export type ProgramAuditChangedField = (typeof programAuditChangedFields)[number];
export type ProgramAuditSnapshot = {
  slug: string;
  category: string;
  title: string;
  summary: string;
  purpose: string;
  body: string[];
  bodyDocumentHash?: string;
  operationStatusLabel: string | null;
  sortOrder: number;
  publicationStatus: ProgramPublicationStatus;
  approvalStatus: ProgramApprovalStatus;
  publishedAt: Date | null;
  deletedAt: Date | null;
  coverGalleryItemId: string | null;
  attachment: null | { present: true; originalFileName: string; label: string; byteSize: number; contentType: "application/pdf" };
};
export type ProgramAuditActor = {
  adminId: ObjectId;
  displayName: string;
  role: AdminRole;
};
export function createProgramAuditSnapshot(document: MongoProgramDocument): ProgramAuditSnapshot {
  const rich = parseNewsBodyDocument(document.bodyDocument);
  return {
    ...(rich ? { bodyDocumentHash: createHash("sha256").update(JSON.stringify(rich)).digest("hex") } : {}),
    slug: document.slug,
    category: document.category,
    title: document.title,
    summary: document.summary,
    purpose: document.purpose,
    body: document.body,
    operationStatusLabel: document.operationStatusLabel,
    sortOrder: document.sortOrder,
    publicationStatus: document.publicationStatus,
    approvalStatus: document.approvalStatus,
    publishedAt: document.publishedAt,
    deletedAt: document.deletedAt ?? null,
    coverGalleryItemId: document.coverGalleryItemId?.toHexString() ?? null,
    attachment: document.attachment ? { present: true, originalFileName: document.attachment.originalFileName, label: document.attachment.label, byteSize: document.attachment.byteSize, contentType: document.attachment.contentType } : null,
  };
}
export function getDraftChangedFields(
  before: MongoProgramDocument,
  after: ValidatedAdminProgramDraft,
): ProgramAuditChangedField[] {
  const fields: ProgramAuditChangedField[] = [];
  for (const key of ["slug", "category", "title", "summary", "purpose", "operationStatusLabel", "sortOrder"] as const)
    if (before[key] !== after[key]) fields.push(key);
  if (before.body.length !== after.body.length || before.body.some((p, i) => p !== after.body[i])) fields.push("body");
  if (!sameNewsDocument(parseNewsBodyDocument(before.bodyDocument) ?? undefined, after.bodyDocument)) fields.push("bodyDocument");
  return fields;
}
