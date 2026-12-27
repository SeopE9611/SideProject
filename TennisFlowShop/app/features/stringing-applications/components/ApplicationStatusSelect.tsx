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
import { APPLICATION_STATUSES } from "@/lib/application-status";
import { useRouter } from "next/navigation";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import { badgeToneVariant, getApplicationStatusTone } from "@/lib/badge-style";

interface Props {
  applicationId: string;
  currentStatus: string;
  onUpdated?: () => void; // 상태 변경 후 SWR 갱신 트리거
  disabled?: boolean;
  workPaymentCheckRequired?: boolean;
}

export function requestApplicationStatusChange(applicationId: string, status: string) {
  return fetch(`/api/applications/stringing/${applicationId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
    credentials: "include",
  });
}

export function ApplicationStatusSelect({
  applicationId,
  currentStatus,
  onUpdated,
  disabled = false,
  workPaymentCheckRequired = false,
}: Props) {
  const [isPending, startTransition] = useTransition();
  const [selectedStatus, setSelectedStatus] = useState(currentStatus);
  const router = useRouter();
  const isCancelled = selectedStatus === "취소";
  const isDisabled = disabled || isPending || isCancelled;

  // 상태 동기화
  useEffect(() => {
    setSelectedStatus(currentStatus);
  }, [currentStatus]);

  const handleChange = (newStatus: string) => {
    setSelectedStatus(newStatus);
    startTransition(async () => {
      try {
        const res = await requestApplicationStatusChange(applicationId, newStatus);

        if (!res.ok) throw new Error("상태 변경 실패");

        showSuccessToast("상태가 성공적으로 변경되었습니다.");
        onUpdated?.(); //  상태 변경 후 부모에서 mutate() 실행
        router.refresh();
      } catch (err) {
        showErrorToast("상태 변경 중 오류가 발생했습니다.");
        setSelectedStatus(currentStatus);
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
