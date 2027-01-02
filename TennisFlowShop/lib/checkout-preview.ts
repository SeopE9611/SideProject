import { getCartLineKey } from "@/app/store/cartCheckoutSelection";
import type { CartItem } from "@/app/store/cartStore";
import { buildPriceDisplayMeta } from "@/lib/product-pricing";
import { z } from "zod";

const amount = z.number().int().nonnegative().safe();
const id = z.string().regex(/^[a-f0-9]{24}$/);
const item = z.object({
  id, kind: z.enum(["product", "racket"]), quantity: amount.min(1),
  selectedGauge: z.string().trim().min(1).max(100).optional(),
  selectedColor: z.string().trim().min(1).max(100).optional(),
});
export const requestSchema = z.object({
  items: z.array(item).min(1).max(50),
  member: z.boolean(),
  deliveryMethod: z.enum(["택배수령", "방문수령"]),
  withStringService: z.boolean(),
  packageOptOut: z.boolean(),
  serviceIds: z.array(id).max(100),
  pointsToUse: amount,
});
export type QuoteRequest = z.infer<typeof requestSchema>;
export const quoteSchema = z.object({
  lines: z.array(item.extend({
    price: amount.min(1), regularPrice: amount.min(1), total: amount,
    mountingFee: amount, mountable: z.boolean(),
  })),
  subtotal: amount, regularSubtotal: amount, discount: amount,
  shippingFee: amount, serviceFee: amount, baseServiceFee: amount,
  packageApplied: z.boolean(), remaining: amount, required: amount,
  debt: amount, available: amount, points: amount, total: amount, payable: amount,
});
export type Quote = z.infer<typeof quoteSchema>;
export type Estimate = { input: QuoteRequest; quote: Quote };

export const lineKey = getCartLineKey;

export function quotedItems(stored: CartItem[], quote?: Quote) {
  if (!quote) return stored;
  const lines = new Map(quote.lines.map((row) => [lineKey(row), row]));
  return stored.map((item) => {
    const row = lines.get(lineKey(item));
    if (!row) return item;
    const meta = buildPriceDisplayMeta(row.regularPrice, row.price);
    return {
      ...item, price: row.price, regularPrice: row.regularPrice, salePrice: meta.salePrice,
      discountRate: meta.discountRate, discountAmount: meta.discountAmount,
    };
  });
}

export function parseQuote(input: QuoteRequest, data: unknown): Quote | null {
  const parsed = quoteSchema.safeParse(data);
  if (!parsed.success) return null;
  const q = parsed.data;
  const byKey = new Map(q.lines.map((line) => [lineKey(line), line]));
  if (byKey.size !== input.items.length || q.lines.length !== input.items.length) return null;
  for (const row of input.items) {
    const line = byKey.get(lineKey(row));
    if (!line || line.quantity !== row.quantity || line.price > line.regularPrice ||
        line.total !== line.price * row.quantity) return null;
  }
  if (q.subtotal !== q.lines.reduce((sum, line) => sum + line.total, 0) ||
      q.regularSubtotal !== q.lines.reduce((sum, line) => sum + line.regularPrice * line.quantity, 0) ||
      q.discount !== q.regularSubtotal - q.subtotal ||
      q.total !== q.subtotal + q.shippingFee + q.serviceFee ||
      q.serviceFee !== (q.packageApplied ? 0 : q.baseServiceFee) ||
      q.points !== Math.min(q.available, q.total - q.shippingFee, Math.floor(input.pointsToUse / 100) * 100) ||
      q.required !== input.serviceIds.length ||
      q.packageApplied !== (input.withStringService && !input.packageOptOut && q.required > 0 && q.remaining >= q.required) ||
      q.baseServiceFee !== (input.withStringService
        ? q.lines.reduce((sum, row) => sum + row.mountingFee * row.quantity, 0) : 0) ||
      q.payable !== q.total - q.points) return null;
  return q;
}

export const won = (n: number) => n.toLocaleString("ko-KR") + "원";

export function differences(previous: Estimate | null, next: Estimate, stored: Map<string, number>) {
  const { input, quote } = next;
  const old = previous?.quote;
  const prior = previous?.input;
  const changes: string[] = [];
  const delta = (label: string, a: number, b: number, unit = won) => {
    if (a === b || !Number.isFinite(a)) return;
    changes.push(`${label} ${unit(a)} → ${unit(b)} (${unit(Math.abs(b - a))} ${b > a ? "증가" : "감소"})`);
  };
  for (const row of input.items) {
    const key = lineKey(row);
    const line = quote.lines.find((candidate) => lineKey(candidate) === key)!;
    const before = old?.lines.find((row) => lineKey(row) === key);
    const price = before?.price ?? Number(stored.get(key));
    if (!Number.isFinite(price) || price <= 0) continue;
    const label = [key, line.selectedGauge, line.selectedColor].filter(Boolean).join(" · ");
    delta(label + " 단가", price, line.price);
    if (line.quantity > 1 || (before && before.quantity !== line.quantity))
      delta(label + " 수량 합계", price * (before?.quantity ?? line.quantity), line.total);
    if (before && before.mountable !== line.mountable) changes.push(label + " 장착 가능 여부 변경");
  }
  if (old && prior) {
    if (prior.deliveryMethod === input.deliveryMethod) delta("배송비", old.shippingFee, quote.shippingFee);
    if (prior.withStringService === input.withStringService) {
      delta("기본 장착비", old.baseServiceFee, quote.baseServiceFee);
      if (prior.packageOptOut === input.packageOptOut) {
        if (old.packageApplied !== quote.packageApplied)
          changes.push(quote.packageApplied ? "패키지 적용" : "패키지 적용 해제");
        delta("적용 장착비", old.serviceFee, quote.serviceFee);
      }
    }
    if (prior.pointsToUse === input.pointsToUse)
      delta("사용 포인트", old.points, quote.points, (n) => n.toLocaleString("ko-KR") + "P");
    if (changes.length || JSON.stringify(prior) === JSON.stringify(input)) {
      delta("결제 예정 금액", old.payable, quote.payable);
      if (changes.length && old.payable === quote.payable) changes.push("최종 결제 금액은 동일합니다.");
    }
  }
  return changes;
}

// 취소 신호를 무시한 응답과 A → B → A도 요청 순번으로 구분한다.
export function quoteRequests() {
  let seq = 0;
  let controller: AbortController | undefined;
  function cancel() { seq++; controller?.abort(); }
  return {
    cancel,
    async run(input: QuoteRequest) {
      cancel();
      const ticket = seq;
      controller = new AbortController();
      try {
        const res = await fetch("/api/checkout/quote", {
          method: "POST", cache: "no-store", signal: controller.signal,
          headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
        });
        const body = await res.json().catch(() => null);
        if (ticket !== seq) return null;
        const quote = res.ok && body?.ok === true && parseQuote(input, body.quote);
        if (quote) return { input, quote };
        if (res.status === 401) throw new Error("로그인 상태가 바뀌었습니다. 로그인 정보를 확인해주세요.");
        if (res.status === 409) {
          switch (body?.code) {
            case "sold_out": throw new Error("품절된 상품이 있습니다.");
            case "INSUFFICIENT_STOCK": throw new Error("주문 수량보다 재고가 부족합니다.");
            case "option_missing":
            case "OPTION_REQUIRED": throw new Error("선택한 옵션을 다시 확인해주세요.");
            case "INVALID_COMPOSITION":
            case "BUNDLE_QTY_MISMATCH": throw new Error("교체서비스와 상품 구성을 확인해주세요.");
            default: throw new Error("구매할 수 없는 상품이 있습니다.");
          }
        }
        if (res.status === 422) throw new Error("상품 가격 정보를 확인할 수 없습니다.");
        throw new Error(res.ok ? "주문 금액 응답을 확인할 수 없습니다." : "서버에서 주문 금액을 확인하지 못했습니다.");
      } catch (error) {
        if (ticket !== seq) return null;
        throw error;
      }
    },
  };
}

export function quoteReview(stored: Map<string, number>) {
  let accepted: Estimate | null = null;
  let current: Estimate | null = null;
  let pending: string[] = [];
  let pointRequest = 0;
  return {
    update(next: Estimate) {
      const changes = differences(accepted, next, stored);
      const adjusted = Math.floor(next.input.pointsToUse / 100) * 100 > next.quote.points;
      if (adjusted && !changes.some((text) => text.startsWith("사용 포인트")))
        changes.push(`사용 포인트가 ${next.quote.points.toLocaleString()}P로 제한되었습니다.`);
      if (adjusted) pointRequest = next.input.pointsToUse;
      if (pointRequest > next.quote.points && !changes.some((text) => text.startsWith("사용 포인트"))) {
        changes.push(`사용 포인트 ${pointRequest.toLocaleString()}P → ${next.quote.points.toLocaleString()}P`);
        if (accepted && accepted.quote.payable !== next.quote.payable && !changes.some((text) => text.startsWith("결제 예정")))
          changes.push(`결제 예정 금액 ${won(accepted.quote.payable)} → ${won(next.quote.payable)}`);
      }
      if (pending.length && !changes.length && accepted && accepted.quote.payable !== next.quote.payable)
        changes.push(`결제 예정 금액 ${won(accepted.quote.payable)} → ${won(next.quote.payable)}`);
      const reopen = changes.length > 0 && JSON.stringify(changes) !== JSON.stringify(pending);
      pending = changes;
      current = next;
      if (!pending.length) accepted = next;
      return { changes, reopen };
    },
    confirm(shown: Estimate) {
      if (shown !== current) return false;
      pointRequest = 0;
      accepted = shown;
      pending = [];
      return true;
    },
  };
}
