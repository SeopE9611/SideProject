"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import RefundAccountFields from "@/components/refund/RefundAccountFields";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { validateRefundAccountInput } from "@/lib/cancel-request/refund-account-client";
import {
  UNSAVED_CHANGES_MESSAGE,
  useUnsavedChangesGuard,
} from "@/lib/hooks/useUnsavedChangesGuard";
import { showErrorToast } from "@/lib/toast";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

interface CancelStringingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (params: {
    reasonCode: string;
    reasonText?: string;
    refundAccount?: {
      bank: string;
      account: string;
      holder: string;
    };
  }) => void | Promise<void>;
  isSubmitting?: boolean;
  needsRefundAccount?: boolean;
  noRefundAccountMessage?: string;
}

const CancelStringingDialog = ({
  open,
  onOpenChange,
  onConfirm,
  isSubmitting = false,
  needsRefundAccount = true,
  noRefundAccountMessage = "카드 결제 취소는 환불계좌 없이 요청할 수 있습니다. 관리자 승인 후 결제사 취소 또는 주문 취소 흐름에 따라 처리됩니다.",
}: CancelStringingDialogProps) => {
  const trigger = useRef<HTMLElement | null>(null);
  const confirming = useRef(false);
  const overlayPressed = useRef(false);
  // 로컬 상태: 사유 선택값, 기타 입력값
  const [selectedReason, setSelectedReason] = useState<string | undefined>();
  const [otherReason, setOtherReason] = useState("");
  const [refundBank, setRefundBank] = useState<string>("");
  const [refundAccount, setRefundAccount] = useState("");
  const [refundHolder, setRefundHolder] = useState("");

  // 입력/선택이 있는 상태에서 이탈(뒤로가기/링크/탭닫기) 방지
  const hasRefundAccountInput =
    refundBank !== "" || refundAccount.trim().length > 0 || refundHolder.trim().length > 0;
  const isDirty =
    open &&
    (selectedReason !== undefined ||
      otherReason.trim().length > 0 ||
      (needsRefundAccount && hasRefundAccountInput));
  useUnsavedChangesGuard(isDirty);

  // X/오버레이/ESC/닫기 버튼으로 “모달 자체”를 닫을 때도 입력 유실 방지
  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) return onOpenChange(true);
    if (isSubmitting || confirming.current) return;
    if (isDirty && !window.confirm(UNSAVED_CHANGES_MESSAGE)) return;

    const previousTrigger = trigger.current;
    trigger.current = null;
    flushSync(() => onOpenChange(false));
    if (previousTrigger?.isConnected) previousTrigger.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (open) return;
    const previousTrigger = trigger.current;
    trigger.current = null;
    overlayPressed.current = false;
    if (previousTrigger?.isConnected) previousTrigger.focus({ preventScroll: true });
  }, [open]);

  // 모달이 닫힐 때마다 선택값 초기화
  useEffect(() => {
    if (!open) {
      setSelectedReason(undefined);
      setOtherReason("");
      setRefundBank("");
      setRefundAccount("");
      setRefundHolder("");
    }
  }, [open]);

  const handleSubmit = async () => {
    if (isSubmitting || confirming.current) return;
    if (!selectedReason) {
      showErrorToast("취소 사유를 선택해주세요.");
      return;
    }
    if (selectedReason === "기타" && !otherReason.trim()) {
      showErrorToast("기타 사유를 입력해주세요.");
      return;
    }
    const refund = needsRefundAccount
      ? validateRefundAccountInput({ bank: refundBank, account: refundAccount, holder: refundHolder })
      : null;
    if (refund && !refund.ok) {
      showErrorToast(refund.message);
      return;
    }

    confirming.current = true;
    try {
      await onConfirm({
        reasonCode: selectedReason,
        reasonText: selectedReason === "기타" ? otherReason.trim() : undefined,
        ...(refund?.ok ? { refundAccount: refund.value } : {}),
      });
    } finally {
      confirming.current = false;
    }
  };

  if (!open) return null;

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <div
        onPointerDownCapture={(event) => {
          overlayPressed.current =
            event.pointerType !== "touch" &&
            event.button === 0 &&
            !event.ctrlKey &&
            event.target instanceof Element &&
            event.target.matches('[data-slot="dialog-overlay"]');
        }}
        onClickCapture={(event) => {
          const pressedOverlay = overlayPressed.current;
          overlayPressed.current = false;
          if (!pressedOverlay || !(event.target instanceof Element) ||
              !event.target.matches('[data-slot="dialog-overlay"]')) return;
          event.preventDefault();
          event.stopPropagation();
          handleOpenChange(false);
        }}
      >
        <DialogContent
          onOpenAutoFocus={() => {
            trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => {
            // 클릭이 끝날 때까지 오버레이를 유지해 배경 버튼 실행을 막습니다.
            event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>신청 취소 요청</DialogTitle>
            <DialogDescription>취소 사유를 선택해 주세요. 접수 후 기존 취소 절차에 따라 처리됩니다.</DialogDescription>
          </DialogHeader>

          {/* 사유 선택 */}
          <div className="space-y-2 py-4">
            <Label>취소 사유</Label>
            <Select value={selectedReason} onValueChange={setSelectedReason}>
              <SelectTrigger>
                <SelectValue placeholder="사유 선택" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="단순 변심">단순 변심</SelectItem>
                <SelectItem value="상품 정보와 다름">상품 정보와 다름</SelectItem>
                <SelectItem value="배송 지연">배송 지연</SelectItem>
                <SelectItem value="다른 상품으로 대체">다른 상품으로 대체</SelectItem>
                <SelectItem value="기타">기타</SelectItem>
              </SelectContent>
            </Select>

            {selectedReason === "기타" && (
              <Textarea
                className="mt-2"
                placeholder="기타 사유를 입력해주세요"
                value={otherReason}
                onChange={(e) => setOtherReason(e.target.value)}
              />
            )}
            {needsRefundAccount ? (
              <RefundAccountFields
                bank={refundBank}
                account={refundAccount}
                holder={refundHolder}
                onBankChange={setRefundBank}
                onAccountChange={setRefundAccount}
                onHolderChange={setRefundHolder}
                description="취소 승인 시 환불에 사용할 계좌입니다."
                disabled={isSubmitting}
              />
            ) : (
              <div className="rounded-md border border-border/60 bg-muted/30 p-3 text-ui-body-sm text-muted-foreground">
                {noRefundAccountMessage}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={isSubmitting}>
              돌아가기
            </Button>
            <Button variant="destructive" onClick={handleSubmit} disabled={isSubmitting}>
              {isSubmitting ? "요청 처리 중..." : "취소 요청하기"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </div>
    </Dialog>
  );
};

export default CancelStringingDialog;
