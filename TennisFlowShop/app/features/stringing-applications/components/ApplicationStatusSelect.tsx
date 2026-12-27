"use client";

import { useTransition, useState, useEffect } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SemanticBadge as Badge } from "@/components/badges/SemanticBadge";
import { adminMutator, AdminFetchError } from "@/lib/admin/adminFetcher";
import { APPLICATION_STATUSES } from "@/lib/application-status";
import { useRouter } from "next/navigation";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import { badgeToneVariant, getApplicationStatusTone } from "@/lib/badge-style";

interface Props {
  applicationId: string;
  currentStatus: string;
  workflowRevision: string;
  onUpdated?: () => void | Promise<void>; // 상태 변경 후 SWR 갱신 트리거
  disabled?: boolean;
  workPaymentCheckRequired?: boolean;
}

export function requestApplicationStatusChange(
  applicationId: string,
  status: string,
  expectedStatus: string,
  expectedRevision: string,
  requestId = crypto.randomUUID(),
) {
  return adminMutator<{ success: boolean; noop?: boolean }>(`/api/applications/stringing/${applicationId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status, expectedStatus, expectedRevision, requestId }),
  });
}

export function ApplicationStatusSelect({
  applicationId,
  currentStatus,
  workflowRevision,
  onUpdated,
  disabled = false,
  workPaymentCheckRequired = false,
}: Props) {
  const [isPending, startTransition] = useTransition();
  const [selectedStatus, setSelectedStatus] = useState(currentStatus);
  const router = useRouter();
  const isCancelled = selectedStatus === "취소";
  const isDisabled = disabled || isPending || isCancelled || !workflowRevision;

  // 상태 동기화
  useEffect(() => {
    setSelectedStatus(currentStatus);
  }, [currentStatus]);

  const handleChange = (newStatus: string) => {
    if (isDisabled || newStatus === currentStatus) return;
    startTransition(async () => {
      try {
        const result = await requestApplicationStatusChange(applicationId, newStatus, currentStatus, workflowRevision);
        setSelectedStatus(newStatus);
        showSuccessToast(result.noop ? "이미 적용된 상태입니다." : "상태가 성공적으로 변경되었습니다.");
      } catch (err) {
        showErrorToast(err instanceof Error ? err.message : "상태 변경 중 오류가 발생했습니다.");
        if (!(err instanceof AdminFetchError) || err.status !== 409) return;
        setSelectedStatus(currentStatus);
      }
      router.refresh();
      try {
        await onUpdated?.();
      } catch {
        showErrorToast("최신 신청 상태를 조회하지 못했습니다. 화면을 새로고침해 주세요.");
      }
    });
  };

  return (
    <Select value={selectedStatus} onValueChange={handleChange} disabled={isDisabled}>
      <SelectTrigger className="w-[140px]">
        {isCancelled ? (
          <span className="text-muted-foreground">{selectedStatus} (변경 불가)</span>
        ) : (
          <SelectValue placeholder="상태 선택" />
        )}
      </SelectTrigger>
      <SelectContent>
        {APPLICATION_STATUSES.map((status) => (
          <SelectItem key={status} value={status} disabled={workPaymentCheckRequired && ["접수완료", "작업 중", "교체완료"].includes(status)}>
            <Badge
              variant={badgeToneVariant(getApplicationStatusTone(status))}
              className="px-2 py-1 rounded text-ui-label"
            >
              {status}
            </Badge>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
