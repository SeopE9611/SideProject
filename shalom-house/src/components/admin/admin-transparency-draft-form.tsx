"use client";

import { useAdminFormRequest } from "./use-admin-form-request";
import { formatAdminFileSize } from "@/lib/admin-file-size";
import { Button } from "@/components/ui/button";
import { AdminStickyFormActions } from "./admin-sticky-form-actions";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useAdminFormDirtyGuard } from "@/lib/use-admin-unsaved-changes-guard";
type Values = {
  slug: string;
  title: string;
  category: string;
  periodLabel: string;
  summary: string;
  documentDate: string;
  privacyReviewStatus: string;
  finalDocumentStatus: string;
};
type Props = {
  mode: "create" | "edit";
  id?: string;
  initial?: Values & { updatedAt: string };
};
type TransparencyFormResponse = {
  error?: string;
  redirectTo?: string;
  fieldErrors?: Record<string, string>;
};
const fields = [
  ["slug", "공개 주소 식별자"],
  ["title", "제목"],
  ["periodLabel", "기준 기간"],
  ["documentDate", "문서일"],
] as const;
export function AdminTransparencyDraftForm({ mode, id, initial }: Props) {
  const { request, notice, submitting } = useAdminFormRequest();
  const router = useRouter();
  const { markDirty, navigateAfterSave } = useAdminFormDirtyGuard();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const form = new FormData(event.currentTarget);
    submitting.current = true;
    setBusy(true);
    setErrors({});
    setFormError("");
    try {
      let response: Response | null;
      if (mode === "create") {
        response = await request("/api/admin/transparency", {
          method: "POST",
          body: form,
        });
        if (!response) return;
      } else {
        const body = Object.fromEntries(form.entries());
        response = await request(`/api/admin/transparency/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...body,
            expectedUpdatedAt: initial?.updatedAt,
          }),
        });
        if (!response) return;
      }
      const result = (await response.json().catch(() => null)) as TransparencyFormResponse | null;
      const redirectTo = result?.redirectTo;
      if (response.ok && typeof redirectTo === "string" && redirectTo) {
        navigateAfterSave(() => {
          router.push(redirectTo);
          router.refresh();
        });
        return;
      }
      const nextFieldErrors = result?.fieldErrors ?? {};

      setErrors(nextFieldErrors);

      if (result?.error === "edit_conflict") {
        setFormError("다른 관리자가 먼저 수정했습니다. 입력 내용을 보관한 뒤 페이지를 새로고침해 주세요.");
      } else if (result?.error === "not_found") {
        setFormError("수정할 자료공개 문서를 찾을 수 없습니다.");
      } else if (result?.error === "not_editable") {
        setFormError("현재 게시 상태에서는 내용을 수정할 수 없습니다.");
      } else if (Object.keys(nextFieldErrors).length > 0) {
        setFormError("확인이 필요한 입력 항목을 수정해 주세요.");
      } else {
        setFormError("자료공개 문서를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.");
      }
    } catch {
      setFormError("네트워크 연결을 확인한 뒤 다시 시도해 주세요.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  const described = (name: string) => `${name}-help${errors[name] ? ` ${name}-error` : ""}`;
  const controlClass =
    "w-full min-w-0 rounded-control border border-border-strong bg-background px-3 py-2 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";
  return (
    <form onChangeCapture={markDirty} onSubmit={submit} aria-busy={busy} className="min-w-0 max-w-4xl space-y-6">
      {notice}
      <fieldset disabled={busy} className="min-w-0 space-y-6">
      {formError ? (
        <p role="alert" className="border-l-4 border-danger bg-danger-soft p-4 font-semibold text-danger">
          {formError}
        </p>
      ) : null}
      {mode === "create" ? (
        <div className="grid gap-2 border-b border-border pb-6">
          <label htmlFor="document" className="font-semibold">
            PDF 파일 <span className="text-danger">*</span>
          </label>
          <input
            id="document"
            name="document"
            type="file"
            accept="application/pdf"
            required
            aria-invalid={Boolean(errors.document)}
            aria-describedby={described("document")}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            className={`min-h-11 ${controlClass}`}
          />
          <p id="document-help" className="text-small text-muted-foreground">
            PDF만 허용하며 최대 3MB입니다. {file ? `선택: ${file.name} (${formatAdminFileSize(file.size)})` : ""}
          </p>
          {errors.document ? (
            <p id="document-error" role="alert" className="text-small font-semibold text-danger">
              {errors.document}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="border-l-4 border-warning bg-warning-soft p-4 font-semibold">
          PDF는 이 화면에서 교체할 수 없습니다. 문서 정보만 수정할 수 있습니다.
        </p>
      )}
      {fields.map(([name, label]) => (
        <div key={name} className="grid gap-2 border-b border-border pb-6">
          <label htmlFor={name} className="font-semibold">
            {label} <span className="text-danger">*</span>
          </label>
          <input
            id={name}
            name={name}
            type={name === "documentDate" ? "date" : "text"}
            required
            maxLength={name === "slug" ? 80 : name === "title" ? 140 : name === "periodLabel" ? 80 : undefined}
            pattern={name === "slug" ? "[a-z0-9]+(?:-[a-z0-9]+)*" : undefined}
            autoCapitalize={name === "slug" ? "none" : undefined}
            spellCheck={name === "slug" ? false : undefined}
            defaultValue={initial?.[name] ?? ""}
            aria-invalid={Boolean(errors[name])}
            aria-describedby={described(name)}
            className={`min-h-11 ${controlClass}`}
          />
          <span id={`${name}-help`} className="sr-only">
            {label}{name === "slug" ? "를" : "을"} 입력해 주세요.
          </span>
          {errors[name] ? (
            <p id={`${name}-error`} role="alert" className="text-small font-semibold text-danger">
              {errors[name]}
            </p>
          ) : null}
        </div>
      ))}
      <div className="grid gap-2 border-b border-border pb-6">
        <label htmlFor="category" className="font-semibold">
          분류 <span className="text-danger">*</span>
        </label>
        <select
          id="category"
          name="category"
          defaultValue={initial?.category ?? ""}
          required
          aria-invalid={Boolean(errors.category)}
          aria-describedby={described("category")}
          className={`min-h-11 ${controlClass}`}
        >
          <option value="">선택</option>
          <option value="operations">운영 보고</option>
          <option value="budget_settlement">예산·결산</option>
          <option value="donations">후원금</option>
          <option value="other">기타 공시</option>
        </select>
        <span id="category-help" className="sr-only">
          분류를 선택해 주세요.
        </span>
        {errors.category ? (
          <p id="category-error" role="alert" className="text-small font-semibold text-danger">
            {errors.category}
          </p>
        ) : null}
      </div>
      <div className="grid gap-2 border-b border-border pb-6">
        <label htmlFor="summary" className="font-semibold">
          요약 (선택)
        </label>
        <textarea
          id="summary"
          name="summary"
          defaultValue={initial?.summary ?? ""}
          maxLength={500}
          aria-invalid={Boolean(errors.summary)}
          aria-describedby={described("summary")}
          className={controlClass}
        />
        <span id="summary-help" className="text-small text-muted-foreground">
          500자 이하
        </span>
        {errors.summary ? (
          <p id="summary-error" role="alert" className="text-small font-semibold text-danger">
            {errors.summary}
          </p>
        ) : null}
      </div>
      <div className="grid gap-2 border-b border-border pb-6">
        <label htmlFor="privacyReviewStatus" className="font-semibold">
          개인정보 검토 상태
        </label>
        <select
          id="privacyReviewStatus"
          name="privacyReviewStatus"
          defaultValue={initial?.privacyReviewStatus ?? "pending"}
          aria-invalid={Boolean(errors.privacyReviewStatus)}
          aria-describedby={described("privacyReviewStatus")}
          className={`min-h-11 ${controlClass}`}
        >
          <option value="pending">확인 중</option>
          <option value="confirmed">확인 완료</option>
        </select>
        <span id="privacyReviewStatus-help" className="sr-only">
          개인정보 검토 상태
        </span>
        {errors.privacyReviewStatus ? (
          <p id="privacyReviewStatus-error" role="alert" className="text-small font-semibold text-danger">
            {errors.privacyReviewStatus}
          </p>
        ) : null}
      </div>
      <div className="grid gap-2 border-b border-border pb-6">
        <label htmlFor="finalDocumentStatus" className="font-semibold">
          최종본 상태
        </label>
        <select
          id="finalDocumentStatus"
          name="finalDocumentStatus"
          defaultValue={initial?.finalDocumentStatus ?? "draft"}
          aria-invalid={Boolean(errors.finalDocumentStatus)}
          aria-describedby={described("finalDocumentStatus")}
          className={`min-h-11 ${controlClass}`}
        >
          <option value="draft">작성본</option>
          <option value="final">최종본</option>
        </select>
        <span id="finalDocumentStatus-help" className="sr-only">
          최종본 상태
        </span>
        {errors.finalDocumentStatus ? (
          <p id="finalDocumentStatus-error" role="alert" className="text-small font-semibold text-danger">
            {errors.finalDocumentStatus}
          </p>
        ) : null}
      </div>
      </fieldset>
      <AdminStickyFormActions cancelHref={mode === "create" ? "/admin/transparency" : `/admin/transparency/${id}`}>
        <Button type="submit" disabled={busy}>
          {busy ? "저장 중…" : mode === "create" ? "초안 저장" : "변경 사항 저장"}
        </Button>
      </AdminStickyFormActions>
    </form>
  );
}
