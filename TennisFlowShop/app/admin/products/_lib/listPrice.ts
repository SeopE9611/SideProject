import { buildPriceDisplayMeta, isTruthySaleFlag } from "@/lib/product-pricing";

function amount(value: unknown) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : null;
}

export function listPrice(product: {
  price: unknown;
  inventory?: { isSale?: unknown; salePrice?: unknown } | null;
}) {
  const regular = amount(product.price);
  const sale = isTruthySaleFlag(product.inventory?.isSale) ? amount(product.inventory?.salePrice) : null;
  const { salePrice } = buildPriceDisplayMeta(regular, sale);
  return { regular, effective: salePrice ?? regular, discounted: salePrice !== undefined };
}
