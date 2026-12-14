import "server-only";
import { createHash } from "node:crypto";
import { MongoServerError, ObjectId, type ClientSession, type Db, type Filter, type UpdateFilter } from "mongodb";

import { publicGalleryFilter, toPublicGalleryItem } from "@/features/gallery/gallery.mongo-repository";
import { GALLERY_ITEM_COLLECTION_NAME, type MongoGalleryItemDocument } from "@/features/gallery/gallery.mongo-schema";
import { createPublicFilter, toPublicDetailSummary } from "@/features/news/news.mongo-repository";
import { NEWS_COLLECTION_NAME, type MongoNewsPostDocument } from "@/features/news/news.mongo-schema";
import { isValidPublishedProgramDocument, publicFilter as programFilter } from "@/features/programs/program.mongo-repository";
import { PROGRAM_COLLECTION_NAME, type MongoProgramDocument } from "@/features/programs/program.mongo-schema";
import { publicDocument, publicFilter as transparencyFilter } from "@/features/transparency/transparency.mongo-repository";
import { TRANSPARENCY_DOCUMENT_COLLECTION_NAME, type MongoTransparencyDocument } from "@/features/transparency/transparency.mongo-schema";
import { getMongoClient, getMongoDatabase } from "@/lib/mongodb";
import { CONTENT_VIEW_WINDOW_MS, isContentViewVisitor, parseContentViewTarget, readStoredContentViewCount, type ContentViewTarget } from "./content-views.contract";

const DEDUP_COLLECTION = "content_view_dedup";
const increment = { $inc: { viewCount: 1 } } as const;
type DedupRecord = {
  _id: string;
  contentType: ContentViewTarget["contentType"];
  contentId: ObjectId;
  countedAt: Date;
  expiresAt: Date;
};
type CountedDocument = { _id: ObjectId; viewCount?: number };
type CountResult =
  | { result: "counted" | "duplicate"; viewCount: number }
  | { result: "not_found" };
class DedupInsertRace extends Error {}

function getPublicPolicy(contentType: ContentViewTarget["contentType"], now: Date) {
  switch (contentType) {
    case "news":
      return policy<MongoNewsPostDocument>(NEWS_COLLECTION_NAME, createPublicFilter(now), increment, toPublicDetailSummary);
    case "program":
      return policy<MongoProgramDocument>(PROGRAM_COLLECTION_NAME, programFilter(now), increment,
        (document) => isValidPublishedProgramDocument(document, { requireBody: true, now }));
    case "gallery":
      return policy<MongoGalleryItemDocument>(GALLERY_ITEM_COLLECTION_NAME, publicGalleryFilter(now), increment, toPublicGalleryItem);
    case "transparency":
      return policy<MongoTransparencyDocument>(TRANSPARENCY_DOCUMENT_COLLECTION_NAME, transparencyFilter(now), increment,
        (document) => publicDocument(document, now));
  }
}

function policy<T extends CountedDocument>(
  name: string, publicFilter: Filter<T>, update: UpdateFilter<T>, validate: (document: T) => unknown,
) {
  return {
    forTarget(database: Db, session: ClientSession, contentId: ObjectId, slug: string) {
      const collection = database.collection<T>(name);
      const filter = Object.assign({}, publicFilter, { _id: contentId, slug });
      return {
        async find(): Promise<CountedDocument | null> {
          const document = await collection.findOne<T>(filter, { session });
          return document && validate(document) ? document : null;
        },
        increment(existingCount: number | undefined) {
          const viewCount = existingCount === undefined ? { $exists: false } : existingCount;
          return collection.updateOne(Object.assign({}, filter, { viewCount }), update, { session });
        },
      };
    },
  };
}

async function claimView(database: Db, session: ClientSession, record: DedupRecord): Promise<boolean> {
  const dedup = database.collection<DedupRecord>(DEDUP_COLLECTION);
  const existing = await dedup.findOne({ _id: record._id }, { session });
  if (existing) {
    if (!(existing.expiresAt instanceof Date) || !Number.isFinite(existing.expiresAt.getTime())) {
      throw new Error("조회수 중복 방지 기록이 유효하지 않습니다.");
    }
    if (existing.expiresAt > record.countedAt) return false;
    const result = await dedup.updateOne(
      { _id: record._id, expiresAt: { $lte: record.countedAt } },
      { $set: { countedAt: record.countedAt, expiresAt: record.expiresAt } },
      { session },
    );
    if (result.modifiedCount !== 1) throw new Error("만료된 조회 기록 선점에 실패했습니다.");
  } else {
    try {
      await dedup.insertOne(record, { session });
    } catch (error) {
      // 삽입 경쟁은 트랜잭션을 중단한 뒤 새 스냅샷에서 실제 기록을 확인합니다.
      if (error instanceof MongoServerError && error.code === 11000) throw new DedupInsertRace();
      throw error;
    }
  }
  return true;
}

export async function countPublicContentView(
  input: ContentViewTarget,
  visitor: string,
): Promise<CountResult> {
  const target = parseContentViewTarget(input);
  if (!target || !isContentViewVisitor(visitor)) throw new Error("조회수 요청 형식이 올바르지 않습니다.");
  const { contentType, slug, contentId: hexId } = target;
  const contentId = new ObjectId(hexId);
  const key = createHash("sha256").update(JSON.stringify([contentType, hexId, visitor])).digest("hex");
  const client = await getMongoClient();
  const database = await getMongoDatabase();
  const session = client.startSession();

  async function countInTransaction(): Promise<CountResult> {
    const now = new Date();
    const targetPolicy = getPublicPolicy(contentType, now).forTarget(database, session, contentId, slug);
    const document = await targetPolicy.find();
    if (!document) return { result: "not_found" };

    const existingCount = document.viewCount;
    const viewCount = readStoredContentViewCount(existingCount);
    if (viewCount === null) throw new Error("저장된 조회수가 유효한 증가 범위를 벗어났습니다.");
    const claimed = await claimView(database, session, {
      _id: key, contentType, contentId, countedAt: now,
      expiresAt: new Date(now.getTime() + CONTENT_VIEW_WINDOW_MS),
    });
    if (!claimed) return { result: "duplicate", viewCount };
    if (viewCount === Number.MAX_SAFE_INTEGER) {
      throw new Error("저장된 조회수가 유효한 증가 범위를 벗어났습니다.");
    }

    const result = await targetPolicy.increment(existingCount);
    if (result.matchedCount !== 1 || result.modifiedCount !== 1) {
      throw new Error("공개 콘텐츠 조회수 갱신에 실패했습니다.");
    }
    return { result: "counted", viewCount: viewCount + 1 };
  }

  const options = { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, timeoutMS: 10_000 } as const;
  try {
    try {
      return await session.withTransaction(countInTransaction, options);
    } catch (error) {
      if (!(error instanceof DedupInsertRace)) throw error;
      return await session.withTransaction(countInTransaction, options);
    }
  } finally {
    await session.endSession();
  }
}
