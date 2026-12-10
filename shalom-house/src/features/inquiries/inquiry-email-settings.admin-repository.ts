import "server-only";

import { MongoServerError, ObjectId } from "mongodb";
import type { AdminAuditHistoryItem } from "@/features/admin-audit/admin-audit.types";
import type { AdminPrincipal } from "@/features/admin-auth/admin-auth.types";
import { getMongoClient, getMongoDatabase } from "@/lib/mongodb";
import {
  defaultInquiryEmailSettings,
  inquiryEmailSettingLabels,
  validateInquiryEmailSettings,
  type InquiryEmailSettings,
} from "./inquiry-email-settings";

const settingsCollection = "inquiry_email_settings";
const auditCollection = "inquiry_email_settings_audit_events";
const settingsId = "inquiry-reply-email";

type SettingsDocument = {
  _id: typeof settingsId;
  content: InquiryEmailSettings;
  createdAt: Date;
  updatedAt: Date;
};

type AuditDocument = {
  _id: ObjectId;
  action: "created" | "updated";
  actor: { adminId: ObjectId; displayName: string; role: AdminPrincipal["role"] };
  occurredAt: Date;
  changedFields: (keyof InquiryEmailSettings)[];
};

const fields = Object.keys(inquiryEmailSettingLabels) as (keyof InquiryEmailSettings)[];

function validDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function readDocument(document: SettingsDocument) {
  const validation = validateInquiryEmailSettings(document.content);
  if (!validation.ok || !validDate(document.createdAt) || !validDate(document.updatedAt) ||
      document.createdAt > document.updatedAt) {
    throw new Error("문의 답변 이메일 설정 문서가 유효하지 않습니다.");
  }
  return validation.value;
}

export async function getAdminInquiryEmailSettings() {
  const db = await getMongoDatabase();
  const document = await db.collection<SettingsDocument>(settingsCollection).findOne({ _id: settingsId });
  if (!document) return { content: defaultInquiryEmailSettings, updatedAt: null };
  return { content: readDocument(document), updatedAt: document.updatedAt.toISOString() };
}

export async function listAdminInquiryEmailSettingsAudit(): Promise<AdminAuditHistoryItem[]> {
  const db = await getMongoDatabase();
  const events = await db.collection<AuditDocument>(auditCollection)
    .find({}, { projection: { action: 1, "actor.displayName": 1, occurredAt: 1, changedFields: 1 } })
    .sort({ occurredAt: -1, _id: -1 }).limit(50).toArray();

  return events.map((event) => ({
    id: event._id.toHexString(),
    actionLabel: event.action === "created" ? "이메일 설정 생성" : "이메일 설정 변경",
    actorDisplayName: event.actor.displayName,
    occurredAt: event.occurredAt.toISOString(),
    changedFieldLabels: event.changedFields.filter((key) => fields.includes(key)).map((key) => inquiryEmailSettingLabels[key]),
  }));
}

export async function saveAdminInquiryEmailSettings(input: {
  content: InquiryEmailSettings;
  expectedUpdatedAt: Date | null;
  actor: AdminPrincipal;
}): Promise<"saved" | "edit_conflict"> {
  const client = await getMongoClient();
  const db = await getMongoDatabase();
  const session = client.startSession();
  try {
    return await session.withTransaction(async () => {
      const collection = db.collection<SettingsDocument>(settingsCollection);
      const existing = await collection.findOne({ _id: settingsId }, { session });
      const previous = existing ? readDocument(existing) : null;
      if ((existing?.updatedAt.getTime() ?? null) !== (input.expectedUpdatedAt?.getTime() ?? null)) {
        return "edit_conflict";
      }

      const changedFields = fields.filter((key) => !previous || previous[key] !== input.content[key]);
      if (existing && changedFields.length === 0) return "saved";

      const occurredAt = new Date(Math.max(Date.now(), (existing?.updatedAt.getTime() ?? 0) + 1));
      if (existing) {
        const result = await collection.updateOne(
          { _id: settingsId, updatedAt: existing.updatedAt },
          { $set: { content: input.content, updatedAt: occurredAt } },
          { session },
        );
        if (result.matchedCount !== 1) return "edit_conflict";
      } else {
        await collection.insertOne({
          _id: settingsId, content: input.content, createdAt: occurredAt, updatedAt: occurredAt,
        }, { session });
      }

      await db.collection<AuditDocument>(auditCollection).insertOne({
        _id: new ObjectId(),
        action: existing ? "updated" : "created",
        actor: {
          adminId: new ObjectId(input.actor.id),
          displayName: input.actor.displayName.trim(),
          role: input.actor.role,
        },
        occurredAt,
        changedFields,
      }, { session });
      return "saved";
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) return "edit_conflict";
    throw error;
  } finally {
    await session.endSession();
  }
}
