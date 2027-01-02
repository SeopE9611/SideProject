"use client";

import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { Check, Clock, LayoutGrid, Plus, ShoppingBag, CircleCheck } from "lucide-react";
import AdminPageShell from "@/components/admin/AdminPageShell";
import AdminRowActionMenu from "@/components/admin/AdminRowActionMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { racketBrandLabel } from "@/lib/constants";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import { filters, racketQuery, sorts, views } from "../racketQuery";
import styles from "./rackets.module.css";

type Item = {
  id: string; brand: string; model: string; condition: keyof typeof filters.grade;
  images?: string[]; status: string; hidden: boolean; sold: boolean;
  price: number; effectivePrice: number; sale: boolean;
  marketing: { isNew: boolean; isFeatured: boolean };
  rental?: { enabled: boolean; disabledReason?: string; deposit?: number;
    fee?: { d7?: number; d15?: number; d30?: number } };
  sellable: boolean; rentable: boolean; stock: number | null; rented: number;
  available: number | null; full: boolean; partial: boolean;
};
type Result = { items: Item[]; total: number; page: number; counts: Record<keyof typeof views | "hidden", number> };
const icons = { all: LayoutGrid, sellable: ShoppingBag, active: Clock, sold: CircleCheck };
const labels = { grade: "전체 등급", rent: "전체 대여", visibility: "전체 노출", exposure: "전체 마케팅" };
const won = (n?: number) => typeof n === "number" && Number.isFinite(n) && n >= 0 ? n.toLocaleString("ko-KR") + "원" : "확인 필요";

function RacketRow({ item: r, readOnly }: { item: Item; readOnly: boolean }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const image = r.images?.find(src => typeof src === "string" && /^(https?:\/\/|\/[^/])/.test(src.trim()))?.trim();
  const name = racketBrandLabel(r.brand) + " " + r.model;
  const detail = "/rackets/" + r.id;
  const fees = r.rental?.fee;
  const warning = r.stock == null || r.rented > r.stock || (r.sold && r.rented > 0) ||
    (r.status === "rented" && !r.full);
  const state = r.sold ? "판매 완료" : warning ? "확인 필요" : r.full ? "전량 대여 중"
    : r.rentable ? "구매·대여 가능" : r.sellable ? "구매 가능" : r.hidden ? "판매 중지"
    : r.stock === 0 ? "재고 없음" : "확인 필요";
  return <article className="border-t bg-card motion-safe:transition-colors hover:bg-muted/40">
    <div className={styles.row}>
      <Link className="flex items-center gap-3 hover:underline" href={detail} aria-label={name + (r.hidden ? " 관리자 미리보기" : " 상세 보기")}>
        <Image src={failed || !image ? "/placeholder.svg" : image} alt={name} width={52} height={58}
          unoptimized onError={() => setFailed(true)} className="h-[58px] w-[52px] shrink-0 rounded-xl bg-muted object-contain" />
        <span><small>{racketBrandLabel(r.brand)}</small><strong className="text-[15px]">{r.model}</strong></span>
      </Link>
      <div>
        <strong>{filters.grade[r.condition] ?? "등급 미확인"}</strong>
        <small>{[r.marketing.isFeatured && "추천", r.marketing.isNew && "신상품", r.sale && "할인"].filter(Boolean).join(" · ")}</small>
        <span className={r.hidden ? "text-warning" : "text-muted-foreground"}>{r.hidden ? "스토어 숨김" : "스토어 노출"}</span>
      </div>
      <div className={styles.money}><span className={styles.mobile}>판매가</span>
        <strong>{won(r.effectivePrice)}</strong>{r.sale && <small><del>{won(Number(r.price))}</del></small>}
      </div>
      <div>{r.rental?.enabled ? <>
        <button type="button" aria-expanded={open} aria-controls={"fees-" + r.id}
          aria-label={name + " 기간별 대여료 7일 " + won(fees?.d7)}
          onClick={() => setOpen(!open)} className="min-h-8 font-semibold text-primary hover:underline">
          7일 {won(fees?.d7)} {open ? "▴" : "▾"}</button>
        <small>보증금 {won(r.rental.deposit)}</small>
      </> : <>대여 미지원<small>{r.rental?.disabledReason}</small></>}</div>
      <div>
        <span className={`rounded-md bg-muted px-2 py-1 text-xs font-semibold ${warning ? "text-warning" : r.sellable ? "text-success" : r.full ? "text-info" : ""}`}>{state}</span>
        <small>{r.available == null ? "재고 미확인" : `가용 ${r.available}/${r.stock}개`}
          {r.rented > 0 && ` · 대여 중 ${r.rented}개`}</small>
        {warning && <small>재고·대여 상태 확인 필요</small>}
      </div>
      <div className="flex items-center justify-end gap-1">
        <Button variant="outline" asChild><Link href={`/admin/rackets/${r.id}/edit`}>{readOnly ? "정보 보기" : "수정"}</Link></Button>
        {!readOnly && <AdminRowActionMenu ariaLabel={name + " 추가 작업 " + r.id.slice(-6)}>
          <DropdownMenuItem asChild><Link href={detail}>{r.hidden ? "관리자 미리보기" : "상세 보기"}</Link></DropdownMenuItem>
        </AdminRowActionMenu>}
      </div>
    </div>
    {r.rental?.enabled && <div hidden={!open} id={"fees-" + r.id}>
      <dl className="grid grid-cols-2 gap-3 border-t bg-muted/50 p-4 text-center tabular-nums sm:grid-cols-4">
        {Object.entries({ "7일": fees?.d7, "15일": fees?.d15, "30일": fees?.d30, 보증금: r.rental.deposit }).map(([label, value]) =>
          <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd>{won(value)}</dd></div>)}
      </dl>
    </div>}
  </article>;
}

export default function AdminRacketsClient({ readOnly }: { readOnly: boolean }) {
  const raw = useSearchParams().toString();
  const params = racketQuery(new URLSearchParams(raw));
  const page = Number(params.get("page") ?? 1);
  const [draft, setDraft] = useState(params.get("q") ?? "");
  const title = useRef<HTMLHeadingElement>(null);
  const { data, error, isLoading, isValidating, mutate } = useSWR<Result>(
    "/api/admin/rackets?pageSize=20&" + params, authenticatedSWRFetcher,
    { keepPreviousData: true, revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const max = Math.max(1, Math.ceil((data?.total ?? 0) / 20));
  const update = (patch: Record<string, string>, clear = false, replace = false) => {
    const next = clear ? new URLSearchParams() : new URLSearchParams(params);
    next.delete("page");
    if (!clear) next.set("q", draft);
    for (const [key, value] of Object.entries(patch)) next.set(key, value);
    const clean = racketQuery(next);
    setDraft(clean.get("q") ?? "");
    if (clean.toString() !== raw) {
      const href = location.pathname + (clean.size ? "?" + clean : "");
      if (replace) history.replaceState(null, "", href);
      else history.pushState(null, "", href);
    }
  };
  useEffect(() => { setDraft(new URLSearchParams(raw).get("q") ?? ""); }, [raw]);
  useEffect(() => {
    if (draft.trim().replace(/\s+/g, " ") === (params.get("q") ?? "")) return;
    const timer = window.setTimeout(() => update({ q: draft }, false, true), 350);
    return () => window.clearTimeout(timer);
  }, [draft, raw]);
  useEffect(() => {
    if (data && !error && !isLoading && data.page === page && page > max)
      update({ page: String(max) }, false, true);
  }, [data, error, isLoading, page, max]);

  const reset = () => update({}, true);
  const sort = params.get("sort");
  const desc = params.has("dir");
  const header = (key: string, label: string) => {
    const active = sort === key;
    return <button className="hover:underline" aria-label={label + (active ? desc ? " 내림차순, 기본순으로 변경" : " 오름차순, 내림차순으로 변경" : " 오름차순 정렬")}
      onClick={() => update({ sort: active && desc ? "" : key, dir: active && !desc ? "desc" : "" })}>
      {label} {active ? desc ? "↓" : "↑" : "↕"}</button>;
  };
  const add = !readOnly && <Button asChild><Link href="/admin/rackets/new"><Plus size={16} />라켓 등록</Link></Button>;
  const hidden = params.get("visibility") === "hidden";
  const count = (key: keyof Result["counts"]) => error ? "확인 실패" : data ? data.counts[key].toLocaleString() : "…";
  const start = Math.max(1, Math.min(page - 2, max - 4));
  return <AdminPageShell variant="wide" className={styles.shell}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-xl font-bold sm:text-[26px]">중고 라켓 관리</h1>
      {readOnly ? <span className="text-sm text-muted-foreground">조회 전용</span> : add}
    </div>
    <div className={styles.kpis}>
      {(Object.keys(views) as (keyof typeof views)[]).map(key => {
        const selected = (params.get("view") ?? "all") === key;
        const Icon = icons[key];
        return <button key={key} aria-pressed={selected} onClick={() => update({ view: key }, true)}>
          <Icon aria-hidden className="float-right rounded-xl bg-muted p-2" size={36} />
          <span>{views[key]} {selected && <Check className="inline" size={15} />}</span>
          <strong>{count(key)}</strong>
        </button>;
      })}
    </div>
    <section className="overflow-hidden rounded-2xl border bg-card text-sm shadow-sm">
      <div className={styles.tools}>
        <h2 tabIndex={-1} ref={title} aria-live="polite" className="scroll-mt-24 text-base font-bold">라켓 목록 {error ? "" : isLoading ? "조회 중" : data && data.total.toLocaleString() + "개"}</h2>
        <Input type="search" aria-label="브랜드 또는 모델 검색" maxLength={100} placeholder="브랜드, 모델 검색"
          value={draft} onChange={event => setDraft(event.target.value)} />
        {(Object.keys(filters) as (keyof typeof filters)[]).map(key =>
          <select key={key} aria-label={labels[key]} value={params.get(key) ?? ""} onChange={event => update({ [key]: event.target.value })}>
            <option value="">{labels[key]}</option>
            {Object.entries(filters[key]).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>)}
        <Button variant="outline" onClick={reset}>초기화</Button>
      </div>
      <div className="flex flex-wrap items-center gap-3 px-4 pb-4 text-xs text-muted-foreground">
        <button aria-pressed={hidden} className="font-semibold aria-pressed:text-primary aria-pressed:underline"
          onClick={() => update({ visibility: hidden ? "" : "hidden" }, true)}>스토어 숨김 {count("hidden")}개</button>
        <span>일부 대여 중인 공개 라켓은 판매 가능에도 포함됩니다.</span>
        <select className={styles.mobile} aria-label="정렬" value={sort ? sort + (desc ? "-desc" : "-asc") : ""}
          onChange={event => { const [key, dir] = event.target.value.split("-"); update({ sort: key, dir: dir ?? "" }); }}>
          <option value="">최신순</option>
          {Object.entries(sorts).flatMap(([key, label]) => ["asc", "desc"].map(dir =>
            <option key={key + dir} value={key + "-" + dir}>{label} {dir === "asc" ? "오름차순" : "내림차순"}</option>))}
        </select>
        {isValidating && data && <span role="status">이전 목록 표시 중 · 갱신 중</span>}
      </div>
      <div className={`${styles.row} ${styles.head}`}>
        {header("model", "라켓")}<span>등급 · 노출</span><div className="text-right">{header("price", "판매가")}</div>
        <span>대여료 · 보증금</span>{header("stock", "가용 재고 · 대여")}<span className="text-right">관리</span>
      </div>
      {error ? <div role="alert" className="space-x-3 p-8 text-center">라켓 목록과 활성 대여 정보를 확인하지 못했습니다.
        <Button variant="outline" onClick={() => void mutate()}>다시 시도</Button></div>
        : !data ? <p role="status" className="p-8 text-center">라켓과 대여 현황을 조회 중입니다.</p>
        : data.items.length ? data.items.map(item => <RacketRow key={item.id} item={item} readOnly={readOnly} />)
        : <div className="space-y-3 p-8 text-center">{!data.counts.all ? <><p>등록된 라켓이 없습니다.</p>{add}</>
          : <><p>조건에 맞는 라켓이 없습니다.</p><Button variant="outline" onClick={reset}>모든 필터 초기화</Button></>}</div>}
      {!error && max > 1 && <nav aria-label="라켓 페이지" className="flex flex-wrap justify-center gap-1 border-t py-3">
        {[page - 1, ...Array.from({ length: Math.min(max, 5) }, (_, i) => start + i), page + 1].map((n, i, pages) =>
          <Button key={i} size="sm" variant={n === page ? "default" : "outline"} disabled={isLoading || n < 1 || n > max}
            aria-current={n === page ? "page" : undefined} onClick={() => {
              update({ page: String(n) });
              title.current?.focus({ preventScroll: true });
              title.current?.scrollIntoView({ block: "start" });
            }}>{i === 0 ? "이전" : i === pages.length - 1 ? "다음" : n}</Button>)}
      </nav>}
    </section>
    <Link href="/admin/operations" className="text-sm text-muted-foreground hover:underline">오늘 처리할 일 보기</Link>
  </AdminPageShell>;
}
