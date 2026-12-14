import "server-only";
import { ObjectId, type Filter } from "mongodb";
import { readStoredContentViewCount } from "@/features/content-views/content-views.contract";
import { getMongoDatabase } from "@/lib/mongodb";
import { isCanonicalTransparencyDate } from "./transparency.admin-validation";
import { TRANSPARENCY_DOCUMENT_COLLECTION_NAME, type MongoTransparencyDocument } from "./transparency.mongo-schema";
import type { PublicTransparencyDetail, PublicTransparencyDocument, PublicTransparencyDocumentMedia } from "./transparency.repository";
import { isTransparencyCategory, isTransparencyReadyForPublication } from "./transparency.types";

const validSlug = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
export function publicFilter(now: Date): Filter<MongoTransparencyDocument> {
  return {
    publicationStatus: "published",
    approvalStatus: "approved",
    publishedAt: { $type: "date", $lte: now },
    privacyReviewStatus: "confirmed",
    finalDocumentStatus: "final",
    archivedAt: null,
    deletedAt: null,
  };
}
export function publicDocument(document: MongoTransparencyDocument, now: Date): PublicTransparencyDocument | null {
  if (
    !validSlug(document.slug) ||
    typeof document.title !== "string" ||
    !document.title.trim() ||
    !isTransparencyCategory(document.category) ||
    typeof document.periodLabel !== "string" ||
    !document.periodLabel.trim() ||
    typeof document.summary !== "string" ||
    !isCanonicalTransparencyDate(document.documentDate) ||
    !(document.publishedAt instanceof Date) ||
    Number.isNaN(document.publishedAt.getTime()) ||
    document.publishedAt.getTime() > now.getTime() ||
    document.publicationStatus !== "published" ||
    document.approvalStatus !== "approved" ||
    !isTransparencyReadyForPublication(document) ||
    document.file?.mimeType !== "application/pdf" ||
    !Number.isInteger(document.file.byteSize) ||
    document.file.byteSize < 1
  )
    return null;
  return {
    slug: document.slug,
    title: document.title,
    category: document.category,
    periodLabel: document.periodLabel,
    summary: document.summary,
    documentDate: document.documentDate,
    publishedAt: document.publishedAt.toISOString(),
    fileType: "PDF",
    byteSize: document.file.byteSize,
  };
}
export class MongoTransparencyRepository {
  async listPublished(): Promise<readonly PublicTransparencyDocument[]> {
    const now = new Date();
    const documents = await (
      await getMongoDatabase()
    )
      .collection<MongoTransparencyDocument>(TRANSPARENCY_DOCUMENT_COLLECTION_NAME)
      .find(publicFilter(now))
      .sort({ documentDate: -1, publishedAt: -1, _id: -1 })
      .limit(100)
      .toArray();
    return documents.flatMap((document) => {
      const item = publicDocument(document, now);
      return item ? [item] : [];
    });
  }
  async findPublishedBySlug(slug: string): Promise<PublicTransparencyDetail | null> {
    if (!validSlug(slug)) return null;
    const now = new Date();
    const document = await this.findPublicRecord(slug, now);
    const item = document ? publicDocument(document, now) : null;
    if (!item || !document) return null;
    return {
      ...item,
      ...(document._id instanceof ObjectId ? { id: document._id.toHexString() } : {}),
      viewCount: readStoredContentViewCount(document.viewCount),
    };
  }

  async findMediaBySlug(slug: string): Promise<PublicTransparencyDocumentMedia | null> {
    if (!validSlug(slug)) return null;
    const now = new Date();
    const document = await this.findPublicRecord(slug, now);
    if (!document || !publicDocument(document, now)) return null;
    return {
      bucket: document.file.bucket,
      objectPath: document.file.objectPath,
      mimeType: document.file.mimeType,
      byteSize: document.file.byteSize,
    };
  }

  private async findPublicRecord(slug: string, now: Date) {
    return (await getMongoDatabase())
      .collection<MongoTransparencyDocument>(TRANSPARENCY_DOCUMENT_COLLECTION_NAME)
      .findOne({ ...publicFilter(now), slug });
  }
}
