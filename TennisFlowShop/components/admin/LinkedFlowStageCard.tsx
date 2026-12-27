"use client";

import { useRef, useState, type MouseEventHandler, type ReactNode } from "react";
import { Check, ChevronRight, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { adminTypography } from "@/components/admin/admin-typography";
import { adminMutator } from "@/lib/admin/adminFetcher";
import {
  buildLinkedFlowStagePreview,
  getLinkedFlowStageLabelForDisplay,
  inferLinkedFlowStage,
  LINKED_FLOW_STAGE_LIST,
  type LinkedFlowStage,
  mapStageToApplicationStatus,
  mapStageToOrderStatus,
} from "@/lib/admin/linked-flow-stage";
import { isOrderConfirmedStatus, isOrderDeliveredStatus } from "@/lib/status/flow-status";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import { cn } from "@/lib/utils";

type StageResponse = {
  success?: boolean;
  message?: string;
  noop?: boolean;
  order?: { nextStatus?: string };
  application?: { id?: string; nextStatus?: string };
};

interface Props {
  orderId: string;
  applicationId: string;
  revision: string | null;
  orderStatus: string;
  applicationStatus: string;
  paymentStatus: string;
  paymentVerified: boolean;
  canConfirmBankTransfer: boolean;
  paymentWaiting: boolean;
  shippingReady: boolean;
  shippingInfo: { shippingMethod?: string; deliveryMethod?: string };
  isVisitPickup: boolean;
  readOnly: boolean;
  blockedReason: string | null;
  fallbackAction: ReactNode;
  onSectionLink: MouseEventHandler<HTMLAnchorElement>;
  onSaved: (result: StageResponse) => Promise<void>;
}

const actionLabels: Record<LinkedFlowStage, string> = {
  결제대기: "결제대기 처리",
  신청접수: "신청 접수 처리",
  작업중: "교체 작업 시작",
  인도준비: "교체 작업 완료 처리",
  인도완료: "인도 완료 처리",
};

export default function LinkedFlowStageCard({
  orderId, applicationId, revision, orderStatus, applicationStatus, paymentStatus,
  paymentVerified, canConfirmBankTransfer, paymentWaiting, shippingReady,
  shippingInfo, isVisitPickup, readOnly, blockedReason, fallbackAction, onSectionLink, onSaved,
}: Props) {
  // 배송 등록이 주문을 먼저 배송중으로 바꾼 경우에도 저장된 신청서에서 실제 작업 단계를 읽는다.
  const stageOrderStatus = isOrderConfirmedStatus(orderStatus) ? "배송완료"
    : orderStatus !== "배송완료" && applicationStatus === "교체완료" ? "배송중"
    : orderStatus !== "배송완료" && applicationStatus === "검토 중" ? "대기중"
    : orderStatus === "배송중" && ["접수완료", "작업 중"].includes(applicationStatus)
      ? "결제완료" : orderStatus;
  const currentStage = inferLinkedFlowStage(stageOrderStatus, applicationStatus);
  const currentIndex = currentStage ? LINKED_FLOW_STAGE_LIST.indexOf(currentStage) : -1;
  const needsHandoffPreparation = currentStage === "인도준비" && orderStatus !== "배송중";
  const nextStage = needsHandoffPreparation ? "인도준비"
    : currentIndex >= 0 ? LINKED_FLOW_STAGE_LIST[currentIndex + 1] : undefined;
  const stageLabel = (stage: LinkedFlowStage) => stage === "인도준비" && !isVisitPickup
    ? "반송 준비" : getLinkedFlowStageLabelForDisplay(stage, shippingInfo);
  const currentLabel = currentStage ? stageLabel(currentStage) : "단계 확인 필요";
  const [dialog, setDialog] = useState<"next" | "correction" | "bank" | null>(null);
  const [selectedStage, setSelectedStage] = useState<LinkedFlowStage | undefined>();
  const [previewSnapshot, setPreviewSnapshot] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [reloadRequired, setReloadRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);
  const focusReturn = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const snapshot = JSON.stringify([revision, orderStatus, applicationStatus, paymentStatus, paymentVerified, shippingReady, isVisitPickup]);

  const getTargetBlock = (stage: LinkedFlowStage) => {
    if (blockedReason) return blockedReason;
    if (reloadRequired) return "최신 상태를 확인하려면 페이지를 새로고침하세요.";
    if (stage === "결제대기") {
      return paymentWaiting ? null : "결제 상태는 결제 정보에서 먼저 확인하세요.";
    }
    if (!paymentVerified) return "결제 근거를 확인한 뒤 교체 작업을 처리하세요.";
    if ((stage === "인도준비" || stage === "인도완료") && !shippingReady) {
      return isVisitPickup ? "방문 수령 정보를 먼저 등록하세요." : "반송 정보를 먼저 등록하세요.";
    }
    if (stage === "인도완료" && !isOrderDeliveredStatus(orderStatus) &&
      (orderStatus !== "배송중" || applicationStatus !== "교체완료")) {
      return "교체 작업 완료와 인도 준비를 먼저 처리해 주세요.";
    }
    return null;
  };

  const nextBlock = nextStage === "작업중" && !["접수완료", "작업 대기"].includes(applicationStatus)
    ? "신청서 접수 상태를 먼저 확인하세요."
    : nextStage ? getTargetBlock(nextStage) : null;
  const canRunNext = !readOnly && !!nextStage && !nextBlock;
  const target = dialog === "next" ? nextStage : dialog === "correction" ? selectedStage : undefined;
  const targetBlock = dialog && previewSnapshot !== snapshot
    ? "주문 또는 신청서가 변경되었습니다. 창을 닫고 최신 상태를 다시 확인하세요."
    : dialog === "bank" ? blockedReason || (!canConfirmBankTransfer ? "입금 확인 대상이 아닙니다." : null)
      : dialog === "next" ? nextBlock : target ? getTargetBlock(target) : null;
  const noChange = target && mapStageToOrderStatus(target) === orderStatus &&
    mapStageToApplicationStatus(target) === applicationStatus;
  const targetPreview = target ? buildLinkedFlowStagePreview({
    stage: target,
    orderPreviousStatus: orderStatus,
    orderNextStatus: mapStageToOrderStatus(target),
    applicationPreviousStatus: applicationStatus,
    applicationNextStatus: mapStageToApplicationStatus(target),
    shippingLike: shippingInfo,
  }).split(" · ") : [];
  const shippingStepBlocked = nextStage && (nextStage === "인도준비" || nextStage === "인도완료") && !shippingReady;
  const nextDescription = nextStage === "작업중" ? "라켓과 작업 사양을 확인한 뒤 시작하세요."
    : nextStage === "인도준비" ? "교체 작업을 마치고 인도 정보를 확인하세요."
    : nextStage === "인도완료"
      ? isVisitPickup ? "고객이 실제로 라켓을 수령했는지 확인하세요." : "택배가 실제로 배송 완료되었는지 확인하세요."
      : "신청 내용을 확인한 뒤 접수를 처리하세요.";

  const openDialog = (mode: "next" | "correction" | "bank", button: HTMLButtonElement) => {
    focusReturn.current = button;
    setSelectedStage(currentStage ?? undefined);
    setPreviewSnapshot(snapshot);
    setError(null);
    setDialog(mode);
  };

  const handleSave = async () => {
    if (saving.current || readOnly || !revision || (dialog !== "bank" && !target) || targetBlock || noChange) return;
    saving.current = true;
    setIsPending(true);
    setError(null);

    try {
      const result = await adminMutator<StageResponse>(
        `/api/admin/linked-flows/order-stringing/${orderId}/stage`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(dialog === "bank" ? { action: "confirm_bank_transfer" } : { stage: target }),
            applicationId,
            expectedRevision: revision,
          }),
        },
      );
      if (!result?.success) throw new Error(result?.message || "연결 진행 단계 변경에 실패했습니다.");
      setDialog(null);
      showSuccessToast(result.message || (result.noop
        ? "변경 사항이 없습니다."
        : target ? `'${getLinkedFlowStageLabelForDisplay(target, shippingInfo)}' 단계로 처리했습니다.` : "입금 확인을 완료했습니다."));
      try {
        await onSaved(result);
      } catch {
        setReloadRequired(true);
        showErrorToast("저장은 완료했습니다. 최신 상태를 확인하려면 페이지를 새로고침하세요.");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "연결 진행 단계 변경 중 오류가 발생했습니다.";
      setError(message);
      showErrorToast(message);
    } finally {
      saving.current = false;
      setIsPending(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 ref={heading} tabIndex={-1} className={adminTypography.sectionTitle}>교체 작업 진행</h2>
        <p aria-live="polite" className={cn(adminTypography.caption, "mt-0.5")}>
          <span key={currentStage} className="motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200">
            현재 단계 · {currentLabel}
          </span>
        </p>
      </div>
      <ol className="grid gap-1.5 sm:grid-cols-5" aria-label="연결 진행 단계">
        {LINKED_FLOW_STAGE_LIST.map((stage, index) => {
          const current = index === currentIndex;
          const done = stage === "결제대기" ? paymentVerified && !current
            : currentIndex > index || (current && stage === "인도완료");
          return (
            <li key={stage} aria-current={current ? "step" : undefined} className="relative min-w-0">
              {index > 0 && (
                <span aria-hidden="true" className={cn(
                  "absolute -left-1.5 top-5 hidden h-px w-1.5 transition-colors duration-200 motion-reduce:transition-none sm:block",
                  currentIndex >= index ? "bg-success" : "bg-border",
                )} />
              )}
              <div className={cn(
                "flex min-w-0 items-center gap-2 rounded-md border p-2 transition-colors duration-200 motion-reduce:transition-none sm:flex-col sm:items-start",
                done ? "border-success/30 bg-success/5" : current ? "border-primary/40 bg-primary/10" : "border-border",
              )}>
                <span aria-hidden="true" className={cn(
                  "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold transition-colors duration-200 motion-reduce:transition-none",
                  done ? "bg-success/10 text-success" : current ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
                )}>
                  {done ? <Check className="size-4" /> : index + 1}
                </span>
                <span className="min-w-0 break-keep text-sm font-medium [overflow-wrap:anywhere]">
                  {stageLabel(stage)}
                  <span className={cn(adminTypography.caption, "ml-2 sm:ml-0 sm:block")}>
                    {done ? "완료" : current ? "현재 단계" : "대기"}
                  </span>
                </span>
              </div>
            </li>
          );
        })}
      </ol>

      <div id="admin-order-action">
        {!readOnly && !blockedReason && !reloadRequired && canConfirmBankTransfer ? (
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
            <p className={cn(adminTypography.body, "min-w-0 flex-1 basis-48")}>실제 입금 내역을 확인한 뒤 처리하세요.</p>
            <Button disabled={isPending} className="ml-auto motion-reduce:transform-none motion-reduce:transition-none"
              onClick={(event) => openDialog("bank", event.currentTarget)}>입금 확인</Button>
          </div>
        ) : canRunNext ? (
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
            <div className="min-w-0 flex-1 basis-48">
              <h3 className={adminTypography.panelTitle}>현재 처리할 업무</h3>
              <p className={cn(adminTypography.caption, "mt-1")}>{nextDescription}</p>
            </div>
            <Button wrap="normal" disabled={isPending} className="ml-auto motion-reduce:transform-none motion-reduce:transition-none"
              onClick={(event) => openDialog("next", event.currentTarget)}>
              {needsHandoffPreparation ? "인도 준비 처리" : actionLabels[nextStage]} <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        ) : !readOnly && reloadRequired ? (
          <p role="status" className={adminTypography.warning}>저장은 완료했습니다. 최신 상태를 확인하려면 페이지를 새로고침하세요.</p>
        ) : !readOnly && nextStage && !blockedReason && nextBlock ? (
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
            <p className={cn(adminTypography.body, "min-w-0 flex-1 basis-48")}>{nextBlock}</p>
            <Button asChild variant="outline" className="ml-auto">
              <a href={!paymentVerified ? "#admin-order-payment" : shippingStepBlocked ? "#admin-order-shipping" : "#admin-order-linked"}
                onClick={onSectionLink}>
                {!paymentVerified ? "결제 정보 확인" : shippingStepBlocked ? "배송·수령 정보 보기" : "신청서 정보 보기"}
              </a>
            </Button>
          </div>
        ) : (
          <>
            {blockedReason && nextStage && !readOnly && <p className={cn(adminTypography.warning, "mb-2")}>{blockedReason}</p>}
            {fallbackAction}
          </>
        )}
      </div>

      {!readOnly && !blockedReason && !reloadRequired && (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" disabled={isPending} onClick={(event) => openDialog("correction", event.currentTarget)}>
            단계 직접 보정
          </Button>
        </div>
      )}

      <AlertDialog open={dialog !== null} onOpenChange={(open) => {
        if (!open && !saving.current) setDialog(null);
      }}>
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto break-keep [overflow-wrap:anywhere] motion-reduce:animate-none"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = focusReturn.current;
            if (trigger?.isConnected && !trigger.disabled) trigger.focus();
            else heading.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{dialog === "bank" ? "무통장입금 확인" : dialog === "correction" ? "단계 직접 보정" : "교체 작업 단계 변경"}</AlertDialogTitle>
            <AlertDialogDescription>
              {dialog === "bank" ? "입금 내역을 대조한 뒤 결제 확인을 확정하세요."
                : dialog === "correction"
                ? "실제 결제·작업 기록과 상태가 다를 때만 보정하세요. 결제를 되돌리는 처리는 결제 정보에서 확인하세요."
                : nextDescription}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {dialog === "correction" && (
            <Select value={selectedStage} disabled={isPending} onValueChange={(value) => setSelectedStage(value as LinkedFlowStage)}>
              <SelectTrigger aria-label="보정할 연결 단계"><SelectValue placeholder="단계 선택" /></SelectTrigger>
              <SelectContent>
                {LINKED_FLOW_STAGE_LIST.map((stage) => (
                  <SelectItem key={stage} value={stage}>{stageLabel(stage)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {target && (
            <ul className={cn(adminTypography.body, "space-y-1 rounded-md bg-muted p-3")}>
              <li>진행 단계: {currentLabel} → {stageLabel(target)}</li>
              {targetPreview.slice(1).map((line) => <li key={line}>{line}</li>)}
            </ul>
          )}
          {dialog === "bank" && <p className={adminTypography.body}>결제 상태: {paymentStatus} → 결제완료</p>}
          {(error || targetBlock) && <p role="alert" className="text-sm text-destructive">{error || targetBlock}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>돌아가기</AlertDialogCancel>
            <Button className="motion-reduce:transform-none motion-reduce:transition-none" onClick={() => void handleSave()} disabled={isPending || !revision || (dialog !== "bank" && !target) || !!targetBlock || !!noChange}>
              {isPending && <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}
              {isPending ? "처리 중…" : "처리 확정"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
