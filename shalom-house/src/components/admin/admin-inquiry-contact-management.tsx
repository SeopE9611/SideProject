"use client";

import { useAdminFormRequest } from "./use-admin-form-request";

import { useRef, useState, type FormEvent } from "react";
import { AdminInquiryUpdateForm } from "@/components/admin/admin-inquiry-update-form";
import { AdminWorkflowPanel } from "@/components/admin/admin-workflow-panel";
import { Button } from "@/components/ui/button";
import {
  inquiryContactMethodLabels,
  inquiryContactMethods,
  inquiryContactNoteMaxLength,
  inquiryContactRecordLimit,
  inquiryContactResultLabels,
  inquiryContactResults,
  isInquiryContactMethod,
  isInquiryContactResult,
  requiresInquiryContactNote,
  type AdminInquiryContactRecord,
  type InquiryContactMethod,
  type InquiryContactResult,
  type InquiryStatus,
} from "@/features/inquiries/inquiry.types";
import { isValidInquiryContactNote } from "@/features/inquiries/inquiry.validation";
import { formatAdminDate } from "@/lib/format-admin-date";
import { useAdminUnsavedChangesGuard } from "@/lib/use-admin-unsaved-changes-guard";

const controlClass = "mt-2 block min-h-11 w-full min-w-0 rounded-control border border-border-strong bg-background px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";
const saveErrors: Record<string, string> = {
  invalid_history: "연락 이력 데이터 확인이 필요합니다. 새 기록을 저장할 수 없습니다.",
  edit_conflict: "문의가 변경되었습니다. 입력값을 따로 보관한 뒤 새로고침해 주세요.",
  request_conflict: "같은 저장 요청에 다른 내용이 기록되어 있습니다. 문의 상세를 다시 확인해 주세요.",
  closed: "처리 완료 또는 보관 상태에서는 새 연락 기록을 저장할 수 없습니다.",
  limit_reached: "연락 기록이 100건에 도달했습니다.",
  invalid_contact: "해당 방법에 사용할 수 있는 문의자 연락처가 없습니다.",
  not_found: "문의를 찾을 수 없거나 보존 기간이 지났습니다.",
};

export function AdminInquiryCopyContact({ value, label }: { value: string; label: string }) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback(`${label} 복사를 완료했습니다.`);
    } catch {
      setFeedback(`${label} 복사에 실패했습니다. 연락처를 선택해 직접 복사해 주세요.`);
    }
  }
  return (
    <>
      <Button type="button" variant="outline" className="ml-2" onClick={copy}>{label} 복사</Button>
      <span role="status" className="block text-small text-muted-foreground">{feedback}</span>
    </>
  );
}

type SavingForm = "contact" | "update";

export function AdminInquiryContactManagement({
  id, returnTo, updatedAt, status, internalNote, hasPhone, hasEmail, history, historyInvalid,
}: {
  id?: string;
  returnTo?: string;
  updatedAt: string;
  status: InquiryStatus;
  internalNote: string;
  hasPhone: boolean;
  hasEmail: boolean;
  history: AdminInquiryContactRecord[];
  historyInvalid: boolean;
}) {
  const { request, notice } = useAdminFormRequest();
  const [method, setMethod] = useState<InquiryContactMethod | "">("");
  const [result, setResult] = useState<InquiryContactResult | "">("");
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [updateDirty, setUpdateDirty] = useState(false);
  const [saving, setSaving] = useState<SavingForm | null>(null);
  const saveLock = useRef<SavingForm | null>(null);
  const requestId = useRef<string | null>(null);
  const contactDirty = Boolean(method || result || note || confirmed);
  const { navigateAfterSave } = useAdminUnsavedChangesGuard(Boolean(id) && (contactDirty || updateDirty));

  const available = inquiryContactMethods.filter((option) => option === "phone" ? hasPhone : hasEmail);
  const unavailableReason = historyInvalid ? saveErrors.invalid_history
    : status === "completed" || status === "archived"
      ? "현재 상태에서는 연락 기록을 추가할 수 없습니다. 필요한 경우 처리 상태를 확인 중으로 변경해 주세요."
      : history.length >= inquiryContactRecordLimit ? saveErrors.limit_reached
        : !available.length ? "사용 가능한 전화번호 또는 이메일이 없어 연락 기록을 추가할 수 없습니다." : "";
  const inputReason = !method || !result ? "연락 방법과 결과를 선택해 주세요."
    : !isValidInquiryContactNote(note) ? "처리 내용은 HTML 태그와 제어문자 없이 2,000자 이내로 입력해 주세요."
      : requiresInquiryContactNote(result) && !note.trim() ? "처리 내용을 입력해 주세요."
        : !confirmed ? "확인란을 선택하면 연락 기록을 저장할 수 있습니다." : "";
  const saveReason = unavailableReason || (!id ? "디자인 미리보기에서는 저장할 수 없습니다."
    : saving === "contact" ? "연락 기록을 저장하고 있습니다."
      : saving === "update" ? "처리 정보를 저장하고 있습니다." : inputReason);

  function beginSave(form: SavingForm) {
    if (saveLock.current) return false;
    const otherDirty = form === "contact" ? updateDirty : contactDirty;
    const otherLabel = form === "contact" ? "처리 정보" : "연락 기록";
    if (otherDirty && !window.confirm(`저장하지 않은 ${otherLabel} 입력이 있습니다. 계속하면 저장 성공 후 해당 입력이 사라집니다. 계속하시겠습니까?`))
      return false;
    saveLock.current = form;
    setSaving(form);
    return true;
  }

  function endSave() {
    saveLock.current = null;
    setSaving(null);
  }

  function changeContactInput() {
    requestId.current = null;
    setConfirmed(false);
    setFeedback("");
  }

  async function submitContact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!id || saveReason || !beginSave("contact")) return;
    setFeedback("");
    const fallback = "연락 기록을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";
    try {
      requestId.current ??= crypto.randomUUID();
      const response = await request(`/api/admin/inquiries/${id}/contacts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: requestId.current, expectedUpdatedAt: updatedAt, method, result, note, confirmed }),
      });
      if (!response) return;
      const body: { ok?: boolean; error?: string; fieldErrors?: Record<string, string> } | null =
        await response.json().catch(() => null);
      if (response.ok && body?.ok === true) {
        navigateAfterSave(() => location.reload());
        return;
      }
      setFeedback(body?.fieldErrors ? Object.values(body.fieldErrors).join(" ") : saveErrors[body?.error ?? ""] ?? fallback);
    } catch {
      setFeedback("네트워크 연결을 확인한 뒤 다시 시도해 주세요.");
    }
    endSave();
  }

  return (
    <>
      <AdminWorkflowPanel
        id="inquiry-contact-management-heading"
        title="연락 및 답변 관리"
        description="연락 기록은 관리자 업무용이며 문의자에게 자동으로 전달되지 않습니다."
      >
        <form onSubmit={submitContact} aria-busy={saving === "contact"} className="mt-5">
      {notice}
          <fieldset disabled={Boolean(unavailableReason || saving)} className="min-w-0 space-y-5">
            <legend className="sr-only">연락 기록 작성</legend>
            <div className="grid gap-5 sm:grid-cols-2">
              <label className="min-w-0 font-bold">
                연락 방법
                <select value={method} className={controlClass} onChange={(event) => {
                  const value = event.target.value;
                  setMethod(isInquiryContactMethod(value) ? value : "");
                  setResult("");
                  changeContactInput();
                }}>
                  <option value="">연락 방법 선택</option>
                  {available.map((option) => <option key={option} value={option}>{inquiryContactMethodLabels[option]}</option>)}
                </select>
              </label>
              <label className="min-w-0 font-bold">
                연락 결과
                <select value={result} disabled={!method} className={controlClass} onChange={(event) => {
                  const value = event.target.value;
                  setResult(method && isInquiryContactResult(method, value) ? value : "");
                  changeContactInput();
                }}>
                  <option value="">연락 결과 선택</option>
                  {method && inquiryContactResults[method].map((option) =>
                    <option key={option} value={option}>{inquiryContactResultLabels[option]}</option>
                  )}
                </select>
              </label>
            </div>
            <div>
              <label htmlFor="inquiry-contact-note" className="font-bold">
                처리 내용 {requiresInquiryContactNote(result) ? "(필수)" : "(선택)"}
              </label>
              <textarea
                id="inquiry-contact-note"
                aria-describedby="inquiry-contact-note-help inquiry-contact-note-count"
                className={controlClass}
                rows={5}
                maxLength={inquiryContactNoteMaxLength}
                value={note}
                onChange={(event) => {
                  setNote(event.target.value);
                  changeContactInput();
                }}
              />
              <p id="inquiry-contact-note-help" className="mt-2 text-small text-muted-foreground">
                외부 답변의 본문 대신 안내한 주요 내용과 업무 결과를 간단히 기록해 주세요.
                주민등록번호, 건강 정보 등 민감정보나 불필요한 개인정보는 입력하지 마세요.
              </p>
              <p id="inquiry-contact-note-count" className="mt-1 text-small text-muted-foreground">
                {note.length.toLocaleString("ko-KR")} / 2,000자
              </p>
            </div>
            <label className="flex items-start gap-3 border-l-4 border-warning bg-warning-soft p-4">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
                className="size-5 shrink-0 accent-primary"
              />
              <span>저장할 연락 방법, 결과와 처리 내용을 확인했습니다.</span>
            </label>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
              <p id="inquiry-contact-save-help" className="text-small text-muted-foreground" role="status">{saveReason}</p>
              <Button type="submit" disabled={Boolean(saveReason)} aria-describedby="inquiry-contact-save-help" className="shrink-0">
                {saving === "contact" ? "저장 중…" : "연락 기록 저장"}
              </Button>
            </div>
          </fieldset>
          {feedback && <p role="alert" className="mt-4 border-l-4 border-danger bg-danger-soft p-4 font-semibold text-danger">{feedback}</p>}
        </form>

        <div className="mt-8 border-t border-border pt-5">
          <h3 className="font-bold">연락 이력</h3>
          {historyInvalid && <p className="mt-2 text-small text-warning">확인할 수 없는 연락 기록 데이터가 있습니다.</p>}
          {history.length ? (
            <ol className="mt-4 space-y-4">
              {history.map((record) => (
                <li key={record.id} className="border-t border-border pt-4 first:border-t-0 first:pt-0">
                  <p className="font-bold">{inquiryContactMethodLabels[record.method]} · {inquiryContactResultLabels[record.result]}</p>
                  <dl className="mt-2 grid gap-3 sm:grid-cols-2">
                    <div>
                      <dt className="text-small text-muted-foreground">기록 관리자</dt>
                      <dd className="[overflow-wrap:anywhere]">{record.adminName}</dd>
                    </div>
                    <div>
                      <dt className="text-small text-muted-foreground">기록 저장 시각</dt>
                      <dd><time dateTime={record.createdAt}>{formatAdminDate(record.createdAt)}</time></dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-small text-muted-foreground">처리 내용</dt>
                      <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{record.note || "기록 없음"}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ol>
          ) : !historyInvalid && <p className="mt-4">아직 등록된 연락 기록이 없습니다.</p>}
        </div>
      </AdminWorkflowPanel>

      <AdminWorkflowPanel id="inquiry-workflow-heading" title="처리 정보 수정" description="처리 상태와 내부 운영 메모를 관리합니다.">
        <div className="mt-5">
          <AdminInquiryUpdateForm
            id={id}
            returnTo={returnTo}
            expectedUpdatedAt={updatedAt}
            initialStatus={status}
            initialInternalNote={internalNote}
            onDirtyChange={setUpdateDirty}
            busy={saving === "update"}
            savingContact={saving === "contact"}
            beginSave={() => beginSave("update")}
            endSave={endSave}
            navigateAfterSave={navigateAfterSave}
          />
        </div>
      </AdminWorkflowPanel>
    </>
  );
}
