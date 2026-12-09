"use client";

import { Button } from "@/components/ui/button";
import { requestNicePayWithRootScrollGuard } from "@/lib/payments/nice/client-scroll-lock";
import type { StringingNiceCheckoutView } from "@/lib/payments/nice/stringing-checkout-view";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PAYMENT_MESSAGES, stringingPaymentMessage } from "./stringing-payment-copy";
import { clearCompletedNiceSubmission } from "./nice-submission.client";
import { useEffect, useRef, useState } from "react";

const NICEPAY_SCRIPT_SRC = "https://pay.nicepay.co.kr/v1/js/";

declare global {
  interface Window {
    AUTHNICE?: {
      requestPay?: (params: Record<string, unknown>) => void;
    };
  }
}

export function CompletedNiceSubmission({ applicationId, owner }: { applicationId: string; owner: string }) {
  useEffect(() => { void clearCompletedNiceSubmission(owner, applicationId).catch(() => {}); }, [applicationId, owner]);
  return null;
}

type NicePrepareResponse = {
  success?: boolean;
  code?: string;
  attemptId?: string;
  released?: boolean;
  nice?: {
    attemptId: string;
    clientId: string;
    orderId: string;
    amount: number;
    goodsName: string;
    returnUrl: string;
    buyerName?: string;
    buyerTel?: string;
    buyerEmail?: string;
  };
};

type ApplicationNiceCheckoutButtonProps = {
  disabled?: boolean;
  payableAmount?: number;
  resolveCheckout?: (signal: AbortSignal) => Promise<{ id: string; niceCheckout: StringingNiceCheckoutView }>;
  onVisitChanged?: () => void;
  isCheckoutCurrent?: () => boolean;
  applicationId?: string;
  savedApplicationLinkId?: string;
  readyAttemptId?: string;
  visit?: boolean;
  visitChangeRequired?: boolean;
  submitApplication?: () => Promise<string | null>;
  onPaymentFlowStart?: () => void;
  onPaymentFlowEnd?: () => void;
};

export default function ApplicationNiceCheckoutButton({
  disabled, payableAmount = 0, resolveCheckout, applicationId, savedApplicationLinkId, readyAttemptId, visit, visitChangeRequired, submitApplication,
  onPaymentFlowStart, onPaymentFlowEnd, onVisitChanged, isCheckoutCurrent,
}: ApplicationNiceCheckoutButtonProps) {
  const router = useRouter();
  const [stored, setStored] = useState<Awaited<ReturnType<NonNullable<ApplicationNiceCheckoutButtonProps["resolveCheckout"]>>>>();
  const savedId = applicationId ?? stored?.id;
  const viewId = savedId ?? savedApplicationLinkId;
  const expectedAmount = stored?.niceCheckout.amount ?? payableAmount;
  const isVisit = stored?.niceCheckout.visit ?? visit;
  const terminal = stored && stored.niceCheckout.state !== "available";
  const previousApplicationId = useRef(applicationId);
  const [attemptId, setAttemptId] = useState<string | undefined>(readyAttemptId);
  const [loading, setLoading] = useState(false);
  const busy = useRef(false);
  const requestRef = useRef<AbortController | null>(null);
  const flowEndRef = useRef(onPaymentFlowEnd);
  const [retryBlocked, setRetryBlocked] = useState(false);
  const [scriptReady, setScriptReady] = useState(false);
  const [message, setMessage] = useState<string>();
  const [amountChanged, setAmountChanged] = useState(false);
  const [slotUnavailable, setSlotUnavailable] = useState(Boolean(visitChangeRequired));
  const [visitTime, setVisitTime] = useState("");
  const [releaseAttemptId, setReleaseAttemptId] = useState(readyAttemptId);

  useEffect(() => { flowEndRef.current = onPaymentFlowEnd; }, [onPaymentFlowEnd]);
  useEffect(() => () => {
    if (!requestRef.current) return;
    requestRef.current.abort();
    flowEndRef.current?.();
  }, []);

  useEffect(() => {
    let mounted = true;
    const existing = document.querySelector(`script[src="${NICEPAY_SCRIPT_SRC}"]`) as HTMLScriptElement | null;
    const markReady = () => {
      if (mounted && typeof window.AUTHNICE?.requestPay === "function") setScriptReady(true);
    };
    const script = existing ?? document.createElement("script");
    markReady();
    script.addEventListener("load", markReady, { once: true });
    if (!existing) {
      script.src = NICEPAY_SCRIPT_SRC;
      script.async = true;
      document.head.appendChild(script);
    }
    return () => {
      mounted = false;
      script.removeEventListener("load", markReady);
    };
  }, []);

  useEffect(() => {
    if (previousApplicationId.current && previousApplicationId.current !== applicationId) {
      setAttemptId(undefined);
      setReleaseAttemptId(undefined);
      setAmountChanged(false);
      setRetryBlocked(false);
    }
    previousApplicationId.current = applicationId;
  }, [applicationId]);

  const prepare = async (id: string, expectedAttemptId?: string, releaseOnly = false) => {
    const response = await fetch("/api/payments/nice/stringing/prepare", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      signal: requestRef.current?.signal,
      body: JSON.stringify({ applicationId: id, expectedAttemptId, releaseOnly }),
    });
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      return { code: "APPLICATION_ACCESS_REQUIRED" };
    }
    return (await response.json().catch(() => null)) as NicePrepareResponse | null;
  };
  const finish = () => {
    requestRef.current = null;
    busy.current = false;
    setLoading(false);
    onPaymentFlowEnd?.();
  };
  const handleClick = async () => {
    if (busy.current || disabled || !scriptReady || retryBlocked || amountChanged || terminal || slotUnavailable ||
        (!resolveCheckout && payableAmount <= 0)) return;
    if (isCheckoutCurrent && !isCheckoutCurrent()) return;
    const request = new AbortController();
    requestRef.current = request;
    busy.current = true;
    setLoading(true);
    setMessage(undefined);
    onPaymentFlowStart?.();
    try {
      const resolved = resolveCheckout && !savedId ? await resolveCheckout(request.signal) : undefined;
      if (request.signal.aborted) return;
      if (resolved) {
        setStored(resolved);
        const checkout = resolved.niceCheckout;
        if (checkout.state === "visit_required") {
          setReleaseAttemptId(checkout.readyAttemptId);
          setSlotUnavailable(true);
          setMessage("방문 시간 변경 필요. 새 방문 시간을 선택해 주세요.");
          finish();
          return;
        }
        if (checkout.state !== "available") {
          setMessage(stringingPaymentMessage(checkout.state === "paid" ? "PAYMENT_ALREADY_APPROVED"
            : checkout.state === "canceled" ? "APPLICATION_CANCELED"
            : checkout.state === "checking" ? "PAYMENT_CHECKING"
              : checkout.reason === "missing_session" ? "PAYMENT_SESSION_MISSING" : "PAYMENT_CHECK_REQUIRED"));
          finish();
          return;
        }
        if (checkout.readyAttemptId) {
          setAttemptId(checkout.readyAttemptId);
          setReleaseAttemptId(checkout.readyAttemptId);
          setMessage(stringingPaymentMessage("PAYMENT_ATTEMPT_ACTIVE"));
          finish();
          return;
        }
      }
      const id = resolved?.id ?? savedId ?? await submitApplication?.();
      const amount = resolved?.niceCheckout.amount ?? expectedAmount;
      if (request.signal.aborted) return;
      if (!id) { finish(); return; }

      if (isCheckoutCurrent && !isCheckoutCurrent()) { finish(); return; }
      const prepared = await prepare(id, attemptId);
      if (request.signal.aborted) return;
      if (isCheckoutCurrent && !isCheckoutCurrent()) { finish(); return; }
      if (!prepared?.success || !prepared.nice) {
        const code = prepared?.code ?? "PAYMENT_CHECK_REQUIRED";
        if (code === "PAYMENT_ATTEMPT_ACTIVE" && !resolved && !applicationId && !resolveCheckout) {
          setAttemptId(prepared?.attemptId);
          setReleaseAttemptId(prepared?.attemptId);
        } else if (code === "PAYMENT_ATTEMPT_ACTIVE" || code === "PAYMENT_CHECK_REQUIRED" ||
            ["PAYMENT_ALREADY_APPROVED", "PAYMENT_NOT_AVAILABLE", "APPLICATION_ACCESS_REQUIRED"].includes(code)) {
          setRetryBlocked(true);
        }
        setSlotUnavailable(code === "VISIT_SLOT_UNAVAILABLE");
        setMessage(stringingPaymentMessage(code === "PAYMENT_ATTEMPT_ACTIVE" && (resolved || applicationId || resolveCheckout)
          ? "PAYMENT_CHECK_REQUIRED" : code));
        finish();
        return;
      }
      setSlotUnavailable(false);
      const { attemptId: preparedId, ...payment } = prepared.nice;
      setReleaseAttemptId(preparedId);
      if (payment.amount !== amount) {
        setAmountChanged(true);
        setMessage("저장된 신청 금액이 화면과 다릅니다. 신청 내역에서 금액을 확인한 뒤 결제를 이어가주세요.");
        finish();
        return;
      }
      requestNicePayWithRootScrollGuard({
        ...payment,
        method: "card",
        fnError: () => {
          if (request.signal.aborted) return;
          if (isCheckoutCurrent && !isCheckoutCurrent()) { finish(); return; }
          // 브라우저 관측으로 PG 결과를 기록하지 않는다. 서버가 이전 시도를 다시 확인한다.
          setAttemptId(preparedId);
          setMessage("결제 완료를 확인하지 못했습니다. 신청서는 저장되어 있습니다.");
          finish();
        },
      });
    } catch (error) {
      if (request.signal.aborted) return;
      if (attemptId) setRetryBlocked(true);
      setMessage(error instanceof Error && error.message === "APPLICATION_ACCESS_REQUIRED"
        ? PAYMENT_MESSAGES.APPLICATION_ACCESS_REQUIRED : PAYMENT_MESSAGES.PAYMENT_CHECK_REQUIRED);
      finish();
    }
  };

  const changeVisitTime = async () => {
    if (busy.current || !savedId || !visitTime) return;
    if (isCheckoutCurrent && !isCheckoutCurrent()) return;
    const request = new AbortController();
    requestRef.current = request;
    busy.current = true;
    setLoading(true);
    try {
      if (releaseAttemptId) {
        const released = await prepare(savedId, releaseAttemptId, true);
        if (request.signal.aborted || (isCheckoutCurrent && !isCheckoutCurrent())) return;
        if (!released?.released) {
          setRetryBlocked(true);
          setMessage(stringingPaymentMessage(released?.code ?? "PAYMENT_CHECK_REQUIRED"));
          return;
        }
        setReleaseAttemptId(undefined);
        setAttemptId(undefined);
      }
      const res = await fetch(`/api/applications/stringing/${encodeURIComponent(savedId)}`, {
        method: "PATCH", credentials: "include", signal: request.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stringDetails: { desiredDateTime: visitTime } }),
      });
      if (request.signal.aborted || (isCheckoutCurrent && !isCheckoutCurrent())) return;
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setMessage(data?.error ?? "방문 시간을 저장하지 못했습니다. 다른 시간을 선택해주세요.");
        return;
      }
      setSlotUnavailable(false);
      setMessage("방문 시간을 저장했습니다. 결제를 이어갈 수 있습니다.");
      if (stored) {
        const [preferredDate, preferredTime] = visitTime.split("T");
        setStored({ ...stored, niceCheckout: { ...stored.niceCheckout, state: "available", preferredDate, preferredTime } });
      }
      if (onVisitChanged) onVisitChanged();
      else router.refresh();
    } catch {
      if (!request.signal.aborted) setMessage("방문 시간 변경 결과를 확인하지 못했습니다. 신청 내역을 다시 확인해주세요.");
    } finally { if (!request.signal.aborted) finish(); }
  };

  return (
    <div className="space-y-2">
      {stored && (
        <p className="text-ui-body-sm">
          저장된 결제 금액 {stored.niceCheckout.amount?.toLocaleString("ko-KR") ?? "확인 필요"}{stored.niceCheckout.amount !== null && "원"}
          {isVisit && stored.niceCheckout.preferredDate && stored.niceCheckout.preferredTime
            ? ` · 방문 희망 ${stored.niceCheckout.preferredDate} ${stored.niceCheckout.preferredTime}` : ""}
        </p>
      )}
      {!terminal && !slotUnavailable && (
        <Button type="button" onClick={handleClick}
          disabled={disabled || loading || amountChanged || retryBlocked || !scriptReady || (!resolveCheckout && payableAmount <= 0)}
          variant="highlight" className="min-h-11 w-full bp-sm:w-auto">
          {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {loading ? "결제 준비 중…" : attemptId ? "카드 결제 이어가기" : resolveCheckout && !stored
            ? "기존 카드 신청 결제 이어가기" : savedId ? "카드/간편결제 이어가기" : "신청서 저장 후 카드/간편결제"}
        </Button>
      )}
      {!terminal && !scriptReady && <p className="text-ui-label text-muted-foreground">카드/간편결제창을 준비 중입니다.</p>}
      {!message && attemptId && <p className="text-ui-label text-muted-foreground">
        이전 결제창을 닫았는지 확인해 주세요. 이어가기를 누르면 새 결제창을 준비합니다.
      </p>}
      {message && <p role="status" className="text-ui-label text-foreground break-words">{message}</p>}
      {viewId && (submitApplication || resolveCheckout) && (
        <Link className="text-ui-label underline" href={`/services/success?applicationId=${encodeURIComponent(viewId)}`}>
          저장된 신청서 보기
        </Link>
      )}
      {slotUnavailable && isVisit && (
        <div className="space-y-2"><p className="text-ui-body-sm font-medium">방문 시간 변경 필요</p>
          <label className="block text-ui-label">
            새 방문 희망 시간 (한국 시간)
            <input className="ml-2 rounded border bg-background p-2" type="datetime-local" value={visitTime}
              onChange={(event) => setVisitTime(event.target.value)} />
          </label>
          <Button type="button" variant="outline" disabled={loading || retryBlocked || !visitTime} onClick={changeVisitTime}>
            {releaseAttemptId ? "이전 결제창을 닫고 방문 시간 저장" : "방문 시간 저장"}
          </Button>
        </div>
      )}
    </div>
  );
}
