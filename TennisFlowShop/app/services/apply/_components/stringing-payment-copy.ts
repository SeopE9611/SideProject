import type { StringingNiceCheckoutView } from "@/lib/payments/nice/stringing-checkout-view";

export const PAYMENT_MESSAGES: Record<string, string> = {
  PAYMENT_DISABLED: "현재 카드/간편결제를 사용할 수 없습니다.",
  APPLICATION_LOOKUP_FAILED: "신청 상태를 조회하지 못했습니다. 잠시 후 다시 확인해 주세요.",
  PAYMENT_CHECKING: "결제 확인 중입니다. 결과가 확인되기 전까지 다시 결제하지 마세요.",
  PAYMENT_SESSION_MISSING: "신청서는 저장되어 있습니다. 이전 결제 기록을 찾을 수 없습니다. 다시 결제하지 말고 고객센터에 문의해 주세요.",
  APPLICATION_ACCESS_REQUIRED: "신청서에 접근할 수 없습니다. 처음 신청한 계정 또는 비회원 신청 내역을 확인해주세요.",
  APPLICATION_CANCELED: "취소된 신청은 결제할 수 없습니다.",
  PAYMENT_ATTEMPT_ACTIVE: "진행 중인 결제 시도가 있습니다. 결제창을 닫았다면 이전 시도를 종료하고 새로 시작할 수 있습니다.",
  PAYMENT_CHECK_REQUIRED: "승인 여부를 확인해야 합니다. 중복 결제하지 말고 신청 내역을 확인하거나 매장에 문의해주세요.",
  PAYMENT_ALREADY_APPROVED: "이미 결제된 신청입니다. 신청 내역을 확인해주세요.",
  PAYMENT_NOT_AVAILABLE: "현재 신청 상태에서는 카드/간편결제를 진행할 수 없습니다.",
  VISIT_SLOT_UNAVAILABLE: "저장된 방문 시간을 다시 확보할 수 없습니다. 신청 내역에서 방문 시간을 변경해주세요.",
  SESSION_EXPIRED: "승인 전에 결제 시도가 만료되었습니다. 신청 내역에서 결제 가능 여부를 확인해주세요.",
  APPROVAL_DECLINED: "결제사에서 승인을 거절했습니다. 신청 내역에서 결제 가능 여부를 확인해주세요.",
};

export function stringingPaymentMessage(code: string) {
  return Object.hasOwn(PAYMENT_MESSAGES, code) ? PAYMENT_MESSAGES[code] : PAYMENT_MESSAGES.PAYMENT_CHECK_REQUIRED;
}

export function stringingCheckoutLabel(state?: string | null): string | null {
  switch (state) {
    case "available": return "카드 결제 대기";
    case "visit_required": return "방문 시간 변경 필요";
    case "checking": return "결제 확인 중";
    case "check_required": return "결제 확인 필요";
    default: return null;
  }
}

export function stringingCheckoutCheckReason(view: StringingNiceCheckoutView) {
  if (view.state === "checking") return "신청서는 저장되어 있으며 카드 승인 결과를 확인 중입니다.";
  switch (view.reason) {
    case "missing_session": return "신청서는 저장되어 있습니다. 이전 결제 기록을 찾을 수 없어 결제 결과 확인이 필요합니다.";
    case "session_mismatch": return "신청서는 저장되어 있습니다. 신청서와 연결된 결제 기록이 일치하지 않습니다.";
    case "session_unavailable": return "신청서는 저장되어 있습니다. 현재 연결된 결제 기록을 조회할 수 없습니다.";
    default: return "신청서는 저장되어 있으며 카드 승인 결과 확인이 필요합니다.";
  }
}
