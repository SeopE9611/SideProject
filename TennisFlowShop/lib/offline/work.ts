import type { OfflineKind, OfflineStatus, OfflinePaymentStatus } from "@/types/admin/offline";

// 기존 문서에는 필드가 없다. 최초 쓰기도 읽을 때 확인한 값으로만 허용한다.
export function workRevisionFilter(expectedRevision: number) {
  return expectedRevision === 0
    ? { $or: [{ workRevision: { $exists: false } }, { workRevision: 0 }] }
    : { workRevision: expectedRevision };
}

export const workConflict = {
  code: "OFFLINE_WORK_CONFLICT",
  message: "다른 관리자가 이 작업을 변경했습니다. 최신 내용을 확인한 후 다시 진행해 주세요.",
};

type Work = {
  kind: OfflineKind;
  status: OfflineStatus;
  payment?: { status: OfflinePaymentStatus };
  paymentAccounting?: unknown;
  paymentExcluded?: boolean;
  privatePaymentSync?: { paymentStatus?: string };
  packageUsage?: { passId?: string; consumptionId?: string; reverted?: boolean; revertedAt?: unknown };
};

export function nextWork(record: Work): { label: string; status?: OfflineStatus; issue?: string; payment?: boolean } {
  const usage = record.packageUsage;
  const paid = record.payment?.status;
  if (usage?.passId && !usage.consumptionId && !usage.reverted && !usage.revertedAt) {
    return { label: "보정 확인", issue: "패키지 차감 연결 확인 필요" };
  }
  if (record.privatePaymentSync?.paymentStatus === "결제취소") {
    return { label: "기록 보기", issue: "개인결제 취소됨" };
  }
  if (record.status === "canceled" || paid === "refunded") return { label: "기록 보기" };
  if (record.kind === "stringing") {
    if (record.status === "received") return { label: "작업 시작", status: "in_progress" };
    if (record.status === "in_progress") return { label: "완료 처리", status: "completed" };
  }
  if (paid === "pending" && !record.paymentExcluded && !record.paymentAccounting) {
    return { label: record.status === "picked_up" ? "결제 기록 확인" : "결제 기록", payment: true };
  }
  if (record.kind === "stringing" && record.status === "completed" && paid === "paid") {
    return { label: "수령 확인", status: "picked_up" };
  }
  return { label: "기록 보기" };
}
