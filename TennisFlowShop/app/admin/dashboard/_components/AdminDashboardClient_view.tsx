"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import useSWR from "swr";

import AdminPageHeader from "@/components/admin/AdminPageHeader";
import AdminPageShell from "@/components/admin/AdminPageShell";
import { adminSurface, adminTypography } from "@/components/admin/admin-typography";
import AsyncState from "@/components/system/AsyncState";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatAdminKRW, formatAdminNumber } from "@/lib/admin/formatters";
import { isOperationWorkStage, OPERATION_WORK_STAGE_LABELS } from "@/lib/admin/operations-group-classification";
import { OPERATION_PRIORITY_META } from "@/lib/admin/operations-sla";
import { addKstDaysYmd, parseKstYmdBoundary } from "@/lib/date/kst";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import { cn } from "@/lib/utils";
import type { DashboardMetrics } from "@/types/admin/dashboard";
import type {
  AdminOperationKind,
  AdminOperationsGroup,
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

const KIND_LABELS = {
  order: "주문",
  stringing_application: "스트링 교체",
  rental: "대여",
  package_purchase: "패키지",
} satisfies Record<AdminOperationKind, string>;

const LINK_STYLE = "rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const SUMMARY_STYLE = "cursor-pointer rounded-sm text-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function quickViewHref(view: Exclude<AdminOperationsQuickView, "all">) {
  return `${OPERATIONS_HREF}?view=${view}`;
}

type WorkLink = { label: string; href: string; count?: number };

function countLabel(count: number | undefined, unavailable?: string) {
  return unavailable ?? (count === undefined ? "미조회" : `${formatAdminNumber(count)}건`);
}

function DashboardSection({ title, id, children }: { title: string; id: string; children: ReactNode }) {
  return (
    <section className={cn(adminSurface.card, "min-w-0")} aria-labelledby={id}>
      <h2 id={id} className={cn(adminSurface.detailHeader, adminTypography.sectionTitle)}>{title}</h2>
      {children}
    </section>
  );
}

function WorkLinks({
  items,
  unavailable,
  showBars = false,
}: {
  items: WorkLink[];
  unavailable?: string;
  showBars?: boolean;
}) {
  const maxCount = Math.max(1, ...items.map(({ count }) => count ?? 0));
  return (
    <ul className="divide-y divide-border">
      {items.map(({ label, href, count }) => (
        <li key={href}>
          <Link href={href} className={cn(LINK_STYLE, "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-2 text-sm")}>
            <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
            <span className="flex items-center gap-2 font-semibold tabular-nums">
              {showBars && !unavailable && count !== undefined && (
                <span aria-hidden="true" className="hidden h-1.5 w-10 overflow-hidden rounded-full bg-muted sm:block">
                  <span className="block h-full rounded-full bg-primary/60" style={{ width: `${count / maxCount * 100}%` }} />
                </span>
              )}
              {countLabel(count, unavailable)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function PriorityTable({ groups }: { groups: AdminOperationsGroup[] }) {
  return (
    <Table aria-label="우선 처리 업무" className="table-fixed bg-card">
      <TableHeader>
        <TableRow>
          <TableHead className="w-[36%] px-3">거래</TableHead>
          <TableHead className="w-[42%] px-3">상태 · 다음 작업</TableHead>
          <TableHead className="px-3">우선순위</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {groups.map((group) => {
          const anchor = group.items.find((item) => item.id === group.anchorId && item.kind === group.anchorKind) ?? group.items[0];
          if (!anchor) return null;
          const priority = group.operationPriority ?? "routine";
          return (
            <TableRow key={group.groupKey}>
              <TableCell className="px-3 align-top [overflow-wrap:anywhere]">
                <Link href={anchor.href} className={cn(LINK_STYLE, adminTypography.tablePrimary, "block underline")}>
                  {anchor.customer.name || "고객 정보 없음"}
                  <span className={cn(adminTypography.tableSecondary, "block")}>
                    {KIND_LABELS[anchor.kind]} · #{anchor.id.slice(-8)}
                  </span>
                </Link>
              </TableCell>
              <TableCell className="px-3 align-top [overflow-wrap:anywhere]">
                <span className={adminTypography.tablePrimary}>{anchor.statusDisplayLabel || anchor.statusLabel}</span>
                <span className={cn(adminTypography.tableSecondary, "block")}>
                  {group.nextAction || anchor.nextAction || "다음 작업 정보 없음"}
                </span>
              </TableCell>
              <TableCell className={cn("px-3 align-top text-xs font-semibold [overflow-wrap:anywhere]",
                priority === "immediate" && "text-destructive",
                priority === "review" && "text-warning",
              )}>
                {OPERATION_PRIORITY_META[priority].label}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function RevenueSummary({ data }: { data: DashboardMetrics }) {
  const end = parseKstYmdBoundary(data.series.toYmd, "from");
  const values = new Map(data.series.dailyRevenue?.map(({ date, value }) => [date, value]));
  const days = end ? Array.from({ length: 7 }, (_, index) => {
    const date = addKstDaysYmd(index - 6, end);
    const value = values.get(date);
    return { date, value: typeof value === "number" && Number.isFinite(value) ? value : undefined };
  }) : [];
  const hasAllDays = days.length === 7 && days.every(({ value }) => value !== undefined);
  const total = days.reduce((sum, { value }) => sum + (value ?? 0), 0);
  const scale = Math.max(1, ...days.map(({ value }) => Math.abs(value ?? 0)));
  const sourceRows = new Map(data.series.dailyRevenueBySource?.map((row) => [row.date, row]));
  const sources = [
    { key: "orders", label: "상품 주문" },
    { key: "applications", label: "교체서비스" },
    { key: "packages", label: "온라인 패키지" },
  ] as const;
  const revenueItems = [
    { label: "상품 주문", ...data.kpi.orders },
    { label: "교체서비스", ...data.kpi.applications },
    { label: "대여", ...data.kpi.rentals },
    { label: "패키지", ...data.kpi.packages },
  ];
  const weekRevenue = revenueItems.reduce((sum, { revenue7d }) => sum + revenue7d, 0);

  return (
    <div className={adminSurface.detailContent}>
      <div>
        <p className={adminTypography.kpiValue}>{hasAllDays ? formatAdminKRW(total) : "일별 매출 미집계"}</p>
        <p className={adminTypography.caption}>
          주문·교체서비스·온라인 패키지 합계 · 대여 제외
        </p>
        {days.length > 0 && (
          <>
            <p className={adminTypography.caption}>{days[0].date} ~ {data.series.toYmd} (한국 시간)</p>
            <div aria-hidden="true" className="mt-4 grid grid-cols-7 gap-1.5 border-b border-border pb-1">
              {days.map(({ date, value }, index) => (
                <div key={date} className="min-w-0 text-center">
                  <div className="flex h-24 items-end justify-center">
                    {value !== undefined && (
                      <span
                        className={cn("w-full max-w-10 rounded-t",
                          value < 0 ? "bg-destructive/70" : index === days.length - 1 ? "bg-primary" : "bg-primary/35",
                        )}
                        style={{ height: `${Math.abs(value) / scale * 100}%` }}
                      />
                    )}
                  </div>
                  <span className={adminTypography.caption}>{date.slice(-2)}일</span>
                </div>
              ))}
            </div>
            <details className="mt-2">
              <summary className={SUMMARY_STYLE}>날짜별 매출 보기</summary>
              <dl className="mt-2 space-y-1 text-sm">
                {days.map(({ date, value }) => (
                  <div key={date} className="flex flex-wrap justify-between gap-2">
                    <dt>{date}</dt>
                    <dd className={adminTypography.money}>{value === undefined ? "미조회" : formatAdminKRW(value)}</dd>
                  </div>
                ))}
              </dl>
            </details>
          </>
        )}
      </div>
      {hasAllDays && (
        <dl className="divide-y divide-border border-t border-border text-sm">
          {sources.map(({ key, label }) => {
            const amounts = days.map(({ date }) => sourceRows.get(date)?.[key]);
            const amount = amounts.reduce<number>((sum, value) => sum + (value ?? 0), 0);
            return (
              <div key={key} className="flex flex-wrap justify-between gap-2 py-2">
                <dt>{label}</dt>
                <dd className={adminTypography.money}>{amounts.every(Number.isFinite) ? formatAdminKRW(amount) : "미조회"}</dd>
              </div>
            );
          })}
        </dl>
      )}
      <details className="border-t border-border pt-3">
        <summary className={SUMMARY_STYLE}>최근 168시간 유형별 매출 · {formatAdminKRW(weekRevenue)}</summary>
        <dl className="mt-2 space-y-1 text-sm">
          {revenueItems.map(({ label, revenue7d, delta7d }) => (
            <div key={label} className="flex flex-wrap justify-between gap-2">
              <dt>{label}</dt>
              <dd className={adminTypography.money}>{formatAdminKRW(revenue7d)} · {formatAdminNumber(delta7d)}건</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}

export default function AdminDashboardClientView({ today }: { today: string }) {
  const metrics = useSWR<DashboardMetrics>(
    "/api/admin/dashboard/metrics?days=30",
    authenticatedSWRFetcher,
    DASHBOARD_SWR_OPTIONS,
  );
  const operations = useSWR<AdminOperationsListResponseDto>(
    "/api/admin/operations?pageSize=5&view=actionable&warnSort=priority_first",
    authenticatedSWRFetcher,
    DASHBOARD_SWR_OPTIONS,
  );
  const signals = operations.data?.operationSignalCounts;
  const groups = operations.data?.operationGroupCounts;
  const stageCounts = operations.data?.operationWorkStageCounts;
  const priorityGroups = operations.data?.groups;
  const countsUnavailable = operations.error ? "조회 실패" : operations.isLoading ? "조회 중" : undefined;
  const stageLinks = Object.entries(OPERATION_WORK_STAGE_LABELS).flatMap(([key, label]) =>
    isOperationWorkStage(key) ? [{ key, label, count: stageCounts?.[key], href: quickViewHref(key) }] : [],
  );
  const coreStages = ["intakeReview", "inboundCheck", "stringingWaiting", "stringingWorking", "dispatchPreparing", "rentalHandoff"];
  const quickLinks = stageLinks.filter(({ key }) => key === "intakeReview" || key === "dispatchPreparing");
  const payment: WorkLink = { label: "결제 확인", count: signals?.paymentCheck, href: quickViewHref("paymentCheck") };
  const rental: WorkLink = { label: "반납·보증금", count: signals?.rentalDue, href: quickViewHref("rentalDue") };
  const kpis: Array<Omit<WorkLink, "href"> & { href?: string; note?: string }> = [
    { label: "오늘 할 일", count: groups?.actionableRepresentativeTasks, href: quickViewHref("actionable"), note: "이전 미처리 업무 포함" },
    { ...payment, note: "입금·결제 상태 확인" },
    { label: "교체 작업", count: signals?.stringingWork },
    { ...rental, note: "반납 일정 및 보증금 확인" },
  ];
  const data = metrics.error ? undefined : metrics.data;
  const metricsPending = metrics.isLoading ? "지표 조회 중" : "지표 미조회";

  return (
    <AdminPageShell variant="wide" className="space-y-5 pb-2">
      <AdminPageHeader
        title="대시보드"
        description="오늘 처리할 업무와 매장 현황을 확인하세요."
        className="items-end"
        actions={
          <>
            <time dateTime={today} className={cn(adminTypography.caption, "mr-1")}>{today.replaceAll("-", ". ")}</time>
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
            <Button asChild><Link href={OPERATIONS_HREF}>운영 업무 열기</Link></Button>
          </>
        }
      />

      <ul className="grid grid-cols-2 gap-3 admin-md:grid-cols-4" aria-label="핵심 운영 지표">
        {kpis.map(({ label, count, href, note }, index) => (
          <li key={label} className={cn(adminSurface.card, "min-w-0",
            index === 0 && "border-t-[3px] border-t-primary",
          )}>
            {href ? (
              <Link href={href} className="block h-full rounded-xl p-3.5 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring admin-lg:p-[18px]">
                <span className={adminTypography.tablePrimary}>{label}</span>
                <span className={cn("mt-1 block", countsUnavailable || count === undefined ? adminTypography.caption : adminTypography.kpiValue)}>
                  {countLabel(count, countsUnavailable)}
                </span>
                <span className={adminTypography.caption}>{note}</span>
              </Link>
            ) : (
              <div className="p-3.5 admin-lg:p-[18px]">
                <p className={adminTypography.tablePrimary}>{label}</p>
                <p className={cn("mt-1", countsUnavailable || count === undefined ? adminTypography.caption : adminTypography.kpiValue)}>
                  {countLabel(count, countsUnavailable)}
                </p>
                <p className={adminTypography.caption}>종료 전 교체 신청 포함 · 단계별 집계는 별도</p>
                <div className={cn(adminTypography.caption, "mt-1 flex flex-wrap gap-x-3 gap-y-1")}>
                  <Link className={cn(LINK_STYLE, "underline")} href={quickViewHref("stringingWaiting")}>
                    대기 {countLabel(stageCounts?.stringingWaiting, countsUnavailable)}
                  </Link>
                  <Link className={cn(LINK_STYLE, "underline")} href={quickViewHref("stringingWorking")}>
                    진행 {countLabel(stageCounts?.stringingWorking, countsUnavailable)}
                  </Link>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>

      <div className="grid items-start gap-4 admin-md:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-4">
          <DashboardSection id="dashboard-priority" title="우선 처리 업무">
            <ul className="grid grid-cols-2 gap-2 p-4 admin-lg:grid-cols-3">
              {[payment, ...quickLinks].map(({ label, href, count }) => (
                <li key={href} className="min-w-0">
                  <Button asChild variant="outline" wrap="normal" className="h-full w-full justify-between px-2.5">
                    <Link href={href}>
                      <span className="text-left text-xs">{label}</span>
                      <span className="shrink-0 text-xs font-semibold tabular-nums">{countLabel(count, countsUnavailable)}</span>
                    </Link>
                  </Button>
                </li>
              ))}
            </ul>
            {operations.error ? (
              <div className="px-4 pb-4">
                <AsyncState tone="admin" variant="inline" kind="error" resourceName="우선 처리 업무" onAction={() => void operations.mutate()} />
              </div>
            ) : priorityGroups?.length ? (
              <PriorityTable groups={priorityGroups} />
            ) : (
              <p role="status" className={cn(adminTypography.caption, "px-4 pb-4")}>
                {countsUnavailable ?? (priorityGroups ? "처리할 업무가 없습니다." : "업무 미조회")}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
              <p className={adminTypography.caption}>처리 우선순위 순 · 최대 5건</p>
              <Link href={quickViewHref("monitoring")} className={cn(LINK_STYLE, adminTypography.caption)}>
                모니터링 {countLabel(groups?.monitoringRepresentativeTasks, countsUnavailable)}
              </Link>
              <Link href={`${quickViewHref("actionable")}&warnSort=priority_first`} className={cn(LINK_STYLE, "text-sm font-semibold text-primary")}>처리할 업무 전체 보기</Link>
            </div>
          </DashboardSection>

          <DashboardSection id="dashboard-completed" title="완료 내역 조회">
            <div className={cn(adminSurface.detailContent, "text-sm")}>
              <div className="flex flex-wrap gap-3">
                <Link href="/admin/orders?preset=delivery-completed" className={cn(LINK_STYLE, "underline")}>상품 주문 배송·수령완료</Link>
                <Link href="/admin/rentals?status=returned" className={cn(LINK_STYLE, "underline")}>대여 반납완료</Link>
              </div>
              <details>
                <summary className={SUMMARY_STYLE}>결제완료 내역</summary>
                <div className="mt-2 flex flex-wrap gap-3">
                  <Link href="/admin/orders?preset=payment-completed" className={cn(LINK_STYLE, "underline")}>상품 주문 결제완료</Link>
                  <Link href="/admin/rentals?pay=paid" className={cn(LINK_STYLE, "underline")}>대여 결제완료</Link>
                </div>
              </details>
            </div>
          </DashboardSection>
        </div>

        <div className="grid min-w-0 gap-4">
          <DashboardSection id="dashboard-revenue" title="최근 7일 매출">
            {metrics.error ? (
              <div className="p-4">
                <AsyncState tone="admin" variant="inline" kind="error" resourceName="매출 및 매장 지표" onAction={() => void metrics.mutate()} />
              </div>
            ) : data ? <RevenueSummary data={data} /> : <p role="status" className={cn(adminTypography.caption, "p-4")}>{metricsPending}</p>}
          </DashboardSection>

          <DashboardSection id="dashboard-stages" title="업무 현황">
            <div className="px-4 pb-4 pt-2">
              <WorkLinks showBars unavailable={countsUnavailable} items={[...stageLinks.filter(({ key }) => coreStages.includes(key)), payment, rental]} />
              <p className={cn(adminTypography.caption, "mt-2")}>한 업무가 여러 항목에 표시될 수 있습니다.</p>
              <details className="mt-3 border-t border-border pt-3">
                <summary className={SUMMARY_STYLE}>기타 확인 업무</summary>
                <WorkLinks unavailable={countsUnavailable} items={[
                  ...stageLinks.filter(({ key }) => !coreStages.includes(key)),
                  { label: "취소 요청·PG 취소 확인", count: signals?.cancelRequests, href: quickViewHref("cancelRequests") },
                  { label: "연결 문서 오류 확인", count: signals?.linkedReview, href: quickViewHref("linkedIssues") },
                  { label: "패키지 처리 대상", count: groups?.packageRepresentativeRows, href: `${OPERATIONS_HREF}?kind=package_purchase` },
                  { label: "배송·반송 정보 확인", count: signals?.shippingMissing, href: quickViewHref("shippingMissing") },
                ]} />
                <div className="mt-2 flex flex-wrap gap-3 text-sm">
                  {[
                    ["연결된 업무", quickViewHref("linkedWork")],
                    ["주문 관리", "/admin/orders"],
                    ["교체서비스 전체", "/admin/orders?preset=stringing"],
                    ["라켓 대여", "/admin/rentals"],
                    ["패키지 관리", "/admin/packages"],
                  ].map(([label, href]) => <Link key={href} href={href} className={cn(LINK_STYLE, "underline")}>{label}</Link>)}
                </div>
              </details>
            </div>
          </DashboardSection>

          <DashboardSection id="dashboard-store" title="매장 지표">
            {data ? (
              <div className={adminSurface.detailContent}>
                <dl className="space-y-2 text-sm">
                  {[
                    ["전체 회원", `${formatAdminNumber(data.kpi.users.total)}명`, "/admin/users"],
                    ["재고 부족", `${formatAdminNumber(data.kpi.inventory.lowStockProducts)}종`, "/admin/products"],
                  ].map(([label, value, href]) => (
                    <div key={label} className="flex flex-wrap justify-between gap-2">
                      <dt><Link href={href} className={LINK_STYLE}>{label}</Link></dt>
                      <dd className={adminTypography.numeric}>{value}</dd>
                    </div>
                  ))}
                </dl>
                <details className="border-t border-border pt-3">
                  <summary className={SUMMARY_STYLE}>보조 지표 보기</summary>
                  <dl className="mt-2 divide-y divide-border text-sm">
                    {[
                      ["최근 7일 리뷰", `${formatAdminNumber(data.kpi.reviews.delta7d)}건`, "/admin/reviews"],
                      ["리뷰 평균", `${data.kpi.reviews.avg.toFixed(1)}점`, "/admin/reviews"],
                      ["품절 상품", formatAdminNumber(data.kpi.inventory.outOfStockProducts), "/admin/products"],
                      ["미처리 신고", formatAdminNumber(data.kpi.community.pendingReports), "/admin/community/reports"],
                      ["오프라인 정산 확인", formatAdminNumber(data.kpi.queue.offlineReconciliationOpen), "/admin/offline"],
                      ["오프라인 미정산", formatAdminKRW(data.kpi.offline.pendingOfflineAmount), "/admin/offline"],
                    ].map(([label, value, href]) => (
                      <div key={label} className="flex flex-wrap justify-between gap-2 py-2">
                        <dt><Link href={href} className={LINK_STYLE}>{label}</Link></dt>
                        <dd className={adminTypography.numeric}>{value}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              </div>
            ) : (
              <p role="status" className={cn(adminTypography.caption, "p-4")}>{metrics.error ? "지표 조회 실패" : metricsPending}</p>
            )}
          </DashboardSection>
        </div>
      </div>
    </AdminPageShell>
  );
}
