"use client";

import { useRef, useState, type MouseEventHandler, type ReactNode } from "react";
import Link from "next/link";
import { Check, ChevronRight, LoaderCircle } from "lucide-react";
import { requestApplicationStatusChange } from "./ApplicationStatusSelect";
import { adminTypography } from "@/components/admin/admin-typography";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { adminMutator, AdminFetchError } from "@/lib/admin/adminFetcher";
import { APPLICATION_STATUSES, type ApplicationStatus } from "@/lib/application-status";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import { cn } from "@/lib/utils";

type WorkflowGuide = {
  title: string;
  description: string;
  tone: string;
  actionHref?: string;
  actionLabel?: string;
};

export default function AdminStringingWorkflow({
  applicationId, status, statusLabel, paymentBadge, canChange, workflowClosed, guide,
  nextGuide, nextActionAllowed, fulfillmentLabel, onSectionLink, onSaved, workflowRevision, pendingBankAmount,
}: {
  applicationId: string;
  status: string;
  statusLabel: string;
  paymentBadge: ReactNode;
  canChange: boolean;
  workflowClosed: boolean;
  guide: WorkflowGuide;
  nextGuide: WorkflowGuide;
  nextActionAllowed: boolean;
  fulfillmentLabel: string;
  onSectionLink: MouseEventHandler<HTMLAnchorElement>;
  onSaved: (status?: ApplicationStatus, bankConfirmed?: boolean) => Promise<boolean>;
  workflowRevision?: string;
  pendingBankAmount?: number | null;
}) {
  const active = APPLICATION_STATUSES.findIndex((step) => step === status);
  const next = active >= 0 ? APPLICATION_STATUSES[active + 1] : undefined;
  const [dialog, setDialog] = useState<{
    mode: "next" | "correct" | "bank";
    before: string;
    revision: string;
    requestId: string;
    amount?: number;
  } | null>(null);
  const [depositVerified, setDepositVerified] = useState(false);
  const [selected, setSelected] = useState<ApplicationStatus>();
  const [pending, setPending] = useState(false);
  const [reloadMessage, setReloadMessage] = useState<string>();
  const reloadRequired = Boolean(reloadMessage);
  const [error, setError] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const saving = useRef(false);
  const canRunNext = !!workflowRevision && !!next && canChange && nextActionAllowed && !reloadRequired;
  const canConfirmBank = !!workflowRevision && pendingBankAmount != null && !reloadRequired;
  const action = canConfirmBank
    ? { tone: "warning", title: "입금 확인 필요", description: "신청 금액과 실제 입금 내역을 대조해 주세요.", actionLabel: "입금 확인" }
    : canRunNext ? nextGuide : guide;
  const isBank = dialog?.mode === "bank";
  const target = dialog?.mode === "next" ? next : selected;
  const block = dialog && (dialog.before !== status || dialog.revision !== workflowRevision ||
    (isBank ? !canConfirmBank || dialog.amount !== pendingBankAmount : !canChange || (target !== "검토 중" && !nextActionAllowed)))
    ? "신청 상태 또는 선행 조건이 변경되었습니다. 창을 닫고 최신 정보를 확인해 주세요."
    : !isBank && target === status ? "현재 상태와 동일합니다." : undefined;

  const open = (mode: "next" | "correct" | "bank", button: HTMLButtonElement) => {
    if (saving.current || !workflowRevision) return;
    trigger.current = button;
    setSelected(APPLICATION_STATUSES.find((step) => step === status));
    setError(undefined);
    setDepositVerified(false);
    setDialog({ mode, before: status, revision: workflowRevision, requestId: crypto.randomUUID(),
      ...(mode === "bank" ? { amount: pendingBankAmount ?? undefined } : {}),
    });
  };

  const save = async () => {
    if (saving.current || reloadRequired || !dialog || block || (isBank ? !depositVerified : !target)) return;
    saving.current = true;
    setPending(true);
    setError(undefined);
    try {
      const result = isBank
        ? await adminMutator<{ success: boolean; noop?: boolean }>(`/api/applications/stringing/${applicationId}/status`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "confirm_bank_transfer", expectedStatus: dialog.before, expectedRevision: dialog.revision,
              requestId: dialog.requestId, expectedAmount: dialog.amount, depositVerified,
            }),
          })
        : target && await requestApplicationStatusChange(applicationId, target, dialog.before, dialog.revision, dialog.requestId);
      if (!result?.success) throw new Error("저장 결과를 확인할 수 없습니다.");
      const refreshed = await onSaved(isBank ? undefined : target, isBank).catch(() => false);
      setDialog(null);
      if (refreshed) {
        showSuccessToast(result.noop ? "이미 처리된 요청입니다." : isBank ? "입금 확인을 완료했습니다." : `'${target}' 상태로 변경했습니다.`);
      } else {
        const message = "저장은 완료했습니다. 화면을 새로고침해 최신 상태를 확인해 주세요.";
        setReloadMessage(message);
        showErrorToast(message);
      }
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "상태 변경 중 오류가 발생했습니다.";
      showErrorToast(message);
      if (failure instanceof AdminFetchError && failure.status === 409) {
        if (!await onSaved().catch(() => false)) {
          setReloadMessage("최신 신청 상태를 조회하지 못했습니다. 화면을 새로고침해 주세요.");
        }
        setDialog(null);
      } else {
        setError(message);
      }
    } finally {
      saving.current = false;
      setPending(false);
    }
  };

  return (
    <div className="grid min-w-0 overflow-hidden rounded-xl border border-border bg-card admin-md:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]" aria-label="신청 업무 진행">
      <section className="min-w-0 space-y-4 p-4 sm:p-6" aria-labelledby="admin-stringing-status">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="admin-stringing-status" ref={heading} tabIndex={-1} className={adminTypography.sectionTitle}>교체 작업 진행</h2>
          {paymentBadge}
        </div>
        {!workflowClosed && active >= 0 && (
          <ol className="relative grid grid-cols-4 pt-1" aria-label="교체 작업 진행 단계">
            <li aria-hidden="true" className="pointer-events-none absolute inset-x-[12.5%] top-[18px] h-[3px] overflow-hidden rounded-full bg-border sm:top-[22px]">
              <span className="block h-full bg-primary transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${active / 3 * 100}%` }} />
            </li>
            {APPLICATION_STATUSES.map((step, index) => {
              const current = active === index;
              const done = index < active || (current && step === "교체완료");
              return (
                <li key={step} aria-current={current ? "step" : undefined} className="relative z-10 min-w-0 px-0.5 text-center">
                  <span aria-hidden="true" className={cn("mx-auto mb-2 grid size-8 place-items-center rounded-full border-2 bg-card text-xs font-semibold transition-[background-color,border-color,box-shadow] duration-300 motion-reduce:transition-none sm:size-10",
                    done ? "border-primary bg-primary text-primary-foreground" : current ? "border-primary text-primary ring-4 ring-primary/15" : "border-border text-muted-foreground")}>
                    {done ? <Check className="size-4" /> : index + 1}
                  </span>
                  <span className={cn("block break-keep text-xs [overflow-wrap:anywhere]", current ? "font-semibold text-primary" : "text-muted-foreground")}>{step}</span>
                  <span className="mt-1 block text-[11px] text-muted-foreground">{done ? "완료" : current ? "현재" : "대기"}</span>
                </li>
              );
            })}
          </ol>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <p aria-live="polite" className={adminTypography.caption}>
            현재 상태 <strong key={status} className="ml-1.5 text-sm text-foreground motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300">{statusLabel}</strong>
          </p>
          {workflowRevision && canChange && active >= 0 && !reloadRequired && (
            <Button variant="ghost" size="sm" disabled={pending} onClick={(event) => open("correct", event.currentTarget)}>단계 직접 보정 <ChevronRight aria-hidden="true" /></Button>
          )}
        </div>
        <p className={adminTypography.caption}>수령·배송 <strong className="ml-1.5 text-foreground">{fulfillmentLabel}</strong></p>
      </section>
      <section className={cn("flex min-w-0 flex-col justify-between gap-4 border-t border-border p-4 [overflow-wrap:anywhere] sm:p-6 admin-md:border-l admin-md:border-t-0",
        action.tone === "urgent" ? "bg-destructive/10" : action.tone === "warning" || reloadRequired ? "bg-warning/10" : "bg-primary/10")} aria-labelledby="admin-stringing-next-title">
        <div>
          <p className={cn("text-xs font-semibold", action.tone === "urgent" ? "text-destructive" : action.tone === "warning" || reloadRequired ? "text-warning" : "text-primary")}>{workflowClosed && !reloadRequired && action.tone === "info" ? "처리 기록" : "지금 할 일"}</p>
          <h2 id="admin-stringing-next-title" className="mt-2 text-xl font-semibold leading-tight tracking-tight sm:text-2xl">{reloadRequired ? "최신 상태 확인" : action.title}</h2>
          <p className={cn(adminTypography.caption, "mt-2")}>{reloadMessage ?? action.description}</p>
        </div>
        {!reloadRequired && (canConfirmBank ? (
          <Button wrap="normal" className="min-h-11 w-full motion-reduce:transform-none motion-reduce:transition-none" disabled={pending} onClick={(event) => open("bank", event.currentTarget)}>
            입금 확인 <ChevronRight aria-hidden="true" />
          </Button>
        ) : canRunNext ? (
          <Button wrap="normal" className="min-h-11 w-full motion-reduce:transform-none motion-reduce:transition-none" disabled={pending} onClick={(event) => open("next", event.currentTarget)}>
            {pending ? "처리 중…" : nextGuide.actionLabel} <ChevronRight aria-hidden="true" />
          </Button>
        ) : action.actionHref && action.actionLabel ? (
          <Button asChild wrap="normal" className="min-h-11 w-full motion-reduce:transform-none motion-reduce:transition-none">
            <Link href={action.actionHref} onClick={onSectionLink}>{action.actionLabel} <ChevronRight aria-hidden="true" /></Link>
          </Button>
        ) : null)}
      </section>
      <AlertDialog open={dialog !== null} onOpenChange={(open) => { if (!open && !saving.current) setDialog(null); }}>
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto rounded-xl motion-reduce:animate-none" onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (trigger.current?.isConnected && !trigger.current.disabled) trigger.current.focus();
          else heading.current?.focus();
        }}>
          <AlertDialogHeader>
            <AlertDialogTitle>{isBank ? "무통장입금 확인" : dialog?.mode === "correct" ? "단계 직접 보정" : "작업 상태 변경"}</AlertDialogTitle>
            <AlertDialogDescription>{isBank ? "은행 거래 내역에서 이 신청의 입금 금액을 확인해 주세요." : dialog?.mode === "correct" ? "실제 작업 기록과 다를 때만 변경하세요." : nextGuide.description}</AlertDialogDescription>
          </AlertDialogHeader>
          {dialog?.mode === "correct" && (
            <Select value={selected} disabled={pending} onValueChange={(value) => {
              setSelected(APPLICATION_STATUSES.find((step) => step === value));
              setDialog({ ...dialog, requestId: crypto.randomUUID() });
              setError(undefined);
            }}>
              <SelectTrigger aria-label="보정할 작업 상태"><SelectValue placeholder="상태 선택" /></SelectTrigger>
              <SelectContent>{APPLICATION_STATUSES.map((step) => <SelectItem key={step} value={step}>{step}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {isBank ? (
            <div className="space-y-3 rounded-lg bg-muted/60 p-3">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                <dt>신청번호</dt><dd className="break-all">{applicationId}</dd>
                <dt>결제수단</dt><dd>무통장입금</dd>
                <dt>저장된 결제 금액</dt><dd className="font-semibold tabular-nums">{dialog?.amount?.toLocaleString("ko-KR")}원</dd>
              </dl>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={depositVerified} disabled={pending} onChange={(event) => setDepositVerified(event.target.checked)} />
                <span>이 신청의 실제 입금 내역과 금액이 일치함을 확인했습니다.</span>
              </label>
            </div>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-lg bg-muted/60 p-3">
              <div><p className={adminTypography.caption}>현재 상태</p><p className={adminTypography.bodyStrong}>{dialog?.before}</p></div>
              <span aria-hidden="true">→</span>
              <div><p className={adminTypography.caption}>변경 후</p><p className={adminTypography.bodyStrong}>{target ?? "선택 필요"}</p></div>
            </div>
          )}
          {(error || block) && <p role="alert" className="text-sm text-destructive">{error || block}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>돌아가기</AlertDialogCancel>
            <Button onClick={() => void save()} disabled={(isBank ? !depositVerified : !target) || !!block || pending || reloadRequired}>
              {pending && <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}
              {pending ? "처리 중…" : isBank ? "입금 확정" : "처리 확정"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
