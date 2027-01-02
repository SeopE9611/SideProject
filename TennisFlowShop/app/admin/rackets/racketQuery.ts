export const filters = {
  grade: { A: "A · 최상", B: "B · 양호", C: "C · 보통", D: "D · 사용감 있음" },
  rent: { rentable: "대여 가능", partial: "일부 대여 중", full: "전량 대여 중", unsupported: "대여 미지원" },
  visibility: { public: "스토어 노출", hidden: "스토어 숨김" },
  exposure: { featured: "추천", new: "신상품", sale: "할인" },
};

export const views = { all: "전체 라켓", sellable: "판매 가능", active: "대여 중", sold: "판매 완료" };
export const sorts = { model: "모델명", price: "판매가", stock: "가용 재고" };

export function positive(raw: string | null, fallback: number, max: number) {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(max, n) : fallback;
}

export function racketQuery(input: URLSearchParams) {
  const out = new URLSearchParams();
  const q = input.get("q")?.trim().replace(/\s+/g, " ").slice(0, 100);
  if (q) out.set("q", q);
  for (const [key, options] of Object.entries({ ...filters, view: views, sort: sorts })) {
    const value = input.get(key);
    if (value && value !== "all" && Object.hasOwn(options, value)) out.set(key, value);
  }
  if (out.has("sort") && input.get("dir") === "desc") out.set("dir", "desc");
  const page = positive(input.get("page"), 1, 100000);
  if (page > 1) out.set("page", String(page));
  return out;
}
