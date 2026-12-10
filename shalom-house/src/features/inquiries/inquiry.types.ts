import type { ObjectId } from "mongodb";

export const inquiryKinds = ["general", "visit", "volunteer", "donation", "donation_receipt"] as const;
export type InquiryKind = (typeof inquiryKinds)[number];
export const inquiryKindLabels = {
  general: "일반 문의",
  visit: "방문 문의",
  volunteer: "자원봉사 문의",
  donation: "후원 문의",
  donation_receipt: "후원금 영수증·내역 문의",
} satisfies Record<InquiryKind, string>;
export const inquiryStatuses = ["received", "in_review", "contacted", "completed", "archived"] as const;
export type InquiryStatus = (typeof inquiryStatuses)[number];
export const inquiryStatusLabels = {
  received: "접수됨",
  in_review: "확인 중",
  contacted: "연락 완료",
  completed: "처리 완료",
  archived: "보관",
} satisfies Record<InquiryStatus, string>;
export const inquiryRetentionDays = 365;
export const inquiryPrivacyConsentVersion = "inquiry-2026-09-01-v1" as const;
export const inquiryContactMethods = ["phone", "email"] as const;
export type InquiryContactMethod = (typeof inquiryContactMethods)[number];
export const inquiryContactMethodLabels = { phone: "전화", email: "이메일" };
export const inquiryContactResults = {
  phone: ["call_completed", "no_answer", "follow_up"],
  email: ["email_sent", "send_failed", "follow_up"],
} as const;
export type InquiryContactResult = (typeof inquiryContactResults)[InquiryContactMethod][number];
export const inquiryContactResultLabels = {
  call_completed: "통화 완료",
  no_answer: "부재중",
  email_sent: "이메일 답변 발송",
  send_failed: "발송 실패",
  follow_up: "추가 연락 필요",
} satisfies Record<InquiryContactResult, string>;
export const inquiryContactRecordLimit = 100;
export const inquiryContactNoteMaxLength = 2000;

export type InquiryContactRecord = {
  id: string;
  requestId: string;
  method: InquiryContactMethod;
  result: InquiryContactResult;
  note: string;
  adminId: string;
  adminName: string;
  createdAt: Date;
};
export type AdminInquiryContactRecord = Pick<InquiryContactRecord, "id" | "method" | "result" | "note" | "adminName"> & {
  createdAt: string;
};

export function isInquiryContactMethod(value: unknown): value is InquiryContactMethod {
  return inquiryContactMethods.some((method) => method === value);
}

export function isInquiryContactResult(method: InquiryContactMethod, value: unknown): value is InquiryContactResult {
  return inquiryContactResults[method].some((result) => result === value);
}

export function requiresInquiryContactNote(result: unknown): boolean {
  return result === "call_completed" || result === "email_sent";
}

export type InquiryDocument = {
  _id: ObjectId;
  reference: string;
  kind: InquiryKind;
  status: InquiryStatus;
  name: string;
  phone: string;
  email: string;
  message: string;
  privacyConsentVersion: typeof inquiryPrivacyConsentVersion;
  privacyConsentedAt: Date;
  internalNote: string;
  contactHistory?: InquiryContactRecord[];
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
  archivedAt: Date | null;
  deleteAfter: Date | null;
};
export function isInquiryKind(value: unknown): value is InquiryKind {
  return typeof value === "string" && inquiryKinds.some((candidate) => candidate === value);
}
export function isInquiryStatus(value: unknown): value is InquiryStatus {
  return typeof value === "string" && inquiryStatuses.some((candidate) => candidate === value);
}
export function isValidInquiryDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}
export function isInquiryReference(value: unknown): value is string {
  return typeof value === "string" && /^INQ-[A-Z0-9]{12}$/.test(value);
}
