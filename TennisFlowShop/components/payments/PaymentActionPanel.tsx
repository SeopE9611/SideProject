import type { ReactNode } from "react";
import { CreditCard } from "lucide-react";

export function PaymentActionPanel({ amount, children }: { amount: number; children: ReactNode }) {
  return (
    <section aria-label="결제 진행" className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="flex items-center gap-2 text-muted-foreground">
          <CreditCard aria-hidden="true" className="size-4" /> 카드·간편결제 예정 금액
        </span>
        <strong className="tabular-nums">
          {Number.isSafeInteger(amount) && amount >= 0 ? `${amount.toLocaleString("ko-KR")}원` : "금액 확인 중"}
        </strong>
      </div>
      <div className="flex flex-col items-stretch gap-2">{children}</div>
    </section>
  );
}
