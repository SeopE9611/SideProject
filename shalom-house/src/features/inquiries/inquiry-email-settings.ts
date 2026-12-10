import { inquiryEmailMaxLength, isPublicInquiryEmail } from "./inquiry.validation";

export const inquiryEmailSettingsPath = "/admin/site-content/inquiry-email-settings";
export const inquiryEmailSettingsSavedPath = inquiryEmailSettingsPath + "?saved=1";
export const inquirySenderNameMaxLength = 80;

export const inquiryEmailSettingLabels = {
  senderName: "발신자 표시 이름",
  officialEmail: "공식 이메일 주소",
  replyToEmail: "회신 이메일 주소",
  enabled: "이메일 답변 사용",
} as const;

export type InquiryEmailSettings = {
  senderName: string;
  officialEmail: string;
  replyToEmail: string;
  enabled: boolean;
};

export const defaultInquiryEmailSettings: InquiryEmailSettings = {
  senderName: "샬롬의집",
  officialEmail: "",
  replyToEmail: "",
  enabled: false,
};

const hasControl = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateInquiryEmailSettings(raw: unknown) {
  if (!isObject(raw) || Object.keys(raw).some((key) => !Object.hasOwn(inquiryEmailSettingLabels, key))) {
    return { ok: false as const, fieldErrors: { form: "허용되지 않은 설정 항목입니다." } };
  }

  const fieldErrors: Record<string, string> = {};
  const senderName = typeof raw.senderName === "string" ? raw.senderName.trim() : "";
  if (!senderName || senderName.length > inquirySenderNameMaxLength || /[<>]/.test(senderName) ||
      (typeof raw.senderName === "string" && hasControl.test(raw.senderName))) {
    fieldErrors.senderName = "발신자 표시 이름은 태그나 제어문자 없이 1~80자로 입력해 주세요.";
  }

  function readEmail(key: "officialEmail" | "replyToEmail", value: unknown) {
    const email = typeof value === "string" ? value.trim() : "";
    if (typeof value !== "string" || hasControl.test(value) ||
        (email && (email.length > inquiryEmailMaxLength || !isPublicInquiryEmail(email)))) {
      fieldErrors[key] = "올바른 이메일 주소 한 개를 입력해 주세요.";
    }
    return email;
  }

  const officialEmail = readEmail("officialEmail", raw.officialEmail);
  const replyToEmail = readEmail("replyToEmail", raw.replyToEmail);
  if (typeof raw.enabled !== "boolean") fieldErrors.enabled = "이메일 답변 사용 설정을 확인해 주세요.";
  if (raw.enabled === true && !officialEmail && !fieldErrors.officialEmail) {
    fieldErrors.officialEmail = "이메일 답변을 사용하려면 공식 이메일 주소가 필요합니다.";
  }

  return Object.keys(fieldErrors).length
    ? { ok: false as const, fieldErrors }
    : { ok: true as const, value: { senderName, officialEmail, replyToEmail, enabled: raw.enabled === true } };
}

export function validateInquiryEmailSettingsSave(raw: unknown) {
  if (!isObject(raw) || Object.keys(raw).some((key) => !["content", "expectedUpdatedAt", "saveConfirmed"].includes(key))) {
    return { ok: false as const, fieldErrors: { form: "허용되지 않은 입력입니다." } };
  }
  const settings = validateInquiryEmailSettings(raw.content);
  const fieldErrors: Record<string, string> = settings.ok ? {} : { ...settings.fieldErrors };
  const version = raw.expectedUpdatedAt;
  const expectedUpdatedAt = typeof version === "string" ? new Date(version) : null;
  if (version !== null && (!expectedUpdatedAt || Number.isNaN(expectedUpdatedAt.getTime()) || expectedUpdatedAt.toISOString() !== version)) {
    fieldErrors.expectedUpdatedAt = "설정 수정 시각이 유효하지 않습니다. 새로고침 후 다시 확인해 주세요.";
  }
  if (raw.saveConfirmed !== true) fieldErrors.saveConfirmed = "저장 전 설정을 확인해 주세요.";

  return !settings.ok || Object.keys(fieldErrors).length
    ? { ok: false as const, fieldErrors }
    : { ok: true as const, value: { content: settings.value, expectedUpdatedAt } };
}
