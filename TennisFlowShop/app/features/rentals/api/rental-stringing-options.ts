import type { RentalCreatePayload } from "./create-rental-order-core";

export const rentalStringingOptionProjection = {
  "inventory.stock": 1,
  gaugeOptions: 1,
  gaugeInventories: 1,
  colorInventories: 1,
  variantInventories: 1,
};

type StockOption = { value?: string; stock?: number; isSoldOut?: boolean };
type VariantOption = StockOption & { colorValue?: string; gaugeValue?: string };
export type RentalStringStock = {
  price?: number;
  mountingFee?: number;
  inventory?: { stock?: number };
  gaugeOptions?: unknown[];
  gaugeInventories?: StockOption[];
  colorInventories?: StockOption[];
  variantInventories?: VariantOption[];
};

export function rentalStringingOptionError(
  product: RentalStringStock,
  selection: NonNullable<RentalCreatePayload["stringing"]>,
): { code: string; status: number } | null {
  const gauge = selection.selectedGauge?.trim();
  const color = selection.selectedColor?.trim();
  const gauges = Array.isArray(product.gaugeInventories) ? product.gaugeInventories : [];
  const colors = Array.isArray(product.colorInventories) ? product.colorInventories : [];
  const variants = Array.isArray(product.variantInventories) ? product.variantInventories : [];
  const soldOut = (option: StockOption) =>
    option.isSoldOut === true || !Number.isFinite(Number(option.stock)) || Number(option.stock) < 1;

  if (variants.length && (!gauge || !color)) return { code: "VARIANT_SELECTION_REQUIRED", status: 400 };
  if (!gauge && (gauges.length || (Array.isArray(product.gaugeOptions) && product.gaugeOptions.length))) {
    return { code: "GAUGE_REQUIRED", status: 400 };
  }
  if (gauge) {
    const option = gauges.find((row) => String(row.value ?? "").trim() === gauge);
    if (!option) return { code: "GAUGE_NOT_FOUND", status: 400 };
    if (soldOut(option)) return { code: "GAUGE_INSUFFICIENT_STOCK", status: 409 };
  }
  if (color) {
    const option = colors.find((row) => String(row.value ?? "").trim() === color);
    if (!option) return { code: "COLOR_NOT_FOUND", status: 400 };
    if (soldOut(option)) return { code: "COLOR_INSUFFICIENT_STOCK", status: 409 };
  }
  if (variants.length) {
    const option = variants.find((row) =>
      String(row.colorValue ?? "").trim() === color && String(row.gaugeValue ?? "").trim() === gauge);
    if (!option) return { code: "VARIANT_NOT_FOUND", status: 400 };
    if (soldOut(option)) return { code: "VARIANT_INSUFFICIENT_STOCK", status: 409 };
  }
  const stock = product.inventory?.stock;
  if (stock !== undefined && (!Number.isFinite(Number(stock)) || Number(stock) < 1)) {
    return { code: "STRING_INSUFFICIENT_STOCK", status: 409 };
  }
  return null;
}
