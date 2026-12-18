import Link from "next/link";
import { CreditCard } from "lucide-react";
import { SemanticBadge } from "@/components/badges/SemanticBadge";
import { getPaymentStatusBadgeSpec } from "@/lib/badge-style";
import { getPaymentDisplaySummary } from "@/lib/payments/payment-display";
import { paymentLifecycleLabel } from "@/lib/payments/payment-lifecycle-presentation";
import type { PaymentLifecycleView } from "@/lib/payments/payment-lifecycle-view";

export function PaymentLifecycleBadge({ view }: { view: PaymentLifecycleView }) {
  const label = paymentLifecycleLabel(view);
  const spec = getPaymentStatusBadgeSpec(view.paymentState === "paid" ? "결제완료"
    : view.paymentState === "transfer" ? "입금대기" : view.paymentState === "checking" ? "결제대기" : label);
  return <SemanticBadge variant={spec.variant} aria-label={`결제 상태 ${label}`}>{label}</SemanticBadge>;
}

const evidenceLabels = { verified: "확인됨", unconfirmed: "확인 필요", not_applicable: "해당 없음" };

export function PaymentLifecycleSummary({ view, admin = false }: { view: PaymentLifecycleView; admin?: boolean }) {
  const method = view.method ? getPaymentDisplaySummary({ method: view.method, provider: view.method }).userLabel : null;
  const facts = [
    [view.paymentState === "waiting" || view.paymentState === "transfer" ? "결제 예정 금액" : "거래 금액",
      view.amount === null ? (view.independent ? "금액 확인 중" : null) : `${view.amount.toLocaleString("ko-KR")}원`],
    ["결제수단", method],
    ["취소·환불", view.refundStatus === "partial_cancel" ? "부분 취소" : view.refundStatus === "refunded" ? "환불 완료" : view.refundStatus === "canceled" ? "취소 기록" : null],
    ["보증금 반환", view.rentalDepositRefundStatus === "completed" ? "반환 완료" : view.rentalDepositRefundStatus === "checking" ? "확인 중" : null],
    ...(admin ? [
      ["승인 근거", evidenceLabels[view.evidence.approval]],
      ["업무 반영 근거", evidenceLabels[view.evidence.internalApplication]],
    ] : []),
  ].filter(([, value]) => value !== null);
  return (
    <section aria-label="결제 요약" className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-semibold"><CreditCard className="size-4" aria-hidden="true" /> 결제 요약</h3>
        <PaymentLifecycleBadge view={view} />
      </div>
      {facts.length ? <dl className="divide-y divide-border">
        {facts.map(([label, value]) => <div key={label} className="flex justify-between gap-3 py-2">
          <dt className="text-muted-foreground">{label}</dt><dd className="text-right font-medium tabular-nums">{value}</dd>
        </div>)}
      </dl> : null}
      {view.needsPaymentCheck ? <p className="rounded-lg bg-muted p-3 text-muted-foreground">
        {admin ? <>승인과 내부 반영 근거를 확인해 주세요. {view.kind !== "stringing" ? <Link href="/admin/payments/reconciliation" className="font-medium text-foreground underline underline-offset-4">결제 대사 열기</Link> : null}</>
          : "결제 결과를 확인하기 전에는 같은 거래를 다시 결제하지 마세요."}
      </p> : null}
    </section>
  );
}
