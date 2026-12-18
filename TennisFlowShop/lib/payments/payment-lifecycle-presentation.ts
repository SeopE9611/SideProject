import type { PaymentLifecycleView } from "./payment-lifecycle-view";

const labels: Record<PaymentLifecycleView["paymentState"], string> = {
  waiting: "결제 대기",
  paid: "결제 완료",
  interrupted: "결제 중단",
  failed: "결제 실패",
  checking: "결제 결과 확인 중",
  expired: "결제 만료",
  abandoned: "미결제 신청 종료",
  transfer: "입금 대기",
  canceled: "결제 취소",
  refunded: "환불 완료",
  partial_cancel: "부분 취소",
  package_applied: "이용권 적용",
  not_applicable: "결제 불필요",
};

export function paymentLifecycleLabel(view: PaymentLifecycleView) {
  return labels[view.paymentState];
}

export function paymentLifecycleBucket(view: PaymentLifecycleView) {
  if (view.paymentState === "checking") return "review";
  if (view.paymentState === "transfer") return "transfer";
  if (view.paymentState === "waiting" || view.paymentState === "interrupted" || view.paymentState === "failed") return "waiting";
  if (view.paymentState === "expired" || view.paymentState === "abandoned") return "ended";
  return "work";
}
