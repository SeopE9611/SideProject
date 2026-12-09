import styles from "@/components/admin/admin-content-list.module.css";
import { SemanticStatusBadge, type SemanticStatusTone } from "@/components/ui/semantic-status-badge";
import type {
  TransparencyPublicationStatus,
  TransparencyPrivacyReviewStatus,
  TransparencyFinalDocumentStatus,
} from "@/features/transparency/transparency.types";
import { EmptyState } from "@/components/ui/empty-state";
import { AdminFilterPanel } from "@/components/admin/admin-filter-panel";
import { AdminListPagination } from "@/components/admin/admin-list-pagination";
import { AdminPageHeader } from "@/components/admin/admin-page-header";
import { hasAdminPermission } from "@/features/admin-auth/admin-authorization";
import { getCurrentAdmin } from "@/features/admin-auth/admin-auth.service";
import Form from "next/form";
import Link from "next/link";
import { AdminFilterResetLink } from "@/components/admin/admin-filter-reset-link";
import { formatAdminDate } from "@/lib/format-admin-date";
import {
  listAdminTransparencyDocuments,
  normalizeAdminTransparencyPage,
} from "@/features/transparency/transparency.admin-repository";
import {
  isTransparencyCategory,
  isTransparencyFinalDocumentStatus,
  isTransparencyPrivacyReviewStatus,
  isTransparencyPublicationStatus,
  transparencyCategoryLabels,
  transparencyFinalDocumentStatusLabels,
  transparencyPrivacyReviewStatusLabels,
  transparencyPublicationStatusLabels,
} from "@/features/transparency/transparency.types";

const publicationTone = {
  draft: "neutral",
  review: "warning",
  published: "success",
  archived: "neutral",
} satisfies Record<TransparencyPublicationStatus, SemanticStatusTone>;

const privacyReviewTone = {
  pending: "warning",
  confirmed: "success",
} satisfies Record<TransparencyPrivacyReviewStatus, SemanticStatusTone>;

const finalDocumentTone = {
  draft: "neutral",
  final: "success",
} satisfies Record<TransparencyFinalDocumentStatus, SemanticStatusTone>;

function buildTransparencyPageHref(
  page: number,
  filters: {
    category?: string;
    privacyReviewStatus?: string;
    finalDocumentStatus?: string;
    publicationStatus?: string;
  },
): string {
  const query = new URLSearchParams({
    page: String(page),
  });

  if (filters.category) {
    query.set("category", filters.category);
  }

  if (filters.privacyReviewStatus) {
    query.set("privacyReviewStatus", filters.privacyReviewStatus);
  }

  if (filters.finalDocumentStatus) {
    query.set("finalDocumentStatus", filters.finalDocumentStatus);
  }

  if (filters.publicationStatus) {
    query.set("publicationStatus", filters.publicationStatus);
  }

  return `/admin/transparency?${query.toString()}`;
}
export default async function AdminTransparencyPage({
  searchParams,
}: {
  searchParams: Promise<{
    page?: string | string[];
    category?: string;
    privacyReviewStatus?: string;
    finalDocumentStatus?: string;
    publicationStatus?: string;
  }>;
}) {
  const admin = await getCurrentAdmin();
  const canCreate = Boolean(admin && hasAdminPermission(admin, "content.create"));
  const query = await searchParams;
  const filters = {
    page: normalizeAdminTransparencyPage(query.page),
    category: isTransparencyCategory(query.category) ? query.category : undefined,
    privacyReviewStatus: isTransparencyPrivacyReviewStatus(query.privacyReviewStatus)
      ? query.privacyReviewStatus
      : undefined,
    finalDocumentStatus: isTransparencyFinalDocumentStatus(query.finalDocumentStatus)
      ? query.finalDocumentStatus
      : undefined,
    publicationStatus: isTransparencyPublicationStatus(query.publicationStatus) ? query.publicationStatus : undefined,
  };
  const result = await listAdminTransparencyDocuments(filters);
  const hasFilters = Boolean(
    filters.category || filters.privacyReviewStatus || filters.finalDocumentStatus || filters.publicationStatus,
  );
  const filterFormKey = [
    filters.category ?? "",
    filters.privacyReviewStatus ?? "",
    filters.finalDocumentStatus ?? "",
    filters.publicationStatus ?? "",
  ].join("|");
  const returnTo = buildTransparencyPageHref(result.page, filters);
  return (
    <div className="admin-list-layout text-safe-wrap">
      <AdminPageHeader
        title="자료공개 관리"
        description="PDF 비공개 초안과 검토 상태를 관리합니다."
        actions={canCreate ? (
          <Link href="/admin/transparency/new" className="inline-flex min-h-11 items-center rounded-control bg-primary px-4 py-2 font-semibold text-primary-foreground">
            새 자료공개 초안
          </Link>
        ) : undefined}
      />
      <AdminFilterPanel
        headingId="transparency-filter"
        title="자료공개 필터"
        totalItems={result.totalItems}
        page={result.page}
        totalPages={result.totalPages}
        appliedConditions={[
          filters.category && `분류: ${transparencyCategoryLabels[filters.category]}`,
          filters.privacyReviewStatus && `개인정보 검토: ${transparencyPrivacyReviewStatusLabels[filters.privacyReviewStatus]}`,
          filters.finalDocumentStatus && `최종본 상태: ${transparencyFinalDocumentStatusLabels[filters.finalDocumentStatus]}`,
          filters.publicationStatus && `게시 상태: ${transparencyPublicationStatusLabels[filters.publicationStatus]}`,
        ]}
      >
      <Form scroll={false} action="/admin/transparency" className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <input type="hidden" name="page" value="1" />
        <label>
          분류
          <select name="category" key={filterFormKey} defaultValue={filters.category ?? ""}>
            <option value="">전체</option>
            {Object.entries(transparencyCategoryLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          개인정보 검토
          <select
            name="privacyReviewStatus"
            key={filterFormKey}
            defaultValue={filters.privacyReviewStatus ?? ""}
          >
            <option value="">전체</option>
            <option value="pending">{transparencyPrivacyReviewStatusLabels.pending}</option>
            <option value="confirmed">{transparencyPrivacyReviewStatusLabels.confirmed}</option>
          </select>
        </label>
        <label>
          최종본 상태
          <select
            name="finalDocumentStatus"
            key={filterFormKey}
            defaultValue={filters.finalDocumentStatus ?? ""}
          >
            <option value="">전체</option>
            <option value="draft">{transparencyFinalDocumentStatusLabels.draft}</option>
            <option value="final">{transparencyFinalDocumentStatusLabels.final}</option>
          </select>
        </label>
        <label>
          게시 상태
          <select
            name="publicationStatus"
            key={filterFormKey}
            defaultValue={filters.publicationStatus ?? ""}
          >
            <option value="">전체</option>
            <option value="draft">{transparencyPublicationStatusLabels.draft}</option>
            <option value="review">{transparencyPublicationStatusLabels.review}</option>
            <option value="published">{transparencyPublicationStatusLabels.published}</option>
            <option value="archived">{transparencyPublicationStatusLabels.archived}</option>
          </select>
        </label>
        <div className="flex flex-wrap gap-3 lg:col-span-4"><button>필터 적용</button><AdminFilterResetLink href="/admin/transparency">필터 초기화</AdminFilterResetLink></div>
      </Form>
      </AdminFilterPanel>
      <section className={styles.list} aria-labelledby="transparency-list">
        <h2 id="transparency-list" className="sr-only">자료공개 목록</h2>
        {result.items.length ? (
          <>
            <div className={`${styles.header} ${styles.transparency}`}>
              <span>자료</span><span>기준 기간 / 문서일</span><span>개인정보 검토</span><span>최종본</span><span>게시 상태</span><span>최근 수정</span>
            </div>
            <ul className="divide-y divide-border border-b border-border">
              {result.items.map((item) => (
                <li key={item.id} className={`${styles.row} ${styles.transparency}`}>
                  <div className={styles.primary}><Link href={`/admin/transparency/${item.id}?${new URLSearchParams({ returnTo })}`} className="text-safe-wrap text-[1.125rem] leading-[1.45] font-bold underline-offset-4 hover:underline">{item.title}</Link><p className="mt-1 text-small text-muted-foreground">{transparencyCategoryLabels[item.category]}</p></div>
                  <p><strong className={styles.label}>기준 기간 / 문서일 </strong><span className="block">{item.periodLabel}</span><time dateTime={item.documentDate}>{item.documentDate.replaceAll("-", ".")}</time></p>
                  <p><strong className={styles.label}>개인정보 검토 </strong><SemanticStatusBadge tone={privacyReviewTone[item.privacyReviewStatus]}>{transparencyPrivacyReviewStatusLabels[item.privacyReviewStatus]}</SemanticStatusBadge></p>
                  <p><strong className={styles.label}>최종본 </strong><SemanticStatusBadge tone={finalDocumentTone[item.finalDocumentStatus]}>{transparencyFinalDocumentStatusLabels[item.finalDocumentStatus]}</SemanticStatusBadge></p>
                  <p><strong className={styles.label}>게시 상태 </strong><SemanticStatusBadge tone={publicationTone[item.publicationStatus]}>{transparencyPublicationStatusLabels[item.publicationStatus]}</SemanticStatusBadge></p>
                  <p><strong className={styles.label}>최근 수정 </strong><time dateTime={item.updatedAt}>{formatAdminDate(item.updatedAt)}</time></p>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <EmptyState
            title={hasFilters ? "선택한 조건에 맞는 자료공개 문서가 없습니다." : "등록된 자료공개 문서가 없습니다."}
            actions={
              hasFilters ? (
                <Link
                  href="/admin/transparency"
                  className="mt-4 inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4"
                >
                  필터 초기화
                </Link>
              ) : null
            }
          />
        )}
      </section>
      <AdminListPagination
        label="자료공개 목록 페이지"
        page={result.page}
        totalPages={result.totalPages}
        previousHref={buildTransparencyPageHref(result.page - 1, filters)}
        nextHref={buildTransparencyPageHref(result.page + 1, filters)}
      />
    </div>
  );
}
