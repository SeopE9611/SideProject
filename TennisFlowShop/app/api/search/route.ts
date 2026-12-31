import { NextRequest, NextResponse } from "next/server";
import type { Document, Filter } from "mongodb";
import { getProductPriceDisplayMeta } from "@/lib/product-pricing";
import clientPromise from "@/lib/mongodb";
import { getHangulInitialSearch } from "@/lib/hangul-utils";
import { productVisibilityFilterFor, racketVisibilityFilterFor } from "@/lib/public-visibility";
import { getVisibilityViewerFromCookies } from "@/lib/public-visibility-viewer";

export type SearchResult = {
  _id: string; // 기존 SearchPreview가 쓰는 필드 유지
  type: "product" | "racket";
  name: string;
  brand?: string;
  price?: number;
  salePrice?: number;
  image?: string | null;
};

const SEARCH_RESULT_LIMIT = 10;

const searchProjection = {
  name: 1,
  model: 1,
  brand: 1,
  price: 1,
  thumbnailUrl: 1,
  images: { $slice: 1 },
};

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function withSearchFilter(
  baseFilter: Filter<Document>,
  searchFields: string[],
  pattern: string,
) {
  const searchFilter: Filter<Document> = {
    $or: searchFields.map((field) => ({ [field]: { $regex: pattern, $options: "i" } })),
  };

  return { $and: [baseFilter, searchFilter] } satisfies Filter<Document>;
}

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const query = url.searchParams.get("query")?.trim() || "";
    const initialSearch = getHangulInitialSearch(query);
    const viewer = query ? await getVisibilityViewerFromCookies() : undefined;
    const cacheControl = viewer?.isAdmin ? "no-store" : "public, s-maxage=15, stale-while-revalidate=30";

    if (!query || initialSearch?.tooLong) {
      const response = NextResponse.json<SearchResult[]>([]);
      response.headers.set("Cache-Control", cacheControl);
      return response;
    }

    const client = await clientPromise;
    const db = client.db();
    const pattern = initialSearch?.pattern ?? escapeRegExp(query);

    const productBaseFilter = productVisibilityFilterFor(viewer) as Filter<Document>;
    const racketBaseFilter = racketVisibilityFilterFor(viewer) as Filter<Document>;
    const productSearchFields = ["name", "brand", "searchKeywords"];
    const racketSearchFields = ["model", "brand", "searchKeywords"];
    const productSearchFilter = withSearchFilter(productBaseFilter, productSearchFields, pattern);
    const racketSearchFilter = withSearchFilter(racketBaseFilter, racketSearchFields, pattern);

    // 공개 범위와 필드별 검색 조건을 모두 만족한 결과만 컬렉션별로 제한한다.
    const [products, rackets] = await Promise.all([
      db
        .collection("products")
        .find(productSearchFilter)
        .project({ ...searchProjection, "inventory.isSale": 1, "inventory.salePrice": 1 })
        .limit(SEARCH_RESULT_LIMIT)
        .toArray(),
      db
        .collection("used_rackets")
        .find(racketSearchFilter)
        .project(searchProjection)
        .limit(SEARCH_RESULT_LIMIT)
        .toArray(),
    ]);

    const results: SearchResult[] = [];

    for (const p of products as any[]) {
      const { salePrice } = getProductPriceDisplayMeta(p);
      const price = typeof p.price === "string" ? Number(p.price) : p.price;
      results.push({
        _id: String(p._id),
        type: "product",
        name: p.name ?? "",
        brand: p.brand ?? "",
        price: Number.isFinite(price) ? price : 0,
        salePrice,
        image:
          (Array.isArray(p.images) && p.images.length > 0 && typeof p.images[0] === "string"
            ? p.images[0]
            : p.thumbnailUrl) ?? null,
      });
    }

    for (const r of rackets as any[]) {
      results.push({
        _id: String(r._id),
        type: "racket",
        name: r.model ?? "",
        brand: r.brand ?? "",
        price: typeof r.price === "number" ? r.price : 0,
        image:
          Array.isArray(r.images) && r.images.length > 0 && typeof r.images[0] === "string"
            ? r.images[0]
            : null,
      });
    }

    // 너무 길어지는 것을 방지하기 위해 상위 10개만 반환
    const limited = results.slice(0, SEARCH_RESULT_LIMIT);

    const response = NextResponse.json(limited);
    response.headers.set("Cache-Control", cacheControl);
    return response;
  } catch (err) {
    console.error("[통합 검색 오류]", err);
    return NextResponse.json({ message: "서버 오류" }, { status: 500 });
  }
}
