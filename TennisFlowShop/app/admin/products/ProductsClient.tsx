"use client";

import { ArrowDown, ArrowUp, ArrowUpDown, Check, Plus, Search, X } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";

import { adminTypography } from "@/components/admin/admin-typography";
import AdminConfirmDialog from "@/components/admin/AdminConfirmDialog";
import AdminPageShell from "@/components/admin/AdminPageShell";
import AdminRowActionMenu from "@/components/admin/AdminRowActionMenu";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ProductDeleteNotice, deleteNotice, type DeleteNotice } from "./ProductDeleteNotice";
import { adminMutator, getAdminErrorMessage } from "@/lib/admin/adminFetcher";
import { STRING_BRANDS, STRING_MATERIALS, stringBrandLabel, stringMaterialLabel } from "@/lib/constants";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import { swrTransientRetryConfig } from "@/lib/fetchers/swrRetryPolicy";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { listPrice } from "./_lib/listPrice";
import styles from "./products.module.css";

type Product = {
  productRevision: number | null;
  _id: string;
  name: string;
  sku: string;
  brand: string;
  gauge: string;
  material: string;
  price: number;
  images?: string[];
  isVisible?: boolean;
  inventory?: {
    stock: number;
    lowStock?: number;
    isFeatured?: boolean;
    isNew?: boolean;
    isSale?: boolean;
    salePrice?: number;
  };
  computedStatus?: StatusKey;
};

const STATUS_KEYS = ["active", "low_stock", "out_of_stock"] as const;
type StatusKey = (typeof STATUS_KEYS)[number];

type ApiRes = {
  items: Product[];
  total: number;
  page: number;
  pageSize: number;
  totalsByStatus: Record<StatusKey, number>;
};

const statusUI = {
  all: ["전체 상품", "text-foreground"],
  active: ["판매 중", "text-success"],
  low_stock: ["재고 부족", "text-warning"],
  out_of_stock: ["품절", "text-destructive"],
};
const sortLabels = { name: "상품명", price: "판매가", stock: "재고" };
type SortField = keyof typeof sortLabels;
const exposures = [
  { value: "featured", label: "추천 상품" },
  { value: "new", label: "신상품" },
  { value: "sale", label: "할인 상품" },
];
const filters = [
  ["brand", "모든 브랜드", STRING_BRANDS],
  ["material", "재질 전체", STRING_MATERIALS],
  ["exposure", "노출 유형 전체", exposures],
] as const;
const pageSize = 10;

function Thumbnail({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <Image
      src={failed || !src ? "/placeholder.svg" : src}
      alt={failed || !src ? "이미지 없음" : ""}
      width={48}
      height={48}
      className="size-12 shrink-0 rounded-xl border bg-muted object-contain"
      onError={() => setFailed(true)}
    />
  );
}

export default function ProductsClient({ readOnly }: { readOnly: boolean }) {
  const params = useSearchParams();
  const query = params.get("q") ?? "";
  const [search, setSearch] = useState(query);
  const page = Math.min(100_000, Math.max(1, Number.parseInt(params.get("page") ?? "", 10) || 1));
  const status = STATUS_KEYS.find((key) => key === params.get("status")) ?? "all";
  const sort = params.get("sort") ?? "";
  const sp = new URLSearchParams({ page: String(page), pageSize: String(pageSize), q: query, status });
  for (const [key, , options] of filters) {
    sp.set(key, options.find((option) => option.value === params.get(key))?.value ?? "all");
  }
  if (/^(name|price|stock):(asc|desc)$/.test(sort)) sp.set("sort", sort);
  const filtered = !!query.trim() || status !== "all" || filters.some(([key]) => sp.get(key) !== "all");

  // 현재 주소에서 변경한 조건만 갱신해 검색 대기 중의 다른 필터도 유지한다.
  const update = useCallback((changes: Record<string, string>, replace = false) => {
    const url = new URL(window.location.href);
    url.searchParams.delete("page");
    for (const [key, value] of Object.entries(changes)) {
      if (!value || (key !== "q" && value === "all")) url.searchParams.delete(key);
      else url.searchParams.set(key, value);
    }
    if (url.href === window.location.href) return;
    if (replace) window.history.replaceState(null, "", url.href);
    else window.history.pushState(null, "", url.href);
  }, []);

  useEffect(() => setSearch(query), [query]);
  useEffect(() => {
    if (search === query) return;
    const timer = window.setTimeout(() => update({ q: search }), 250);
    return () => window.clearTimeout(timer);
  }, [search, query, update]);

  const reset = () => {
    setSearch("");
    update({ q: "", brand: "", material: "", exposure: "", status: "", sort: "" });
  };

  const { data, error, isLoading, isValidating, mutate } = useSWR<ApiRes>(
    `/api/admin/products?${sp}`,
    authenticatedSWRFetcher,
    {
      ...swrTransientRetryConfig,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      keepPreviousData: true,
    },
  );
  const message = error ? getAdminErrorMessage(error) : null;
  useEffect(() => {
    if (message) showErrorToast(message);
  }, [message]);

  const totals = data?.totalsByStatus;
  const counts = {
    ...totals,
    all: totals && STATUS_KEYS.every((key) => Number.isFinite(totals[key]))
      ? totals.active + totals.low_stock + totals.out_of_stock : undefined,
  };
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  const busy = isLoading || isValidating || query !== search;
  useEffect(() => {
    if (data && !error && !busy && page > pages) update({ page: String(pages) }, true);
  }, [data, error, busy, page, pages, update]);

  const [target, setTarget] = useState<Product | null>(null);
  const [pending, setPending] = useState(false);
  const deleting = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  const [notice, setNotice] = useState<DeleteNotice>(null);
  const restoreMenu = () => (trigger.current?.isConnected ? trigger.current : heading.current)?.focus();

  async function confirmDelete() {
    if (readOnly || !target || deleting.current) return;
    deleting.current = true;
    setPending(true);
    try {
      try {
        await adminMutator(`/api/admin/products/${target._id}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedRevision: target.productRevision }),
        });
        showSuccessToast("상품이 삭제되었습니다.");
        trigger.current = null;
      } catch (error) {
        const block = deleteNotice(error);
        if (block) {
          setNotice(block);
          return;
        }
        showErrorToast(getAdminErrorMessage(error));
      }
      await mutate();
    } finally {
      deleting.current = false;
      setPending(false);
      setTarget(null);
    }
  }

  function sortButton(field: SortField) {
    const asc = sort === field + ":asc";
    const desc = sort === field + ":desc";
    const Icon = asc ? ArrowUp : desc ? ArrowDown : ArrowUpDown;
    return (
      <button
        type="button"
        className={cn("inline-flex min-h-8 items-center gap-1 rounded hover:text-primary focus-visible:ring-2",
          field !== "name" && "justify-self-end", (asc || desc) && "font-bold text-primary")}
        onClick={() => update({ sort: desc ? "" : field + (asc ? ":desc" : ":asc") })}
      >
        {sortLabels[field]}<Icon aria-hidden className="size-3.5" />
        <span className="sr-only">{asc ? "오름차순, 내림차순으로 변경" : desc ? "내림차순, 정렬 해제" : "오름차순 정렬"}</span>
      </button>
    );
  }

  const register = readOnly ? null : <Button asChild><Link href="/admin/products/new"><Plus aria-hidden className="size-4" />스트링 등록</Link></Button>;
  return (
    <AdminPageShell variant="wide" className={cn(styles.products, "space-y-5")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className={cn(adminTypography.pageTitle, styles.title)}>스트링 상품 관리</h1>
        {register}
      </div>
      <section aria-label="상품 운영 현황" className={styles.kpis}>
        {(["all", ...STATUS_KEYS] as const).map((key) => (
          <button key={key} type="button" aria-pressed={status === key}
            onClick={() => update({ status: key })}
            className="rounded-[14px] border bg-card text-left text-sm text-muted-foreground transition-colors duration-150 hover:border-primary hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-primary">
            {status === key && <Check aria-hidden className="float-right size-4 text-primary" />}
            {statusUI[key][0]}
            <strong className={cn("block tabular-nums", statusUI[key][1])}>
              {error ? <span className="text-sm">조회 실패</span> :
                counts[key]?.toLocaleString("ko-KR") ?? <span className="text-sm">{data ? "확인 불가" : "조회 중"}</span>}
            </strong>
          </button>
        ))}
      </section>

      <section aria-label="상품 목록" className="rounded-2xl border bg-card text-sm shadow-sm">
        <div className={styles.tools}>
          <h2 ref={heading} tabIndex={-1} className={cn(adminTypography.sectionTitle, "mr-auto")} aria-live="polite">
            상품 목록 <span className="text-sm font-normal text-muted-foreground">
              {error ? "조회 실패" : !data ? "조회 중" : busy ? "갱신 중" : data.total.toLocaleString("ko-KR") + "개"}
            </span>
          </h2>
          <div className={cn(styles.search, "relative")}>
            <Search aria-hidden className="absolute left-3 top-3 size-4 text-muted-foreground" />
            <Input aria-label="상품명, 브랜드, SKU, 재질 검색" placeholder="상품명 · 브랜드 · SKU 검색"
              className="h-10 rounded-lg px-9" value={search} onChange={(e) => setSearch(e.target.value)} />
            {search && <button type="button" aria-label="검색어 지우기" onClick={() => setSearch("")}
              className="absolute right-0 top-0 grid size-10 place-items-center"><X className="size-4" /></button>}
          </div>
          {filters.map(([key, label, options]) => (
            <select key={key} aria-label={label} value={sp.get(key) ?? "all"}
              className="h-10 min-w-0 rounded-lg border border-input bg-card px-2 transition-colors hover:border-primary focus-visible:ring-2 focus-visible:ring-ring"
              onChange={(e) => update({ [key]: e.target.value })}>
              <option value="all">{label}</option>
              {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          ))}
          <Button variant="outline" onClick={reset}>초기화</Button>
        </div>
        <div className={cn(styles.row, styles.head, "border-y bg-muted/50 text-[13px] text-muted-foreground")}>
          {sortButton("name")}<span>게이지 · 노출</span>{sortButton("price")}{sortButton("stock")}
          <span className={styles.desktop}>판매 상태</span><span className={cn(styles.desktop, "text-right")}>관리</span>
        </div>
        <div aria-busy={busy}>
          {error ? (
            <div className="space-y-3 p-8 text-center" role="alert">
              <p>{message || "상품을 조회하지 못했습니다."}</p>
              <Button variant="outline" onClick={() => void mutate()}>다시 조회</Button>
            </div>
          ) : !data || (!data.items.length && (busy || page > pages)) ? (
            <p className="p-8 text-center text-muted-foreground">상품을 조회하고 있습니다.</p>
          ) : !data.items.length ? (
            <div className="space-y-3 p-8 text-center">
              <p>{filtered && counts.all !== 0 ? "조건에 맞는 상품이 없습니다." : "등록된 상품이 없습니다."}</p>
              {filtered && counts.all !== 0 ? <Button variant="outline" onClick={reset}>조건 초기화</Button> : register}
            </div>
          ) : data.items.map((product) => {
            const { _id, inventory, computedStatus } = product;
            const name = product.name || "상품명 없음";
            const hidden = product.isVisible === false;
            const detail = hidden ? "관리자 미리보기" : "상세 보기";
            const src = product.images?.find((image) => typeof image === "string" && image.trim());
            const stock = inventory?.stock;
            const state = computedStatus && statusUI[computedStatus];
            const { regular, effective, discounted } = listPrice(product);
            const gauge = String(product.gauge ?? "").trim();
            const tags = [inventory?.isFeatured === true && "추천", inventory?.isNew === true && "신상품", discounted && "할인"];
            const menuId = "product-actions-" + _id;
            return (
              <article key={_id} aria-label={name}
                className={cn(styles.row, "border-b transition-colors duration-150 hover:bg-muted/40 focus-within:bg-muted/40")}>
                <div className={cn(styles.item, "flex items-center gap-[13px]")}>
                  <Thumbnail key={src} src={src} />
                  <div className="min-w-0">
                    <Link href={`/products/${_id}`} aria-label={`${name} ${detail}`}
                      className="text-[15px] font-semibold hover:text-primary hover:underline focus-visible:ring-2">{name}</Link>
                    <p className={styles.meta}>{[stringBrandLabel(product.brand), product.sku && "SKU " + product.sku].filter(Boolean).join(" · ")}</p>
                  </div>
                </div>
                <div>
                  <span className="sr-only">게이지 </span>{gauge ? gauge + (/^\d+(\.\d+)?$/.test(gauge) ? " mm" : "") : "—"}
                  <p className={styles.meta}>{[...tags, stringMaterialLabel(product.material)].filter(Boolean).join(" · ")}</p>
                </div>
                <div className={cn(styles.number, adminTypography.money)}>
                  <span className={styles.mobile}>판매가</span>
                  {effective === null ? "확인 불가" : effective.toLocaleString("ko-KR") + "원"}
                  {discounted && regular !== null && <del className={styles.meta}>{regular.toLocaleString("ko-KR")}원</del>}
                </div>
                <div className={cn(styles.number, adminTypography.numeric)}>
                  <span className={styles.mobile}>재고</span>
                  {typeof stock === "number" && Number.isFinite(stock) ? Math.max(0, stock).toLocaleString("ko-KR") + "개" : "확인 불가"}
                </div>
                <div className="font-semibold">
                  {state && Number.isFinite(stock) ? (
                    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap", state[1])}>
                      <span className="size-2 rounded-full bg-current" />
                      {hidden && computedStatus === "active" ? "재고 있음" : state[0]}
                    </span>
                  ) : "상태 미확인"}
                  {hidden && <p className="text-xs text-muted-foreground">스토어 숨김</p>}
                </div>
                <div id={menuId} className={cn(styles.actions, "flex items-center justify-end gap-2")}>
                  {readOnly ? (
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/products/${_id}`} aria-label={`${name} ${detail}`}>{hidden ? "미리보기" : detail}</Link>
                    </Button>
                  ) : (
                    <>
                      <Button asChild size="sm" variant="outline">
                        <Link href={`/admin/products/${_id}/edit`} aria-label={`${name} 수정`}>수정</Link>
                      </Button>
                      <AdminRowActionMenu ariaLabel={`${name} 추가 작업`}
                        destructiveActions={
                          <DropdownMenuItem disabled={pending || busy} className="text-destructive"
                            onSelect={() => {
                              trigger.current = document.getElementById(menuId)?.querySelector("button") ?? null;
                              setTarget(product);
                            }}>삭제</DropdownMenuItem>
                        }>
                        <DropdownMenuItem asChild><Link href={`/products/${_id}`}>{detail}</Link></DropdownMenuItem>
                      </AdminRowActionMenu>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-3 p-4 text-muted-foreground">
          <Link className="mr-auto text-[13px] hover:underline" href="/admin/operations">오늘 처리할 일 보기</Link>
          {data && !error && <>
            <span>{Math.min(page, pages)} / {pages}</span>
            <Button size="sm" variant="outline" disabled={busy || page <= 1}
              onClick={() => update({ page: String(page - 1) })}>이전</Button>
            <Button size="sm" variant="outline" disabled={busy || page >= pages}
              onClick={() => update({ page: String(page + 1) })}>다음</Button>
          </>}
        </footer>
      </section>
      {!readOnly && (
        <AdminConfirmDialog
          open={!!target}
          onOpenChange={(open) => { if (!open && !deleting.current) setTarget(null); }}
          onConfirm={confirmDelete}
          confirmDisabled={pending}
          restoreFocus={() => { if (!notice) restoreMenu(); }}
          severity="danger"
          title="상품을 삭제할까요?"
          description={`${target?.name || "상품명 없음"}\n삭제 후에는 되돌릴 수 없습니다. 관련 운영 데이터 영향을 확인한 뒤 진행해 주세요.`}
          confirmText={pending ? "삭제 중" : "삭제"}
          cancelText="취소"
          eventKey="admin-products-delete-confirm"
          eventMeta={{ productId: target?._id }}
        />
      )}
      {!readOnly && <ProductDeleteNotice notice={notice} close={() => setNotice(null)} restoreFocus={restoreMenu} />}
    </AdminPageShell>
  );
}
