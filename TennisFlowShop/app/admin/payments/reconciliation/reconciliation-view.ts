import { adminFetcher, ensureAdminMutationSucceeded } from "@/lib/admin/adminFetcher";
import { formatKoreanDateTime } from "@/lib/korean-date";
import type { listNiceReconciliation, NiceReconciliationFlow, NiceReconciliationSelection } from "@/lib/payments/nice/reconciliation";
import type { compareNiceReconciliation, NiceComparisonResult } from "@/lib/payments/nice/reconciliation-compare";

export type CandidatePage = Awaited<ReturnType<typeof listNiceReconciliation>>;
export type Candidate = CandidatePage["items"][number];
export type Comparison = Awaited<ReturnType<typeof compareNiceReconciliation>>;
type CandidateReason = Candidate["reasons"][number];
export type Filters = { flow: "" | NiceReconciliationFlow; reason: "" | CandidateReason; from: string; to: string };
export const emptyFilters: Filters = { flow: "", reason: "", from: "", to: "" };

const endpoint = "/api/admin/payments/nice/reconciliation";

export const flowLabels: Record<NiceReconciliationFlow, string> = {
  private_payment: "개인결제",
  checkout_order: "일반 주문",
  racket_order: "라켓 구매",
  rental_order: "대여",
  package_order: "패키지",
};

export const candidateReasonLabels: Record<CandidateReason, string> = {
  approval_unknown: "승인 결과 불명",
  approved_work_missing: "승인 후 업무 기록 미확인",
  session_completion_pending: "세션 완료 기록 확인 필요",
  claim_stale: "장시간 이어진 승인 선점",
  claim_owner_mismatch: "선점 소유권 불일치",
  private_claim_conflict: "개인결제 선점 정보 충돌",
  cancel_unknown: "취소 결과 불명",
  cancel_evidence_missing: "전체 취소 근거 부족",
  claim_remaining_after_cancel: "취소 이후 선점 정보 잔존",
  cancel_work_mismatch: "취소 후처리 불일치",
  deposit_mismatch: "보증금 반환 근거 불일치",
  package_pass_missing: "연결 이용권 누락",
  rental_application_mismatch: "연결 교체 신청 불일치",
  rental_stringing_selection_unconfirmed: "대여 스트링 선택 근거 미확인",
  identity_unconfirmed: "거래 식별 근거 부족",
  lookup_limited: "연결 조회 시간 초과",
};

const comparisonLabels: Record<NiceComparisonResult, string> = {
  approved_work_matched: "승인·업무 기록 일치",
  approved_work_missing: "결제 확인됨 · 업무 기록 없음 또는 처리 대기",
  approved_work_partial: "일부 업무 확인 필요",
  full_cancel_work_matched: "전체 취소·업무 상태 일치",
  full_cancel_work_mismatch: "전체 취소 후처리 확인 필요",
  partial_cancel_matched: "부분 취소 확인",
  partial_cancel_work_mismatch: "부분 취소와 내부 업무 불일치",
  verified_declined: "결제 거절 확인",
  decline_work_mismatch: "결제 거절과 내부 업무 불일치",
  transaction_mismatch: "거래 정보 불일치",
  claim_owner_mismatch: "선점 정보 확인 필요",
  pg_unconfirmed: "PG 거래 확인 실패",
  internal_work_unconfirmed: "내부 업무 추가 확인 필요",
};

const comparisonReasons: Record<string, string> = {
  identity_unconfirmed: "원거래를 식별할 근거가 부족합니다.",
  internal_lookup_limited: "연결 기록 조회 시간이 초과됐습니다.",
  selection_changed: "조회 중 거래 기록이 변경됐습니다. 목록을 새로고침해 주세요.",
  order_date_unconfirmed: "TID가 없고 원승인 주문일을 확인할 수 없습니다.",
  pg_identity_or_result_missing: "PG 응답에 거래 식별 정보 또는 결과 근거가 부족합니다.",
  decline_evidence_unavailable: "거절을 확정할 근거가 부족합니다.",
  pg_status_unconfirmed: "PG 거래 상태를 확인할 수 없습니다.",
  pg_cancel_history_unconfirmed: "취소 누계와 이력을 확인할 수 없습니다.",
  pg_approval_time_unconfirmed: "PG 승인 시각을 확인할 수 없습니다.",
  pg_balance_or_history_unconfirmed: "PG 잔액 또는 취소 이력을 검증하지 못했습니다.",
  pg_configuration_unavailable: "PG 조회 설정을 확인해 주세요.",
  demo_lookup_disabled: "포트폴리오 데모에서는 PG 거래 대조를 실행할 수 없습니다.",
  pg_timeout: "PG 응답 대기 시간이 초과됐습니다.",
  pg_network: "PG에 연결하지 못했습니다.",
  pg_invalid_response: "PG 조회 응답을 확인할 수 없습니다.",
  pg_provider_http: "PG 거래 조회 요청에 오류가 발생했습니다.",
  pg_provider_business: "PG가 조회에 필요한 거래 정보를 반환하지 않았습니다.",
  pg_lookup_failed: "PG 거래 조회를 완료하지 못했습니다.",
  retained_claim_requires_review: "기존 선점이 남아 있어 관리자 확인이 필요합니다.",
  linked_work_missing: "연결된 이용권 또는 교체 신청을 찾지 못했습니다.",
  completion_history_missing: "업무 완료 이력을 찾지 못했습니다.",
  historical_work_evidence_unconfirmed: "일부 업무의 과거 반영 근거를 확인할 수 없습니다.",
  deposit_refund_mismatch: "보증금 반환액과 PG 취소 내역을 대조해 주세요.",
};

export const recordLabels = { matched: "연결 확인", missing: "기록 없음", unconfirmed: "미확인" };
export const claimLabels = { matched: "소유권 일치", mismatch: "소유권 불일치", none: "활성 선점 없음", unconfirmed: "미확인" };
export const approvalLabels = { stored: "승인 근거 저장됨", unconfirmed: "미확인" };
export const cancellationLabels = { verified_full: "저장된 전체 취소 근거 확인", recorded_partial: "부분 취소 기록", unconfirmed: "미확인" };

const sessionLabels: Record<string, string> = {
  ready: "준비", processing: "처리 중", approving: "승인 처리 중", approval_unknown: "승인 결과 불명",
  approved: "승인 기록", failed: "실패 기록", declined: "거절 기록", expired: "만료",
  approved_unapplied: "승인 후 미반영", cancel_pending: "취소 대기", cancel_unknown: "취소 결과 불명",
  cancel_failed: "취소 실패 기록", canceled: "취소 기록",
  confirm_succeeded_order_failed: "결제 후 업무 오류",
  approve_succeeded_order_failed: "승인 후 업무 오류",
  approve_succeeded_auto_cancel_succeeded: "자동 취소 성공 기록",
  approve_succeeded_auto_cancel_failed: "자동 취소 결과 확인 필요",
};

export const pgLabels: Record<Comparison["pg"]["state"], string> = {
  approved: "승인 확인", partial: "부분 취소", full: "전체 취소", declined: "거절 확인", unknown: "미확인",
};

export const workRecordLabels = { present: "기록 있음", missing: "기록 없음", unconfirmed: "미확인" };
export const workStateLabels = { paid: "결제완료 기록", partial: "부분 취소 기록", canceled: "업무 취소 기록", pending: "처리 대기", unconfirmed: "미확인" };
export const checkLabels = { recorded: "근거 확인", missing: "기록 없음", unconfirmed: "미확인", not_applicable: "해당 없음" };
export const depositLabels = { matched: "보증금 부분 반환 일치", mismatch: "반환 근거 불일치", not_applicable: "해당 없음" };

export function reasonLabel(reason: string) {
  if (Object.hasOwn(candidateReasonLabels, reason)) return candidateReasonLabels[reason as CandidateReason];
  if (Object.hasOwn(comparisonReasons, reason)) return comparisonReasons[reason];
  if (Object.hasOwn(comparisonLabels, reason)) return comparisonLabels[reason as NiceComparisonResult];
  return "추가 확인이 필요한 항목";
}

export function sessionLabel(status: string | null) {
  return status && Object.hasOwn(sessionLabels, status) ? sessionLabels[status] : "미확인";
}

export function comparisonPresentation(result: Comparison) {
  return {
    label: comparisonLabels[result.result] ?? "대조 결과 확인 필요",
    tone: result.adminReviewRequired ? "warning" as const
      : result.result === "verified_declined" ? "neutral" as const : "success" as const,
    needsReview: result.adminReviewRequired,
  };
}

export const moneyLabel = (value: number | null) => value === null ? "미확인" : `${value.toLocaleString("ko-KR")}원`;
export const timeLabel = (value: string | null) => value ? formatKoreanDateTime(value) : "미확인";

export function emptyPageMessage(page: CandidatePage, earlierFound: boolean, earlierLimited: boolean) {
  if (page.coverage.hasMoreToScan || page.nextCursor) return "이번 검사 범위에 후보가 없습니다. 다음 검사 범위를 확인할 수 있습니다.";
  if (page.coverage.lookupLimited || earlierLimited) return "이번 범위에 표시할 후보가 없습니다. 확인을 마치지 못한 연결 기록이 있습니다.";
  if (earlierFound) return "이번 검사 범위에 추가 후보가 없습니다.";
  return "선택한 조건의 검사를 완료했습니다. 조회된 대사 후보가 없습니다.";
}

export function compareSelection(candidate: Candidate): NiceReconciliationSelection | null {
  const selection: NiceReconciliationSelection = {};
  const isId = (value: string | null): value is string => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);
  if (isId(candidate.sessionId)) selection.sessionId = candidate.sessionId;
  if (isId(candidate.workId)) selection.workId = candidate.workId;
  if (candidate.flow && Object.hasOwn(flowLabels, candidate.flow)) selection.flow = candidate.flow;
  return selection.sessionId || (selection.workId && selection.flow) ? selection : null;
}

export async function fetchCandidates(filters: Filters, cursor: string | null, signal: AbortSignal) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value) query.set(key, value);
  }
  if (cursor) query.set("cursor", cursor);
  const result = await adminFetcher<CandidatePage & { ok: boolean }>(`${endpoint}?${query}`, { signal, cache: "no-store" });
  ensureAdminMutationSucceeded(result, "대사 후보를 불러오지 못했습니다.");
  if (result?.ok !== true || !Array.isArray(result.items) || !result.coverage) throw new Error("대사 후보 응답을 확인할 수 없습니다.");
  return result;
}

export async function fetchComparison(selection: NiceReconciliationSelection, signal: AbortSignal) {
  const result = await adminFetcher<Comparison & { ok: boolean }>(`${endpoint}/compare`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(selection), signal, cache: "no-store",
  });
  ensureAdminMutationSucceeded(result, "거래 대조를 완료하지 못했습니다.");
  if (result?.ok !== true || !Object.hasOwn(comparisonLabels, result.result) || !result.pg || !Array.isArray(result.reasons)) {
    throw new Error("거래 대조 응답을 확인할 수 없습니다.");
  }
  return result;
}

export type RecoveryOffer = NonNullable<Extract<Comparison, { recovery: unknown }>["recovery"]>;

export const recoveryActionLabels: Record<RecoveryOffer["action"], string> = {
  link_completion: "기존 주문 완료 기록 연결",
  release_full_cancel_claim: "전체 취소 후 남은 승인 선점 해제",
};

export async function executeRecovery(selection: NiceReconciliationSelection, offer: RecoveryOffer) {
  const result = await adminFetcher<{ ok: boolean }>(`${endpoint}/recover`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...selection, ...offer }), cache: "no-store",
  });
  ensureAdminMutationSucceeded(result, "복구 결과를 확인할 수 없습니다.");
  if (result?.ok !== true) throw new Error("복구 결과를 확인할 수 없습니다.");
}

export function createRequestGate() {
  let active: AbortController | null = null;
  return {
    begin(replace = false) {
      if (active && !replace) return null;
      active?.abort();
      active = new AbortController();
      return active;
    },
    finish(request: AbortController, update: () => void) {
      if (active !== request || request.signal.aborted) return;
      active = null;
      update();
    },
    cancel() {
      active?.abort();
      active = null;
    },
  };
}
