import { isTransparencyCategory, type TransparencyCategory } from "./transparency.types";

export type TransparencySearchParams = { category?: string | string[]; period?: string | string[] };
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export function getTransparencyFilters(raw: TransparencySearchParams): {
  category: TransparencyCategory | "";
  period: string;
} {
  const category = first(raw.category);
  return {
    category: isTransparencyCategory(category) ? category : "",
    period: (first(raw.period) ?? "").trim().slice(0, 100),
  };
}

export function getTransparencyQuery({ category, period }: ReturnType<typeof getTransparencyFilters>) {
  const query = new URLSearchParams();
  if (category) query.set("category", category);
  if (period) query.set("period", period);
  return query.size ? "?" + query.toString() : "";
}

export function formatTransparencyFileSize(byteSize: number) {
  return byteSize >= 1024 * 1024
    ? (byteSize / 1024 / 1024).toFixed(1) + " MB"
    : Math.ceil(byteSize / 1024) + " KB";
}
