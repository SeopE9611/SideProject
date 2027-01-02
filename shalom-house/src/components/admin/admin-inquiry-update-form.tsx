"use client";

import { useAdminFormRequest } from "./use-admin-form-request";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { inquiryStatusLabels, type InquiryStatus } from "@/features/inquiries/inquiry.types";
type ResponseBody = { error?: string; fieldErrors?: Record<string, string>; redirectTo?: string };
export function AdminInquiryUpdateForm({
  id,
  returnTo,
  expectedUpdatedAt,
  initialStatus,
  initialInternalNote,
  savingContact,
  busy,
  onDirtyChange,
  beginSave,
  endSave,
  navigateAfterSave,
}: {
  id?: string;
  returnTo?: string;
  expectedUpdatedAt: string;
  initialStatus: InquiryStatus;
  initialInternalNote: string;
  savingContact: boolean;
  busy: boolean;
  onDirtyChange: (dirty: boolean) => void;
  beginSave: () => boolean;
  endSave: () => void;
  navigateAfterSave: (navigate: () => void) => void;
}) {
  const transitions: Record<InquiryStatus, InquiryStatus[]> = {
    received: ["received", "in_review", "completed"],
    in_review: ["in_review", "contacted", "completed"],
    contacted: ["contacted", "in_review", "completed"],
    completed: ["completed", "in_review", "archived"],
    archived: ["archived", "in_review"],
  };
  const options = transitions[initialStatus];
  const { request, notice } = useAdminFormRequest();
  const [status, setStatus] = useState(initialStatus);
  const [note, setNote] = useState(initialInternalNote);
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const clearError = (key: string) =>
    setErrors((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!id || !confirmed || !beginSave()) return;
    setErrors({});
    setMessage("");
    try {
      const response = await request(`/api/admin/inquiries/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedUpdatedAt, updateConfirmed: confirmed, status, internalNote: note }),
      });
      if (!response) return;
      const body: ResponseBody | null = await response.json().catch(() => null);
      const redirectTo = body?.redirectTo;
      if (response.ok && redirectTo === `/admin/inquiries/${id}?updated=1`) {
        const destination = returnTo ? `${redirectTo}&${new URLSearchParams({ returnTo })}` : redirectTo;
        navigateAfterSave(() => location.assign(destination));
        return;
      } else if (body?.error === "validation") {
        setErrors(body.fieldErrors ?? {});
        setMessage("확인이 필요한 입력 항목을 수정해 주세요.");
      } else
        setMessage(
          body?.error === "edit_conflict"
            ? "다른 관리자가 먼저 수정했습니다. 입력 내용을 보관한 뒤 페이지를 새로고침해 주세요."
            : body?.error === "invalid_transition"
              ? "현재 상태에서 선택한 상태로 변경할 수 없습니다. 페이지를 새로고침해 주세요."
              : body?.error === "not_found"
                ? "문의를 찾을 수 없습니다."
                : "문의 처리 정보를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.",
        );
    } catch {
      setMessage("네트워크 연결을 확인한 뒤 다시 시도해 주세요.");
    }
    endSave();
  }
  return (
    <form onSubmit={submit} aria-busy={busy} className="space-y-5">
      {notice}
      {(errors.expectedUpdatedAt || errors.form) && (
        <div id="inquiry-update-form-error" role="alert" className="space-y-1 border-l-4 border-danger bg-danger-soft p-4 text-small font-semibold text-danger">
          {errors.expectedUpdatedAt && <p>{errors.expectedUpdatedAt}</p>}
          {errors.form && <p>{errors.form}</p>}
        </div>
      )}
      <div>
        <label className="font-bold" htmlFor="inquiry-status">
          처리 상태
        </label>
        <select
          id="inquiry-status"
          disabled={busy || savingContact}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as InquiryStatus);
            onDirtyChange(e.target.value !== initialStatus || note !== initialInternalNote);
            setConfirmed(false);
            clearError("status");
          }}
          aria-invalid={errors.status ? true : undefined}
          aria-describedby={errors.status ? "inquiry-status-error" : undefined}
          className="mt-2 block min-h-11 w-full min-w-0 rounded-control border border-border-strong bg-background px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {options.map((s) => (
            <option key={s} value={s}>
              {inquiryStatusLabels[s]}
            </option>
          ))}
        </select>
        {errors.status && (
          <p id="inquiry-status-error" role="alert" className="mt-1 text-small text-danger">
            {errors.status}
          </p>
        )}
      </div>
      <div>
        <label className="font-bold" htmlFor="inquiry-internal-note">
          내부 메모
        </label>
        <textarea
          id="inquiry-internal-note"
          disabled={busy || savingContact}
          rows={8}
          maxLength={2000}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            onDirtyChange(status !== initialStatus || e.target.value !== initialInternalNote);
            setConfirmed(false);
            clearError("internalNote");
          }}
          aria-invalid={errors.internalNote ? true : undefined}
          aria-describedby={`inquiry-internal-note-help${errors.internalNote ? " inquiry-internal-note-error" : ""}`}
          className="mt-2 block w-full min-w-0 rounded-control border border-border-strong bg-background px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        />
        <p id="inquiry-internal-note-help" className="mt-2 text-small font-bold">
          내부 메모는 관리자만 확인할 수 있으며 문의자에게 전달되지 않습니다.
          <br />
          내부 메모에도 주민등록번호, 계좌·카드번호, 건강·장애 정보와 입소자 개인정보를 기록하지 마세요.
        </p>
        {errors.internalNote && (
          <p id="inquiry-internal-note-error" role="alert" className="mt-1 text-small text-danger">
            {errors.internalNote}
          </p>
        )}
      </div>
      <div className="border-l-4 border-warning bg-warning-soft p-4">
        <label className="flex items-start gap-3" htmlFor="inquiry-update-confirmed">
          <input
            id="inquiry-update-confirmed"
            disabled={busy || savingContact}
            type="checkbox"
            checked={confirmed}
            onChange={(e) => {
              setConfirmed(e.target.checked);
              onDirtyChange(e.target.checked || status !== initialStatus || note !== initialInternalNote);
              clearError("updateConfirmed");
            }}
            aria-invalid={errors.updateConfirmed ? true : undefined}
            aria-describedby={errors.updateConfirmed ? "inquiry-update-confirmed-error" : undefined}
            className="size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          />
          <span>선택한 처리 상태와 내부 메모를 확인했습니다.</span>
        </label>
        {errors.updateConfirmed && (
          <p id="inquiry-update-confirmed-error" role="alert" className="mt-1 text-small text-danger">
            {errors.updateConfirmed}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
        <p id="inquiry-save-help" className="text-safe-wrap text-small text-muted-foreground" aria-live="polite">
          {!id ? "디자인 미리보기에서는 저장할 수 없습니다." : busy ? "문의 처리 정보를 저장하고 있습니다." : savingContact ? "연락 기록을 저장하고 있습니다." : !confirmed ? "확인란을 선택하면 변경 사항을 저장할 수 있습니다." : ""}
        </p>
        <Button
          type="submit"
          disabled={!id || !confirmed || busy || savingContact}
          aria-describedby="inquiry-save-help"
          className="shrink-0"
        >
          {busy ? "저장 중…" : "변경 사항 저장"}
        </Button>
      </div>
      {message ? <p role="alert" className="border-l-4 border-danger bg-danger-soft p-4 font-semibold text-danger">{message}</p> : null}
    </form>
  );
}
