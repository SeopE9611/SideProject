import { inquiryKinds, inquiryStatuses, type InquiryKind, type InquiryStatus } from "./inquiry.types";
type Errors = Record<string, string>;
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const forbidden = /<[^>]*>|[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
export const inquiryNameMaxLength = 80;
export const inquiryPhoneMaxLength = 12;
export const inquiryEmailMaxLength = 254;
export const inquiryMessageMinLength = 10;
export const inquiryMessageMaxLength = 2000;

const namePattern = /^(?:\p{L}\p{M}*)+(?:[ \p{Zs}'’·・‐-]+(?:\p{L}\p{M}*)+)*$/u;
const incompleteHangul = /[\u1100-\u11FF\u3130-\u318F\uA960-\uA97F\uD7B0-\uD7FF\uFFA0-\uFFDC]/u;
const phonePattern = /^(?:(?:010|070)[0-9]{8}|02[0-9]{7,8}|0(?:3[1-3]|4[1-4]|5[1-5]|6[1-4])[0-9]{7,8}|050[0-9]{8,9}|1[4568][0-9]{6})$/;
const emailPattern = /^[a-z0-9!#$%&'*+/=?^_{}|~\x60-]+(?:\.[a-z0-9!#$%&'*+/=?^_{}|~\x60-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/i;
export function isPublicInquiryPhone(phone: string): boolean {
  return phone.length <= inquiryPhoneMaxLength && !/[^0-9]/.test(phone) && phonePattern.test(phone);
}

export function isPublicInquiryEmail(email: string): boolean {
  return email.length <= inquiryEmailMaxLength && emailPattern.test(email) && email.indexOf("@") <= 64;
}

export function validatePublicInquiryInput(raw: unknown) {
  const keys = ["kind", "name", "phone", "email", "message", "privacyConsent", "website"];
  const e: Errors = {};
  if (!object(raw) || Object.keys(raw).some((k) => !keys.includes(k)))
    return { ok: false as const, fieldErrors: { form: "허용되지 않은 입력입니다." } };
  const kind = typeof raw.kind === "string" ? raw.kind.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim().normalize("NFC") : "";
  const phone = typeof raw.phone === "string" ? raw.phone : "";
  const email = typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "";
  const message = typeof raw.message === "string" ? raw.message.trim() : "";
  const website = typeof raw.website === "string" ? raw.website.trim() : "";
  if (!inquiryKinds.includes(kind as InquiryKind)) e.kind = "문의 종류를 선택해 주세요.";
  if (!name || name.length > inquiryNameMaxLength)
    e.name = "이름은 1~" + inquiryNameMaxLength + "자로 입력해 주세요.";
  else if (typeof raw.name === "string" && (/\p{Cc}/u.test(raw.name) || incompleteHangul.test(name) || !namePattern.test(name)))
    e.name = "이름은 완성된 글자로 입력해 주세요. 공백, 하이픈, 아포스트로피, 가운뎃점은 사용할 수 있습니다.";
  if (
    (raw.phone !== undefined && typeof raw.phone !== "string") ||
    (phone && !isPublicInquiryPhone(phone))
  )
    e.phone = "국내 전화번호의 식별번호와 자릿수를 확인해 주세요. 하이픈 없이 숫자만 입력해 주세요.";
  if (
    (raw.email !== undefined && typeof raw.email !== "string") ||
    (email && !isPublicInquiryEmail(email))
  )
    e.email = "이메일을 이름@example.com 형식으로 입력해 주세요.";
  if (!phone && !email && !e.phone && !e.email) e.contact = "전화번호 또는 이메일 중 하나 이상 입력해 주세요.";
  if (message.length < inquiryMessageMinLength || message.length > inquiryMessageMaxLength)
    e.message = "문의 내용은 " + inquiryMessageMinLength + "~" + inquiryMessageMaxLength + "자로 입력해 주세요.";
  else if (forbidden.test(message) || /[\r\t]/.test(message))
    e.message = "문의 내용은 HTML 태그나 제어문자 없이 입력해 주세요.";
  if (raw.privacyConsent !== true) e.privacyConsent = "개인정보 수집·이용 동의가 필요합니다.";
  return Object.keys(e).length
    ? { ok: false as const, fieldErrors: e }
    : {
        ok: true as const,
        value: { kind: kind as InquiryKind, name, phone, email, message, privacyConsent: true as const, website },
      };
}
export function validateAdminInquiryUpdate(raw: unknown) {
  const e: Errors = {};
  const keys = ["expectedUpdatedAt", "updateConfirmed", "status", "internalNote"];
  if (!object(raw) || Object.keys(raw).some((k) => !keys.includes(k)))
    return { ok: false as const, fieldErrors: { form: "허용되지 않은 입력입니다." } };
  const status = typeof raw.status === "string" ? raw.status : "";
  const note = typeof raw.internalNote === "string" ? raw.internalNote.trim() : "";
  let expected: Date | undefined;
  if (!inquiryStatuses.includes(status as InquiryStatus)) e.status = "처리 상태를 선택해 주세요.";
  if (note.length > 2000 || forbidden.test(note) || /[\r\t]/.test(note))
    e.internalNote = "내부 메모는 2000자 이내의 평문으로 입력해 주세요.";
  if (typeof raw.expectedUpdatedAt !== "string") e.expectedUpdatedAt = "수정 시각이 유효하지 않습니다.";
  else {
    const candidate = new Date(raw.expectedUpdatedAt);
    if (Number.isNaN(candidate.getTime()) || candidate.toISOString() !== raw.expectedUpdatedAt)
      e.expectedUpdatedAt = "수정 시각이 유효하지 않습니다.";
    else expected = candidate;
  }
  if (raw.updateConfirmed !== true) e.updateConfirmed = "처리 내용을 확인해 주세요.";
  return Object.keys(e).length || !expected
    ? { ok: false as const, fieldErrors: e }
    : {
        ok: true as const,
        value: {
          expectedUpdatedAt: expected,
          updateConfirmed: true as const,
          status: status as InquiryStatus,
          internalNote: note,
        },
      };
}
