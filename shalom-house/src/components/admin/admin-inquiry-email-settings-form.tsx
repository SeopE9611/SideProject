"use client";

import { useAdminFormRequest } from "./use-admin-form-request";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  inquiryEmailSettingLabels,
  inquiryEmailSettingsPath,
  inquiryEmailSettingsSavedPath,
  inquirySenderNameMaxLength,
  validateInquiryEmailSettingsSave,
  type InquiryEmailSettings,
} from "@/features/inquiries/inquiry-email-settings";
import { inquiryEmailMaxLength } from "@/features/inquiries/inquiry.validation";
import { useAdminUnsavedChangesGuard } from "@/lib/use-admin-unsaved-changes-guard";

const textFields = ["senderName", "officialEmail", "replyToEmail"] as const;
const inputClass = "min-h-11 w-full min-w-0 rounded-control border border-border-strong bg-background px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";

type SaveResponse = { ok?: boolean; error?: string; fieldErrors?: Record<string, string>; redirectTo?: string };

export function AdminInquiryEmailSettingsForm({ initialContent, expectedUpdatedAt, preview = false }: {
  initialContent: InquiryEmailSettings;
  expectedUpdatedAt: string | null;
  preview?: boolean;
}) {
  const { request, notice } = useAdminFormRequest();
  const [content, setContent] = useState(initialContent);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const { navigateAfterSave } = useAdminUnsavedChangesGuard(!preview &&
    (textFields.some((key) => content[key] !== initialContent[key]) || content.enabled !== initialContent.enabled));

  function update<K extends keyof InquiryEmailSettings>(key: K, value: InquiryEmailSettings[K]) {
    setContent((current) => ({ ...current, [key]: value }));
    setConfirmed(false);
    setErrors({});
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (preview || busy || !confirmed) return;
    const payload = { content, expectedUpdatedAt, saveConfirmed: confirmed };
    const validation = validateInquiryEmailSettingsSave(payload);
    if (!validation.ok) {
      setErrors(validation.fieldErrors);
      setMessage("확인이 필요한 입력 항목을 수정해 주세요.");
      return;
    }

    setBusy(true);
    setErrors({});
    setMessage("");
    try {
      const response = await request("/api" + inquiryEmailSettingsPath, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response) return;
      const body: SaveResponse | null = await response.json().catch(() => null);
      if (response.ok && body?.ok === true && body.redirectTo === inquiryEmailSettingsSavedPath) {
        navigateAfterSave(() => location.assign(inquiryEmailSettingsSavedPath));
        return;
      }
      setErrors(body?.fieldErrors ?? {});
      setMessage(body?.error === "edit_conflict"
        ? "다른 관리자가 먼저 수정했습니다. 입력 내용을 보관한 뒤 페이지를 새로고침해 주세요."
        : body?.error === "validation"
          ? "확인이 필요한 입력 항목을 수정해 주세요."
          : body?.error === "forbidden"
            ? "문의 답변 이메일 설정을 저장할 권한이 없습니다."
            : "문의 답변 이메일 설정을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } catch {
      setMessage("네트워크 연결을 확인한 뒤 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate aria-busy={busy} className="max-w-4xl space-y-5">
      {notice}
      <fieldset disabled={busy} className="min-w-0 space-y-5">
        <legend className="sr-only">문의 답변 이메일 설정</legend>
        {textFields.map((key) => {
          const id = "inquiry-email-" + key;
          const error = errors[key];
          const isName = key === "senderName";
          const help = key === "replyToEmail" ? "비워 두면 발송 연동 이후 공식 이메일 주소를 회신 주소로 사용합니다." :
            key === "officialEmail" ? "이메일 답변 사용을 설정할 때 필요한 기관 이메일 주소입니다." : undefined;
          return (
            <div key={key} className="grid gap-2">
              <label className="font-semibold" htmlFor={id}>{inquiryEmailSettingLabels[key]}{isName ? " (필수)" : ""}</label>
              <input
                id={id}
                type={isName ? "text" : "email"}
                autoComplete={isName ? "organization" : "email"}
                required={isName}
                maxLength={isName ? inquirySenderNameMaxLength : inquiryEmailMaxLength}
                value={content[key]}
                onChange={(event) => update(key, event.target.value)}
                aria-invalid={error ? true : undefined}
                aria-describedby={[help && id + "-help", error && id + "-error"].filter(Boolean).join(" ") || undefined}
                className={inputClass}
              />
              {help ? <p id={id + "-help"} className="text-small text-muted-foreground">{help}</p> : null}
              {error ? <p id={id + "-error"} role="alert" className="text-small text-danger">{error}</p> : null}
            </div>
          );
        })}
        <div>
          <label className="flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              checked={content.enabled}
              onChange={(event) => update("enabled", event.target.checked)}
              aria-invalid={errors.enabled ? true : undefined}
              aria-describedby={errors.enabled ? "inquiry-email-enabled-error" : undefined}
              className="size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2"
            />
            {inquiryEmailSettingLabels.enabled}
          </label>
          {errors.enabled ? <p id="inquiry-email-enabled-error" role="alert" className="text-small text-danger">{errors.enabled}</p> : null}
        </div>
        <div className="border-l-4 border-warning bg-warning-soft p-4">
          <label className="flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              aria-invalid={errors.saveConfirmed ? true : undefined}
              aria-describedby={errors.saveConfirmed ? "inquiry-email-confirm-error" : undefined}
              className="size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2"
            />
            입력한 이메일 설정을 확인했습니다.
          </label>
          {errors.saveConfirmed ? <p id="inquiry-email-confirm-error" role="alert" className="text-small text-danger">{errors.saveConfirmed}</p> : null}
        </div>
      </fieldset>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
        <p id="inquiry-email-save-help" className="text-small text-muted-foreground" aria-live="polite">
          {preview ? "디자인 미리보기에서는 저장할 수 없습니다." : busy ? "문의 답변 이메일 설정을 저장하고 있습니다." :
            !confirmed ? "확인란을 선택하면 변경 사항을 저장할 수 있습니다." : ""}
        </p>
        <Button type="submit" disabled={preview || !confirmed || busy} aria-describedby="inquiry-email-save-help" className="shrink-0">
          {busy ? "저장 중…" : "변경 사항 저장"}
        </Button>
      </div>
      {message ? (
        <div role="alert" className="border-l-4 border-danger bg-danger-soft p-4 text-danger">
          <p>{message}</p>
          {errors.form ? <p>{errors.form}</p> : null}
          {errors.expectedUpdatedAt ? <p>{errors.expectedUpdatedAt}</p> : null}
        </div>
      ) : null}
    </form>
  );
}
