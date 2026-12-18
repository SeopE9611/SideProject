import type { Metadata } from "next";
import { isPortfolioDemoReadOnly } from "@/lib/admin/portfolio-demo-readonly.server";
import { niceRecoveryEnabled } from "@/lib/payments/nice/reconciliation-recovery-policy";
import ReconciliationClient from "./ReconciliationClient";

export const metadata: Metadata = { title: "결제 대사" };

export default function ReconciliationPage() {
  return <ReconciliationClient demoReadOnly={isPortfolioDemoReadOnly()} recoveryEnabled={niceRecoveryEnabled()} />;
}
