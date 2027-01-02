import type { SearchResult } from "@/app/api/search/route";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { Search, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type SearchPhase =
  | { status: "debouncing" | "loading" | "empty" | "error" }
  | { status: "success"; results: SearchResult[] };

type Preview = { id: number; query: string } & SearchPhase;

function isSearchResult(value: unknown): value is SearchResult {
  if (!value || typeof value !== "object") return false;
  const { _id, type, name, price, salePrice, image, brand } = value as Partial<SearchResult>;
  if (typeof _id !== "string" || typeof name !== "string" || !name.trim()) return false;
  // 상품 상세는 ObjectId만, 라켓 상세는 기존 문자열 식별자도 허용한다.
  if (type === "product") {
    if (!/^[a-f\d]{24}$/i.test(_id)) return false;
  } else if (type !== "racket" || !/^[\p{L}\p{N}_-][\p{L}\p{N}_.~-]*$/u.test(_id)) return false;
  return (
    (brand === undefined || typeof brand === "string") &&
    (image == null || typeof image === "string") &&
    (price === undefined || (Number.isFinite(price) && price >= 0)) &&
    (salePrice === undefined || (Number.isFinite(salePrice) && salePrice > 0 && price !== undefined && salePrice < price))
  );
}

export default function SearchPreview({
  placeholder = "상품 검색...",
  className = "",
  onSelect,
  variant = "default",
}: {
  placeholder?: string;
  className?: string;
  onSelect?: () => void;
  variant?: "default" | "chrome";
}) {
  const [query, setQuery] = useState("");
  // null이면 사용자가 닫았거나 입력 대기 전이다. 응답은 이미 열린 같은 요청만 갱신한다.
  const [preview, setPreview] = useState<Preview | null>(null);
  const keyboardHintId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const leftSearch = useRef(false);
  const pointerInPanel = useRef(false);
  const requestSeq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const isChrome = variant === "chrome";

  const cancel = useCallback(() => {
    requestSeq.current++;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    controller.current?.abort();
    controller.current = null;
  }, []);

  const close = useCallback(() => {
    cancel();
    setPreview(null);
  }, [cancel]);

  const leave = useCallback(() => {
    // 외부 터치 뒤 blur보다 늦게 도착하는 조합 종료와 마지막 change도 검색을 열지 않는다.
    leftSearch.current = true;
    composing.current = false;
    close();
  }, [close]);

  useLayoutEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      pointerInPanel.current = !!panelRef.current?.contains(target);
      if (!containerRef.current?.contains(target)) leave();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      cancel();
    };
  }, [cancel, leave]);

  function restorePanelFocus() {
    if (panelRef.current?.contains(document.activeElement)) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }

  function search(value: string, retry = false) {
    if (!leftSearch.current) restorePanelFocus();
    setQuery(value);
    if (leftSearch.current) return;
    cancel();
    if (!value.trim() || composing.current) {
      setPreview(null);
      return;
    }

    const id = requestSeq.current;
    setPreview({ id, query: value, status: retry ? "loading" : "debouncing" });
    const update = (phase: SearchPhase) => {
      if (requestSeq.current !== id) return;
      setPreview(prev => prev?.id === id ? { id, query: value, ...phase } : prev);
    };

    const run = async () => {
      if (requestSeq.current !== id) return;
      timer.current = null;
      const request = new AbortController();
      controller.current = request;
      if (!retry) update({ status: "loading" });
      try {
        const res = await fetch(`/api/search?query=${encodeURIComponent(value)}`, { signal: request.signal });
        if (requestSeq.current !== id) return;
        if (!res.ok) return update({ status: "error" });
        const data: unknown = await res.json();
        if (requestSeq.current !== id) return;
        if (!Array.isArray(data) || !data.every(isSearchResult)) return update({ status: "error" });
        update(data.length ? { status: "success", results: data } : { status: "empty" });
      } catch {
        if (!request.signal.aborted) update({ status: "error" });
      } finally {
        if (requestSeq.current === id) controller.current = null;
      }
    };
    if (retry) void run();
    else timer.current = setTimeout(run, 300);
  }

  function enter() {
    leftSearch.current = false;
    if (!preview && query.trim() && !composing.current) search(query);
  }

  const current = preview?.query === query ? preview : null;
  const visible = current && current.status !== "debouncing";

  useLayoutEffect(() => {
    if (current?.status === "success" && current.id === requestSeq.current && panelRef.current) {
      panelRef.current.scrollTop = 0;
    }
  }, [current]);

  function moveFocus(event: React.KeyboardEvent<HTMLDivElement>) {
    const panel = panelRef.current;
    const input = inputRef.current;
    if (
      !panel || !input || current?.status !== "success" || current.id !== requestSeq.current ||
      leftSearch.current || event.defaultPrevented || event.target !== document.activeElement ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    ) return;

    const links = Array.from(panel.querySelectorAll<HTMLAnchorElement>("a[data-search-result]"));
    const down = event.key === "ArrowDown";
    const index = links.findIndex(link => link === event.target);
    if (event.target !== input && index < 0) return;

    if (index === 0 && !down) {
      event.preventDefault();
      restorePanelFocus();
      return;
    }
    const last = links.length - 1;
    const nextIndex = down ? Math.min(index + 1, last) : index < 0 ? last : index - 1;
    const next = links[nextIndex];
    if (!next?.isConnected) return;
    event.preventDefault();
    if (next === event.target) return;
    next.focus({ preventScroll: true });

    const top = panel.getBoundingClientRect().top + panel.clientTop;
    const bottom = top + panel.clientHeight;
    const row = next.getBoundingClientRect();
    if (row.top < top) panel.scrollTop += row.top - top;
    else if (row.bottom > bottom) panel.scrollTop += row.bottom - bottom;
  }

  return (
    <div
      className={`relative ${className}`}
      ref={containerRef}
      data-search-active={Boolean(query)}
      onBlur={event => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        // 일부 브라우저는 패널 안의 버튼을 눌러도 포커스 대상을 제공하지 않는다.
        if (!event.relatedTarget && pointerInPanel.current) return;
        leave();
      }}
      onKeyDown={event => {
        pointerInPanel.current = false;
        if (event.target === inputRef.current) leftSearch.current = false;
        if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") return moveFocus(event);
        if (event.key !== "Escape" || !query) return;
        event.preventDefault();
        restorePanelFocus();
        close();
        setQuery("");
      }}
    >
      {/* 입력창 */}
      <div className="relative">
        <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
        <Input
          ref={inputRef}
          type="search"
          value={query}
          aria-label={placeholder}
          aria-describedby={current?.status === "success" ? keyboardHintId : undefined}
          aria-busy={current?.status === "loading"}
          onChange={event => search(event.currentTarget.value)}
          onCompositionStart={event => {
            composing.current = true;
            search(event.currentTarget.value);
          }}
          onCompositionEnd={event => {
            composing.current = false;
            if (document.activeElement === inputRef.current) search(event.currentTarget.value);
          }}
          onFocus={enter}
          onClick={enter}
          placeholder={placeholder}
          className={
            isChrome
              ? "w-full rounded-control border border-border/80 bg-card pl-12 text-foreground shadow-none placeholder:text-muted-foreground focus:border-border focus:ring-2 focus:ring-ring"
              : "w-full pl-12 rounded-2xl border border-border bg-card shadow-md text-foreground placeholder:text-muted-foreground dark:placeholder:text-muted-foreground focus:ring-2 focus:ring-ring focus:border-border transition-colors"
          }
        />
      </div>

      {current?.status === "success" && (
        <span id={keyboardHintId} className="sr-only">
          위아래 방향키로 결과를 이동하고 Enter로 상세 페이지를 엽니다. Escape로 검색을 닫습니다.
        </span>
      )}

      {/* 결과창 */}
      <div
        ref={panelRef}
        className={
          !visible
            ? "sr-only"
            : isChrome
              ? "absolute z-50 mt-2 max-h-80 w-full overflow-y-auto rounded-panel border border-border/80 bg-card shadow-float transition-[background-color,color,border-color,box-shadow,opacity] duration-200"
              : "absolute z-50 mt-2 w-full max-h-80 overflow-y-auto rounded-2xl border border-border bg-card shadow-lg transition-[background-color,color,border-color,box-shadow,opacity] duration-200"
        }
      >
        <div role="status">
          {current?.status === "loading" && (
            <p className="px-4 py-5 text-center text-ui-body text-muted-foreground">검색 중입니다.</p>
          )}
          {current?.status === "success" && (
            <span className="sr-only">검색 결과 {current.results.length}건</span>
          )}
          {current?.status === "empty" && (
            <div className="flex min-h-[120px] flex-col items-center justify-center px-4 py-7 text-ui-body text-muted-foreground">
              <SearchX className="w-10 h-10 text-muted-foreground mb-2" aria-hidden="true" />
              <div className="max-w-full break-words text-center">
                <span className="font-medium text-foreground">“{query}”</span>
                <span>에 대한 검색 결과가 없습니다.</span>
              </div>
            </div>
          )}
          {current?.status === "error" && (
            <div className="px-4 pt-5 text-center text-ui-body text-muted-foreground">
              <p className="font-medium text-foreground">검색 결과를 불러오지 못했습니다.</p>
              <p>잠시 후 다시 시도해 주세요.</p>
            </div>
          )}
        </div>
        {current?.status === "error" && (
          <div className="flex justify-center py-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                if (current.id === requestSeq.current) search(query, true);
              }}
            >
              다시 시도
            </Button>
          </div>
        )}
        {current?.status === "success" &&
            current.results.map((item) => {
              const salePrice = item.type === "product" ? item.salePrice : undefined;
              // type 에 따라 이동 경로 분기
              const href =
                item.type === "racket" ? `/rackets/${encodeURIComponent(item._id)}` : `/products/${item._id}`;

              return (
                <Link
                  key={`${item.type}-${item._id}`}
                  href={href}
                  data-search-result=""
                  className={`focus-visible:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${
                    isChrome
                      ? "group flex items-center gap-4 px-4 py-3 transition-colors duration-200 hover:bg-muted/50 hover:text-foreground"
                      : "flex items-center gap-4 px-4 py-3 hover:bg-secondary hover:text-foreground transition-colors duration-200 group"
                  }`}
                  onClick={event => {
                    if (current.id !== requestSeq.current) {
                      event.preventDefault();
                      return;
                    }
                    close();
                    onSelect?.();
                  }}
                  onAuxClick={event => {
                    if (current.id !== requestSeq.current) event.preventDefault();
                  }}
                >
                  {item.image && /^(?:https?:\/\/|\/(?!\/))/i.test(item.image) ? (
                    <img
                      src={item.image}
                      alt={item.name}
                      className={
                        isChrome
                          ? "h-14 w-14 shrink-0 rounded-xl object-cover"
                          : "h-14 w-14 shrink-0 rounded-xl object-cover shadow"
                      }
                    />
                  ) : (
                    <div className="w-14 h-14 shrink-0 bg-muted rounded-xl" />
                  )}

                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="break-words text-ui-body font-medium text-foreground group-hover:text-foreground">
                      {item.name}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-label text-muted-foreground">
                      {/* 타입 뱃지: 라켓 / 스트링 구분 */}
                      <span className="inline-flex items-center rounded-full border border-border px-2 py-0.5 text-ui-micro text-foreground">
                        {item.type === "racket" ? "중고 라켓" : "스트링"}
                      </span>
                      {typeof item.price === "number" && item.price > 0 && (
                        salePrice !== undefined ? (
                          <>
                            <span className="whitespace-nowrap font-semibold text-foreground">
                              <span className="sr-only">판매가 </span>{salePrice.toLocaleString()}원
                            </span>
                            <del className="whitespace-nowrap text-muted-foreground">
                              <span className="sr-only">정가 </span>{item.price.toLocaleString()}원
                            </del>
                          </>
                        ) : (
                          <span className="whitespace-nowrap text-foreground">{item.price.toLocaleString()}원</span>
                        )
                      )}
                    </div>
                  </div>
                </Link>
              );
            })}
      </div>
    </div>
  );
}
