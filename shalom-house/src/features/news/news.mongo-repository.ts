import { writeCleanupLog } from "@/lib/cleanup-log.mjs";
import { publicAttachmentLabel } from "@/features/content/public-attachment";
import { readStoredContentViewCount } from "@/features/content-views/content-views.contract";
import { NEWS_LIST_ORDER, findMongoContentNeighbors, type NeighborAnchor } from "@/features/content/public-content-neighbors";
import { bodyImageSizes } from "@/features/news/body-image-assets";
import { parseNewsBodyDocument, newsDocumentToBody, sameNewsBodyText } from "./news.rich-text";
import { ObjectId, type Document, type Filter, type WithId } from "mongodb";

import { getMongoDatabase } from "@/lib/mongodb";
import { findPublicGalleryCoverById, findPublicGalleryCoversByIds, type PublicGalleryCoverReference } from "@/features/gallery/gallery.repository";
import { isValidStoredNewsAttachment } from "./news.media-validation";

import type { NewsRepository } from "./news.repository";
import { NEWS_COLLECTION_NAME, type MongoNewsPostDocument } from "./news.mongo-schema";
import {
  normalizePublicNewsLimit,
  normalizePublicNewsPage,
  normalizePublicNewsPageSize,
  normalizePublicNewsSearchQuery,
  resolvePublicNewsPage,
} from "./news.pagination";
import {
  isNewsCategory,
  isValidNewsSlug,
  type PublicNewsPost,
  type PublicNewsPostSummary,
  type PublicNewsSearchOptions,
  type PublicNewsSearchResult,
} from "./news.types";

function isValidDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validAttachment(document: WithId<Document>) {
  const attachment = document.attachment;
  if (attachment == null) return attachment === null || attachment === undefined ? null : false;
  return isValidStoredNewsAttachment(attachment, document.updatedAt, document._id.toHexString()) ? attachment : false;
}

function publicAttachment(document: WithId<Document>) {
  const attachment = validAttachment(document);
  return attachment ? { href: `/api/news/${encodeURIComponent(document.slug)}/attachment`,
    label: publicAttachmentLabel(attachment), byteSize: attachment.byteSize } : null;
}

function coverImage(cover?: PublicGalleryCoverReference | null) {
  return cover ? { src: cover.mediaUrl, altText: cover.altText, width: cover.width, height: cover.height } : null;
}

function toPublicSummary(document: WithId<Document>, cover?: PublicGalleryCoverReference | null): PublicNewsPostSummary | null {
  if (
    !isValidNewsSlug(document.slug) ||
    !isNewsCategory(document.category) ||
    !isNonEmptyString(document.title) ||
    !isNonEmptyString(document.summary) ||
    !isValidDate(document.publishedAt) ||
    !isValidDate(document.updatedAt) ||
    (document.coverGalleryItemId !== undefined && document.coverGalleryItemId !== null && !(document.coverGalleryItemId instanceof ObjectId)) ||
    validAttachment(document) === false
  ) {
    return null;
  }

  return {
    id: document._id.toString(),
    slug: document.slug,
    category: document.category,
    title: document.title,
    summary: document.summary,
    publishedAt: document.publishedAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
    isDemo: false,
    coverImage: coverImage(cover),
    attachment: publicAttachment(document),
  };
}

export function toPublicDetailSummary(document: WithId<Document>, cover?: PublicGalleryCoverReference | null): PublicNewsPostSummary | null {
  const summary = toPublicSummary(document, cover);
  if (!summary || !Array.isArray(document.body) || !document.body.every(isNonEmptyString)) {
    return null;
  }

  return summary;
}

function toPublicPost(document: WithId<Document>, cover?: PublicGalleryCoverReference | null): PublicNewsPost | null {
  const summary = toPublicDetailSummary(document, cover);
  if (!summary) return null;

  const rich = document.bodyDocument === undefined ? null : parseNewsBodyDocument(document.bodyDocument);
  const validRich = rich && sameNewsBodyText(document.body, newsDocumentToBody(rich));
  if (document.bodyDocument !== undefined && !validRich) writeCleanupLog(() => console.error("소식 서식 문서 검증 실패", { reason: "public_news_body_document_invalid" }));
  return { ...summary, body: document.body, ...(validRich ? { bodyDocument: rich, ...(document.bodyImages?.length ? { bodyImageSizes: bodyImageSizes(document.bodyImages, rich) } : {}) } : {}) };
}

export function createPublicFilter(now: Date) {
  return {
    publicationStatus: "published",
    approvalStatus: "approved",
    publishedAt: { $ne: null, $lte: now },
    $or: [{ deletedAt: { $exists: false } }, { deletedAt: null }],
  } satisfies Filter<MongoNewsPostDocument>;
}

function escapeRegularExpression(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function createPublicSearchFilter(now: Date, options?: Pick<PublicNewsSearchOptions, "q" | "category">) {
  const visible = createPublicFilter(now);
  const q = normalizePublicNewsSearchQuery(options?.q);
  const category = options?.category;
  if (!q && !category) return visible;
  const search = q ? new RegExp(escapeRegularExpression(q), "i") : undefined;
  return {
    $and: [
      visible,
      ...(category ? [{ category }] : []),
      ...(search ? [{ $or: [{ title: { $regex: search } }, { summary: { $regex: search } }] }] : []),
    ],
  };
}

const publicSummaryProjection = {
  slug: 1,
  category: 1,
  title: 1,
  summary: 1,
  publishedAt: 1,
  updatedAt: 1,
  coverGalleryItemId: 1,
  attachment: 1,
} as const;

async function mapPublicSummaries(documents: readonly WithId<Document>[]): Promise<PublicNewsPostSummary[]> {
  const ids = documents.flatMap((document) => document.coverGalleryItemId instanceof ObjectId ? [document.coverGalleryItemId] : []);
  const covers = await findPublicGalleryCoversByIds(ids);
  return documents.flatMap((document) => {
    const post = toPublicSummary(document, document.coverGalleryItemId instanceof ObjectId ? covers.get(document.coverGalleryItemId.toHexString()) : null);
    if (!post) { writeCleanupLog(() => console.error("공개 뉴스 문서 검증에 실패했습니다.", { reason: "public_news_document_invalid" })); return []; }
    return [post];
  });
}

export class MongoNewsRepository implements NewsRepository {
  async listPublishedSitemapEntries(options?: { limit?: number }) {
    const { normalizePublicSitemapLimit } = await import("@/features/seo/seo.types");
    const documents = await (await getMongoDatabase()).collection<MongoNewsPostDocument>(NEWS_COLLECTION_NAME)
      .find(createPublicFilter(new Date()), { projection: { slug: 1, category: 1, title: 1, summary: 1, body: 1, publishedAt: 1, updatedAt: 1, coverGalleryItemId: 1, attachment: 1 } })
      .sort(NEWS_LIST_ORDER).limit(normalizePublicSitemapLimit(options?.limit)).toArray();
    return documents.flatMap((document) => toPublicPost(document, null) ? [{ slug: document.slug, lastModified: document.updatedAt.toISOString() }] : []);
  }
  async listPublished(options?: { limit?: number }): Promise<readonly PublicNewsPostSummary[]> {
    const database = await getMongoDatabase();
    const documents = await database
      .collection<MongoNewsPostDocument>(NEWS_COLLECTION_NAME)
      .find(createPublicFilter(new Date()), {
        projection: {
          ...publicSummaryProjection,
        },
      })
      .sort(NEWS_LIST_ORDER)
      .limit(normalizePublicNewsLimit(options?.limit))
      .toArray();

    return await mapPublicSummaries(documents);
  }

  async searchPublished(options?: PublicNewsSearchOptions): Promise<PublicNewsSearchResult> {
    const requestedPage = normalizePublicNewsPage(options?.page);
    const pageSize = normalizePublicNewsPageSize(options?.pageSize);
    const filter = createPublicSearchFilter(new Date(), options);
    const collection = (await getMongoDatabase()).collection<MongoNewsPostDocument>(NEWS_COLLECTION_NAME);
    const total = await collection.countDocuments(filter);
    const totalPages = Math.ceil(total / pageSize);
    const page = resolvePublicNewsPage(requestedPage, totalPages);
    const documents = await collection
      .find(filter, { projection: publicSummaryProjection })
      .sort(NEWS_LIST_ORDER)
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .toArray();

    return {
      items: await mapPublicSummaries(documents),
      total,
      page,
      pageSize,
      totalPages,
    };
  }

  async findPublishedNeighbors(current: NeighborAnchor, options?: Pick<PublicNewsSearchOptions, "q" | "category">) {
    const collection = (await getMongoDatabase()).collection(NEWS_COLLECTION_NAME);
    return findMongoContentNeighbors(collection, current, createPublicSearchFilter(new Date(), options),
      { ...publicSummaryProjection, body: 1 }, (candidate) => toPublicPost(candidate) !== null,
      { order: NEWS_LIST_ORDER, checkMembership: Boolean(options?.category || normalizePublicNewsSearchQuery(options?.q)) });
  }

  async findPublishedBySlug(slug: string): Promise<PublicNewsPost | null> {
    if (!isValidNewsSlug(slug)) {
      return null;
    }

    const database = await getMongoDatabase();
    const document = await database.collection<MongoNewsPostDocument>(NEWS_COLLECTION_NAME).findOne(
      { ...createPublicFilter(new Date()), slug },
      {
        projection: {
          slug: 1,
          viewCount: 1,
          category: 1,
          title: 1,
          summary: 1,
          body: 1,
          bodyDocument: 1,
          bodyImages: 1,
          publishedAt: 1,
          updatedAt: 1,
          coverGalleryItemId: 1,
          attachment: 1,
        },
      },
    );

    if (!document) return null;
    const cover = document.coverGalleryItemId instanceof ObjectId ? await findPublicGalleryCoverById(document.coverGalleryItemId) : null;
    const post = toPublicPost(document, cover);
    return post && document._id instanceof ObjectId
      ? { ...post, viewCount: readStoredContentViewCount(document.viewCount) }
      : post;
  }
}


export async function findPublishedNewsAttachmentBySlug(slug: string) {
  if (!isValidNewsSlug(slug)) return null;
  const document = await (await getMongoDatabase()).collection<MongoNewsPostDocument>(NEWS_COLLECTION_NAME)
    .findOne({ ...createPublicFilter(new Date()), slug }, { projection: { _id: 1, slug: 1, updatedAt: 1, attachment: 1 } });
  if (!document || validAttachment(document) === false) return null;
  const { attachment } = document;
  return attachment ? { newsPostId: document._id.toHexString(), bucket: attachment.bucket, objectPath: attachment.objectPath } : null;
}
