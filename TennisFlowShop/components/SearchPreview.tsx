import type { SearchResult } from "@/app/api/search/route";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Search, SearchX } from "lucide-react";
import { Input } from "@/components/ui/input";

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
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);
  const isChrome = variant === "chrome";

  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      setIsOpen(false);
      return;
    }
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(async () => {
      try {
        // 통합 검색 API (스트링 + 중고 라켓)
        const res = await fetch(`/api/search?query=${encodeURIComponent(query)}`);
        const data = await res.json();
        setResults(data);
        setIsOpen(true);
      } catch (e) {
        console.error("검색 오류", e);
      }
    }, 300);
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, [query]);

  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <div className={`relative ${className}`} ref={containerRef}>
      {/* 입력창 */}
      <div className="relative">
        <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => {
            if (results.length >= 0) setIsOpen(true);
          }}
          placeholder={placeholder}
          className={
            isChrome
              ? "w-full rounded-control border border-border/80 bg-card pl-12 text-foreground shadow-none placeholder:text-muted-foreground focus:border-border focus:ring-2 focus:ring-ring"
              : "w-full pl-12 rounded-2xl border border-border bg-card shadow-md text-foreground placeholder:text-muted-foreground dark:placeholder:text-muted-foreground focus:ring-2 focus:ring-ring focus:border-border transition-colors"
          }
        />
      </div>

      {/* 결과창 */}
      {isOpen && query.trim() && (
        <div
          className={
            isChrome
              ? "absolute z-50 mt-2 max-h-80 w-full overflow-y-auto rounded-panel border border-border/80 bg-card shadow-float transition-[background-color,color,border-color,box-shadow,opacity] duration-200"
              : "absolute z-50 mt-2 w-full max-h-80 overflow-y-auto rounded-2xl border border-border bg-card shadow-lg transition-[background-color,color,border-color,box-shadow,opacity] duration-200"
          }
        >
          {results.length > 0 ? (
            results.map((item) => {
              const salePrice = item.type === "product" ? item.salePrice : undefined;
              // type 에 따라 이동 경로 분기
              const href =
                item.type === "racket" ? `/rackets/${item._id}` : `/products/${item._id}`;

              return (
                <Link
                  key={item._id}
                  href={href}
                  className={
                    isChrome
                      ? "group flex items-center gap-4 px-4 py-3 transition-colors duration-200 hover:bg-muted/50 hover:text-foreground"
                      : "flex items-center gap-4 px-4 py-3 hover:bg-secondary hover:text-foreground transition-colors duration-200 group"
                  }
                  onClick={() => {
                    setIsOpen(false);
                    onSelect?.(); // 바깥(=Header Sheet)에게 "선택됨" 알림
                  }}
                >
                  {item.image ? (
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
            })
          ) : (
            <div className="flex min-h-[120px] flex-col items-center justify-center px-4 py-7 text-ui-body text-muted-foreground">
              <SearchX className="w-10 h-10 text-muted-foreground mb-2" />
              <div>
                <span className="font-medium text-foreground">“{query}”</span>
                <span>에 대한 검색 결과가 없습니다.</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
