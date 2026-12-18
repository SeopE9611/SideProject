"use client";

import type { ReactNode } from "react";
import { AdminSemanticBadge } from "@/components/admin/AdminSemanticBadge";
import { adminSurface, adminTypography } from "@/components/admin/admin-typography";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  approvalLabels, cancellationLabels, checkLabels, claimLabels, compareSelection, comparisonPresentation,
  depositLabels, flowLabels, moneyLabel, pgLabels, reasonLabel, recoveryActionLabels, recordLabels, sessionLabel, timeLabel,
  workRecordLabels, workStateLabels, type Candidate, type Comparison,
} from "./reconciliation-view";

export type ComparisonState =
  | { status: "idle" | "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; result: Comparison; checkedAt: string };

function DetailsGroup({ title, fields }: { title: string; fields: Array<[string, ReactNode]> }) {
  return (
    <section className={adminSurface.fieldPanel}>
      <h3 className={adminTypography.panelTitle}>{title}</h3>
      <dl className="mt-2 grid min-w-0 grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
        {fields.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className={adminTypography.caption}>{label}</dt>
            <dd className={`break-all ${adminTypography.body}`}>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function ResultDetails({ result }: { result: Comparison }) {
  const presentation = comparisonPresentation(result);
  const { pg, work } = result;
  return (
    <>
      <div aria-live="polite" className="space-y-2">
        <AdminSemanticBadge tone={presentation.tone}>{presentation.label}</AdminSemanticBadge>
        {presentation.needsReview ? <p className={adminTypography.warning}>관리자 추가 확인이 필요합니다.</p> : null}
        {result.reasons.length > 0 ? (
          <ul className={`list-disc space-y-1 pl-4 ${adminTypography.meta}`}>
            {result.reasons.map((reason) => <li key={reason}>{reasonLabel(reason)}</li>)}
          </ul>
        ) : null}
      </div>
      <DetailsGroup title="PG 거래 확인" fields={[
        ["상태", pgLabels[pg.state]],
        ["승인 시각", timeLabel(pg.approvedAt)],
        ["거절 시각", timeLabel(pg.failedAt)],
        ["취소 누계", moneyLabel(pg.canceledTotal)],
        ["최종 잔액", moneyLabel(pg.balance)],
      ]} />
      <DetailsGroup title="내부 업무 확인" fields={[
        ["업무 기록", work ? workRecordLabels[work.record] : "미확인"],
        ["처리 상태", work ? workStateLabels[work.state] : "미확인"],
        ["완료 이력", work ? checkLabels[work.completionHistory] : "미확인"],
        ["재고 반영 근거", work ? checkLabels[work.stock] : "미확인"],
        ["포인트 반영 근거", work ? checkLabels[work.points] : "미확인"],
        ["이용권·연결 신청", work ? checkLabels[work.linkedWork] : "미확인"],
        ["보증금 반환", work ? depositLabels[work.deposit] : "미확인"],
      ]} />
    </>
  );
}

export default function ReconciliationDetails({
  candidate, comparison, demoReadOnly, recoveryEnabled, recovery, onRecover, onClose, onCompare, restoreFocus,
}: {
  candidate: Candidate | null;
  comparison: ComparisonState;
  demoReadOnly: boolean;
  recoveryEnabled: boolean;
  recovery: { pending: boolean; error?: string };
  onRecover: () => void;
  onClose: () => void;
  onCompare: () => void;
  restoreFocus: () => void;
}) {
  const comparing = comparison.status === "loading";
  const comparisonUnavailable = demoReadOnly || !candidate || !compareSelection(candidate);
  const offer = comparison.status === "ready" && "recovery" in comparison.result ? comparison.result.recovery : null;
  const executable = recoveryEnabled && !demoReadOnly && Boolean(offer && candidate?.sessionId);
  return (
    <Dialog open={candidate !== null} onOpenChange={(open) => { if (!open && !recovery.pending) onClose(); }}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[44rem]"
        onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
      >
        <DialogHeader className="shrink-0 border-b border-border px-4 py-4 pr-16 text-left sm:px-6">
          <DialogTitle>결제 대사 상세</DialogTitle>
          <DialogDescription>선택한 거래의 기록을 조회합니다. 대조 결과만으로 복구 가능 여부를 확정할 수 없습니다.</DialogDescription>
        </DialogHeader>
        {candidate ? (
          <>
            <div className="min-h-0 space-y-4 overflow-y-auto px-4 py-4 sm:px-6" aria-busy={comparing || recovery.pending}>
              <DetailsGroup title="거래 정보" fields={[
                ["결제 유형", candidate.flow ? flowLabels[candidate.flow] : "미확인"],
                ["승인 원금", moneyLabel(candidate.amount)],
                ["내부 업무 ID", candidate.workId ?? "미확인"],
                ["결제 세션 ID", candidate.sessionId ?? "미확인"],
                ["PG 주문번호", candidate.pgOrderId ?? "미확인"],
                ["결제 세션 상태", sessionLabel(candidate.sessionStatus)],
                ["후보 기록 생성", timeLabel(candidate.createdAt)],
                ["후보 기록 변경", timeLabel(candidate.updatedAt)],
                ["마지막 대조 확인", comparison.status === "ready" ? timeLabel(comparison.checkedAt) : "대조 전"],
              ]} />
              <DetailsGroup title="후보로 식별된 근거" fields={[
                ["대사 사유", candidate.reasons.map(reasonLabel).join(" · ")],
                ["승인·취소 근거", `${approvalLabels[candidate.approval]} · ${cancellationLabels[candidate.cancellation]}`],
                ["업무 연결", recordLabels[candidate.work]],
                ["선점 정보", claimLabels[candidate.claim]],
              ]} />
              {comparison.status === "ready" ? <ResultDetails result={comparison.result} /> : null}
              {comparison.status === "error" ? (
                <p role="alert" className={adminTypography.warning}>{comparison.message}</p>
              ) : null}
              {recovery.error ? <p role="alert" className={adminTypography.warning}>{recovery.error}</p> : null}
              <p className={adminTypography.meta}>
                {!recoveryEnabled || demoReadOnly ? "이 환경에서는 복구를 실행할 수 없습니다."
                  : executable && offer ? `복구 가능 작업 · ${recoveryActionLabels[offer.action]} · 실행 시 최신 근거를 다시 확인합니다.`
                    : comparison.status === "ready" ? "자동으로 적용할 수 있는 복구 조건이 확인되지 않았습니다. 관리자 확인이 필요합니다."
                      : "거래 대조를 실행하면 지원되는 복구 조건을 확인할 수 있습니다."}
              </p>
            </div>
            <DialogFooter className="shrink-0 border-t border-border px-4 py-3 sm:items-center sm:px-6">
              <p role="status" className={`sm:mr-auto ${adminTypography.caption}`}>
                {demoReadOnly ? "포트폴리오 데모에서는 PG 거래 대조를 실행할 수 없습니다."
                  : comparisonUnavailable ? "내부 거래를 식별할 근거가 부족해 대조할 수 없습니다."
                    : recovery.pending ? "복구 결과를 확인하는 중입니다."
                      : comparing ? "선택한 거래를 대조하는 중입니다." : ""}
              </p>
              <Button type="button" onClick={onCompare} disabled={comparisonUnavailable || comparing || recovery.pending}>
                {comparing ? "대조 중" : "거래 대조"}
              </Button>
              {executable && offer ? (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button type="button" variant="outline" disabled={recovery.pending}>복구 실행</Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
                    <AlertDialogHeader>
                      <AlertDialogTitle>{recoveryActionLabels[offer.action]}</AlertDialogTitle>
                      <AlertDialogDescription className="break-all">
                        대상 {candidate.workId ?? candidate.sessionId}의 결제 의도 상태를 변경합니다. 실행 시 거래 근거와 선점 소유권을 다시 확인합니다.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>닫기</AlertDialogCancel>
                      <AlertDialogAction onClick={onRecover}>확인 및 실행</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              ) : null}
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
