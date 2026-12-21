"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requestNicePayWithRootScrollGuard } from "@/lib/payments/nice/client-scroll-lock";
import { isNicePaymentsEnabled } from "@/lib/payments/provider-flags";
import type { StringingNiceCheckoutView } from "@/lib/payments/nice/stringing-checkout-view";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PAYMENT_MESSAGES, stringingCheckoutCheckReason, stringingCheckoutLabel, stringingPaymentMessage } from "./stringing-payment-copy";
import { clearCompletedNiceSubmission } from "./nice-submission.client";
import { useEffect, useRef, useState, type ReactNode } from "react";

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
  verifyCheckoutOwner?: (signal: AbortSignal) => Promise<boolean>;
  applicationId?: string;
  disabledReason?: string;
  renderActions?: (actions: ReactNode, notices: ReactNode) => ReactNode;
  onCheckoutResolved?: (checkout: StringingNiceCheckoutView) => void;
  readyAttemptId?: string;
  visit?: boolean;
  visitChangeRequired?: boolean;
  submitApplication?: () => Promise<string | null>;
  onPaymentFlowStart?: () => void;
  onPaymentFlowEnd?: () => void;
};

export default function ApplicationNiceCheckoutButton({
  disabled, payableAmount = 0, resolveCheckout, applicationId, disabledReason, onCheckoutResolved, readyAttemptId, visit, visitChangeRequired, submitApplication,
  onPaymentFlowStart, onPaymentFlowEnd, onVisitChanged, isCheckoutCurrent, renderActions, verifyCheckoutOwner,
}: ApplicationNiceCheckoutButtonProps) {
  const cardPaymentsEnabled = isNicePaymentsEnabled();
  const router = useRouter();
  const [stored, setStored] = useState<Awaited<ReturnType<NonNullable<ApplicationNiceCheckoutButtonProps["resolveCheckout"]>>>>();
  const savedId = applicationId ?? stored?.id;
  const checkingPayment = stored?.niceCheckout.state === "checking" || stored?.niceCheckout.state === "check_required";
  const reviewStatus = stored?.niceCheckout.state;
  const paymentWindow = stored?.niceCheckout.paymentWindow;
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
  const [scriptFailed, setScriptFailed] = useState(false);
  const [message, setMessage] = useState<string>();
  const [amountChanged, setAmountChanged] = useState(false);
  const [slotUnavailable, setSlotUnavailable] = useState(Boolean(visitChangeRequired));
  const [visitTime, setVisitTime] = useState("");
  const [verifiedVisitChange, setVerifiedVisitChange] = useState(false);
  const [releaseAttemptId, setReleaseAttemptId] = useState(readyAttemptId);
  const canChangeVisitTime = Boolean(!disabled && savedId && slotUnavailable && isVisit && visitTime &&
    (reviewStatus === "visit_required" ? verifiedVisitChange : !retryBlocked && !amountChanged));
  const canReviewAgain = resolveCheckout && stored && reviewStatus !== "paid" && reviewStatus !== "canceled" &&
    (checkingPayment || retryBlocked || amountChanged || !cardPaymentsEnabled);
  const reviewLabel = reviewStatus === "paid" ? "결제 완료"
    : reviewStatus === "canceled" ? "취소됨"
      : checkingPayment || verifiedVisitChange ? stringingCheckoutLabel(reviewStatus)
        : retryBlocked || amountChanged ? "결제 확인 필요"
          : paymentWindow === "unstarted" && reviewStatus === "available" ? "카드 결제 미시도"
            : paymentWindow === "expired" && reviewStatus === "available" ? "이전 결제 기한 만료"
              : reviewStatus === "available" ? (cardPaymentsEnabled ? "카드 결제 이어가기 가능" : "카드 결제 대기")
                : stringingCheckoutLabel(reviewStatus) ?? "조회 전";

  useEffect(() => { flowEndRef.current = onPaymentFlowEnd; }, [onPaymentFlowEnd]);
  useEffect(() => () => {
    if (!requestRef.current) return;
    requestRef.current.abort();
    flowEndRef.current?.();
  }, []);

  useEffect(() => {
    if (!cardPaymentsEnabled) return;
    let mounted = true;
    const existing = document.querySelector(`script[src="${NICEPAY_SCRIPT_SRC}"]`) as HTMLScriptElement | null;
    const markReady = () => {
      if (mounted && typeof window.AUTHNICE?.requestPay === "function") setScriptReady(true);
    };
    const script = existing ?? document.createElement("script");
    markReady();
    const markFailed = () => { if (mounted) setScriptFailed(true); };
    script.addEventListener("load", markReady, { once: true });
    script.addEventListener("error", markFailed, { once: true });
    if (!existing) {
      script.src = NICEPAY_SCRIPT_SRC;
      script.async = true;
      document.head.appendChild(script);
    }
    return () => {
      mounted = false;
      script.removeEventListener("load", markReady);
      script.removeEventListener("error", markFailed);
    };
  }, [cardPaymentsEnabled]);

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
  const handleClick = async (reviewAgain = false) => {
    const reviewing = Boolean(resolveCheckout && (!savedId || reviewAgain));
    if (busy.current || disabled || (!reviewing && (!cardPaymentsEnabled || !scriptReady || retryBlocked || amountChanged || terminal || slotUnavailable ||
        (!resolveCheckout && payableAmount <= 0)))) return;
    if (isCheckoutCurrent && !isCheckoutCurrent()) return;
    const request = new AbortController();
    requestRef.current = request;
    busy.current = true;
    setLoading(true);
    setMessage(undefined);
    onPaymentFlowStart?.();
    try {
      if (resolveCheckout && reviewing) {
        setVerifiedVisitChange(false);
        const resolved = await resolveCheckout(request.signal);
        if (request.signal.aborted) return;
        const checkout = resolved.niceCheckout;
        const completed = checkout.state === "paid" || checkout.state === "canceled";
        if ((savedId && savedId !== resolved.id) || (!completed && isCheckoutCurrent && !isCheckoutCurrent())) {
          throw new Error("APPLICATION_ACCESS_REQUIRED");
        }
        if ((checkout.state === "available" || checkout.state === "visit_required") &&
            (checkout.amount === null || !Number.isSafeInteger(checkout.amount) || checkout.amount <= 0 ||
              (checkout.state === "visit_required" && !checkout.visit))) {
          throw new Error("PAYMENT_CHECK_REQUIRED");
        }
        // 종료된 신청은 조회 중 복구 키가 정리될 수 있다. 결제는 별도 클릭에서 다시 검증한다.
        if (completed || checkout.state === "available") {
          setRetryBlocked(false);
          setAmountChanged(false);
        }
        setStored(resolved);
        setVerifiedVisitChange(checkout.state === "visit_required");
        onCheckoutResolved?.(checkout);
        setSlotUnavailable(checkout.state === "visit_required");
        setReleaseAttemptId(checkout.readyAttemptId);
        setAttemptId(checkout.state === "available" ? checkout.readyAttemptId : undefined);
        finish();
        return;
      }
      const id = savedId ?? await submitApplication?.();
      const amount = expectedAmount;
      if (request.signal.aborted) return;
      if (!id) { finish(); return; }

      if (isCheckoutCurrent && !isCheckoutCurrent()) { finish(); return; }
      const prepared = await prepare(id, attemptId);
      if (request.signal.aborted) return;
      if (isCheckoutCurrent && !isCheckoutCurrent()) { finish(); return; }
      if (!prepared?.success || !prepared.nice) {
        const code = prepared?.code ?? "PAYMENT_CHECK_REQUIRED";
        if (code === "PAYMENT_ATTEMPT_ACTIVE" && !applicationId && !resolveCheckout) {
          setAttemptId(prepared?.attemptId);
          setReleaseAttemptId(prepared?.attemptId);
        } else if (code === "PAYMENT_ATTEMPT_ACTIVE" || code === "PAYMENT_CHECK_REQUIRED" ||
            ["PAYMENT_ALREADY_APPROVED", "PAYMENT_NOT_AVAILABLE", "APPLICATION_ACCESS_REQUIRED"].includes(code)) {
          setRetryBlocked(true);
        }
        setSlotUnavailable(code === "VISIT_SLOT_UNAVAILABLE");
        setMessage(stringingPaymentMessage(code === "PAYMENT_ATTEMPT_ACTIVE" && (applicationId || resolveCheckout)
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
      if (verifyCheckoutOwner && !await verifyCheckoutOwner(request.signal)) {
        throw new Error("APPLICATION_ACCESS_REQUIRED");
      }
      if (request.signal.aborted || (isCheckoutCurrent && !isCheckoutCurrent())) { finish(); return; }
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
      if (attemptId || (reviewing && savedId)) setRetryBlocked(true);
      setMessage(reviewing
        ? error instanceof Error && ["APPLICATION_ACCESS_REQUIRED", "PAYMENT_CHECK_REQUIRED"].includes(error.message)
          ? stringingPaymentMessage(error.message) : PAYMENT_MESSAGES.APPLICATION_LOOKUP_FAILED
        : error instanceof Error && error.message === "APPLICATION_ACCESS_REQUIRED"
          ? PAYMENT_MESSAGES.APPLICATION_ACCESS_REQUIRED : PAYMENT_MESSAGES.PAYMENT_CHECK_REQUIRED);
      finish();
    }
  };

  const changeVisitTime = async () => {
    if (busy.current || !savedId || !canChangeVisitTime) return;
    if (isCheckoutCurrent && !isCheckoutCurrent()) return;
    const request = new AbortController();
    requestRef.current = request;
    busy.current = true;
    setLoading(true);
    if (resolveCheckout) {
      // 방문 시간 저장을 시도한 뒤에는 최신 상태를 확인할 때까지 다시 변경하거나 결제하지 않는다.
      setVerifiedVisitChange(false);
      setRetryBlocked(true);
    }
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
      if (resolveCheckout) {
        setMessage("방문 시간을 저장했습니다. 신청 상태를 다시 확인해 주세요.");
        return;
      }
      setMessage("방문 시간을 저장했습니다. 결제를 이어갈 수 있습니다.");
      if (onVisitChanged) onVisitChanged();
      else router.refresh();
    } catch {
      if (!request.signal.aborted) setMessage("방문 시간 변경 결과를 확인하지 못했습니다. 신청 내역을 다시 확인해주세요.");
    } finally { if (!request.signal.aborted) finish(); }
  };

  const actions = (
    <div className={resolveCheckout || renderActions ? "flex flex-wrap gap-2 bp-lg:justify-end" : undefined}>
      {!terminal && !slotUnavailable && (cardPaymentsEnabled || (resolveCheckout && !stored)) && (
        <Button type="button" onClick={() => handleClick()}
          disabled={disabled || loading || amountChanged || retryBlocked || (!(resolveCheckout && !stored) && !scriptReady) || (!resolveCheckout && payableAmount <= 0)}
          variant="highlight" className="min-h-11 w-full whitespace-normal bp-sm:w-auto">
          {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {resolveCheckout && !stored ? (loading ? "신청 상태 확인 중…" : "저장된 신청 상태 확인")
            : loading ? (renderActions ? "결제 준비 중…" : disabledReason ?? "결제 준비 중…") : attemptId ? "카드 결제 이어가기"
              : savedId ? "카드/간편결제 이어가기" : "신청서 저장 후 카드/간편결제"}
        </Button>
      )}
      {savedId && (submitApplication || resolveCheckout) && (
        <Button asChild variant="outline" className="min-h-11 w-full whitespace-normal bp-sm:w-auto">
          <Link href={`/services/success?applicationId=${encodeURIComponent(savedId)}`}>저장된 신청서 보기</Link>
        </Button>
      )}
      {resolveCheckout && (checkingPayment || retryBlocked || amountChanged || (!stored && message) || reviewStatus === "canceled") && (
        <Button asChild variant="outline" className="min-h-11 w-full whitespace-normal bp-sm:w-auto">
          <Link href="/support">고객센터 문의</Link>
        </Button>
      )}
      {canReviewAgain && (
        <Button type="button" variant="outline" disabled={disabled || loading} onClick={() => handleClick(true)}
          className="min-h-11 w-full whitespace-normal bp-sm:w-auto">
          {loading ? "신청 상태 확인 중…" : "신청 상태 다시 확인"}
        </Button>
      )}
    </div>
  );
  const notices = (
    <>
      {disabledReason && <p role="status" className="text-ui-label text-muted-foreground">{disabledReason}</p>}
      {!cardPaymentsEnabled && !disabledReason && !terminal && (!resolveCheckout || stored) && (
        <p role="status" className="text-ui-label text-muted-foreground">{PAYMENT_MESSAGES.PAYMENT_DISABLED}</p>
      )}
      {cardPaymentsEnabled && !disabledReason && !terminal && !slotUnavailable && (!resolveCheckout || stored) && !scriptReady && (
        <p role="status" className="text-ui-label text-muted-foreground">
          {scriptFailed ? "결제창을 불러오지 못했습니다. 네트워크나 콘텐츠 차단 설정을 확인해 주세요." : "카드/간편결제창을 준비 중입니다."}
        </p>
      )}
      {cardPaymentsEnabled && !message && !retryBlocked && !amountChanged && attemptId && <p className="text-ui-label text-muted-foreground">
        이전 결제창을 닫았는지 확인해 주세요. 이어가기를 누르면 새 결제창을 준비합니다.
      </p>}
      {message && <p role="status" className="text-ui-label text-foreground break-words">{message}</p>}
    </>
  );

  return (
    <div className="space-y-2">
      {resolveCheckout && (
        <div role="status" className="space-y-2 text-ui-body-sm">
          <Badge variant={checkingPayment || retryBlocked || amountChanged || reviewStatus === "visit_required" ? "warning"
            : reviewStatus === "paid" ? "success" : reviewStatus === "available" ? "info" : "neutral"}>
            {reviewLabel}
          </Badge>
          {stored && (
            <dl className="flex flex-wrap gap-x-5 gap-y-1">
              <div className="flex gap-2"><dt className="text-muted-foreground">신청번호</dt><dd>#{stored.id.slice(-6).toUpperCase()}</dd></div>
              <div className="flex gap-2"><dt className="text-muted-foreground">저장된 금액</dt><dd>{stored.niceCheckout.amount === null ? "확인 필요" : `${stored.niceCheckout.amount.toLocaleString("ko-KR")}원`}</dd></div>
              {isVisit && stored.niceCheckout.preferredDate && stored.niceCheckout.preferredTime && (
                <div className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">방문 희망</dt><dd>{stored.niceCheckout.preferredDate} {stored.niceCheckout.preferredTime}</dd></div>
              )}
            </dl>
          )}
          {checkingPayment && stored && (
            <>
              <p>{stringingCheckoutCheckReason(stored.niceCheckout)}</p>
              <p>다시 결제하지 말고 신청번호를 고객센터에 알려주세요.</p>
            </>
          )}
        </div>
      )}
      {renderActions ? renderActions(actions, notices) : <>{actions}{notices}</>}
      {slotUnavailable && isVisit && (
        <div className="space-y-2"><p className="text-ui-body-sm font-medium">방문 시간 변경 필요</p>
          <label className="block text-ui-label">
            새 방문 희망 시간 (한국 시간)
            <input className="mt-1 block max-w-full rounded border bg-background p-2" type="datetime-local" value={visitTime}
              onChange={(event) => setVisitTime(event.target.value)} />
          </label>
          <Button type="button" variant="outline" disabled={loading || !canChangeVisitTime} onClick={changeVisitTime}>
            {releaseAttemptId ? "이전 결제창을 닫고 방문 시간 저장" : "방문 시간 저장"}
          </Button>
        </div>
      )}
    </div>
  );
}
