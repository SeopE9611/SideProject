"use client";

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  expectedQuote, type VerifiedQuote, lineKey, quoteRequests, quoteReview, won,
  type Estimate, type Quote, type QuoteRequest,
} from "@/lib/checkout-preview";
import type { CartItem } from "@/app/store/cartStore";

export type QuoteView = {
  quote?: Quote;
  ready: boolean;
  verify: () => Promise<VerifiedQuote | null>;
  release: (changed?: boolean) => void;
  notice: ReactNode;
};

export default function CheckoutQuote({
  input, stored, formStamp, children, onZero, onBusy, cart, memberKey,
}: {
  input: QuoteRequest | null;
  stored: CartItem[];
  formStamp: string;
  memberKey: string;
  children: (view: QuoteView) => ReactNode;
  onZero: () => void;
  onBusy: (value: boolean) => void;
  cart: boolean;
}) {
  const key = JSON.stringify([memberKey, input]);
  const identity = JSON.stringify([memberKey, stored.map((it) =>
    [it.kind, it.id, it.selectedGauge, it.selectedColor, it.quantity])]);
  const [requests] = useState(quoteRequests);
  const review = useMemo(() => quoteReview(new Map(stored.map((it) =>
    [lineKey({ ...it, kind: it.kind ?? "product" }), it.price]))), [identity]);
  const [latest, setLatest] = useState<{ value: Estimate; identity: string; key: string; changes: string[] }>();
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [finalCheck, setFinalCheck] = useState(false);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const lock = useRef(false);
  const generation = useRef(0);
  const epoch = useRef(0);
  const [recovering, setRecovering] = useState(false);
  const reopen = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const ready = !!input && latest?.key === key && !checking && !error && !busy;
  const pending = !!latest?.changes.length;

  useLayoutEffect(() => () => { epoch.current++; }, [key, formStamp]);
  const release = (changed = false) => {
    setRecovering(changed);
    // 빠른 거절로 busy 전환이 한 렌더에 합쳐져도 기존 갱신 효과를 한 번 실행한다.
    if (changed) setRetry(value => value + 1);
    lock.current = false;
    setBusy(false);
    onBusy(false);
  };

  const refresh = async (final = false) => {
    if (!input || lock.current || (final && (!ready || pending))) return null;
    const ticket = epoch.current;
    const run = ++generation.current;
    if (final) lock.current = true;
    setChecking(true);
    setFinalCheck(final);
    setError("");
    let submitted = false;
    try {
      const next = await requests.run(input);
      if (!next || run !== generation.current) return null;
      const { changes, reopen } = review.update(next);
      setLatest({ value: next, identity, key, changes });
      if (changes.length) setRecovering(false);
      if (!next.quote.payable) onZero();
      if (!changes.length || reopen) setOpen(reopen);
      if (!final || changes.length || ticket !== epoch.current) return null;
      const confirmed = expectedQuote(next);
      submitted = true;
      setBusy(true);
      onBusy(true);
      return { expectedQuote: confirmed, current: () => ticket === epoch.current };
    } catch (err) {
      if (run === generation.current) {
        setError(err instanceof Error && !(err instanceof TypeError)
          ? err.message : "네트워크 연결을 확인해주세요.");
      }
      return null;
    } finally {
      if (run === generation.current) {
        setChecking(false);
        setFinalCheck(false);
        if (!submitted) lock.current = false;
      }
    }
  };

  useLayoutEffect(() => {
    setFinalCheck(false);
    if (busy || !input) return;
    setChecking(true);
    setError("");
    const retry = () => { void refresh(); };
    const timer = window.setTimeout(retry, 250);
    const resume = () => { window.clearTimeout(timer); retry(); };
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      generation.current++;
      requests.cancel();
      lock.current = false;
    };
  }, [key, busy, retry]);

  const quote = latest?.identity === identity ? latest.value.quote : undefined;
  const notice = (
    <div ref={status} tabIndex={-1} className="space-y-2 text-ui-body-sm">
      <p role="status" aria-live="polite">
        {busy ? "주문을 처리하고 있습니다." : !input ? "상품과 교체서비스 구성을 확인해주세요."
          : finalCheck ? "주문 직전 금액을 다시 확인하고 있습니다."
          : checking && recovering ? "결제 준비 중 금액이 변경되어 최신 주문 금액을 확인하고 있습니다."
          : checking ? (quote ? "주문 금액을 갱신 중입니다. 표시 금액은 이전 견적입니다." : "최신 주문 금액을 확인하고 있습니다.")
          : error ? error + (quote ? " 표시 금액은 이전 견적입니다." : "") + " 작성하신 정보는 유지됩니다."
          : pending ? "주문 금액이 변경되었습니다. 변경 내용을 확인해주세요." : recovering ? "최신 금액을 확인했습니다. 다시 진행해주세요." : "최신 주문 금액을 확인했습니다."}
      </p>
      {input && !busy && (
        <Button type="button" variant="outline" size="sm" disabled={checking}
          onClick={() => void refresh()}>주문 금액 다시 확인</Button>
      )}
      {pending && latest && quote && (
        <Dialog open={open} onOpenChange={setOpen}>
          <Button ref={reopen} type="button" disabled={!ready} onClick={() => setOpen(true)}>변경 내용 보기</Button>
          <DialogContent className="max-h-[85dvh] overflow-y-auto"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (reopen.current ?? status.current)?.focus();
            }}>
            <DialogTitle>주문 금액이 변경되었습니다</DialogTitle>
            <DialogDescription>변경 내용을 확인한 뒤 주문서에서 다시 진행해주세요.</DialogDescription>
            <ul className="space-y-3 break-words text-ui-body-sm">
              {latest.changes.map((text, index) => {
                const item = stored.find((it) => text.startsWith(lineKey({ ...it, kind: it.kind ?? "product" })));
                const prefix = item && lineKey({ ...item, kind: item.kind ?? "product" });
                return <li key={index}>{item && prefix
                  ? item.name + " · " + item.quantity + "개" + text.slice(prefix.length) : text}</li>;
              })}
            </ul>
            {error && <p role="alert">{error}</p>}
            <p className="font-ui-medium">변경 결제 예정 금액 {won(latest.value.quote.payable)}</p>
            <div className="flex flex-wrap justify-end gap-2">
              {cart && <Button variant="outline" asChild><a href="/cart">장바구니로 이동</a></Button>}
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>닫기</Button>
              <Button type="button" disabled={!ready || latest.value.quote.points % 100 !== 0} onClick={() => {
                if (!lock.current && review.confirm(latest.value)) {
                  setLatest({ ...latest, changes: [] });
                  setOpen(false);
                }
              }}>변경 금액 확인</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
  return children({ quote, ready: ready && !pending, verify: () => refresh(true), release, notice });
}
