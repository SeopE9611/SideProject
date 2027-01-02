"use client";

import { useAdminFormRequest } from "./use-admin-form-request";
import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { useAdminUnsavedChangesGuard } from "@/lib/use-admin-unsaved-changes-guard";
import type {
  DonationMethod,
  DonationPurpose,
  DonationReceiptStatus,
  DonationStatus,
} from "@/features/donations/donation.types";
type Option = { id: string; reference: string; displayName: string };
type Data = {
  donorId: string | null;
  anonymous: boolean;
  donatedOn: string;
  amountWon: number;
  method: DonationMethod;
  purpose: DonationPurpose;
  purposeDescription: string;
  receiptStatus: DonationReceiptStatus;
  receiptIssuedOn: string | null;
  status: DonationStatus;
  voidReason: string;
  internalNote: string;
};
const empty: Data = {
  donorId: null,
  anonymous: false,
  donatedOn: "",
  amountWon: 0,
  method: "bank_transfer",
  purpose: "general",
  purposeDescription: "",
  receiptStatus: "not_requested",
  receiptIssuedOn: null,
  status: "draft",
  voidReason: "",
  internalNote: "",
};
const fieldClass =
  "w-full min-w-0 min-h-11 rounded-control border border-border-strong bg-background px-3 py-2 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-muted-foreground";
const fieldGroupClass = "grid gap-2 border-b border-border pb-6 font-semibold";
export function AdminDonationForm({
  id,
  expectedUpdatedAt,
  initial = empty,
  donors,
  currentLabel,
  listUnavailable,
}: {
  id?: string;
  expectedUpdatedAt?: string;
  initial?: Data;
  donors: Option[];
  currentLabel?: string;
  listUnavailable?: boolean;
}) {
  const { request, notice, submitting } = useAdminFormRequest();
  const requestId = useRef<string | null>(null);
  const [uncertain, setUncertain] = useState<Data | null>(null);
  const [d, setD] = useState(initial),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [errors, setErrors] = useState<Record<string, string>>({});
  const { navigateAfterSave } = useAdminUnsavedChangesGuard(
    (Object.keys(empty) as (keyof Data)[]).some((key) => d[key] !== initial[key]),
  );
  const locked = !!id && initial.status === "confirmed",
    voided = !!id && initial.status === "voided";
  const set = <K extends keyof Data>(k: K, v: Data[K]) => {
    setD({ ...d, [k]: v });
    setConfirmed(false);
  };
  const field = (key: string) => errors[`donation.${key}`];
  const aria = (key: string) =>
    field(key) ? { "aria-invalid": true as const, "aria-describedby": `donation-${key}-error` } : {};
  const error = (key: string) =>
    field(key) && (
      <p id={`donation-${key}-error`} role="alert" className="mt-1 text-small font-semibold text-danger">
        {field(key)}
      </p>
    );
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting.current) return;
    if (!confirmed) return setErrors({ saveConfirmed: "저장 확인이 필요합니다." });
    if (uncertain && JSON.stringify(uncertain) !== JSON.stringify(d))
      return setErrors({ form: "이전 요청의 저장 여부를 먼저 확인해 주세요." });
    const unknown = () => {
      if (!id) setUncertain(d);
      else setErrors({ form: "저장 결과를 확인할 수 없습니다. 관리대장을 확인해 주세요." });
    };
    const body = JSON.stringify({ expectedUpdatedAt: expectedUpdatedAt ?? null, saveConfirmed: true, donation: d });
    submitting.current = true;
    setBusy(true);
    setErrors({});
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (!id) {
        requestId.current ??= crypto.randomUUID();
        headers["Idempotency-Key"] = requestId.current;
      }
      const r = await request(id ? `/api/admin/donations/${id}` : "/api/admin/donations", {
        method: id ? "PUT" : "POST",
        headers, body,
      });
      if (!r) return;
      if (r.status >= 500) return unknown();
      let b: unknown;
      try {
        b = await r.json();
      } catch {
        return unknown();
      }
      if (typeof b !== "object" || b === null || Array.isArray(b))
        return unknown();
      const responseBody = b as Record<string, unknown>;
      if (!r.ok) {
        if (r.status === 400 || responseBody.error === "donor_archived") setUncertain(null);
        return setErrors(
          (typeof responseBody.fieldErrors === "object" && responseBody.fieldErrors !== null
            ? (responseBody.fieldErrors as Record<string, string>)
            : undefined) ?? {
            form:
              (
                {
                  request_conflict: "기존 요청과 일치하지 않습니다. 관리대장에서 등록 결과를 확인해 주세요.",
                  edit_conflict: "다른 관리자가 먼저 수정했습니다. 새로고침 후 다시 확인해 주세요.",
                  invalid_transition: "현재 기록 상태에서는 선택한 상태로 변경할 수 없습니다.",
                  immutable_fields: "확정되거나 무효 처리된 기록의 보호 필드는 수정할 수 없습니다.",
                  invalid_donor: "선택한 후원자 정보를 확인할 수 없습니다.",
                  donor_archived: "보관된 후원자로 새 후원금을 기록하거나 확정할 수 없습니다.",
                  invalid_document: "기존 후원 기록이 손상되어 수정할 수 없습니다.",
                } as Record<string, string>
              )[typeof responseBody.error === "string" ? responseBody.error : ""] ?? "저장하지 못했습니다.",
          },
        );
      }
      const redirectTo = responseBody.redirectTo;
      if (typeof redirectTo === "string" && redirectTo.startsWith("/admin/donations/"))
        navigateAfterSave(() => location.assign(redirectTo));
      else unknown();
    } catch {
      unknown();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} aria-busy={busy} className="max-w-4xl space-y-6">
      {notice}
      <fieldset disabled={busy} className="min-w-0 space-y-6">
      {uncertain && (
        <div role="alert" className="border-l-4 border-danger bg-danger-soft p-4 font-semibold text-danger">
          등록 결과를 확인할 수 없습니다. 관리대장을 확인하거나 같은 내용으로 다시 저장해 주세요.
          {JSON.stringify(uncertain) !== JSON.stringify(d) && (
            <button type="button" className="block min-h-11 underline" onClick={() => {
              setD(uncertain);
              setConfirmed(false);
              setErrors({});
            }}>이전 요청 내용으로 되돌리기</button>
          )}
        </div>
      )}
      {listUnavailable && <p role="alert">후원자 목록을 불러오지 못해 기존 연결을 유지합니다.</p>}
      {errors.form && (
        <p role="alert" className="border-l-4 border-danger bg-danger-soft p-4 font-semibold text-danger">
          {errors.form}
        </p>
      )}
      <label className="flex min-h-11 items-center gap-3 border-b border-border pb-6 font-semibold">
        <input
          id="donation-anonymous"
          {...aria("anonymous")}
          type="checkbox"
          className="size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed"
          disabled={locked || voided || listUnavailable}
          checked={d.anonymous}
          onChange={(e) => {
            set("anonymous", e.target.checked);
            setD((x) => ({ ...x, anonymous: e.target.checked, donorId: null }));
          }}
        />
        익명 후원
        {error("anonymous")}
      </label>
      <label className={fieldGroupClass}>
        후원자
        <select
          id="donation-donorId"
          {...aria("donorId")}
          className={fieldClass}
          disabled={d.anonymous || locked || voided || listUnavailable}
          required={!d.anonymous}
          value={d.donorId ?? ""}
          onChange={(e) => set("donorId", e.target.value || null)}
        >
          <option value="">선택</option>
          {currentLabel && initial.donorId && d.donorId === initial.donorId && (
            <option value={initial.donorId} disabled>{currentLabel}</option>
          )}
          {donors.map((x) => (
            <option key={x.id} value={x.id}>
              {x.displayName} ({x.reference})
            </option>
          ))}
        </select>
        {error("donorId")}
      </label>
      <label className={fieldGroupClass}>
        후원 일자
        <input
          id="donation-donatedOn"
          {...aria("donatedOn")}
          type="date"
          required
          className={fieldClass}
          disabled={locked || voided}
          value={d.donatedOn}
          onChange={(e) => set("donatedOn", e.target.value)}
        />
        {error("donatedOn")}
      </label>
      <label className={fieldGroupClass}>
        후원 금액
        <input
          id="donation-amountWon"
          {...aria("amountWon")}
          type="number"
          inputMode="numeric"
          min={1}
          max={1_000_000_000_000}
          step={1}
          required
          className={fieldClass}
          disabled={locked || voided}
          value={d.amountWon || ""}
          onChange={(e) => set("amountWon", Number(e.target.value))}
        />
        <span className="text-small font-normal text-muted-foreground">
          입력 금액: {new Intl.NumberFormat("ko-KR").format(d.amountWon)}원
        </span>
        {error("amountWon")}
      </label>
      <label className={fieldGroupClass}>
        후원 방식
        <select
          id="donation-method"
          {...aria("method")}
          className={fieldClass}
          disabled={locked || voided}
          value={d.method}
          onChange={(e) => set("method", e.target.value as Data["method"])}
        >
          <option value="bank_transfer">계좌이체</option>
          <option value="cash">현금</option>
          <option value="other">기타</option>
        </select>
        {error("method")}
      </label>
      <label className={fieldGroupClass}>
        후원 목적
        <select
          id="donation-purpose"
          {...aria("purpose")}
          className={fieldClass}
          disabled={locked || voided}
          value={d.purpose}
          onChange={(e) => {
            setD((x) => ({
              ...x,
              purpose: e.target.value as DonationPurpose,
              purposeDescription: e.target.value === "general" ? "" : x.purposeDescription,
            }));
            setConfirmed(false);
          }}
        >
          <option value="general">일반 후원</option>
          <option value="designated">지정 후원</option>
        </select>
        {error("purpose")}
      </label>
      {d.purpose === "designated" && (
        <label className={fieldGroupClass}>
          지정 후원 설명
          <input
            id="donation-purposeDescription"
            {...aria("purposeDescription")}
            disabled={locked || voided}
            required
            maxLength={300}
            className={fieldClass}
            value={d.purposeDescription}
            onChange={(e) => set("purposeDescription", e.target.value)}
          />
          {error("purposeDescription")}
        </label>
      )}
      <label className={fieldGroupClass}>
        영수증 처리 상태
        <select
          id="donation-receiptStatus"
          {...aria("receiptStatus")}
          className={fieldClass}
          disabled={voided}
          value={d.receiptStatus}
          onChange={(e) => {
            setD((x) => ({
              ...x,
              receiptStatus: e.target.value as DonationReceiptStatus,
              receiptIssuedOn: e.target.value === "issued" ? x.receiptIssuedOn : null,
            }));
            setConfirmed(false);
          }}
        >
          <option value="not_requested">미요청</option>
          <option value="requested">요청됨</option>
          <option value="issued">발급 완료</option>
        </select>
        {error("receiptStatus")}
      </label>
      {d.receiptStatus === "issued" && (
        <label className={fieldGroupClass}>
          영수증 발급 처리일
          <input
            id="donation-receiptIssuedOn"
            {...aria("receiptIssuedOn")}
            type="date"
            required
            disabled={voided}
            className={fieldClass}
            value={d.receiptIssuedOn ?? ""}
            onChange={(e) => set("receiptIssuedOn", e.target.value || null)}
          />
          {error("receiptIssuedOn")}
        </label>
      )}
      <label className={fieldGroupClass}>
        상태
        <select
          id="donation-status"
          {...aria("status")}
          className={fieldClass}
          disabled={voided}
          value={d.status}
          onChange={(e) => {
            setD((x) => ({
              ...x,
              status: e.target.value as DonationStatus,
              voidReason: e.target.value === "voided" ? x.voidReason : "",
            }));
            setConfirmed(false);
          }}
        >
          {!locked && <option value="draft">작성 중</option>}
          <option value="confirmed">확정</option>
          <option value="voided">무효</option>
        </select>
        {error("status")}
      </label>
      {d.status === "voided" && (
        <label className={fieldGroupClass}>
          무효 사유
          <input
            id="donation-voidReason"
            {...aria("voidReason")}
            disabled={voided}
            required
            minLength={10}
            maxLength={500}
            className={fieldClass}
            value={d.voidReason}
            onChange={(e) => set("voidReason", e.target.value)}
          />
          {error("voidReason")}
        </label>
      )}
      <label className={fieldGroupClass}>
        내부 메모
        <textarea
          id="donation-internalNote"
          {...aria("internalNote")}
          disabled={voided}
          maxLength={2000}
          className={`${fieldClass} min-h-28`}
          value={d.internalNote}
          onChange={(e) => set("internalNote", e.target.value)}
        />
        {error("internalNote")}
      </label>
      <div className="border-l-4 border-warning bg-warning-soft p-4">
        <label className="flex min-h-11 items-center gap-3 font-semibold">
          <input
            id="donation-saveConfirmed"
            type="checkbox"
            required
            disabled={voided}
            checked={confirmed}
            aria-invalid={errors.saveConfirmed ? true : undefined}
            aria-describedby={errors.saveConfirmed ? "donation-saveConfirmed-error" : undefined}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed"
          />
          후원자, 후원 일자, 금액과 처리 상태를 확인했습니다.
        </label>
        {errors.saveConfirmed && (
          <p id="donation-saveConfirmed-error" role="alert" className="mt-1 text-small font-semibold text-danger">
            {errors.saveConfirmed}
          </p>
        )}
      </div>
      {errors.expectedUpdatedAt && (
        <p role="alert" className="border-l-4 border-danger bg-danger-soft p-4 font-semibold text-danger">
          {errors.expectedUpdatedAt}
        </p>
      )}
      <div className="flex flex-wrap gap-3 border-t border-border pt-6">
        <button
          type="submit"
          disabled={busy || voided}
          className="min-h-12 rounded-control bg-primary px-6 font-bold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? "저장 중…" : id ? "변경 사항 저장" : "후원금 등록"}
        </button>
        <Link
          href={id ? `/admin/donations/${id}` : "/admin/donations"}
          className="inline-flex min-h-12 items-center rounded-control border border-border-strong px-6 font-bold text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          취소
        </Link>
      </div>
      </fieldset>
    </form>
  );
}
