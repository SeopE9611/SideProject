import type { Metadata } from "next";
import { Suspense } from "react";
import AdminPageShell from "@/components/admin/AdminPageShell";
import { isPortfolioDemoReadOnly } from "@/lib/admin/portfolio-demo-readonly.server";
import OfflineAdminClient from "./_components/OfflineAdminClient";

export const metadata: Metadata = { title: "오프라인 관리" };

export default function OfflinePage() {
  return (
    <AdminPageShell>
      <Suspense fallback={<p role="status">작업 목록을 불러오는 중…</p>}>
        <OfflineAdminClient readOnly={isPortfolioDemoReadOnly()} />
      </Suspense>
    </AdminPageShell>
  );
}
