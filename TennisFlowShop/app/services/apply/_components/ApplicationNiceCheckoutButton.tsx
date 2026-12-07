"use client";

import { Button } from "@/components/ui/button";
import { requestNicePayWithRootScrollGuard } from "@/lib/payments/nice/client-scroll-lock";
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
  payableAmount: number;
  applicationId?: string;
  readyAttemptId?: string;
  visit?: boolean;
  submitApplication?: () => Promise<string | null>;
  onPaymentFlowStart?: () => void;
  onPaymentFlowEnd?: () => void;
};

export default function ApplicationNiceCheckoutButton({
  disabled, payableAmount, applicationId, readyAttemptId, visit, submitApplication, onPaymentFlowStart, onPaymentFlowEnd,
}: ApplicationNiceCheckoutButtonProps) {
  const router = useRouter();
  const savedId = applicationId;
  const previousApplicationId = useRef(applicationId);
  const [attemptId, setAttemptId] = useState<string>();
  const [loading, setLoading] = useState(false);
  const busy = useRef(false);
  const [scriptReady, setScriptReady] = useState(false);
  const [message, setMessage] = useState<string>();
  const [amountChanged, setAmountChanged] = useState(false);
  const [slotUnavailable, setSlotUnavailable] = useState(false);
  const [visitTime, setVisitTime] = useState("");
  const [releaseAttemptId, setReleaseAttemptId] = useState(readyAttemptId);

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
    }
    previousApplicationId.current = applicationId;
  }, [applicationId]);

  const prepare = async (id: string, expectedAttemptId?: string, releaseOnly = false) => {
    const response = await fetch("/api/payments/nice/stringing/prepare", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ applicationId: id, expectedAttemptId, releaseOnly }),
    });
    return (await response.json().catch(() => null)) as NicePrepareResponse | null;
  };
  const finish = () => {
    busy.current = false;
    setLoading(false);
    onPaymentFlowEnd?.();
  };
  const handleClick = async () => {
    if (busy.current || disabled || !scriptReady || (!savedId && payableAmount <= 0)) return;
    busy.current = true;
    setLoading(true);
    setMessage(undefined);
    onPaymentFlowStart?.();
    try {
      const id = savedId ?? await submitApplication?.();
      if (!id) { finish(); return; }

      const prepared = await prepare(id, attemptId);
      if (!prepared?.success || !prepared.nice) {
        const code = prepared?.code ?? "PAYMENT_CHECK_REQUIRED";
        setAttemptId(code === "PAYMENT_ATTEMPT_ACTIVE" ? prepared?.attemptId : undefined);
        if (code === "PAYMENT_ATTEMPT_ACTIVE") setReleaseAttemptId(prepared?.attemptId);
        setSlotUnavailable(code === "VISIT_SLOT_UNAVAILABLE");
        setMessage(stringingPaymentMessage(code));
        finish();
        return;
      }
      setSlotUnavailable(false);
      const { attemptId: preparedId, ...payment } = prepared.nice;
      setReleaseAttemptId(preparedId);
      if (payment.amount !== payableAmount) {
        setAmountChanged(true);
        setMessage("저장된 신청 금액이 화면과 다릅니다. 신청 내역에서 금액을 확인한 뒤 결제를 이어가주세요.");
        finish();
        return;
      }
      requestNicePayWithRootScrollGuard({
        ...payment,
        method: "card",
        fnError: () => {
          // 브라우저 관측으로 PG 결과를 기록하지 않는다. 서버가 이전 시도를 다시 확인한다.
          setAttemptId(preparedId);
          setMessage("신청서가 저장되었습니다. 결제창이 닫혔으며 결제 완료는 확인되지 않았습니다.");
          finish();
        },
      });
    } catch {
      setAttemptId(undefined);
      setMessage(PAYMENT_MESSAGES.PAYMENT_CHECK_REQUIRED);
      finish();
    }
  };

  const changeVisitTime = async () => {
    if (busy.current || !savedId || !visitTime) return;
    busy.current = true;
    setLoading(true);
    try {
      if (releaseAttemptId) {
        const released = await prepare(savedId, releaseAttemptId, true);
        if (!released?.released) {
          setMessage(stringingPaymentMessage(released?.code ?? "PAYMENT_CHECK_REQUIRED"));
          return;
        }
        setReleaseAttemptId(undefined);
        setAttemptId(undefined);
      }
      const res = await fetch(`/api/applications/stringing/${encodeURIComponent(savedId)}`, {
        method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stringDetails: { desiredDateTime: visitTime } }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setMessage(data?.error ?? "방문 시간을 저장하지 못했습니다. 다른 시간을 선택해주세요.");
        return;
      }
      setSlotUnavailable(false);
      setMessage("방문 시간을 저장했습니다. 결제를 이어갈 수 있습니다.");
      router.refresh();
    } catch {
      setMessage("방문 시간 변경 결과를 확인하지 못했습니다. 신청 내역을 다시 확인해주세요.");
    } finally { finish(); }
  };

  return (
    <div className="space-y-2">
      <Button type="button" onClick={handleClick} disabled={disabled || loading || amountChanged || !scriptReady || (!savedId && payableAmount <= 0)}
        variant="highlight" className="min-h-11 w-full bp-sm:w-auto">
        {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {attemptId ? "이전 시도 종료 후 결제" : savedId ? "카드/간편결제 이어가기" : "신청서 저장 후 카드/간편결제"}
      </Button>
      {!scriptReady && <p className="text-ui-label text-muted-foreground">카드/간편결제창을 준비 중입니다.</p>}
      {message && <p role="status" className="text-ui-label text-foreground break-words">{message}</p>}
      {savedId && submitApplication && (
        <Link className="text-ui-label underline" href={`/services/success?applicationId=${encodeURIComponent(savedId)}`}>
          저장된 신청서 보기
        </Link>
      )}
      {slotUnavailable && visit && (
        <div className="space-y-2">
          <label className="block text-ui-label">
            새 방문 희망 시간 (한국 시간)
            <input className="ml-2 rounded border bg-background p-2" type="datetime-local" value={visitTime}
              onChange={(event) => setVisitTime(event.target.value)} />
          </label>
          <Button type="button" variant="outline" disabled={loading || !visitTime} onClick={changeVisitTime}>
            {releaseAttemptId ? "이전 결제 시도 종료 후 방문 시간 저장" : "방문 시간 저장"}
          </Button>
        </div>
      )}
    </div>
  );
}
