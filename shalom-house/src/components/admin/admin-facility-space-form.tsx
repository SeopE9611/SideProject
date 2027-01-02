"use client";

import { useAdminFormRequest } from "./use-admin-form-request";
import { formatAdminFileSize } from "@/lib/admin-file-size";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { formatAdminDate } from "@/lib/format-admin-date";
import { isSpaceImageKind, spaceImageKindLabel, type SpaceImageKind, type FacilitySpaceInput } from "@/features/facility-spaces/facility-space.types";
import {
  validateFacilitySpaceInput,
  type FacilitySpaceFieldErrors,
} from "@/features/facility-spaces/facility-space.validation";
import { convertImageToWebp, type ConvertedWebpImage } from "@/lib/client-image-conversion";
import { useAdminUnsavedChangesGuard } from "@/lib/use-admin-unsaved-changes-guard";

export type AdminFacilitySpaceMediaView = {
  src: string;
  altText: string;
  width: number;
  height: number;
  kind?: SpaceImageKind;
  checkedAt?: string;
};
export type AdminFacilitySpaceFormProps = {
  mode: "create" | "edit";
  id?: string;
  expectedUpdatedAt: string | null;
  initialSpace: FacilitySpaceInput;
  initialMedia: AdminFacilitySpaceMediaView | null;
};
type SaveResponse = {
  id?: string;
  updatedAt?: string;
  redirectTo?: string;
  error?: string;
  fieldErrors?: FacilitySpaceFieldErrors;
};
type MediaResponse = { cleanupPending?: boolean; updatedAt?: string; mediaUrl?: string; error?: string };

const mediaErrorMessage = (error?: string) =>
  error === "photo_confirmation" ? "사진의 안전 여부와 즉시 공개 여부를 다시 확인해 주세요." :
  error === "validation"
    ? "사진과 대체 텍스트를 확인해 주세요."
    : error === "edit_conflict"
      ? "다른 관리자가 먼저 수정했습니다. 새로고침 후 다시 확인해 주세요."
      : error === "media_not_found"
        ? "현재 사진이 이미 제거되었습니다. 새로고침 후 다시 확인해 주세요."
        : error === "payload_too_large"
          ? "사진 용량이 허용 범위를 초과했습니다. 변환 결과가 3MB 이하인지 확인해 주세요."
          : error === "unsupported_media_type"
            ? "이미지 변환과 파일 조건을 확인해 주세요."
            : "사진을 저장할 수 없습니다. 잠시 후 다시 시도해 주세요.";

const safetyText = "입소자·직원·보호자 등 인물, 이름표·명찰, 개인 이름이 있는 문서, 전화번호·연락처, 차량번호, 건강·장애 정보, 개인별 생활기록, 상세 출입 경로, 비밀번호와 시설 보안 정보가 보이지 않음을 확인했습니다.";

function KindSelect({ label, value, onChange }: {
  label: string; value: string; onChange: (kind: string) => void;
}) {
  return (
    <label className="grid min-w-0 gap-2 font-semibold">
      {label}
      <select className="min-h-11 w-full min-w-0 rounded-control border border-border-strong bg-background px-3"
        value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">사진 성격 선택</option>
        <option value="actual">실제 공간 사진</option>
        <option value="staged">연출 이미지</option>
      </select>
    </label>
  );
}

export function AdminFacilitySpaceForm({
  mode,
  id,
  expectedUpdatedAt,
  initialSpace,
  initialMedia,
}: AdminFacilitySpaceFormProps) {
  const { request, notice } = useAdminFormRequest();
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const selection = useRef(0);
  const [converting, setConverting] = useState(false);
  const [kind, setKind] = useState("");
  const [storedKind, setStoredKind] = useState<string>(initialMedia?.kind ?? "");
  const [storedChecked, setStoredChecked] = useState(false);
  const [publishChecked, setPublishChecked] = useState(false);
  const previewRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [space, setSpace] = useState(initialSpace);
  const [version, setVersion] = useState(expectedUpdatedAt);
  const [currentMedia, setCurrentMedia] = useState(initialMedia);
  const [converted, setConverted] = useState<ConvertedWebpImage | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [altText, setAltText] = useState("");
  const [mediaConfirmed, setMediaConfirmed] = useState(false);
  const [removeConfirmed, setRemoveConfirmed] = useState(false);
  const [mediaStatus, setMediaStatus] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [errors, setErrors] = useState<FacilitySpaceFieldErrors>({});
  const [message, setMessage] = useState("");
  const [recoveryHref, setRecoveryHref] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mediaBusy, setMediaBusy] = useState(false);
  const published = initialSpace.publicationStatus === "published";
  const exposingPhoto = !!currentMedia && !published && space.publicationStatus === "published";
  const reviewingPhoto = !!currentMedia && (exposingPhoto || storedKind !== (currentMedia.kind ?? ""));
  const locked = busy || mediaBusy;
  const { navigateAfterSave } = useAdminUnsavedChangesGuard(
    JSON.stringify(space) !== JSON.stringify(initialSpace) || converted !== null || altText !== "" || reviewingPhoto,
  );
  const cancelImageSelection = useCallback(() => {
    selection.current++;
    setKind("");
    setConverting(false);
    setConverted(null);
    setPreview(null);
    setAltText("");
    setMediaConfirmed(false);
    setMediaStatus("");
    setMediaError("");
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = null;
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, []);

  useEffect(() => {
    const input = fileInputRef.current;
    input?.addEventListener("cancel", cancelImageSelection);
    return () => {
      input?.removeEventListener("cancel", cancelImageSelection);
      selection.current++;
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    };
  }, [cancelImageSelection]);
  const set = <K extends keyof FacilitySpaceInput>(key: K, value: FacilitySpaceInput[K]) =>
    setSpace((current) => ({ ...current, [key]: value }));

  async function chooseImage(file: File | undefined) {
    dialog.current?.close();
    const token = ++selection.current;
    setConverting(!!file);
    setKind("");
    setAltText("");
    setRemoveConfirmed(false);
    setMediaError("");
    setMediaStatus("");
    setConverted(null);
    setMediaConfirmed(false);
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = null;
    setPreview(null);
    if (!file) return;
    setMediaStatus("이미지를 WebP로 변환하고 있습니다.");
    try {
      const result = await convertImageToWebp(file);
      if (token !== selection.current) return;
      setConverting(false);
      previewRef.current = URL.createObjectURL(result.blob);
      setPreview(previewRef.current);
      setConverted(result);
      setMediaStatus("WebP 변환을 완료했습니다.");
    } catch (error) {
      if (token !== selection.current) return;
      setConverting(false);
      setMediaStatus("");
      setMediaError(
        error instanceof Error && error.message === "unsupported_media_type"
          ? "JPEG, PNG 또는 WebP 이미지만 선택해 주세요."
          : "이미지를 변환할 수 없습니다. 다른 이미지를 선택해 주세요.",
      );
    }
  }

  async function putMedia(spaceId: string, updatedAt: string, publishConfirmed: boolean) {
    if (!converted || !altText.trim() || !mediaConfirmed || !isSpaceImageKind(kind)) {
      setMediaError("사진 성격과 대체 텍스트를 입력하고 사진 안전 여부를 확인해 주세요.");
      return null;
    }
    const body = new FormData();
    body.set("image", new File([converted.blob], "image.webp", { type: "image/webp" }));
    body.set("expectedUpdatedAt", updatedAt);
    body.set("altText", altText.trim());
    body.set("kind", kind);
    body.set("publishConfirmed", String(publishConfirmed));
    body.set("contentSafetyConfirmed", "true");
    const response = await request(`/api/admin/site-content/spaces/${spaceId}/media`, { method: "PUT", body });
    if (!response) return null;
    const result = (await response.json().catch(() => null)) as MediaResponse | null;
    if (!response.ok || !result?.updatedAt) {
      setMediaError(mediaErrorMessage(result?.error));
      return null;
    }
    return result;
  }

  async function saveMedia(publishConfirmed = false) {
    if (!id || !version || locked || converting || !converted || !isSpaceImageKind(kind) || !mediaConfirmed || !altText.trim()) return;
    if (published && !publishConfirmed) {
      dialog.current?.showModal();
      return;
    }
    setMediaError("");
    setMediaBusy(true);
    try {
      const result = await putMedia(id, version, publishConfirmed);
      if (!result?.updatedAt) return;
      setVersion(result.updatedAt);
      setCurrentMedia({
        src: `${result.mediaUrl ?? `/api/admin/site-content/spaces/${id}/media`}?v=${encodeURIComponent(result.updatedAt)}`,
        altText: altText.trim(),
        width: converted.width,
        height: converted.height,
        kind, checkedAt: result.updatedAt,
      });
      cancelImageSelection();
      setStoredKind(kind);
      setStoredChecked(false);
      setPublishChecked(false);
      setRemoveConfirmed(false);
      setMediaStatus(result.cleanupPending ? "새 사진을 저장했습니다. 이전 사진의 저장소 삭제는 확인이 필요합니다." : "공간 사진을 저장했습니다.");
      router.refresh();
    } catch {
      setMediaError("네트워크 연결을 확인한 뒤 다시 시도해 주세요.");
    } finally {
      setMediaBusy(false);
    }
  }

  async function removeMedia() {
    if (!id || !version || !removeConfirmed || locked) return;
    setMediaError("");
    setMediaBusy(true);
    try {
      const response = await request(`/api/admin/site-content/spaces/${id}/media`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedUpdatedAt: version, removeConfirmed: true }),
      });
      if (!response) return;
      const result = (await response.json().catch(() => null)) as MediaResponse | null;
      if (!response.ok || !result?.updatedAt) {
        setMediaError(mediaErrorMessage(result?.error));
        if (result?.error === "media_not_found") router.refresh();
        return;
      }
      setVersion(result.updatedAt);
      setCurrentMedia(null);
      setRemoveConfirmed(false);
      setStoredKind("");
      setStoredChecked(false);
      setPublishChecked(false);
      setMediaConfirmed(false);
      setMediaStatus(result.cleanupPending ? "사진 연결을 해제했습니다. 저장소 삭제는 확인이 필요합니다." : "공간 사진을 제거했습니다.");
      router.refresh();
    } catch {
      setMediaError("네트워크 연결을 확인한 뒤 다시 시도해 주세요.");
    } finally {
      setMediaBusy(false);
    }
  }

  async function saveSpace(publishConfirmed = false) {
    if (locked || converting || recoveryHref) return;
    if (mode === "edit" && converted) {
      setMessage("선택한 사진을 먼저 저장하거나 선택 취소한 뒤 공간 정보를 저장해 주세요.");
      return;
    }
    setMessage("");
    const validation = validateFacilitySpaceInput(space);
    if (!validation.ok || !confirmed) {
      setErrors({
        ...(!validation.ok ? validation.fieldErrors : {}),
        ...(!confirmed ? { saveConfirmed: "공개 가능한 내용인지 확인해 주세요." } : {}),
      });
      setMessage("입력 내용을 확인해 주세요.");
      return;
    }
    if (mode === "create" && converted && (!altText.trim() || !mediaConfirmed || !isSpaceImageKind(kind))) {
      setMediaError("사진 성격과 대체 텍스트를 입력하고 사진 안전 여부를 확인해 주세요.");
      return;
    }
    if (reviewingPhoto && (!storedChecked || !isSpaceImageKind(storedKind) ||
        (space.publicationStatus === "published" && !publishChecked))) {
      setMessage("현재 사진의 성격, 안전 확인과 공개 여부를 확인해 주세요.");
      return;
    }
    if (mode === "create" && converted && space.publicationStatus === "published" && !publishConfirmed) {
      dialog.current?.showModal();
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const response = await request(
        mode === "create" ? "/api/admin/site-content/spaces" : `/api/admin/site-content/spaces/${id}`,
        {
          method: mode === "create" ? "POST" : "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedUpdatedAt: version, saveConfirmed: true, space: validation.value,
            ...(reviewingPhoto ? { photo: { kind: storedKind, contentSafetyConfirmed: storedChecked, publishConfirmed: publishChecked } } : {}) }),
        },
      );
      if (!response) return;
      const body = (await response.json().catch(() => null)) as SaveResponse | null;
      if (!response.ok || !body?.redirectTo) {
        if (body?.error === "photo_confirmation") {
          setMessage(mediaErrorMessage(body.error));
          return;
        }
        if (body?.error === "validation") {
          setErrors(body.fieldErrors ?? {});
          setMessage("입력 내용을 확인해 주세요.");
          return;
        }
        setMessage(
          body?.error === "edit_conflict"
            ? "다른 관리자가 공간 정보를 먼저 수정했습니다. 새로고침 후 다시 확인해 주세요."
            : body?.error === "invalid_transition"
              ? "보관된 공간은 초안으로 복구한 뒤 공개할 수 있습니다."
              : "생활공간 정보를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.",
        );
        return;
      }
      if (mode === "create" && converted && body.id && body.updatedAt) {
        const mediaResult = await putMedia(body.id, body.updatedAt, publishConfirmed).catch(() => null);
        if (!mediaResult) {
          setMessage("생활공간 정보는 저장됐지만 사진은 저장하지 못했습니다. 편집 화면에서 다시 등록해 주세요.");
          setRecoveryHref(`/admin/site-content/spaces/${body.id}/edit`);
          return;
        }
      }
      navigateAfterSave(() => window.location.assign(body.redirectTo!));
    } catch {
      setMessage("네트워크 연결을 확인한 뒤 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void saveSpace();
  }
  const error = (key: keyof FacilitySpaceFieldErrors) =>
    errors[key] ? <p id={`${key}-error`} role="alert" className="text-small font-semibold text-danger">{errors[key]}</p> : null;
  const controlClass = "min-h-11 w-full min-w-0 rounded-control border border-border-strong bg-background px-3 py-2 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";
  return (
    <form className="max-w-4xl space-y-6" onSubmit={submit} aria-busy={busy || mediaBusy}>
      {notice}
      <fieldset disabled={locked} className="min-w-0 space-y-6">
      <div className="grid gap-2 border-b border-border pb-6">
        <label className="font-semibold" htmlFor="title">공간명 <span className="text-danger">*</span></label>
        <input id="title" required maxLength={100} className={controlClass} value={space.title} onChange={(e) => set("title", e.target.value)} aria-invalid={errors.title ? true : undefined} aria-describedby={errors.title ? "title-error" : undefined} />
        {error("title")}
      </div>
      <div className="grid gap-2 border-b border-border pb-6">
        <label className="font-semibold" htmlFor="description">공간 설명 <span className="text-danger">*</span></label>
        <p id="description-help" className="text-small text-muted-foreground">입소자 개인정보와 시설 보안에 영향을 줄 수 있는 상세 위치·출입 정보는 입력하지 마세요.</p>
        <textarea id="description" required minLength={10} maxLength={800} rows={8} className={controlClass} value={space.description} onChange={(e) => set("description", e.target.value)} aria-invalid={errors.description ? true : undefined} aria-describedby={`description-help${errors.description ? " description-error" : ""}`} />
        {error("description")}
      </div>
      <section className="grid gap-3 border-b border-border pb-6" aria-labelledby="space-media-title">
        <h3 id="space-media-title" className="font-semibold">공간 사진 {mode === "create" ? "(선택)" : ""}</h3>
        {currentMedia ? (
          <div className="grid gap-3 rounded-card border border-border bg-surface p-4">
            <p className="font-semibold">현재 사진</p>
            {/* eslint-disable-next-line @next/next/no-img-element -- 인증된 no-store 프록시의 즉시 접근 차단 의미를 유지합니다. */}
            <img src={currentMedia.src} alt={currentMedia.altText} width={currentMedia.width} height={currentMedia.height} className="h-auto max-h-96 w-full max-w-2xl rounded-card object-contain" />
            <p className="text-small">{spaceImageKindLabel(currentMedia.kind)} · {currentMedia.checkedAt
              ? `안전 확인 완료 · ${formatAdminDate(currentMedia.checkedAt)}`
              : "기존 등록 사진 · 안전 확인 이력 없음 · 다음 사진 교체 시 안전 확인 필요"}</p>
            <KindSelect label="현재 사진 성격 (공간 정보 저장 시 반영)" value={storedKind}
              onChange={(value) => { setStoredKind(value); setStoredChecked(false); setPublishChecked(false); }} />
            {reviewingPhoto ? (
              <>
                <label className="flex items-start gap-3"><input type="checkbox" className="mt-1 size-5 shrink-0"
                  checked={storedChecked} onChange={(e) => setStoredChecked(e.target.checked)} />현재 사진에 {safetyText}</label>
                {space.publicationStatus === "published" ? (
                  <label className="flex items-start gap-3 font-semibold"><input type="checkbox" className="mt-1 size-5 shrink-0"
                    checked={publishChecked} onChange={(e) => setPublishChecked(e.target.checked)} />
                    공간 정보를 저장하면 현재 사진과 선택한 성격이 즉시 공개됨을 확인했습니다.</label>
                ) : null}
              </>
            ) : null}
            <dl className="grid gap-1 text-small"><dt className="font-semibold">크기</dt><dd>{currentMedia.width}×{currentMedia.height}</dd><dt className="font-semibold">대체 텍스트</dt><dd>{currentMedia.altText}</dd></dl>
          </div>
        ) : mode === "edit" ? <p className="text-small text-muted-foreground">등록된 공간 사진이 없습니다.</p> : null}
        {mode === "edit" && published ? <p className="text-small font-semibold">현재 공개 중입니다. 사진 저장 시 공간 정보의 미저장 변경과 관계없이 즉시 공개됩니다.</p> : null}
        <label className="font-semibold" htmlFor="space-image">{currentMedia ? "새 사진 선택" : "사진 선택"}</label>
        <input ref={fileInputRef} id="space-image" type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => void chooseImage(e.target.files?.[0])} className={controlClass} />
        <p className="text-small text-muted-foreground">JPEG, PNG, WebP 사진을 선택할 수 있습니다. 선택한 사진은 WebP로 변환되며, 변환된 사진의 긴 변은 최대 1920px입니다.</p>
        {converted ? <><dl className="text-small"><dt>원본 용량</dt><dd>{formatAdminFileSize(converted.originalSize)}</dd><dt>변환 결과</dt><dd>{formatAdminFileSize(converted.blob.size)} · {converted.width}×{converted.height}</dd></dl>{preview ? <>
          {/* eslint-disable-next-line @next/next/no-img-element -- Client-only Blob URL preview is not suitable for Next/Image optimization. */}
          <img src={preview} alt={altText} className="h-auto max-h-96 w-full max-w-2xl rounded-card object-contain" />
        </> : null}<button type="button" onClick={cancelImageSelection} className="w-fit min-h-11 rounded-control border border-border-strong px-4 py-2 font-bold text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">선택 취소</button><label className="font-semibold" htmlFor="space-alt-text">대체 텍스트 <span className="text-danger">*</span></label><textarea id="space-alt-text" required={mode === "create"} maxLength={300} rows={3} value={altText} onChange={(e) => { setAltText(e.target.value); setMediaConfirmed(false); }} className={controlClass} /><p className="text-small text-muted-foreground">공간 사진에서 실제로 보이는 구조와 쓰임을 간결하게 설명해 주세요.</p>
          <KindSelect label="새 사진 성격 (필수)" value={kind} onChange={(value) => { setKind(value); setMediaConfirmed(false); }} />
          <label className="flex items-start gap-3 border-l-4 border-warning bg-warning-soft p-4"><input type="checkbox" required={mode === "create"} checked={mediaConfirmed} onChange={(e) => setMediaConfirmed(e.target.checked)} className="mt-1 size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring" /><span className="text-small leading-relaxed">새 사진에 {safetyText}</span></label>{mode === "edit" ? <button type="button" disabled={locked || !mediaConfirmed || !kind || !altText.trim()} onClick={() => void saveMedia()} className="justify-self-end w-fit min-h-11 rounded-control bg-primary px-5 py-2 font-bold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60">{currentMedia ? "사진 교체" : "사진 저장"}</button> : null}</> : null}
        <p role="status" className="text-small text-muted-foreground">{mediaStatus}</p>
        {mediaError ? <p role="alert" className="text-small font-semibold text-danger">{mediaError}</p> : null}
        {mode === "edit" && currentMedia ? <div className="grid gap-3 border-t border-border pt-4"><label className="flex items-start gap-3"><input type="checkbox" checked={removeConfirmed} onChange={(e) => setRemoveConfirmed(e.target.checked)} className="mt-1 size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring" /><span>현재 공간 사진만 제거하는 작업임을 확인했습니다.</span></label><button type="button" disabled={!removeConfirmed || locked} onClick={() => void removeMedia()} className="justify-self-end w-fit min-h-11 rounded-control border border-danger px-5 py-2 font-bold text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60">사진 제거</button></div> : null}
      </section>
      <div className="grid gap-2 border-b border-border pb-6"><label className="font-semibold" htmlFor="publicationStatus">공개 상태</label><select id="publicationStatus" className={controlClass} value={space.publicationStatus} onChange={(e) => { setPublishChecked(false); setStoredChecked(false); set("publicationStatus", e.target.value as FacilitySpaceInput["publicationStatus"]); }} aria-invalid={errors.publicationStatus ? true : undefined} aria-describedby={errors.publicationStatus ? "publicationStatus-error" : undefined}><option value="draft">초안</option><option value="published">공개</option><option value="archived">보관</option></select>{error("publicationStatus")}</div>
      <div className="grid gap-2 border-b border-border pb-6"><label className="font-semibold" htmlFor="displayOrder">표시 순서 <span className="text-danger">*</span></label><input id="displayOrder" type="number" required min={1} max={999} className={controlClass} value={space.displayOrder} onChange={(e) => set("displayOrder", Number(e.target.value))} aria-invalid={errors.displayOrder ? true : undefined} aria-describedby={errors.displayOrder ? "displayOrder-error" : undefined} />{error("displayOrder")}</div>
      <div><div className="border-l-4 border-warning bg-warning-soft p-4"><label className="flex items-start gap-3"><input type="checkbox" required checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} aria-invalid={errors.saveConfirmed ? true : undefined} aria-describedby={errors.saveConfirmed ? "saveConfirmed-error" : undefined} className="size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring" /><span className="font-semibold">입력한 공간 설명이 개인정보와 시설 보안상 공개 가능한 내용임을 확인했습니다.</span></label></div>{errors.saveConfirmed ? <p id="saveConfirmed-error" role="alert" className="mt-2 text-small font-semibold text-danger">{errors.saveConfirmed}</p> : null}</div>
      {message ? <div role="alert" className="border-l-4 border-danger bg-danger-soft p-4 font-semibold text-danger"><p>{message}</p>{recoveryHref ? <Link href={recoveryHref} className="mt-3 inline-flex min-h-11 items-center rounded-control border border-danger px-4 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">생성된 생활공간 편집으로 이동</Link> : null}</div> : null}
      <div className="flex flex-wrap justify-end gap-3 border-t border-border pt-6"><button type="submit" disabled={locked || converting || Boolean(recoveryHref)} className="inline-flex min-h-12 items-center justify-center rounded-control bg-primary px-6 py-2 font-bold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60">{busy ? "저장 중…" : mode === "create" ? "생활공간 저장" : "변경 사항 저장"}</button><Link href={mode === "create" ? "/admin/site-content/spaces" : `/admin/site-content/spaces/${id}`} className="inline-flex min-h-12 items-center rounded-control border border-border-strong px-6 py-2 font-bold text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">취소</Link></div>
      </fieldset>
      <dialog ref={dialog} aria-labelledby="space-photo-confirm" aria-describedby="space-photo-warning"
        className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl space-y-4 overflow-y-auto rounded-card bg-surface p-5 text-foreground backdrop:bg-black/40">
        <h3 id="space-photo-confirm" className="text-heading font-bold">
          {currentMedia ? "공개 중인 생활공간 사진을 교체하시겠습니까?" : "공개 생활공간에 사진을 등록하시겠습니까?"}
        </h3>
        <p id="space-photo-warning">새 사진은 저장 즉시 홈페이지에 공개됩니다. {currentMedia ? "기존 사진은 공개 화면에서 제외되며 저장소에서 삭제를 시도합니다. " : ""}
          개인정보와 시설 보안 정보가 없는지 다시 확인해 주세요.</p>
        <div className={currentMedia ? "grid gap-3 sm:grid-cols-2" : "grid gap-3"}>
          {currentMedia ? (
            <figure className="min-w-0">
              {/* eslint-disable-next-line @next/next/no-img-element -- 인증된 현재 사진을 비교합니다. */}
              <img src={currentMedia.src} alt={currentMedia.altText} className="max-h-64 w-full object-contain" />
              <figcaption>현재 사진</figcaption>
            </figure>
          ) : null}
          {preview && isSpaceImageKind(kind) ? (
            <figure className="min-w-0">
              {/* eslint-disable-next-line @next/next/no-img-element -- 선택한 로컬 파일을 비교합니다. */}
              <img src={preview} alt={altText} className="max-h-64 w-full object-contain" />
              <figcaption className="break-words">새 사진 · {spaceImageKindLabel(kind)} · {altText}</figcaption>
            </figure>
          ) : null}
        </div>
        <div className="flex flex-wrap justify-end gap-3">
          <Button type="button" variant="secondary" onClick={() => dialog.current?.close()}>취소</Button>
          <Button type="button" disabled={locked || !converted || !mediaConfirmed} onClick={() => {
            dialog.current?.close();
            if (mode === "create") void saveSpace(true);
            else void saveMedia(true);
          }}>{currentMedia ? "사진 교체" : "사진 등록"}</Button>
        </div>
      </dialog>
    </form>
  );
}
