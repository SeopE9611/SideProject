"use client";

import { useAdminFormRequest } from "./use-admin-form-request";
import { formatAdminFileSize } from "@/lib/admin-file-size";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { AdminStickyFormActions } from "./admin-sticky-form-actions";
import { useRouter } from "next/navigation";
import { convertImageToWebp, type ConvertedWebpImage } from "@/lib/client-image-conversion";
import { useAdminFormDirtyGuard } from "@/lib/use-admin-unsaved-changes-guard";
type Values = {
  slug: string;
  title: string;
  category: string;
  description: string;
  altText: string;
  activityDate: string;
  subjectPresence: string;
  consentStatus: string;
  consentCheckedOn: string;
  consentReferenceCode: string;
  displayStartOn: string;
  displayEndOn: string;
};
type Props =
  | { mode: "create" }
  | {
      mode: "edit";
      galleryItemId: string;
      expectedUpdatedAt: string;
      initialValue: Values;
    };
type GalleryFormResponse = {
  redirectTo?: string;
  error?: string;
  fieldErrors?: Record<string, string>;
};
const empty: Values = {
  slug: "",
  title: "",
  category: "",
  description: "",
  altText: "",
  activityDate: "",
  subjectPresence: "none",
  consentStatus: "not_required",
  consentCheckedOn: "",
  consentReferenceCode: "",
  displayStartOn: "",
  displayEndOn: "",
};
const fields: [keyof Values, string, string][] = [
  ["slug", "공개 주소 식별자", "text"],
  ["title", "제목", "text"],
  ["category", "분류", "text"],
  ["activityDate", "활동일", "date"],
  ["description", "설명", "textarea"],
  ["altText", "대체 텍스트", "textarea"],
  ["consentCheckedOn", "동의 확인일", "date"],
  ["consentReferenceCode", "동의 참조 코드", "text"],
  ["displayStartOn", "게시 시작일", "date"],
  ["displayEndOn", "게시 종료일", "date"],
];
export function AdminGalleryDraftForm(props: Props) {
  const { request, notice, submitting } = useAdminFormRequest();
  const router = useRouter(),
    previewRef = useRef<string | null>(null);
  const { markDirty, navigateAfterSave } = useAdminFormDirtyGuard();
  const [preview, setPreview] = useState<string | null>(null),
    [converted, setConverted] = useState<ConvertedWebpImage | null>(null),
    [status, setStatus] = useState(""),
    [conversionError, setConversionError] = useState(""),
    [formError, setFormError] = useState(""),
    [fieldErrors, setFieldErrors] = useState<Record<string, string>>({}),
    [busy, setBusy] = useState(false),
    [alt, setAlt] = useState(props.mode === "edit" ? props.initialValue.altText : "");
  const initial = props.mode === "edit" ? props.initialValue : empty;
  useEffect(
    () => () => {
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    },
    [],
  );
  async function choose(file: File | undefined) {
    setConversionError("");
    setConverted(null);
    if (!file) return;
    setStatus("이미지를 WebP로 변환하고 있습니다.");
    try {
      const result = await convertImageToWebp(file);
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      previewRef.current = URL.createObjectURL(result.blob);
      setPreview(previewRef.current);
      setConverted(result);
      setStatus("WebP 변환을 완료했습니다.");
    } catch (error) {
      setStatus("");
      setConversionError(
        error instanceof Error && error.message === "unsupported_media_type"
          ? "JPEG, PNG 또는 WebP 이미지만 선택해 주세요."
          : "이미지를 변환할 수 없습니다. 다른 이미지를 선택해 주세요.",
      );
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting.current) return;
    if (busy) return;
    const fd = new FormData(e.currentTarget),
      metadata = Object.fromEntries(fd.entries());
    submitting.current = true;
    setBusy(true);
    setFormError("");
    setFieldErrors({});
    try {
      let response;
      if (props.mode === "create") {
        if (!converted) {
          setFormError("이미지를 선택하고 변환을 완료해 주세요.");
          return;
        }
        const body = new FormData();
        body.set("image", new File([converted.blob], "image.webp", { type: "image/webp" }));
        body.set(
          "metadata",
          JSON.stringify({
            ...metadata,
            originalFileName: converted.originalName,
            contentSafetyConfirmed: fd.get("contentSafetyConfirmed") === "on",
          }),
        );
        response = await request("/api/admin/gallery", {
          method: "POST",
          body,
          credentials: "same-origin",
        });
      } else {
        response = await request(`/api/admin/gallery/${props.galleryItemId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            ...metadata,
            contentSafetyConfirmed: fd.get("contentSafetyConfirmed") === "on",
            expectedUpdatedAt: props.expectedUpdatedAt,
          }),
        });
      }
      if (!response) return;
      const result = (await response.json().catch(() => null)) as GalleryFormResponse | null;
      const redirectTo = result?.redirectTo;
      if (response.ok && redirectTo) {
        navigateAfterSave(() => {
          router.push(redirectTo);
          router.refresh();
        });
        return;
      }
      setFieldErrors(result?.fieldErrors ?? {});
      setFormError(
        result?.error === "edit_conflict"
          ? "다른 관리자가 먼저 수정했습니다. 입력 내용을 보관한 뒤 페이지를 새로고침해 주세요."
          : result?.error === "not_found"
            ? "수정할 활동사진을 찾을 수 없습니다."
            : result?.error === "not_editable"
              ? "현재 게시 상태에서는 내용을 수정할 수 없습니다."
              : result?.fieldErrors
                ? "입력 내용과 이미지 조건을 확인해 주세요."
                : "활동사진을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.",
      );
    } catch {
      setFormError("네트워크 연결을 확인한 뒤 다시 시도해 주세요.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  const controlClass =
    "w-full min-w-0 rounded-control border border-border-strong bg-background px-3 py-2 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";
  return (
    <form onChangeCapture={markDirty} onSubmit={submit} className="max-w-4xl space-y-6" aria-busy={busy || undefined}>
      {notice}
      <fieldset disabled={busy} className="min-w-0 space-y-6">
      {formError ? (
        <p role="alert" className="border-l-4 border-danger bg-danger-soft p-4 font-semibold text-danger">
          {formError}
        </p>
      ) : null}
      {props.mode === "create" ? (
        <div className="grid gap-2 border-b border-border pb-6">
          <label htmlFor="gallery-image" className="font-semibold">
            이미지 <span className="text-danger">*</span>
          </label>
          <input
            id="gallery-image"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            required
            onChange={(e) => void choose(e.target.files?.[0])}
            aria-invalid={Boolean(fieldErrors.image) || undefined}
            aria-describedby={`gallery-image-help gallery-image-status${fieldErrors.image ? " gallery-image-error" : ""}`}
            className={`min-h-11 ${controlClass}`}
          />
          <p id="gallery-image-help" className="text-small text-muted-foreground">
            JPEG, PNG, WebP 사진을 선택할 수 있습니다. 선택한 사진은 WebP로 변환되며, 변환된 사진의 긴 변은 최대 1920px입니다.
          </p>
          <p id="gallery-image-status" role="status" className="text-small text-muted-foreground">
            {status}
          </p>
          {conversionError ? (
            <p role="alert" className="text-small font-semibold text-danger">
              {conversionError}
            </p>
          ) : null}
          {fieldErrors.image ? (
            <p id="gallery-image-error" role="alert" className="text-small font-semibold text-danger">
              {fieldErrors.image}
            </p>
          ) : null}
          {converted ? (
            <dl className="text-small">
              <dt>원본 파일명</dt>
              <dd className="break-all">{converted.originalName}</dd>
              <dt>원본 용량</dt>
              <dd>{formatAdminFileSize(converted.originalSize)}</dd>
              <dt>변환 결과</dt>
              <dd>
                {formatAdminFileSize(converted.blob.size)} · {converted.width}×{converted.height}
              </dd>
            </dl>
          ) : null}
          {preview ? (
            <img src={preview} alt={alt} className="h-auto max-h-96 max-w-full rounded-card object-contain" />
          ) : null}
        </div>
      ) : (
        <p className="border-l-4 border-warning bg-warning-soft p-4 font-semibold">
          이번 단계에서는 이미지 교체를 지원하지 않습니다.
          <br />
          다른 이미지를 사용해야 하면 새 활동사진 초안을 등록해 주세요.
        </p>
      )}
      {fields.map(([name, label, kind]) => {
        const optional = ["consentCheckedOn", "consentReferenceCode", "displayStartOn", "displayEndOn"].includes(name);
        const maxLength =
          name === "slug"
            ? 80
            : name === "title"
              ? 100
              : name === "category"
                ? 40
                : name === "description"
                  ? 500
                  : name === "altText"
                    ? 300
                    : name === "consentReferenceCode"
                      ? 80
                      : undefined;
        return (
          <div key={name} className="grid gap-2 border-b border-border pb-6">
            <label htmlFor={`gallery-${name}`} className="font-semibold">
              {label}
              {optional ? " (선택)" : <span className="ml-1 text-danger">*</span>}
            </label>
            {kind === "textarea" ? (
              <textarea
                id={`gallery-${name}`}
                name={name}
                rows={4}
                required={!optional}
                maxLength={maxLength}
                defaultValue={initial[name]}
                aria-invalid={Boolean(fieldErrors[name]) || undefined}
                aria-describedby={
                  name === "altText"
                    ? `gallery-altText-help${fieldErrors[name] ? ` gallery-${name}-error` : ""}`
                    : fieldErrors[name]
                      ? `gallery-${name}-error`
                      : undefined
                }
                onChange={name === "altText" ? (e) => setAlt(e.target.value) : undefined}
                className={controlClass}
              />
            ) : (
              <input
                id={`gallery-${name}`}
                name={name}
                type={kind}
                required={!optional}
                maxLength={maxLength}
                pattern={
                  name === "slug"
                    ? "[a-z0-9]+(?:-[a-z0-9]+)*"
                    : name === "consentReferenceCode"
                      ? "[A-Za-z0-9_-]+"
                      : undefined
                }
                defaultValue={initial[name]}
                aria-invalid={Boolean(fieldErrors[name]) || undefined}
                aria-describedby={fieldErrors[name] ? `gallery-${name}-error` : undefined}
                className={`min-h-11 ${controlClass}`}
              />
            )}{" "}
            {name === "altText" ? (
              <p id="gallery-altText-help" className="text-small text-muted-foreground">
                이름, 나이, 장애·건강 정보나 개인을 추정할 상세 위치 없이 핵심 장면을 설명해 주세요.
              </p>
            ) : null}
            {fieldErrors[name] ? (
              <p id={`gallery-${name}-error`} role="alert" className="text-small font-semibold text-danger">
                {fieldErrors[name]}
              </p>
            ) : null}
          </div>
        );
      })}
      <div className="grid gap-2 border-b border-border pb-6">
        <label htmlFor="gallery-subjectPresence" className="font-semibold">
          사진 속 인물 상태
        </label>
        <select
          id="gallery-subjectPresence"
          name="subjectPresence"
          defaultValue={initial.subjectPresence}
          className={`min-h-11 ${controlClass}`}
          aria-invalid={Boolean(fieldErrors.subjectPresence) || undefined}
          aria-describedby={fieldErrors.subjectPresence ? "gallery-subjectPresence-error" : undefined}
        >
          <option value="none">인물 없음</option>
          <option value="non_identifiable">개인 식별 불가</option>
          <option value="identifiable">개인 식별 가능</option>
        </select>
        {fieldErrors.subjectPresence ? (
          <p id="gallery-subjectPresence-error" role="alert" className="text-small font-semibold text-danger">
            {fieldErrors.subjectPresence}
          </p>
        ) : null}
      </div>
      <div className="grid gap-2 border-b border-border pb-6">
        <label htmlFor="gallery-consentStatus" className="font-semibold">
          공개 동의 상태
        </label>
        <select
          id="gallery-consentStatus"
          name="consentStatus"
          defaultValue={initial.consentStatus}
          className={`min-h-11 ${controlClass}`}
          aria-invalid={Boolean(fieldErrors.consentStatus) || undefined}
          aria-describedby={fieldErrors.consentStatus ? "gallery-consentStatus-error" : undefined}
        >
          <option value="not_required">별도 동의 불필요</option>
          <option value="pending">동의 확인 중</option>
          <option value="confirmed">공개 동의 확인</option>
        </select>
        {fieldErrors.consentStatus ? (
          <p id="gallery-consentStatus-error" role="alert" className="text-small font-semibold text-danger">
            {fieldErrors.consentStatus}
          </p>
        ) : null}
      </div>
      <div className="grid gap-2">
        <div className="flex items-start gap-3 border-l-4 border-warning bg-warning-soft p-4">
          <input
            id="gallery-safety"
            name="contentSafetyConfirmed"
            data-unsaved-ignore
            type="checkbox"
            required
            aria-invalid={Boolean(fieldErrors.contentSafetyConfirmed) || undefined}
            aria-describedby={fieldErrors.contentSafetyConfirmed ? "gallery-contentSafetyConfirmed-error" : undefined}
            className="mt-1 size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          />
          <label htmlFor="gallery-safety" className="text-small leading-relaxed">
            얼굴·이름표·문서·주소·차량번호와 개인정보·민감정보를 확인했고 공개 권한 없는 내용이 없음을
            확인했습니다.
          </label>
        </div>
        {fieldErrors.contentSafetyConfirmed ? (
          <p
            id="gallery-contentSafetyConfirmed-error"
            role="alert"
            className="text-small font-semibold text-danger"
          >
            {fieldErrors.contentSafetyConfirmed}
          </p>
        ) : null}
      </div>
      </fieldset>
      <AdminStickyFormActions cancelHref={props.mode === "create" ? "/admin/gallery" : `/admin/gallery/${props.galleryItemId}`}>
        <Button type="submit" disabled={busy}>
          {busy ? "저장 중…" : props.mode === "create" ? "초안 저장" : "변경 사항 저장"}
        </Button>
      </AdminStickyFormActions>
    </form>
  );
}
