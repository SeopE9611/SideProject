"use client";

import Link from "next/link";
import useSWR from "swr";

import AdminPageHeader from "@/components/admin/AdminPageHeader";
import AdminPageShell from "@/components/admin/AdminPageShell";
import { adminSurface, adminTypography } from "@/components/admin/admin-typography";
import AsyncState from "@/components/system/AsyncState";
import { Button } from "@/components/ui/button";
import { formatAdminKRW, formatAdminNumber } from "@/lib/admin/formatters";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import { cn } from "@/lib/utils";
import type { DashboardMetrics } from "@/types/admin/dashboard";
import type {
  AdminOperationsListResponseDto,
  AdminOperationsQuickView,
} from "@/types/admin/operations";

const OPERATIONS_HREF = "/admin/operations";
const DASHBOARD_SWR_OPTIONS = {
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
  dedupingInterval: 60_000,
  shouldRetryOnError: false,
};

function quickViewHref(view: Exclude<AdminOperationsQuickView, "all">) {
  return `${OPERATIONS_HREF}?view=${view}`;
}

function TaskList({
  items,
  loading,
  failed,
}: {
  items: { label: string; href: string; count?: number }[];
  loading: boolean;
  failed: boolean;
}) {
  return (
    <ul className="divide-y divide-border">
      {items.map(({ label, href, count }) => (
        <li key={label}>
          <Link
            href={href}
            className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-sm px-4 py-2 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className={adminTypography.bodyStrong}>{label}</span>
            <span className={adminTypography.numeric}>
              {failed ? "조회 실패" : loading ? "조회 중" : count === undefined ? "미조회" : `${formatAdminNumber(count)}건`}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function AdminDashboardClientView() {
  const metrics = useSWR<DashboardMetrics>(
    "/api/admin/dashboard/metrics?days=30",
    authenticatedSWRFetcher,
    DASHBOARD_SWR_OPTIONS,
  );
  // 빠른 보기와 같은 대표 그룹 및 신호를 사용하고 응답의 목록은 한 행으로 제한한다.
  const operations = useSWR<AdminOperationsListResponseDto>(
    "/api/admin/operations?pageSize=1",
    authenticatedSWRFetcher,
    DASHBOARD_SWR_OPTIONS,
  );
  const signals = operations.data?.operationSignalCounts;
  const groups = operations.data?.operationGroupCounts;
  const countsState = { loading: operations.isLoading, failed: Boolean(operations.error) };
  const data = metrics.data;
  const revenueItems = data ? [
    { label: "상품 주문", ...data.kpi.orders },
    { label: "교체서비스", ...data.kpi.applications },
    { label: "대여", ...data.kpi.rentals },
    { label: "패키지", ...data.kpi.packages },
  ] : [];
  const weekRevenue = revenueItems.reduce((total, row) => total + row.revenue7d, 0);

  return (
    <AdminPageShell variant="wide" className="space-y-5 pb-8">
      <AdminPageHeader
        title="관리자 대시보드"
        description=""
        actions={
          <Button
            variant="outline"
            disabled={operations.isValidating || metrics.isValidating}
            onClick={() => {
              void operations.mutate();
              void metrics.mutate();
            }}
          >
            새로고침
          </Button>
        }
      />

      <section className={adminSurface.card} aria-labelledby="dashboard-tasks">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div>
            <h2 id="dashboard-tasks" className={adminTypography.sectionTitle}>오늘 할 일</h2>
            <p className={adminTypography.caption}>이전 미처리 업무를 포함합니다. 한 업무가 여러 항목에 해당할 수 있습니다.</p>
          </div>
          <Button asChild size="sm">
            <Link href={OPERATIONS_HREF}>
              전체 운영 업무{!countsState.failed && groups ? ` ${formatAdminNumber(groups.totalRepresentativeTasks)}건` : ""}
            </Link>
          </Button>
        </div>
        <TaskList
          {...countsState}
          items={[
            { label: "배송·반송 정보 확인", count: signals?.shippingMissing, href: quickViewHref("shippingMissing") },
            { label: "대여 반납·연체 및 보증금 확인", count: signals?.rentalDue, href: quickViewHref("rentalDue") },
          ]}
        />
      </section>

      <section className={adminSurface.card} aria-labelledby="dashboard-priority">
        <h2 id="dashboard-priority" className={cn(adminTypography.sectionTitle, "border-b border-border px-4 py-3")}>
          결제·취소 및 긴급 확인
        </h2>
        <TaskList
          {...countsState}
          items={[
            { label: "취소 요청·PG 취소 확인", count: signals?.cancelRequests, href: quickViewHref("cancelRequests") },
            { label: "결제·입금 확인", count: signals?.paymentCheck, href: quickViewHref("paymentCheck") },
            { label: "패키지 결제·활성화 확인", count: groups?.packageRepresentativeRows, href: `${OPERATIONS_HREF}?kind=package_purchase` },
            { label: "연결 문서 오류 확인", count: signals?.linkedReview, href: quickViewHref("linkedIssues") },
          ]}
        />
      </section>

      <section className={cn(adminSurface.card, "space-y-3 p-4")} aria-labelledby="dashboard-ongoing">
        <h2 id="dashboard-ongoing" className={adminTypography.sectionTitle}>진행 중인 운영 업무</h2>
        <div className="flex flex-wrap gap-2">
          {[
            ["연결된 업무", quickViewHref("linkedWork")],
            ["주문 관리", "/admin/orders"],
            ["교체서비스", "/admin/orders?preset=stringing"],
            ["라켓 대여", "/admin/rentals"],
            ["패키지 관리", "/admin/packages"],
          ].map(([label, href]) => (
            <Button key={href} asChild size="sm" variant="outline">
              <Link href={href}>{label}</Link>
            </Button>
          ))}
        </div>
      </section>

      <section className="space-y-3" aria-labelledby="dashboard-metrics">
        <h2 id="dashboard-metrics" className={adminTypography.sectionTitle}>매출 및 운영 지표</h2>
        {metrics.error ? (
          <AsyncState tone="admin" variant="card" kind="error" resourceName="매출 및 운영 지표" onAction={() => void metrics.mutate()} />
        ) : !data ? (
          <p role="status" className={adminTypography.caption}>{metrics.isLoading ? "지표 조회 중" : "지표 미조회"}</p>
        ) : (
          <>
            <div className={cn(adminSurface.card, "p-4")}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className={adminTypography.panelTitle}>최근 7일 매출</h3>
                <p className={adminTypography.kpiValue}>{formatAdminKRW(weekRevenue)}</p>
              </div>
              <dl className="mt-3 grid gap-3 border-t border-border pt-3 sm:grid-cols-2 lg:grid-cols-4">
                {revenueItems.map(({ label, revenue7d, delta7d }) => (
                  <div key={label}>
                    <dt className={adminTypography.caption}>{label}</dt>
                    <dd className={adminTypography.money}>
                      {formatAdminKRW(revenue7d)} · {formatAdminNumber(delta7d)}건
                    </dd>
                  </div>
                ))}
              </dl>
            </div>

            <details className={cn(adminSurface.card, "p-4")}>
              <summary className="cursor-pointer font-semibold">보조 지표 보기</summary>
              <dl className="mt-3 divide-y divide-border text-sm">
                {[
                  ["전체 회원", `${formatAdminNumber(data.kpi.users.total)}명`, "/admin/users"],
                  ["최근 7일 리뷰", `${formatAdminNumber(data.kpi.reviews.delta7d)}건`, "/admin/reviews"],
                  ["리뷰 평균", `${(Math.round((data.kpi.reviews.avg || 0) * 10) / 10).toFixed(1)}점`, "/admin/reviews"],
                  ["재고 부족", formatAdminNumber(data.kpi.inventory.lowStockProducts), "/admin/products"],
                  ["품절 상품", formatAdminNumber(data.kpi.inventory.outOfStockProducts), "/admin/products"],
                  ["미처리 신고", formatAdminNumber(data.kpi.community.pendingReports), "/admin/community/reports"],
                  ["오프라인 정산 확인", formatAdminNumber(data.kpi.queue.offlineReconciliationOpen), "/admin/offline"],
                  ["오프라인 미정산", formatAdminKRW(data.kpi.offline.pendingOfflineAmount), "/admin/offline"],
                ].map(([label, value, href]) => (
                  <div key={label} className="flex flex-wrap justify-between gap-2 py-2">
                    <dt><Link href={href} className="underline-offset-4 hover:underline">{label}</Link></dt>
                    <dd className={adminTypography.numeric}>{value}</dd>
                  </div>
                ))}
              </dl>
              <p className={cn(adminTypography.caption, "mt-3")}>
                집계 기간: {data.series.fromYmd} ~ {data.series.toYmd}
              </p>
            </details>
          </>
        )}
      </section>
    </AdminPageShell>
  );
}
