"use client";

import { useRef, useState } from "react";
import { adminSurface, adminTypography } from "@/components/admin/admin-typography";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AdminFetchError, adminMutator } from "@/lib/admin/adminFetcher";
import { parseKstYmdBoundary, toKstYmd } from "@/lib/date/kst";
import { showSuccessToast } from "@/lib/toast";
import type { OfflinePaymentAccounting, OfflinePaymentMethod, OfflinePaymentStatus } from "@/types/admin/offline";

type Payment = { status: OfflinePaymentStatus; amount: number; method: OfflinePaymentMethod; paidAt?: string };
type Result = { workRevision: number; payment: Payment; paymentAccounting: OfflinePaymentAccounting };
type PaymentRecord = {
  id: string;
  workRevision: number;
  payment?: Payment;
  paymentAccounting?: OfflinePaymentAccounting;
  paymentExcluded?: boolean;
  occurredAt?: string;
  createdAt?: string;
};
const methods = { cash: "현금", card: "카드", bank_transfer: "계좌이체", etc: "기타" };
const states = { paid: "결제완료", refunded: "환불", pending: "미결제" };
type Action = "confirm" | "refund" | "payment" | "refund_date" | "void_payment" | "void_refund";

function ymd(value?: string | null) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? toKstYmd(date) : "";
}
const money = (amount: number) => `${amount.toLocaleString("ko-KR")}원`;

export default function OfflineRecordPaymentEditor({ record, canCorrect, disabled, onSaved, onBusyChange, onDraftChange, onConflict }: {
  record: PaymentRecord;
  canCorrect: boolean;
  disabled: boolean;
  onSaved: (result: Result) => void;
  onBusyChange: (busy: boolean) => void;
  onConflict: (error: AdminFetchError) => void;
  onDraftChange?: (editing: boolean) => void;
}) {
  const [action, setAction] = useState<Action | "">("");
  const [date, setDate] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<OfflinePaymentMethod>("cash");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const attempt = useRef<{ key: string; body: string } | null>(null);
  const { payment, paymentAccounting: accounting } = record;
  const excluded = record.paymentExcluded === true;
  const legacy = !accounting && payment?.status === "paid" && Number.isSafeInteger(payment.amount) &&
    payment.amount >= 0 && Object.hasOwn(methods, payment.method);
  const paid = accounting?.corrected ? accounting.corrected.paid : accounting?.paid;
  const refund = accounting?.corrected ? accounting.corrected.refund : accounting?.refund;
  const paidAmount = paid?.amount ?? (legacy ? payment?.amount : null);
  const paidDay = ymd(paid?.occurredAt ?? (legacy ? payment?.paidAt ?? record.occurredAt ?? record.createdAt : null));
  const legacyDay = paid?.dateBasis === "legacy_record_date" || (legacy && !payment?.paidAt);
  const options: { id: Action; label: string }[] = [];
  if (!excluded) {
    if (payment?.status === "pending" && !accounting) options.push({ id: "confirm", label: "결제 확정" });
    if (payment?.status === "paid" && paidAmount != null && paidAmount > 0 && !refund) {
      options.push({ id: "refund", label: "전액 환불 기록" });
    }
    if (canCorrect && paidAmount != null) {
      options.push({ id: "payment", label: "원결제 정보 정정" });
      if (refund) options.push({ id: "refund_date", label: "환불일 정정" }, { id: "void_refund", label: "잘못 입력한 환불 무효화" });
      else options.push({ id: "void_payment", label: "잘못 입력한 결제 무효화" });
    }
  }

  function choose(value: string) {
    const next = options.find(({ id }) => id === value)?.id ?? "";
    setAction(next);
    onDraftChange?.(Boolean(next));
    setAmount(String(paidAmount ?? payment?.amount ?? ""));
    setMethod(paid?.method ?? payment?.method ?? "cash");
    setDate(next === "refund_date" ? ymd(refund?.occurredAt) : next === "payment" && !legacyDay ? paidDay : "");
    setReason("");
    setError("");
  }

  async function save() {
    if (inFlight.current || disabled || !action) return;
    const requiresDate = !action.startsWith("void_");
    const occurredAt = requiresDate ? parseKstYmdBoundary(date, "from")?.toISOString() : undefined;
    if (requiresDate && !occurredAt) { setError("실제 발생일을 입력해 주세요."); return; }
    const revision = accounting?.revision ?? 0;
    const reasonValue = reason.trim();
    if (action !== "confirm" && !reasonValue) { setError("처리 사유를 입력해 주세요."); return; }
    const paymentInput = { amount: Number(amount), method, paidAt: occurredAt };
    let payload;
    if (action === "confirm") payload = { action, revision, ...paymentInput };
    else if (action === "refund") {
      if (paidAmount == null || !window.confirm(`매장에서 환불을 완료하셨나요? 원결제 ${money(paidAmount)}의 전액을 환불로 기록합니다.`)) return;
      payload = { action, revision, amount: paidAmount, refundedAt: occurredAt, reason: reasonValue };
    } else {
      payload = {
        action: "correct", correction: action, revision, reason: reasonValue,
        ...(action === "payment" ? paymentInput : {}),
        ...(action === "refund_date" ? { refundedAt: occurredAt } : {}),
      };
    }
    const body = JSON.stringify(payload);
    const key = attempt.current?.body === body ? attempt.current.key : crypto.randomUUID();
    attempt.current = { key, body };
    inFlight.current = true;
    setBusy(true);
    onBusyChange(true);
    setError("");
    try {
      const result = await adminMutator<{ item: Result }>(`/api/admin/offline/records/${record.id}/payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key, "X-Offline-Work-Revision": String(record.workRevision) },
        body,
      });
      attempt.current = null;
      setAction("");
      onDraftChange?.(false);
      onSaved(result.item);
      showSuccessToast("금전 정보를 기록했습니다.");
    } catch (cause) {
      if (cause instanceof AdminFetchError && (cause.status === 409 || cause.status === 404)) onConflict(cause);
      setError(cause instanceof Error ? cause.message : "금전 정보를 기록하지 못했습니다.");
    } finally {
      inFlight.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  return (
    <section className={`${adminSurface.fieldPanel} space-y-3`} aria-label="금전 처리">
      <p className={adminTypography.panelTitle}>금전 처리 · {states[payment?.status ?? "pending"]}</p>
      <p className={adminTypography.body}>
        {paidAmount != null
          ? `유효 결제 ${money(paidAmount)} · ${methods[paid?.method ?? payment?.method ?? "etc"]} · ${paidDay ? `${legacyDay ? "기존 집계일" : "결제일"} ${paidDay}` : "결제일 확인 필요"}`
          : "확인된 결제 정보 없음"}
      </p>
      {accounting?.paid && accounting.corrected && <p className={adminTypography.caption}>최초 기록 {money(accounting.paid.amount)} · {paid ? "정정됨" : "무효화됨"}</p>}
      {refund && <p className={adminTypography.body}>환불 {money(refund.amount)} · 환불일 {ymd(refund.occurredAt)}</p>}
      {!refund && payment?.status === "refunded" && <p className={adminTypography.caption}>과거 환불 금액·발생일 확인 필요</p>}
      {options.length ? (
        <>
          <label className="block">
            <span className={adminTypography.caption}>처리 유형</span>
            <select className="w-full rounded-md border border-input bg-background p-2" value={action} onChange={(e) => choose(e.target.value)} disabled={busy || disabled}>
              <option value="">선택</option>
              {options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          {action && (
            <>
              {(action === "confirm" || action === "payment") && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <label><span className={adminTypography.caption}>결제금액</span><Input type="number" min={1} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} disabled={busy || disabled} /></label>
                  <label><span className={adminTypography.caption}>결제수단</span><select className="w-full rounded-md border border-input bg-background p-2" value={method} onChange={(e) => setMethod(e.target.value as OfflinePaymentMethod)} disabled={busy || disabled}>
                    {Object.entries(methods).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                  </select></label>
                </div>
              )}
              {!action.startsWith("void_") && (
                <label className="block"><span className={adminTypography.caption}>{action === "refund" || action === "refund_date" ? "실제 환불일" : "실제 결제일"}</span>
                  <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} disabled={busy || disabled} />
                </label>
              )}
              {action !== "confirm" && <label className="block"><span className={adminTypography.caption}>처리 사유</span><Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} disabled={busy || disabled} /></label>}
              {action === "refund" && paidAmount != null && <p className={adminTypography.caption}>매장에서 환불을 완료한 후 기록하세요. 원결제 {money(paidAmount)} · 기록할 환불 {money(paidAmount)}</p>}
              <Button type="button" size="sm" disabled={busy || disabled} onClick={() => void save()}>{busy ? "기록 중…" : "금전 정보 기록"}</Button>
            </>
          )}
        </>
      ) : (
        <p className={adminTypography.caption}>{excluded
          ? "개인결제 연결 또는 매출 제외 기록은 이곳에서 처리할 수 없습니다."
          : !paid && accounting?.paid
            ? "무효화된 결제입니다. 실제 재결제는 새 기록으로 등록하세요."
            : "확인 가능한 금전 정보와 관리자 권한에 따라 처리할 수 있습니다."}</p>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  );
}
