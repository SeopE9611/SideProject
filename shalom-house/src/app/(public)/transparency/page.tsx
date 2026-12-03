import { EmptyState } from "@/components/ui/empty-state";
import Link from "next/link";
import { SectionPageHeader } from "@/components/layout/section-page-header";
import { Button, buttonClassName } from "@/components/ui/button";
import { LineIcon } from "@/components/ui/line-icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SelectWithMultilineFormValue,
} from "@/components/ui/select";
import { createPublicPageMetadata } from "@/features/seo/metadata";
import { findPublicTransparencyDocuments } from "@/features/transparency/transparency.repository";
import {
  isTransparencyCategory,
  transparencyCategories,
  transparencyCategoryLabels,
} from "@/features/transparency/transparency.types";
import { formatPublicDate } from "@/lib/format-public-date";

export const metadata = createPublicPageMetadata("/transparency");
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type SearchParams = { category?: string | string[]; period?: string | string[] };
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const categoryOptions = [
  { value: "", label: "전체" },
  ...transparencyCategories.map((value) => ({ value, label: transparencyCategoryLabels[value] })),
];

export default async function TransparencyPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const [raw, documents] = await Promise.all([
    searchParams,
    findPublicTransparencyDocuments().catch(() => {
      console.error("공개 자료 목록 조회 실패");
      return null;
    }),
  ]);
  const categoryValue = first(raw.category);
  const category = isTransparencyCategory(categoryValue) ? categoryValue : "";
  const period = (first(raw.period) ?? "").trim().slice(0, 100);
  const periods = Array.from(new Set((documents ?? []).map((document) => document.periodLabel)));
  const periodOptions = [
    { value: "", label: "전체" },
    ...(period && !periods.includes(period) ? [{ value: period, label: period }] : []),
    ...periods.map((value) => ({ value, label: value })),
  ];
  const filtered = (documents ?? []).filter(
    (document) => (!category || document.category === category) && (!period || document.periodLabel === period),
  );
  const hasFilter = Boolean(category || period);
  const retryParams = new URLSearchParams();
  if (category) retryParams.set("category", category);
  if (period) retryParams.set("period", period);
  const retryHref = retryParams.size ? "/transparency?" + retryParams.toString() : "/transparency";

  return (
    <div className="section-layout">
      <SectionPageHeader
        compact
        sectionHref="/news"
        eyebrow="소식"
        title="자료공개"
        description="운영 보고, 예산·결산, 후원금 자료를 분류와 기준 기간별로 확인합니다."
        breadcrumbs={[{ label: "홈", href: "/" }, { label: "소식·자료", href: "/news" }, { label: "자료공개" }]}
      />
      <div className="mx-auto max-w-site px-page py-9 sm:px-page-wide sm:py-12">
        <form
          key={retryHref}
          action="/transparency"
          method="get"
          role="search"
          aria-label="공개 자료 찾기"
          className="grid grid-cols-2 items-end gap-4 filter-toolbar p-5 lg:grid-cols-[14rem_18rem_max-content] lg:justify-start sm:p-6"
        >
          <div className="min-w-0">
            <label id="document-category-label" className="block text-small font-semibold" htmlFor="document-category">
              자료 분류
            </label>
            <Select name="category" defaultValue={category} items={categoryOptions}>
              <SelectTrigger id="document-category" aria-labelledby="document-category-label" className="mt-2">
                <SelectValue />
              </SelectTrigger>
              <SelectContent aria-labelledby="document-category-label">
                {categoryOptions.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0">
            <label id="document-period-label" className="block text-small font-semibold" htmlFor="document-period">
              기준 기간
            </label>
            <SelectWithMultilineFormValue name="period" defaultValue={period} items={periodOptions}>
              <SelectTrigger id="document-period" aria-labelledby="document-period-label" className="mt-2">
                <SelectValue />
              </SelectTrigger>
              <SelectContent aria-labelledby="document-period-label">
                {periodOptions.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
              </SelectContent>
            </SelectWithMultilineFormValue>
          </div>
          <Button type="submit" className="col-span-2 lg:col-span-1">
            자료 찾기
          </Button>
        </form>
        <section id="public-documents" aria-labelledby="documents-heading" className="mt-9">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border-strong pb-4">
            <div className="min-w-0">
              <p className="text-small font-bold text-accent">문서 목록</p>
              <h2 id="documents-heading" className="mt-1 text-heading font-bold">
                {documents === null ? "공개 자료" : hasFilter ? "검색 결과" : "전체 자료"}{" "}
                {documents !== null ? <span className="text-primary">{filtered.length}건</span> : null}
              </h2>
              {hasFilter ? (
                <p className="text-safe-wrap mt-1 text-small text-muted-foreground">
                  {category ? transparencyCategoryLabels[category] : "전체 분류"}
                  {period ? " · " + period : ""}
                </p>
              ) : null}
            </div>
            {hasFilter && (documents === null || filtered.length > 0) ? (
              <Link className="institution-link text-small" href="/transparency">
                조건 초기화
              </Link>
            ) : null}
          </div>
          {documents === null ? (
            <div className="border-b border-border py-6" role="status">
              <h3 className="font-semibold">자료를 불러오지 못했습니다.</h3>
              <p className="mt-2 text-small text-muted-foreground">
                잠시 후 다시 시도해 주세요. 선택한 조건은 유지됩니다.
              </p>
              <a className="institution-link mt-3" href={retryHref}>
                다시 불러오기
              </a>
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              title={hasFilter ? "선택한 조건에 맞는 자료가 없습니다." : "현재 공개된 운영 자료가 없습니다."}
              description={
                <p className="text-safe-wrap mt-2 text-small text-muted-foreground">
                  {hasFilter
                    ? "조건을 바꾸거나 전체 자료를 확인해 주세요."
                    : "새로운 자료가 게시되면 이 목록에서 안내합니다."}
                </p>
              }
              actions={
                <Link className="institution-link mt-3" href={hasFilter ? "/transparency" : "/support/contact"}>
                  {hasFilter ? "전체 자료 보기" : "자료 문의하기"}
                </Link>
              }
              variant="list"
            />
          ) : (
            <ul className="@container border-b border-border">
              {filtered.map((document) => (
                <li key={document.slug} className="news-row border-b border-border py-6 last:border-b-0">
                  <article className="grid min-w-0 gap-3 @2xl:grid-cols-[minmax(0,1fr)_13rem] @2xl:gap-x-7">
                    <div className="min-w-0">
                      <p className="text-safe-wrap text-small font-bold text-accent">
                        {transparencyCategoryLabels[document.category]}
                      </p>
                      <h3 className="text-safe-wrap mt-1 text-[1.2rem] font-bold leading-7">{document.title}</h3>
                      <dl className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-small">
                        <dt className="text-muted-foreground">기준 기간</dt>
                        <dd className="text-safe-wrap min-w-0 font-medium">{document.periodLabel}</dd>
                      </dl>
                    </div>
                    <div className="min-w-0 @2xl:border-l @2xl:border-border @2xl:pl-6">
                      <a
                        className={buttonClassName({ variant: "outline", className: "min-h-11 max-w-full px-4" })}
                        href={"/api/transparency/" + document.slug + "/document"}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={document.title + " PDF 열기 (새 창)"}
                      >
                        <span className="text-safe-wrap min-w-0">PDF 열기 <span className="text-xs">(새 창)</span></span>
                        <LineIcon name="external-link" size={16} className="shrink-0" />
                      </a>
                      <p className="text-safe-wrap mt-1.5 text-small font-medium text-muted-foreground">
                        {document.fileType} ·{" "}
                        {document.byteSize >= 1024 * 1024
                          ? (document.byteSize / 1024 / 1024).toFixed(1) + " MB"
                          : Math.ceil(document.byteSize / 1024) + " KB"}
                      </p>
                    </div>
                    <div className="grid min-w-0 gap-2 @2xl:col-span-full">
                      {document.summary.trim() && document.summary.trim() !== document.title.trim() ? (
                        <p className="text-safe-wrap max-w-prose text-small leading-7 text-muted-foreground">
                          {document.summary}
                        </p>
                      ) : null}
                      <dl className="flex flex-wrap gap-x-5 gap-y-1 text-small text-muted-foreground">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <dt>문서일</dt>
                          <dd className="text-safe-wrap min-w-0 font-medium">
                            <time dateTime={document.documentDate}>{formatPublicDate(document.documentDate)}</time>
                          </dd>
                        </div>
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <dt>게시일</dt>
                          <dd className="text-safe-wrap min-w-0 font-medium">
                            <time dateTime={document.publishedAt}>{formatPublicDate(document.publishedAt)}</time>
                          </dd>
                        </div>
                      </dl>
                    </div>
                  </article>
                </li>
              ))}
            </ul>
          )}
        </section>
        <aside
          aria-label="자료 이용 안내"
          className="mt-8 border-l-4 border-accent bg-accent-soft px-5 py-4 text-small text-muted-foreground"
        >
          <p className="text-safe-wrap">
            PDF를 읽기 어렵거나 자료에 관해 궁금한 점이 있으면{" "}
            <Link className="institution-link" href="/support/contact">
              문의해 주세요.
            </Link>
          </p>
        </aside>
      </div>
    </div>
  );
}
