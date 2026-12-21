"use client";

import Link from "next/link";
import useSWR from "swr";

import AdminPageHeader from "@/components/admin/AdminPageHeader";
import AdminPageShell from "@/components/admin/AdminPageShell";
import { adminSurface, adminTypography } from "@/components/admin/admin-typography";
import AsyncState from "@/components/system/AsyncState";
import { Button } from "@/components/ui/button";
import { isOperationWorkStage, OPERATION_WORK_STAGE_LABELS } from "@/lib/admin/operations-group-classification";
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

type TaskItem = { label: string; href: string; count?: number; attention?: boolean };

function TaskList({
  items,
  loading,
  failed,
}: {
  items: TaskItem[];
  loading: boolean;
  failed: boolean;
}) {
  return (
    <ul className="divide-y divide-border">
      {items.map(({ label, href, count, attention }) => {
        const hasWork = !failed && !loading && count !== undefined && count > 0;
        const needsAttention = hasWork && attention;

        return (
          <li key={label}>
            <Link
              href={href}
              className={cn(
                "flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-sm px-4 py-2 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                needsAttention && "bg-warning/5",
              )}
            >
              <span className={cn(
                "min-w-0 break-keep [overflow-wrap:anywhere]",
                hasWork ? adminTypography.bodyStrong : "text-sm text-muted-foreground",
              )}>
                {label}
                {needsAttention && (
                  <span className="ml-2 whitespace-nowrap text-xs font-medium text-foreground/80">
                    우선 확인
                  </span>
                )}
              </span>
              <span className="ml-auto flex flex-wrap items-center gap-x-3">
                <span className={cn(hasWork ? adminTypography.numeric : adminTypography.caption, needsAttention && "font-bold")}>
                  {failed ? "조회 실패" : loading ? "조회 중" : count === undefined ? "미조회" : `${formatAdminNumber(count)}건`}
                </span>
                <span aria-hidden="true" className="text-xs text-muted-foreground">목록 보기</span>
              </span>
            </Link>
          </li>
        );
      })}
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
  const stageCounts = operations.data?.operationWorkStageCounts;
  const tasks: TaskItem[] = [
    { label: "취소 요청·PG 취소 확인", count: signals?.cancelRequests, href: quickViewHref("cancelRequests"), attention: true },
    { label: "결제·입금 확인", count: signals?.paymentCheck, href: quickViewHref("paymentCheck"), attention: true },
    { label: "연결 문서 오류 확인", count: signals?.linkedReview, href: quickViewHref("linkedIssues"), attention: true },
    { label: "패키지 결제·활성화 확인", count: groups?.packageRepresentativeRows, href: `${OPERATIONS_HREF}?kind=package_purchase` },
    ...Object.entries(OPERATION_WORK_STAGE_LABELS).flatMap(([key, label]) =>
      isOperationWorkStage(key) ? [{
        label,
        href: quickViewHref(key),
        count: stageCounts?.[key],
        attention: key === "cancelFollowup" || key === "rentalReturnDue",
      }] : [],
    ),
    { label: "배송·반송 정보 확인", count: signals?.shippingMissing, href: quickViewHref("shippingMissing") },
    { label: "반납·보증금 관련 업무 전체", count: signals?.rentalDue, href: quickViewHref("rentalDue") },
  ];
  const showCounts = !countsState.failed && !countsState.loading;
  const activeTasks = showCounts
    ? tasks.filter((task) => (task.count ?? 0) > 0)
      .sort((a, b) => Number(Boolean(b.attention)) - Number(Boolean(a.attention)))
    : [];
  const emptyTasks = showCounts ? tasks.filter((task) => task.count === 0) : [];
  const unresolvedTasks = showCounts ? tasks.filter((task) => task.count === undefined) : tasks;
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
            <p className={adminTypography.caption}>이전 미처리 업무를 포함하며, 한 업무가 여러 항목에 표시될 수 있습니다.</p>
          </div>
          <Button asChild size="sm">
            <Link href={OPERATIONS_HREF}>
              전체 운영 업무{!countsState.failed && groups ? ` ${formatAdminNumber(groups.totalRepresentativeTasks)}건` : ""}
            </Link>
          </Button>
        </div>
        <TaskList {...countsState} items={activeTasks} />
        <TaskList {...countsState} items={unresolvedTasks} />
        {emptyTasks.length > 0 && (
          <details className="border-t border-border">
            <summary className="cursor-pointer rounded-sm px-4 py-2 text-sm text-muted-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              0건 업무 보기
            </summary>
            <TaskList {...countsState} items={emptyTasks} />
          </details>
        )}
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

      <section className={cn(adminSurface.card, "space-y-3 p-4")} aria-labelledby="dashboard-completed">
        <h2 id="dashboard-completed" className={adminTypography.sectionTitle}>완료 내역 조회</h2>
        <ul className="space-y-2 text-sm">
          <li>
            <Link href="/admin/orders" className="font-medium underline underline-offset-4">주문 결제·배송 완료</Link>
            <span className="ml-2 text-muted-foreground">상세 필터에서 결제완료 또는 배송완료 선택</span>
          </li>
          <li>
            <Link href="/admin/orders?preset=stringing" className="font-medium underline underline-offset-4">교체서비스 완료 내역</Link>
            <span className="ml-2 text-muted-foreground">교체서비스 주문 목록에서 신청 상태 확인</span>
          </li>
          <li>
            <Link href="/admin/rentals?status=returned" className="font-medium underline underline-offset-4">대여 반납완료</Link>
            <Link href="/admin/rentals?pay=paid" className="ml-3 font-medium underline underline-offset-4">대여 결제완료</Link>
          </li>
        </ul>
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
