import { getCartLineKey } from "@/app/store/cartCheckoutSelection";
import { buildPriceDisplayMeta } from "@/lib/product-pricing";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/*
 * Zustand 기반 전역 장바구니 상태관리 store
 * - items: 장바구니에 담긴 상품 목록
 * - addItem: 상품 추가 or 수량 증가
 * - removeItem: 상품 제거
 * - updateQuantity: 상품 수량 수정
 * - clearCart: 전체 초기화
 */

// 타입 정의
// 장바구니에 담긴 각각의 상품 정보를 나타내는 타입
export type CartItem = {
  id: string;
  name: string;
  price: number;
  regularPrice?: number;
  salePrice?: number;
  discountRate?: number;
  discountAmount?: number;
  quantity: number;
  image?: string; // 이미지는 선택적 속성
  stock?: number; // 재고 정보
  kind?: "product" | "racket"; // 아이템 종류 (기본: product)
  selectedGauge?: string;
  selectedColor?: string;
  selectedColorLabel?: string;
  selectedColorHex?: string;
  selectedColorImage?: string;
};

// 최신 재고 동기화 타입
export type CartStockSnapshot = Pick<
  CartItem,
  "id" | "kind" | "selectedGauge" | "selectedColor"
> & {
  stock: number;
  status: "available" | "sold_out" | "option_missing" | "unavailable";
  pricing: { price: number; regularPrice: number; salePrice?: number } | null;
};

type Price = NonNullable<CartStockSnapshot["pricing"]>;
type PriceChange = { before: Price; after: Price };

export function validSnapshot(row?: CartStockSnapshot) {
  return row && Number.isSafeInteger(row.stock) && row.stock >= 0 &&
    ["available", "sold_out", "option_missing", "unavailable"].includes(row.status);
}

export function validPricing(row?: CartStockSnapshot): row is CartStockSnapshot & { pricing: Price } {
  const price = row?.pricing;
  return Boolean(validSnapshot(row) && row?.status !== "unavailable" && price &&
    Number.isFinite(price.price) && price.price > 0 && Number.isFinite(price.regularPrice) &&
    (price.salePrice === undefined
      ? price.price === price.regularPrice
      : price.salePrice === price.price && price.price < price.regularPrice));
}

function savedAmount(value: unknown) {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

export function priceChange(item: CartItem, after: Price): PriceChange | undefined {
  const price = savedAmount(item.price);
  if (price === undefined) return;
  const regularPrice = savedAmount(item.regularPrice) ?? price;
  const salePrice = savedAmount(item.salePrice) ?? (regularPrice > price ? price : undefined);
  if (price === after.price && item.regularPrice == null && item.salePrice == null) return;
  if (price === after.price && regularPrice === after.regularPrice && salePrice === after.salePrice) return;
  return { before: { price, regularPrice, salePrice }, after };
}

// 타입 정의
// 주스탄드로 생성할 스토어의 전체 구조를 정의한 타입
// 배열 상태 items + 4개의 조작 함수 (추가, 제거, 수량수정, 전체삭제)
interface CartState {
  items: CartItem[]; // 장바구니에 담긴 상품 목록
  addItem: (item: CartItem) => { success: boolean; message?: string };
  removeItem: (id: string, selectedGauge?: string, selectedColor?: string) => void; // 장바구니에서 상품 제거
  updateQuantity: (
    id: string,
    quantity: number,
    selectedGauge?: string,
    selectedColor?: string,
  ) => void; // 장바구니 상품 수량 수정
  revision: number;
  changes: Map<string, PriceChange>;
  beginSnapshot: () => (snapshots: CartStockSnapshot[]) => boolean;
  clearCart: () => void; // 장바구니 전체 삭제
}

// --- 재고(가용 수량) 해석/클램프 유틸 ---
const getMaxStock = (stock?: number) =>
  typeof stock === "number" && Number.isFinite(stock) ? stock : Number.POSITIVE_INFINITY;

const clampQuantity = (qty: number, maxStock: number) => {
  const next = Math.max(0, qty);
  if (!Number.isFinite(maxStock)) return Math.max(1, next);
  if (maxStock <= 0) return 0;
  return Math.min(Math.max(1, next), maxStock);
};

const isSameCartLine = (
  a: Pick<CartItem, "id" | "kind" | "selectedGauge" | "selectedColor">,
  b: Pick<CartItem, "id" | "kind" | "selectedGauge" | "selectedColor">,
) =>
  a.id === b.id &&
  (a.kind ?? "product") === (b.kind ?? "product") &&
  (a.selectedGauge ?? "") === (b.selectedGauge ?? "") &&
  (a.selectedColor ?? "") === (b.selectedColor ?? "");

export function checkSelectedSnapshot(selected: CartItem[], rows: CartStockSnapshot[]) {
  for (const item of selected) {
    const row = rows.find((candidate) => isSameCartLine(item, candidate));
    if (!validPricing(row) || row.status !== "available" || row.stock < item.quantity)
      return `${item.name}의 가격, 옵션과 재고를 다시 확인해주세요.`;
    if (priceChange(item, row.pricing))
      return "가격이 변경되었습니다. 변경된 금액을 확인한 후 다시 주문해주세요.";
  }
  return null;
}

export function cartAmounts(items: CartItem[]) {
  let subtotal = 0;
  let regularSubtotal = 0;
  for (const item of items) {
    subtotal += item.price * item.quantity;
    const regular = savedAmount(item.regularPrice);
    regularSubtotal += (regular && regular > item.price ? regular : item.price) * item.quantity;
  }
  return { subtotal, regularSubtotal, productDiscount: regularSubtotal - subtotal };
}

// 실제 스토어 생성
// create<CartState>(...)는 주스탄드에서 제공하는 함수로, CartState 타입을 기반으로 상태를 만듬
// set은 상태를 업데이트 할 수 있게 해주는 내부 함수
let lastRequest = 0;
export const useCartStore = create<CartState>()(
  persist(
    (set, get) => ({
      items: [],
      revision: 0,
      changes: new Map<string, PriceChange>(),

      addItem: (item) => {
        const exists = get().items.find((i) => isSameCartLine(i, item));
        if (exists) {
          // 상세 화면 재고로 추가 수량만 제한한다. 단가는 장바구니 진입 또는
          // revision 변경 시 서버에서 확인한 뒤 이전 단가와 비교해 반영한다.
          const maxStock = getMaxStock(item.stock ?? exists.stock);
          const nextQty = clampQuantity(exists.quantity + item.quantity, maxStock);
          if (nextQty <= exists.quantity) {
            return { success: false, message: "재고 한도까지 담겨 있습니다." };
          }
          set((state) => ({
            revision: state.revision + 1,
            items: state.items.map((i) =>
              isSameCartLine(i, item) ? { ...i, quantity: nextQty } : i,
            ),
          }));
          return { success: true };
        }

        // 재고(가용 수량) 상한 적용
        const maxStock = getMaxStock(item.stock);
        const nextQty = clampQuantity(item.quantity, maxStock);

        if (nextQty === 0) {
          return {
            success: false,
            message: "현재 재고가 없어 장바구니에 담을 수 없습니다.",
          };
        }

        const safeItem = { ...item, quantity: nextQty };

        set((state) => ({
          revision: state.revision + 1,
          items: [...state.items, safeItem],
        }));
        return { success: true };
      },

      // 특정 상품을 장바구니에서 제거
      // id가 일치하지 않는 상품만 남기고 나머지는 제거 (즉 해당 상품 삭제)
      removeItem: (id: string, selectedGauge?: string, selectedColor?: string) =>
        set((state) => {
          const items = state.items.filter(
            (i) =>
              !isSameCartLine(i, {
                id,
                kind: i.kind,
                selectedGauge,
                selectedColor,
              }),
          );
          const keys = new Set(items.map(getCartLineKey));
          const changes = new Map([...state.changes].filter(([key]) => keys.has(key)));
          return { items, changes, revision: state.revision + 1 };
        }),

      // 수량 변경 (ex: +/- 버튼 클릭시)
      // 해당 상품의 수량을 새 값으로 바꿔줌
      updateQuantity: (
        id: string,
        quantity: number,
        selectedGauge?: string,
        selectedColor?: string,
      ) =>
        set((state) => ({
          revision: state.revision + 1,
          items: state.items
            .map((i) => {
              if (
                !isSameCartLine(i, {
                  id,
                  kind: i.kind,
                  selectedGauge,
                  selectedColor,
                })
              )
                return i;

              const maxStock = getMaxStock(i.stock);
              const nextQty = clampQuantity(quantity, maxStock);

              return { ...i, quantity: nextQty };
            })
            .filter((i) => i.quantity > 0), // 0이 된 경우(재고 0 등) 방어적으로 제거
        })),

      beginSnapshot: () => {
        // 같은 구성의 재요청도 마지막 요청만 허용한다. 삭제 후 재추가도 배열이 달라진다.
        const request = ++lastRequest;
        const original = get().items;
        return (rows) => {
          if (request !== lastRequest || original !== get().items) return false;
          const changes = new Map(get().changes);
          const items = original.map((item) => {
            const row = rows.find((candidate) => isSameCartLine(item, candidate));
            if (!row || !validSnapshot(row)) return item;
            const stock = row.stock;
            if (!validPricing(row)) return item.stock === stock ? item : { ...item, stock };
            const { price, regularPrice, salePrice } = row.pricing;
            const { discountAmount, discountRate } = buildPriceDisplayMeta(regularPrice, price);
            const change = priceChange(item, row.pricing);
            if (change) changes.set(getCartLineKey(item), change);
            if (item.stock === stock && item.price === price && item.regularPrice === regularPrice &&
                item.salePrice === salePrice && item.discountAmount === discountAmount &&
                item.discountRate === discountRate) return item;
            return { ...item, stock, price, regularPrice, salePrice, discountAmount, discountRate };
          });
          if (items.some((item, index) => item !== original[index])) set({ items, changes });
          return true;
        };
      },

      // 장바구니 비우기 버튼을 누르면 호출
      // items 배열을 빈 배열로 초기화
      clearCart: () => set((state) => ({ items: [], changes: new Map(), revision: state.revision + 1 })), // 장바구니 전체 삭제 (빈 배열로 초기화)
    }),
    {
      partialize: ({ items }) => ({ items }),
      name: "cart-storage", // localStorage key 이름
    },
  ),
);
