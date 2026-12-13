import { ObjectId, type Db } from "mongodb";
import { formatKoreanPhone, normalizePhoneDigits } from "@/lib/phone";

const PRIVATE_PAYMENT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PRIVATE_PAYMENT_LIMITS = {
  title: 80,
  description: 500,
  customerName: 80,
  customerEmail: 254,
} as const;

export type PrivatePaymentStatus = "active" | "inactive";
export type PrivatePaymentPaymentStatus = "결제대기" | "결제완료" | "결제취소";

export type PrivatePayment = {
  _id?: ObjectId;
  title: string;
  amount: number;
  description?: string;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  status: PrivatePaymentStatus;
  paymentStatus: PrivatePaymentPaymentStatus;
  paymentInfo?: Record<string, unknown>;
  approvalClaim?: { sessionId: ObjectId; orderId: string; tid: string; amount: number; claimedAt: Date };
  expiresAt?: Date | null;
  archivedAt?: Date | null;
  archivedBy?: ObjectId | null;
  paidAt?: Date;
  canceledAt?: Date;
  offlineLink?: {
    status: "linked";
    offlineCustomerId: ObjectId;
    offlineRecordId?: ObjectId | null;
    linkedAt: Date;
    linkedBy: ObjectId;
  };
  cancellationInfo?: {
    status?: "processing" | "completed" | "failed";
    reason?: string;
    requestedAt?: Date;
    canceledAt?: Date;
    failedAt?: Date;
    failureMessage?: string;
    rawSummary?: unknown;
    requestedBy?: ObjectId;
  };
  createdAt: Date;
  updatedAt: Date;
  createdBy?: ObjectId;
  history: Array<{ status: string; date: Date; description: string }>;
};

export type PrivatePaymentDocument = PrivatePayment & {
  _id: ObjectId;
};

export type SerializedPrivatePayment = Omit<
  PrivatePayment,
  | "_id"
  | "approvalClaim"
  | "createdBy"
  | "archivedBy"
  | "createdAt"
  | "updatedAt"
  | "expiresAt"
  | "archivedAt"
  | "paidAt"
  | "canceledAt"
  | "offlineLink"
  | "cancellationInfo"
  | "history"
> & {
  _id: string;
  id: string;
  createdBy?: string;
  archivedBy?: string;
  createdAt: string;
  expiresAt?: string;
  archivedAt?: string;
  updatedAt: string;
  paidAt?: string;
  canceledAt?: string;
  offlineLink?: {
    status: "linked";
    offlineCustomerId: string;
    offlineRecordId?: string | null;
    linkedAt: string;
    linkedBy: string;
  };
  cancellationInfo?: Omit<
    NonNullable<PrivatePayment["cancellationInfo"]>,
    "requestedAt" | "canceledAt" | "failedAt" | "requestedBy"
  > & {
    requestedAt?: string;
    canceledAt?: string;
    failedAt?: string;
    requestedBy?: string;
  };
  history: Array<{ status: string; date: string; description: string }>;
};

type PrivatePaymentInputBody = Partial<
  Record<
    | "title"
    | "amount"
    | "description"
    | "customerName"
    | "customerPhone"
    | "customerEmail"
    | "expiresAt",
    unknown
  >
>;

function asPrivatePaymentInputBody(value: unknown): PrivatePaymentInputBody {
  return value && typeof value === "object" ? (value as PrivatePaymentInputBody) : {};
}

function toIsoString(value: Date | string | undefined): string | undefined {
  if (!value) return undefined;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function privatePayments(db: Db) {
  return db.collection<PrivatePayment>("privatePayments");
}

export function serializePrivatePayment(doc: PrivatePaymentDocument): SerializedPrivatePayment {
  const { approvalClaim, ...publicFields } = doc;
  void approvalClaim;
  const id = doc._id.toString();

  return {
    ...publicFields,
    _id: id,
    id,
    createdBy: doc.createdBy?.toString(),
    archivedBy: doc.archivedBy?.toString(),
    createdAt: toIsoString(doc.createdAt) ?? "",
    updatedAt: toIsoString(doc.updatedAt) ?? "",
    expiresAt: toIsoString(doc.expiresAt ?? undefined),
    archivedAt: toIsoString(doc.archivedAt ?? undefined),
    paidAt: toIsoString(doc.paidAt),
    canceledAt: toIsoString(doc.canceledAt),
    offlineLink: doc.offlineLink
      ? {
          status: doc.offlineLink.status,
          offlineCustomerId: doc.offlineLink.offlineCustomerId.toString(),
          offlineRecordId: doc.offlineLink.offlineRecordId?.toString() ?? null,
          linkedAt: toIsoString(doc.offlineLink.linkedAt) ?? "",
          linkedBy: doc.offlineLink.linkedBy.toString(),
        }
      : undefined,
    cancellationInfo: doc.cancellationInfo
      ? {
          ...doc.cancellationInfo,
          requestedAt: toIsoString(doc.cancellationInfo.requestedAt),
          canceledAt: toIsoString(doc.cancellationInfo.canceledAt),
          failedAt: toIsoString(doc.cancellationInfo.failedAt),
          requestedBy: doc.cancellationInfo.requestedBy?.toString(),
        }
      : undefined,
    history: doc.history.map((entry) => ({
      ...entry,
      date: toIsoString(entry.date) ?? "",
    })),
  };
}

export function normalizeAmount(value: unknown) {
  const raw = String(value ?? "").trim().replace(/,/g, "");
  if (!/^\d+$/.test(raw)) return null;
  const amount = Number(raw);
  return Number.isSafeInteger(amount) ? amount : null;
}

export function validatePrivatePaymentInput(body: unknown, options: { partial?: boolean } = {}) {
  const errors: string[] = [];
  const input: Record<string, string | number> = {};
  const source = asPrivatePaymentInputBody(body);
  const has = (key: keyof PrivatePaymentInputBody) =>
    Object.prototype.hasOwnProperty.call(source, key);

  if (!options.partial || has("title")) {
    const title = String(source.title ?? "").trim();
    if (!title || title.length > PRIVATE_PAYMENT_LIMITS.title)
      errors.push("결제명은 1~80자로 입력해 주세요.");
    else input.title = title;
  }

  if (!options.partial || has("amount")) {
    const amount = normalizeAmount(source.amount);
    if (amount === null || amount < 1000)
      errors.push("금액은 1,000원 이상의 정수로 입력해 주세요.");
    else input.amount = amount;
  }

  if (!options.partial || has("description")) {
    const description = String(source.description ?? "").trim();
    if (description.length > PRIVATE_PAYMENT_LIMITS.description)
      errors.push("설명은 500자 이하로 입력해 주세요.");
    else input.description = description;
  }
  if (!options.partial || has("customerName")) {
    const customerName = String(source.customerName ?? "").trim();
    if (customerName.length > PRIVATE_PAYMENT_LIMITS.customerName)
      errors.push("고객명은 80자 이하로 입력해 주세요.");
    else input.customerName = customerName;
  }
  if (!options.partial || has("customerPhone")) {
    const digits = normalizePhoneDigits(String(source.customerPhone ?? ""));
    if (digits && (digits.length < 9 || digits.length > 11))
      errors.push("연락처는 숫자 9~11자리로 입력해 주세요.");
    else input.customerPhone = digits ? formatKoreanPhone(digits) : "";
  }
  if (!options.partial || has("customerEmail")) {
    const customerEmail = String(source.customerEmail ?? "").trim().toLowerCase();
    if (
      customerEmail &&
      (customerEmail.length > PRIVATE_PAYMENT_LIMITS.customerEmail ||
        !PRIVATE_PAYMENT_EMAIL_PATTERN.test(customerEmail))
    )
      errors.push("이메일 형식을 확인해 주세요.");
    else input.customerEmail = customerEmail;
  }

  if (!options.partial || has("expiresAt")) {
    const raw = source.expiresAt;
    if (raw === "" || raw === null || raw === undefined) {
      input.expiresAt = "";
    } else {
      const rawText = String(raw).trim();
      if (!/(Z|[+-]\d{2}:\d{2})$/.test(rawText)) {
        errors.push("만료일 시간대 정보를 확인해 주세요.");
      } else {
        const date = new Date(rawText);
        if (Number.isNaN(date.getTime())) errors.push("만료일 형식을 확인해 주세요.");
        else if (date.getTime() <= Date.now())
          errors.push("만료일은 현재 시각보다 이후로 설정해 주세요.");
        else input.expiresAt = date.toISOString();
      }
    }
  }

  return { input, errors };
}
