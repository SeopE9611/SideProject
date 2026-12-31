import type { BodyImageAsset } from "@/features/news/body-image-reference";
import type { ObjectId } from "mongodb";

import type { NewsApprovalStatus, NewsCategory, NewsPublicationStatus } from "./news.types";
import type { NewsBodyDocument } from "./news.rich-text";

export const NEWS_COLLECTION_NAME = "news_posts";

export type MongoNewsAttachment = {
  bucket: string;
  objectPath: string;
  originalFileName: string;
  label: string;
  contentType: "application/pdf";
  byteSize: number;
  storedAt: Date;
};

export type MongoNewsPostDocument = {
  _id: ObjectId;
  viewCount?: number;
  requiresReapproval?: true;
  revisionPublishedAt?: Date;
  slug: string;
  category: NewsCategory;
  title: string;
  summary: string;
  body: string[];
  bodyDocument?: NewsBodyDocument;
  bodyImages?: BodyImageAsset[];
  publicationStatus: NewsPublicationStatus;
  approvalStatus: NewsApprovalStatus;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date | null;
  coverGalleryItemId?: ObjectId | null;
  attachment?: MongoNewsAttachment | null;
};
