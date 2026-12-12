import { EmptyState } from "@/components/ui/empty-state";
import Link from "next/link";
import Image from "next/image";

import { SectionPageHeader } from "@/components/layout/section-page-header";
import { Button, buttonClassName } from "@/components/ui/button";
import { LineIcon } from "@/components/ui/line-icon";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getNewsRepository } from "@/features/news/news.repository";
import {
  getPublicNewsPaginationItems,
  normalizePublicNewsPage,
  normalizePublicNewsSearchQuery,
} from "@/features/news/news.pagination";
import { getNewsCategoryLabel, isNewsCategory, newsCategories, type NewsCategory } from "@/features/news/news.types";
import { formatPublicDate } from "@/lib/format-public-date";

const PAGE_SIZE = 8;
const newsCategoryOptions = [
  { value: "", label: "전체" },
  ...newsCategories.map((value) => ({ value, label: getNewsCategoryLabel(value) })),
];
export type NewsSearchParams = {
  q?: string | string[];
  category?: string | string[];
  page?: string | string[];
};

type NewsListPageProps = {
  basePath: "/news" | "/news/notices" | "/news/activities";
  title: string;
  description: string;
  fixedCategory?: NewsCategory;
  searchParams: Promise<NewsSearchParams>;
};

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function queryHref(basePath: NewsListPageProps["basePath"], page: number, q: string, category?: NewsCategory) {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (category) params.set("category", category);
  if (page > 1) params.set("page", String(page));

  const query = params.toString();
  return query ? `${basePath}?${query}` : basePath;
}

export async function NewsListPage({ basePath, title, description, fixedCategory, searchParams }: NewsListPageProps) {
  const raw = await searchParams;
  const q = normalizePublicNewsSearchQuery(first(raw.q));
  const categoryValue = first(raw.category);
  const category = fixedCategory ?? (isNewsCategory(categoryValue) ? categoryValue : undefined);
  const parsedPage = Number(first(raw.page));
  const result = await getNewsRepository()
    .searchPublished({
      q,
      category,
      page: normalizePublicNewsPage(parsedPage),
      pageSize: PAGE_SIZE,
    })
    .catch(() => {
      console.error("소식 목록 조회 실패");
      return null;
    });
  const {
    items: posts,
    total,
    totalPages,
    page: currentPage,
  } = result ?? { items: [], total: 0, totalPages: 0, page: normalizePublicNewsPage(parsedPage) };
  const hasFixture = posts.some((post) => post.isDemo);
  const categoryLabel = category ? getNewsCategoryLabel(category) : "전체";
  const hasUserFilter = Boolean(q) || (!fixedCategory && Boolean(category));
  const paginationItems = getPublicNewsPaginationItems(currentPage, totalPages);

  return (
    <div className="section-layout">
      <SectionPageHeader
        compact
        sectionHref="/news"
        eyebrow="소식"
        title={title}
        description={description}
        breadcrumbs={[
          { label: "홈", href: "/" },
          ...(basePath !== "/news" ? [{ label: "소식·자료", href: "/news" }] : []),
          { label: basePath === "/news" ? "소식·자료" : title },
        ]}
      />

      <div className="@container mx-auto max-w-site px-page py-8 sm:px-page-wide sm:py-12">
        <form
          key={queryHref(basePath, currentPage, q, category)}
          action={basePath}
          method="get"
          role="search"
          aria-label="소식 검색"
          className={`grid grid-cols-1 items-end gap-4 filter-toolbar p-5 sm:px-7 sm:py-6 ${
            fixedCategory
              ? "@md:grid-cols-[minmax(0,1fr)_auto]"
              : "@3xs:grid-cols-2 @xl:grid-cols-[minmax(0,1fr)_10rem_auto]"
          }`}
        >
          <div className={fixedCategory ? "min-w-0" : "min-w-0 @3xs:col-span-2 @xl:col-span-1"}>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <label className="text-small font-bold" htmlFor="news-query">
                검색어
              </label>
              <p id="news-query-help" className="text-safe-wrap text-small text-muted-foreground">
                제목 또는 요약에서 검색합니다.
              </p>
            </div>
            <input
              className="mt-2 min-h-13 w-full rounded-control border border-border-strong bg-surface px-4 text-base placeholder:text-muted-foreground placeholder:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              id="news-query"
              aria-describedby="news-query-help"
              name="q"
              type="search"
              defaultValue={q}
              placeholder="제목 또는 요약 검색"
            />
          </div>
          {!fixedCategory ? (
            <div>
              <label id="news-category-label" className="block text-small font-bold" htmlFor="news-category">
                분류
              </label>
              <Select name="category" defaultValue={category ?? ""} items={newsCategoryOptions}>
                <SelectTrigger id="news-category" aria-labelledby="news-category-label" className="mt-2 min-h-13 px-4 text-base">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent aria-labelledby="news-category-label">
                  {newsCategoryOptions.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <Button
            aria-label="소식 검색"
            className="min-h-13 whitespace-nowrap px-3 sm:px-7"
            type="submit"
          >
            <LineIcon name="search" size={19} />
            검색
          </Button>
        </form>

        <section aria-labelledby="results-heading" className="mt-8 sm:mt-10">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border-strong pb-5">
            <div>
              <h2 id="results-heading" className="text-xl font-bold sm:text-2xl">
                {result === null ? "소식 목록" : hasUserFilter ? "검색 결과" : "전체"}{" "}
                {result !== null ? <span className="font-bold text-accent">{total}건</span> : null}
              </h2>
              {hasUserFilter ? (
                <p className="text-safe-wrap mt-1 text-small text-muted-foreground">
                  {categoryLabel}
                  {q ? ` · “${q}”` : ""}
                </p>
              ) : null}
            </div>
            {hasUserFilter && total > 0 ? (
              <Link
                className="inline-flex min-h-11 items-center font-bold text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                href={basePath}
              >
                조건 초기화
              </Link>
            ) : null}
          </div>
          {hasFixture ? (
            <aside className="text-safe-wrap border-b border-border py-4 text-small text-muted-foreground">
              미리보기 · 아래 예시 소식은 레이아웃 검증용입니다.
            </aside>
          ) : null}
          {result === null ? (
            <div className="border-b border-border py-8" role="status">
              <h3 className="font-semibold">소식을 불러오지 못했습니다.</h3>
              <p className="mt-2 text-small text-muted-foreground">
                잠시 후 다시 시도해 주세요. 입력한 검색 조건은 유지됩니다.
              </p>
              <a
                className="institution-link mt-3"
                href={queryHref(basePath, currentPage, q, fixedCategory ? undefined : category)}
              >
                다시 불러오기
              </a>
            </div>
          ) : !hasUserFilter && total === 0 ? (
            <EmptyState
              title={
                fixedCategory === "notice"
                  ? "현재 공개된 공지사항이 없습니다."
                  : fixedCategory === "activity"
                    ? "현재 공개된 활동소식이 없습니다."
                    : "현재 공개된 소식이 없습니다."
              }
              description={
                <p className="text-safe-wrap mt-3 text-muted-foreground">
                  문의가 필요하면 문의 페이지를 이용하거나 홈에서 다른 안내를 확인해 주세요.
                </p>
              }
              actions={
                <div className="mt-5 flex flex-wrap gap-5">
                  <Link className="institution-link" href="/support/contact">
                    문의하기
                  </Link>
                  <Link className="font-bold text-primary underline underline-offset-4" href="/">
                    홈으로 이동
                  </Link>
                </div>
              }
              variant="list"
              className="py-10! [&_h3]:text-heading [&_h3]:font-bold"
            />
          ) : total === 0 ? (
            <EmptyState
              title="현재 조건에 맞는 소식이 없습니다."
              description={
                <p className="text-safe-wrap mt-3 text-muted-foreground">
                  분류 {categoryLabel}
                  {q ? `, 검색어 “${q}”` : ""}에 해당하는 결과가 없습니다.
                </p>
              }
              actions={
                <div className="mt-5">
                  <Link
                    className="inline-flex min-h-11 items-center font-bold text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    href={basePath}
                  >
                    조건 초기화
                  </Link>
                </div>
              }
              variant="list"
              className="py-10! [&_h3]:text-heading [&_h3]:font-bold"
            />
          ) : (
            <ul>
              {posts.map((post) => {
                const coverImage = fixedCategory !== "notice" && post.category === "activity" ? post.coverImage : null;
                const rowClass = fixedCategory
                  ? `grid gap-2 py-5 @lg:px-2 @lg:py-6 ${fixedCategory === "notice" ? "@lg:grid-cols-[minmax(0,1fr)_auto] @lg:items-start @lg:gap-x-6" : ""}`
                  : "grid grid-cols-[minmax(0,1fr)_auto] gap-x-5 gap-y-3 py-6 lg:grid-cols-[6rem_minmax(0,1fr)_7.5rem] lg:px-2 lg:py-7";
                const contentClass = fixedCategory
                  ? `grid min-w-0 items-start gap-3 ${coverImage ? "@lg:grid-cols-[minmax(0,1fr)_9rem] @lg:gap-6" : ""}`
                  : `col-span-2 grid min-w-0 items-start gap-4 lg:col-span-1 lg:col-start-2 lg:row-start-1 ${coverImage ? "sm:grid-cols-[minmax(0,1fr)_7rem]" : ""}`;
                const publishedDate = (
                  <time
                    className={fixedCategory
                      ? "text-safe-wrap block text-small text-muted-foreground tabular-nums"
                      : "text-small text-muted-foreground tabular-nums lg:col-start-3 lg:row-start-1 lg:text-right"}
                    dateTime={post.publishedAt}
                  >
                    {formatPublicDate(post.publishedAt)}
                  </time>
                );
                return (
                  <li key={post.id} className="news-row border-b border-border">
                    <article className={rowClass}>
                      {!fixedCategory ? (
                        <>
                          <p className="min-w-0 text-small font-bold text-primary">
                            {getNewsCategoryLabel(post.category)}
                          </p>
                          {publishedDate}
                        </>
                      ) : null}
                      <div className={contentClass}>
                        <div className="min-w-0">
                          <h3 className="text-[1.2rem] leading-relaxed font-bold tracking-[-0.015em] sm:text-[1.35rem]">
                            <Link
                              className="text-safe-wrap rounded-control text-primary hover:bg-primary-soft hover:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                              href={`/news/${post.slug}?returnTo=${encodeURIComponent(queryHref(basePath, currentPage, q, fixedCategory ? undefined : category))}`}
                            >
                              {post.title}
                            </Link>
                          </h3>
                          {fixedCategory === "activity" ? publishedDate : null}
                          {post.summary.trim() && post.summary.trim() !== post.title.trim() ? (
                            <p className="text-safe-wrap mt-2 max-w-3xl text-small leading-7 text-muted-foreground">
                              {post.summary}
                            </p>
                          ) : null}
                          {post.attachment ? (
                            <p className="mt-2 inline-flex items-center gap-2 text-small font-semibold text-muted-foreground">
                              <LineIcon name="file-text" size={17} />
                              PDF 첨부
                            </p>
                          ) : null}
                        </div>
                        {coverImage ? (
                          <Image
                            className={fixedCategory === "activity"
                              ? "aspect-[4/3] w-32 max-w-full object-cover @lg:w-full"
                              : "aspect-[4/3] w-24 object-cover sm:w-28"}
                            src={coverImage.src}
                            alt={coverImage.altText}
                            width={coverImage.width}
                            height={coverImage.height}
                            unoptimized
                          />
                        ) : null}
                      </div>
                      {fixedCategory === "notice" ? publishedDate : null}
                    </article>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        {totalPages > 1 ? (
          <nav aria-label="소식 페이지 이동" className="mt-9">
            <ul className="flex flex-wrap items-center justify-center gap-2">
              {currentPage > 1 ? (
                <li>
                  <Link
                    className={buttonClassName({ variant: "outline", className: "min-h-11 border-border px-4" })}
                    href={queryHref(basePath, currentPage - 1, q, fixedCategory ? undefined : category)}
                  >
                    <LineIcon name="arrow-right" size={16} className="shrink-0 rotate-180" />
                    이전 페이지
                  </Link>
                </li>
              ) : null}
              {paginationItems.map((item) =>
                item.type === "ellipsis" ? (
                  <li key={`ellipsis-${item.position}`} aria-hidden="true">
                    <span className="inline-flex min-h-11 min-w-6 items-center justify-center">…</span>
                  </li>
                ) : (
                  <li key={item.page}>
                    {item.page === currentPage ? (
                      <span
                        aria-current="page"
                        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-control border border-primary bg-primary px-3 font-bold text-primary-foreground"
                      >
                        {item.page}
                      </span>
                    ) : (
                      <Link
                        className={buttonClassName({ variant: "outline", className: "min-h-11 min-w-11 border-border px-3" })}
                        href={queryHref(basePath, item.page, q, fixedCategory ? undefined : category)}
                        aria-label={`${item.page}페이지`}
                      >
                        {item.page}
                      </Link>
                    )}
                  </li>
                ),
              )}
              {currentPage < totalPages ? (
                <li>
                  <Link
                    className={buttonClassName({ variant: "outline", className: "min-h-11 border-border px-4" })}
                    href={queryHref(basePath, currentPage + 1, q, fixedCategory ? undefined : category)}
                  >
                    다음 페이지
                    <LineIcon name="arrow-right" size={16} className="shrink-0" />
                  </Link>
                </li>
              ) : null}
            </ul>
          </nav>
        ) : null}
      </div>
    </div>
  );
}
