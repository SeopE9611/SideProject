"use client";

import type React from "react";
import { useAuthStore } from "@/app/store/authStore";

import useStringingApplySharedState, {
  type ApplyFormData,
  type CollectionMethod,
} from "@/app/features/stringing-applications/hooks/useStringingApplySharedState";
import { normalizeCollection } from "@/app/features/stringing-applications/lib/collection";
import { collectionMethodLabel } from "@/app/features/stringing-applications/lib/fulfillment-labels";
import Link from "next/link";
import { stringingPaymentMessage } from "@/app/services/apply/_components/stringing-payment-copy";
import { clearCompletedNiceSubmission, getNiceSubmissionKey, getNiceSubmissionOwner, readNiceSubmission, rememberNiceSubmission } from "@/app/services/apply/_components/nice-submission.client";
import {
  readMemberNiceSnapshot, readSavedMemberIntent, startMemberNiceIntent, type MemberNiceSnapshot,
} from "@/app/services/apply/_components/member-nice-intent.client";
import { isNicePaymentsEnabled } from "@/lib/payments/provider-flags";
import MemberCardRecovery from "@/app/services/apply/_components/MemberCardRecovery";
import type { StringingNiceCheckoutView } from "@/lib/payments/nice/stringing-checkout-view";
import ApplicationNiceCheckoutButton from "@/app/services/apply/_components/ApplicationNiceCheckoutButton";
import ApplyHero from "@/app/services/apply/_components/ApplyHero";
import {
  ApplyPriceSummaryDesktop,
  ApplyPriceSummaryMobile,
} from "@/app/services/apply/_components/ApplyPriceSummary";
import { APPLY_STEPS } from "@/app/services/apply/_components/applySteps";
import OrderPrefillBadge from "@/app/services/apply/_components/OrderPrefillBadge";
import ProgressSteps from "@/app/services/apply/_components/ProgressSteps";
import ApplyStepFooter from "@/app/services/apply/_components/steps/ApplyStepFooter";
import { useReservedSlots } from "@/app/services/apply/_hooks/useReservedSlots";
import SiteContainer from "@/components/layout/SiteContainer";
import { PublicSurface } from "@/components/public/PublicSurface";
import { SummaryCard } from "@/components/public/SummaryCard";
import LoginGate from "@/components/system/LoginGate";
import { Button } from "@/components/ui/button";
import { formatGaugeLabel } from "@/lib/formatGaugeLabel";
import { useBackNavigationGuard } from "@/lib/hooks/useBackNavigationGuard";
import {
  UNSAVED_CHANGES_MESSAGE,
  useUnsavedChangesGuard,
} from "@/lib/hooks/useUnsavedChangesGuard";
import { loadDaumPostcode } from "@/lib/loadDaumPostcode";
import { isMountableStringByFee } from "@/lib/orders/string-mounting-policy";
import { CUSTOM_STRING_MOUNTING_FEE } from "@/lib/stringing-pricing-policy";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import type { Order } from "@/lib/types/order";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

function StepFormSkeleton() {
  return (
    <PublicSurface className="space-y-4" padding="md">
      <div className="h-6 w-1/3 rounded-md bg-muted animate-pulse" />
      <div className="h-10 w-full rounded-md bg-muted animate-pulse" />
      <div className="h-10 w-full rounded-md bg-muted animate-pulse" />
      <div className="h-10 w-2/3 rounded-md bg-muted animate-pulse" />
    </PublicSurface>
  );
}

const Step1ApplicantInfo = dynamic(
  () => import("@/app/services/apply/_components/steps/Step1ApplicantInfo"),
  { loading: () => <StepFormSkeleton /> },
);
const Step2MountingInfo = dynamic(
  () => import("@/app/services/apply/_components/steps/Step2MountingInfo"),
  { loading: () => <StepFormSkeleton /> },
);
const Step3PaymentInfo = dynamic(
  () => import("@/app/services/apply/_components/steps/Step3PaymentInfo"),
  { loading: () => <StepFormSkeleton /> },
);
const Step3PaymentInfoRentalReadonly = dynamic(
  () => import("@/app/services/apply/_components/steps/Step3PaymentInfoRentalReadonly"),
  { loading: () => <StepFormSkeleton /> },
);
const Step4FinalRequest = dynamic(
  () => import("@/app/services/apply/_components/steps/Step4FinalRequest"),
  { loading: () => <StepFormSkeleton /> },
);

interface PdpMiniProduct {
  name: string;
  image: string | null;
  price?: number; // 스트링 상품 금액
}

declare global {
  interface Window {
    daum: any;
  }
}

type ApplicantScope = {
  owner: string;
  generation: number;
  signal: AbortSignal;
};

type ApplicantBoundary = {
  scope: ApplicantScope;
  ready: boolean;
  isCurrent: () => boolean;
  refresh: () => void;
};

export default function StringServiceApplyPage() {
  const params = useSearchParams();
  if (params.get("mode") !== "single" || params.get("orderId")?.trim() || params.get("rentalId")?.trim()) {
    return <StringServiceApplyForm />;
  }
  return <SingleApplicantBoundary />;
}

function SingleApplicantBoundary() {
  const { user, authChecked } = useAuthStore();
  const identityHint = user?.id ?? null;
  const activeScope = useRef<ApplicantScope | null>(null);
  const scopeController = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const verified = useRef(false);
  const [scope, setScope] = useState<ApplicantScope | null>(null);
  const [status, setStatus] = useState<"checking" | "ready" | "failed">("checking");
  const [attempt, setAttempt] = useState(0);
  const [applicantChanged, setApplicantChanged] = useState(false);
  const refresh = () => {
    verified.current = false;
    setStatus("checking");
    setAttempt((previous) => previous + 1);
  };

  useEffect(() => {
    let request: AbortController | undefined;
    const check = async () => {
      verified.current = false;
      setStatus("checking");
      request?.abort();
      const pending = new AbortController();
      request = pending;
      const owner = await getNiceSubmissionOwner(pending.signal).catch(() => null);
      if (pending.signal.aborted) return;
      if (owner === null) {
        setStatus("failed");
        return;
      }
      if (activeScope.current?.owner !== owner) {
        if (activeScope.current) setApplicantChanged(true);
        scopeController.current?.abort();
        const controller = new AbortController();
        scopeController.current = controller;
        const next = { owner, generation: ++generation.current, signal: controller.signal };
        activeScope.current = next;
        setScope(next);
      }
      verified.current = true;
      setStatus("ready");
    };
    const onVisibility = () => { if (document.visibilityState === "visible") void check(); };
    void check();
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    window.addEventListener("storage", check);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      request?.abort();
      verified.current = false;
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("storage", check);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [identityHint, authChecked, attempt]);

  useEffect(() => () => {
    scopeController.current?.abort();
    activeScope.current = null;
  }, []);

  return (
    <>
      {status !== "ready" && (
        <SiteContainer className="space-y-3 py-6">
          <p role="status">{status === "failed" ? "신청자 정보를 확인하지 못했습니다. 입력 내용은 보관되어 있습니다." : "신청자 정보를 확인 중입니다."}</p>
          {status === "failed" && <Button type="button" variant="outline" onClick={refresh}>신청자 정보 다시 확인</Button>}
        </SiteContainer>
      )}
      {status === "ready" && applicantChanged && (
        <SiteContainer className="pt-4"><p role="status">신청자가 변경되어 새 신청 화면을 열었습니다.</p></SiteContainer>
      )}
      {scope && (
        <div className={status !== "ready" ? "hidden" : undefined}>
          <StringServiceApplyForm key={scope.generation} applicant={{
            scope,
            ready: status === "ready",
            isCurrent: () => verified.current && activeScope.current === scope && !scope.signal.aborted,
            refresh,
          }} />
        </div>
      )}
    </>
  );
}

function StringServiceApplyForm({ applicant }: { applicant?: ApplicantBoundary }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawOrderId = searchParams.get("orderId");
  const rawRentalId = searchParams.get("rentalId");
  const orderId = rawOrderId && rawOrderId.trim() ? rawOrderId.trim() : null;
  const rentalId = rawRentalId && rawRentalId.trim() ? rawRentalId.trim() : null;
  const mode = searchParams.get("mode");
  const paymentError = searchParams.get("paymentError");
  const failedPaymentApplicationId = searchParams.get("applicationId");
  const [loading, setLoading] = useState(true);

  // PDP에서 넘어온 상품의 미니 정보(이름, 이미지)
  const [pdpProduct, setPdpProduct] = useState<PdpMiniProduct | null>(null);
  const [isLoadingPdpProduct, setIsLoadingPdpProduct] = useState(false);

  // (비-주문 기반: PDP/대여) 수량 상한 계산에 필요한 실제 데이터
  // - lockedStringStock: 상품(스트링) 재고
  // - lockedRacketQuantity: 라켓 보유 수량(대여 기반에서 의미)
  const [lockedStringStock, setLockedStringStock] = useState<number | null>(null);
  const [lockedRacketQuantity, setLockedRacketQuantity] = useState<number | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isIntentionalSubmitFlow, setIsIntentionalSubmitFlow] = useState(false);
  const [order, setOrder] = useState<Order | null>(null);
  const [rentalAmount, setRentalAmount] = useState<null | {
    deposit?: number;
    fee?: number;
    stringPrice?: number;
    stringingFee?: number; // 대여 결제에 포함된 교체비(있으면 이 값을 우선 사용)
    total?: number;
  }>(null);

  // 대여 기반 프리필에서 '스트링 변경' CTA 링크를 만들기 위해 보관
  const [rentalRacketId, setRentalRacketId] = useState<string | null>(null);
  const [rentalDays, setRentalDays] = useState<number | null>(null);

  const [isMember, setIsMember] = useState(false);
  const [currentStep, setCurrentStep] = useState(1);
  const [isUserLoading, setIsUserLoading] = useState(false);

  // 비회원 주문/신청 차단 정책(클라)
  // - NEXT_PUBLIC_GUEST_ORDER_MODE: 'off' | 'legacy' | 'on'
  // - 'on' 일 때만 비회원 허용
  const rawGuestMode = (process.env.NEXT_PUBLIC_GUEST_ORDER_MODE ?? "legacy").trim();
  const guestOrderMode =
    rawGuestMode === "off" || rawGuestMode === "legacy" || rawGuestMode === "on"
      ? rawGuestMode
      : "legacy";
  const allowGuestCheckout = guestOrderMode === "on";

  // 로그인 여부(비회원 차단 모드에서만 의미 있음)
  const [authChecked, setAuthChecked] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [entryGuardReady, setEntryGuardReady] = useState(false);

  const nextUrl = useMemo(() => {
    const qs = searchParams.toString();
    return qs ? `/services/apply?${qs}` : "/services/apply";
  }, [searchParams]);

  const blockedByLoginGate = !allowGuestCheckout && (applicant
    ? applicant.scope.owner === "guest"
    : authChecked && !isAuthenticated);
  useEffect(() => {
    setEntryGuardReady(true);
  }, []);

  // 로그인 상태 체크 (비회원 차단 모드에서만 필요)
  // - 체크가 끝나기 전에는 아래 useEffect들이 (redirect/드래프트 생성/프리필 fetch)로 먼저 튀지 않도록 가드한다.
  useEffect(() => {
    if (applicant) {
      setAuthChecked(true);
      setIsAuthenticated(applicant.scope.owner !== "guest");
      return;
    }
    if (allowGuestCheckout) {
      setAuthChecked(true);
      setIsAuthenticated(true);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/users/me", { credentials: "include" });
        const user = await res.json().catch(() => ({}));
        if (cancelled) return;
        setIsAuthenticated(Boolean(user?.email));
      } catch {
        if (cancelled) return;
        setIsAuthenticated(false);
      } finally {
        if (!cancelled) setAuthChecked(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [allowGuestCheckout, applicant?.scope.owner]);

  const isOrderBased = Boolean(orderId);
  const isRentalBased = Boolean(rentalId);
  const isSingleApplyMode = mode === "single" && !isOrderBased && !isRentalBased;
  const queryStringProductIdRaw = searchParams.get("productId") ?? searchParams.get("stringId");
  const selectedStringProductIdFromQuery =
    typeof queryStringProductIdRaw === "string" && queryStringProductIdRaw.trim()
      ? queryStringProductIdRaw.trim()
      : null;
  const selectedGaugeParam = searchParams.get("selectedGauge") ?? searchParams.get("gauge") ?? "";
  const normalizedSelectedGauge = selectedGaugeParam.trim() || "";
  const selectedColorParam = searchParams.get("selectedColor") ?? searchParams.get("color") ?? "";
  const normalizedSelectedColor = selectedColorParam.trim() || "";

  // 이 주문에 연결된 스트링 서비스 슬롯 정보 (있을 때만 사용)
  const orderStringService = (order as any)?.stringService as
    | {
        totalSlots?: number;
        usedSlots?: number;
        remainingSlots?: number;
      }
    | undefined;

  // 남은 슬롯 (주문 기준) – 숫자가 아닐 경우 undefined 처리
  const orderRemainingSlots =
    typeof orderStringService?.remainingSlots === "number"
      ? orderStringService.remainingSlots
      : undefined;
  const orderUsedSlots =
    typeof orderStringService?.usedSlots === "number" ? orderStringService.usedSlots : 0;
  const hasOrderApplicationHistory = orderUsedSlots > 0;
  const isOrderSlotBlocked = !!(
    orderId &&
    typeof orderRemainingSlots === "number" &&
    orderRemainingSlots <= 0
  );

  // PDP 연동용 (주의: orderId 기반 진입이면 PDP 파라미터는 무시한다)
  const pdpProductId = !isOrderBased && !isRentalBased ? selectedStringProductIdFromQuery : null;

  const shouldRedirectToServiceStart =
    !isOrderBased && !isRentalBased && !pdpProductId && mode !== "single";

  useEffect(() => {
    if (!shouldRedirectToServiceStart) return;

    router.replace("/services#service-start");
  }, [router, shouldRedirectToServiceStart]);

  /**
   * 옵션 A: 교체 서비스 신청은 "주문(orderId)" 기반으로만 진행합니다.
   * - /services/apply?productId=... 직접 진입은 막고, 상품 상세로 되돌립니다.
   * - (이유) 스트링 금액/요금요약/성공페이지 정합성을 주문 데이터로 보장하기 위함
   */
  useEffect(() => {
    if (!entryGuardReady) return;
    // 게스트 모드 OFF라면 인증 체크가 끝나기 전(또는 로그인 필요 상태)에는 여기 로직을 실행하지 않음
    if (!allowGuestCheckout && !authChecked) return;
    if (blockedByLoginGate) return;

    // 주문 기반(orderId)이거나, 대여 기반(rentalId)이면 "직접진입 차단"을 하지 않는다.
    if (isOrderBased || isRentalBased) return;
    if (!pdpProductId) return;

    console.warn("[apply] blocked direct PDP entry", {
      orderId,
      rentalId,
      pdpProductId,
      pathname: typeof window !== "undefined" ? window.location.pathname : null,
      search: typeof window !== "undefined" ? window.location.search : null,
    });

    showErrorToast("교체 서비스 신청은 결제(주문) 이후 진행됩니다. 상품 페이지로 이동합니다.");
    router.replace(`/products/${encodeURIComponent(String(pdpProductId))}`);
  }, [
    entryGuardReady,
    allowGuestCheckout,
    authChecked,
    blockedByLoginGate,
    isOrderBased,
    isRentalBased,
    pdpProductId,
    orderId,
    rentalId,
    router,
  ]);

  // null 또는 빈문자열("")이면 NaN 처리, 그 외에는 Number 변환
  const mountingFeeParam = isOrderBased ? null : searchParams.get("mountingFee");
  const pdpMountingFee =
    mountingFeeParam === null || mountingFeeParam.trim() === ""
      ? Number.NaN
      : Number(mountingFeeParam);

  const [fromPDP, setFromPDP] = useState<boolean>(() =>
    Boolean(!isOrderBased && !isRentalBased && pdpProductId),
  );

  // ===== 유틸 =====
  const normalizePhone = (s: string) => (s || "").replace(/[^0-9]/g, "");
  const isValidPhone = (s: string) => /^010\d{8}$/.test(normalizePhone(s));

  /**
   * UI 표시용 연락처 포맷터
   * - 내부 검증/전송은 normalizePhone(숫자만)로 처리
   */
  const formatPhoneForDisplay = (raw: string) => {
    const digits = normalizePhone(raw).slice(0, 11); // 010 + 8자리
    if (digits.length <= 3) return digits;
    if (digits.length <= 7) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
    return `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7)}`;
  };

  const stepsRef = useRef<HTMLDivElement | null>(null);
  // 검증 실패 시 "해당 스텝으로 이동 → 첫 오류 필드 focus"를 위해 pending 상태를 보관
  const pendingFocusStepIdRef = useRef<number | null>(null);
  const [stickyTop, setStickyTop] = useState<number>(24);

  useEffect(() => {
    const calc = () => {
      const h = stepsRef.current?.offsetHeight ?? 0;
      // Progress Steps 높이 + 여백(24px)
      setStickyTop(h + 24);
    };
    calc();
    window.addEventListener("resize", calc);
    return () => window.removeEventListener("resize", calc);
  }, []);

  // 1) 신청서 id 상태
  const [applicationId, setApplicationId] = useState<string | null>(null);
  const [niceOwner, setNiceOwner] = useState<string | null>(applicant?.scope.owner ?? null);
  const liveNiceOwner = useRef<string | null>(applicant?.scope.owner ?? null);
  const memberLookup = useRef<AbortController | null>(null);
  const memberMutation = useRef<AbortController | null>(null);
  const [memberSnapshot, setMemberSnapshot] = useState<MemberNiceSnapshot | null>(null);
  const [memberLookupFailed, setMemberLookupFailed] = useState(false);
  const [isStartingIntent, setIsStartingIntent] = useState(false);
  const [memberNotice, setMemberNotice] = useState("");
  const [savedMemberApplication, setSavedMemberApplication] = useState<{ owner: string; id: string } | null>(null);
  const memberState = memberSnapshot?.owner === niceOwner ? memberSnapshot : null;
  const serverMemberState = memberState && memberState.mode !== "legacy" ? memberState : null;
  const usesLegacyNice = niceOwner === "guest" || memberState?.mode === "legacy";
  const [pendingNice, setPendingNice] = useState<ReturnType<typeof readNiceSubmission>>(null);
  const [legacyNice, setLegacyNice] = useState<ReturnType<typeof readNiceSubmission>>(null);
  const resumeNice = pendingNice ?? legacyNice;
  const resumeNiceIdentity = niceOwner && resumeNice ? JSON.stringify([niceOwner, resumeNice.key]) : null;
  const isResumeNiceCurrent = () => Boolean((!applicant || applicant.isCurrent()) && niceOwner && resumeNice &&
    (readNiceSubmission(niceOwner) ?? readNiceSubmission())?.key === resumeNice.key);
  const [isContinuingNice, setIsContinuingNice] = useState(false);
  const [niceOwnerCheck, setNiceOwnerCheck] = useState({ pending: true, attempt: 0 });
  const [reviewedNice, setReviewedNice] = useState<{ identity: string; checkout: StringingNiceCheckoutView } | null>(null);
  const [closedNiceKey, setClosedNiceKey] = useState<string | null>(null);
  const [submittedNice, setSubmittedNice] = useState<{ key: string; id: string } | null>(null);
  const submittedNiceId = pendingNice?.key === submittedNice?.key ? submittedNice?.id : undefined;
  useEffect(() => {
    if (!isSingleApplyMode || failedPaymentApplicationId) return;
    let active = true;
    const refresh = async () => {
      memberLookup.current?.abort();
      const request = new AbortController();
      memberLookup.current = request;
      const owner = await getNiceSubmissionOwner(request.signal).catch(() => null);
      if (!active || request.signal.aborted || applicant?.scope.signal.aborted) return;
      if (applicant && owner !== applicant.scope.owner) {
        if (owner !== null) applicant.refresh();
        return;
      }
      if (liveNiceOwner.current !== owner) {
        memberMutation.current?.abort();
        liveNiceOwner.current = owner;
        setMemberSnapshot(null);
        setMemberLookupFailed(false);
        setMemberNotice("");
        setSavedMemberApplication(null);
      }
      setNiceOwner(owner);
      setNiceOwnerCheck((check) => ({ ...check, pending: false }));
      setPendingNice(owner ? readNiceSubmission(owner) : null);
      setLegacyNice(owner ? readNiceSubmission() : null);
      if (!owner?.startsWith("member:")) return;
      try {
        const snapshot = await readMemberNiceSnapshot(owner, request.signal);
        if (!active || request.signal.aborted || applicant?.scope.signal.aborted || memberMutation.current) return;
        setMemberSnapshot(snapshot);
        setMemberLookupFailed(false);
      } catch {
        if (!active || request.signal.aborted || applicant?.scope.signal.aborted || memberMutation.current) return;
        setMemberSnapshot(null);
        setMemberLookupFailed(true);
      }
    };
    void refresh();
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      memberLookup.current?.abort();
      window.removeEventListener("storage", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [isSingleApplyMode, failedPaymentApplicationId, niceOwnerCheck.attempt]);

  useEffect(() => () => memberMutation.current?.abort(), []);

  const refreshMemberIntent = () => setNiceOwnerCheck((check) => ({ ...check, attempt: check.attempt + 1 }));

  const startNewMemberIntent = async () => {
    if (!isNicePaymentsEnabled() || !serverMemberState || serverMemberState.mode !== "enabled" || memberMutation.current || (applicant && !applicant.isCurrent())) return;
    const { owner, version } = serverMemberState;
    const request = new AbortController();
    memberMutation.current = request;
    memberLookup.current?.abort();
    setIsStartingIntent(true);
    setMemberNotice("");
    try {
      if (await getNiceSubmissionOwner(request.signal) !== owner) throw new Error("APPLICATION_ACCESS_REQUIRED");
      const data = await startMemberNiceIntent(owner, version, request.signal);
      if (request.signal.aborted || applicant?.scope.signal.aborted || liveNiceOwner.current !== owner) return;
      setMemberNotice(data.started ? "새 카드 신청을 시작했습니다."
        : data.intent?.status === "editing" ? "이미 시작된 카드 신청을 이어갑니다. 다른 기기에서 입력한 내용은 동기화되지 않습니다."
          : "신청 상태가 바뀌었습니다. 최신 상태를 확인한 뒤 새 신청을 시작해 주세요.");
    } catch (error) {
      if (!request.signal.aborted && !applicant?.scope.signal.aborted && liveNiceOwner.current === owner) {
        const code = error instanceof Error ? error.message : undefined;
        setMemberNotice(code === "PAYMENT_DISABLED" ? "현재 카드/간편결제를 사용할 수 없습니다."
          : code === "APPLICATION_ACCESS_REQUIRED" ? "신청자 정보를 다시 확인해 주세요."
            : "시작 응답을 받지 못했습니다. 최신 신청 상태를 확인해 주세요.");
      }
    } finally {
      if (memberMutation.current === request) memberMutation.current = null;
      setIsStartingIntent(false);
      if (!request.signal.aborted && !applicant?.scope.signal.aborted) {
        setMemberSnapshot(null);
        refreshMemberIntent();
      }
    }
  };

  const recoverNiceSubmission = async (owner: string, key: string, signal?: AbortSignal) => {
    const response = await fetch("/api/applications/stringing/submit", {
      method: "POST", credentials: "include", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paymentMethod: "nicepay", niceSubmissionKey: key, niceSubmissionOwner: owner, recoverNiceSubmission: true }),
    });
    const result = await response.json().catch(() => null);
    return { status: response.status, id: response.ok && typeof result?.applicationId === "string" ? result.applicationId as string : null };
  };

  const continueNiceSubmission = async (signal: AbortSignal) => {
    const owner = await getNiceSubmissionOwner();
    if (!owner || owner !== niceOwner || signal.aborted) throw new Error("APPLICATION_ACCESS_REQUIRED");
    const pending = readNiceSubmission(owner);
    const saved = pending ?? readNiceSubmission();
    if (!saved || saved.key !== resumeNice?.key) throw new Error("APPLICATION_ACCESS_REQUIRED");
    const { id, status } = await recoverNiceSubmission(owner, saved.key, signal);
    if (!id) throw new Error([401, 403, 404].includes(status) ? "APPLICATION_ACCESS_REQUIRED" : "PAYMENT_CHECK_REQUIRED");
    if (signal.aborted || !await rememberNiceSubmission(owner, saved.key, id, !pending)) {
      throw new Error("APPLICATION_ACCESS_REQUIRED");
    }
    if (!signal.aborted) setPendingNice(readNiceSubmission(owner));
    const response = await fetch(`/api/applications/stringing/${encodeURIComponent(id)}`, {
      credentials: "include", cache: "no-store", signal,
    });
    if (!response.ok) {
      throw new Error([401, 403, 404].includes(response.status) ? "APPLICATION_ACCESS_REQUIRED" : "PAYMENT_CHECK_REQUIRED");
    }
    const result: { id?: string; status?: string; niceCheckout?: StringingNiceCheckoutView | null } = await response.json();
    if (result.id !== id || !result.niceCheckout || result.niceCheckout.state === "available" && result.niceCheckout.amount === null) {
      throw new Error("PAYMENT_CHECK_REQUIRED");
    }
    if (signal.aborted || !isResumeNiceCurrent()) throw new Error("APPLICATION_ACCESS_REQUIRED");
    if (result.niceCheckout.state === "paid" || result.status === "취소") {
      await clearCompletedNiceSubmission(owner, id);
      if (!signal.aborted && readNiceSubmission(owner)?.key !== saved.key) setClosedNiceKey(saved.key);
    }
    return { id, niceCheckout: result.niceCheckout };
  };

  // 2) 주문 상세를 조회해 현재 신청 가능 상태(남은 슬롯/신청 이력)를 안내에 반영
  useEffect(() => {
    if (!orderId) {
      setOrder(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    (async () => {
      try {
        const res = await fetch(`/api/orders/${orderId}`, {
          cache: "no-store",
          credentials: "include",
        });

        if (!res.ok) {
          if (!cancelled) setOrder(null);
          return;
        }

        const data = await res.json();
        if (!cancelled) {
          setOrder(data);
        }
      } catch (e) {
        console.error("[apply] fetch order failed:", e);
        if (!cancelled) setOrder(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [orderId]);

  /**
   * 2-1) by-rental로 신청서(draft) id 조회
   * - 대여 기반(rentalId) 제출은 서버가 draft를 rentalId로 자동 재사용하지 않음
   * - 따라서 프론트에서 applicationId를 확보해서 submit body에 함께 실어야 "draft 승격(update)"이 됨
   */
  useEffect(() => {
    if (!rentalId) return;
    (async () => {
      try {
        const res = await fetch(`/api/applications/stringing/by-rental/${rentalId}`, {
          cache: "no-store",
          credentials: "include",
        });
        if (!res.ok) return; // 404면(초안 없음) → 대여 생성 단계(2단계) 점검 필요
        const data = await res.json();
        if (data?.found) {
          setApplicationId(data.applicationId);
        }
      } catch (e) {
        console.error("[apply] fetch by-rental id failed:", e);
      }
    })();
  }, [rentalId]);

  // PDP 상품 미니 정보 로딩 (이미지/이름/장착비)
  useEffect(() => {
    // rental 기반은 아래 rental prefill 훅에서 mini를 1회만 조회하도록 통일
    if (rentalId) return;

    if (!pdpProductId) {
      setPdpProduct(null);
      return;
    }

    let cancelled = false;
    setIsLoadingPdpProduct(true);

    fetch(`/api/products/${pdpProductId}/mini`)
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        if (!data?.ok) return;

        if (!cancelled) {
          setPdpProduct({
            name: data.name,
            image: data.image ?? null,
            price: typeof data.price === "number" ? data.price : undefined,
          });

          // 현재 가용 재고(관리자 설정 stock) 기억
          // - manageStock=false면 서버에서 null로 내려주도록(아래 mini API diff 참고)
          setLockedStringStock(typeof data.stock === "number" ? data.stock : null);

          // mountingFee를 formData에 저장
          if (typeof data.mountingFee === "number") {
            setFormData((prev) => ({
              ...prev,
              pdpMountingFee: data.mountingFee,
            }));
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPdpProduct(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingPdpProduct(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [pdpProductId, rentalId]);

  // PDP에서 넘어오면 STEP2 자동 선택 + 장착비 기억 + 플래그 on
  useEffect(() => {
    const autoSelectedProductId = isOrderBased ? selectedStringProductIdFromQuery : pdpProductId;

    if (!autoSelectedProductId) return;
    if (isRentalBased) return;

    if (isOrderBased && !selectedStringProductIdFromQuery) return;

    // 주문 데이터 로딩 완료를 기다림
    if (orderId && !order) return;

    setFormData((prev) => {
      // 이미 같은 상품이 선택되어 있으면 스킵
      if (prev.stringTypes.includes(autoSelectedProductId))
        return {
          ...prev,
          selectedGauge:
            isOrderBased && selectedStringProductIdFromQuery
              ? normalizedSelectedGauge || prev.selectedGauge || ""
              : prev.selectedGauge,
          selectedColor:
            isOrderBased && selectedStringProductIdFromQuery
              ? normalizedSelectedColor || prev.selectedColor || ""
              : prev.selectedColor,
        };

      return {
        ...prev,
        stringTypes: [autoSelectedProductId], // 무조건 선택
        stringUseCounts: {
          ...(prev.stringUseCounts ?? {}),
          [autoSelectedProductId]: prev.stringUseCounts?.[autoSelectedProductId] ?? 1,
        },
        pdpMountingFee: Number.isFinite(pdpMountingFee) ? pdpMountingFee : undefined,
        selectedGauge:
          isOrderBased && selectedStringProductIdFromQuery
            ? normalizedSelectedGauge || prev.selectedGauge || ""
            : prev.selectedGauge,
        selectedColor:
          isOrderBased && selectedStringProductIdFromQuery
            ? normalizedSelectedColor || prev.selectedColor || ""
            : prev.selectedColor,
      };
    });
    setFromPDP(true);
  }, [
    isOrderBased,
    selectedStringProductIdFromQuery,
    normalizedSelectedGauge,
    normalizedSelectedColor,
    pdpProductId,
    pdpMountingFee,
    orderId,
    order,
    isRentalBased,
  ]);

  // 초안 보장: 주문 기반 진입 시, 진행 중 신청서(draft/received)를 "항상" 1개로 맞춘다.
  // - 이미 있으면 재사용(reused=true), 없으면 자동 생성
  // - UI에는 영향 없음(프리필/흐름 그대로), 서버/DB 일관성만 강화
  const draftBootOrderIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (loading) return;
    if (!orderId) return;
    if (isOrderSlotBlocked) return;
    if (draftBootOrderIdRef.current === orderId) return; // StrictMode/동일 orderId 중복 가드
    draftBootOrderIdRef.current = orderId;

    (async () => {
      let shouldFallbackByOrderLookup = false;
      try {
        const draftUrl =
          orderId && orderId.trim()
            ? `/api/applications/stringing/drafts?orderId=${encodeURIComponent(orderId)}`
            : `/api/applications/stringing/drafts`;

        const resp = await fetch(draftUrl, {
          method: "POST",
          credentials: "include", // ← 쿠키 기반 인증 필수
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderId: orderId || undefined }), // 서버 멱등성 유지
          cache: "no-store",
        });
        console.debug("[draft bootstrap] POST", draftUrl, "status=", resp.status);
        if (!resp.ok) {
          shouldFallbackByOrderLookup = true;
        } else {
          const data = await resp.json().catch(() => null);
          const bootstrappedApplicationId =
            typeof data?.applicationId === "string" && data.applicationId.trim()
              ? data.applicationId.trim()
              : null;

          if (bootstrappedApplicationId) {
            setApplicationId(bootstrappedApplicationId);
          } else {
            shouldFallbackByOrderLookup = true;
          }
        }
      } catch (err) {
        // 초안 생성 실패가 화면 진행을 막지는 않도록 '조용히' 로깅만
        console.error("[draft bootstrap] failed:", err);
        shouldFallbackByOrderLookup = true;
      }

      // POST 실패/응답 비정상일 때만 최소 fallback으로 by-order 재조회
      if (shouldFallbackByOrderLookup && orderId) {
        try {
          const r = await fetch(`/api/applications/stringing/by-order/${orderId}`, {
            cache: "no-store",
            credentials: "include",
          });
          if (r.ok) {
            const j = await r.json();
            if (j?.found) setApplicationId(j.applicationId);
          }
        } catch {}
      }
    })();
  }, [loading, orderId, isOrderSlotBlocked]);

  // 스텝별 검증 (silent=true면 토스트 없이 true/false만 반환)
  const validateStep = (step: number, silent = false): boolean => {
    const toast = (msg: string) => {
      if (!silent) showErrorToast(msg);
    };

    if (step === 1) {
      if (!formData.name.trim()) return (toast("신청인 이름을 입력해주세요."), false);
      if (!formData.email.trim()) return (toast("이메일을 입력해주세요."), false);
      if (!formData.phone.trim()) return (toast("연락처를 입력해주세요."), false);
      if (!isValidPhone(formData.phone))
        return (toast("올바른 연락처 형식(01012345678)으로 입력해주세요."), false);

      if (!formData.collectionMethod) return (toast("라켓 전달 방식을 선택해주세요."), false);

      const normalizedCollection = normalizeCollection(formData.collectionMethod);
      if (normalizedCollection !== "visit") {
        if (!formData.shippingPostcode.trim())
          return (toast("우편번호 찾기를 통해 주소를 등록해주세요."), false);
        if (!formData.shippingAddress.trim())
          return (toast("우편번호 찾기를 통해 주소를 등록해주세요."), false);
      }
      if (formData.collectionMethod === "courier_pickup") {
        if (!formData.pickupDate) return (toast("방문 전달 희망일을 입력해주세요."), false);
        if (!formData.pickupTime) return (toast("방문 전달 시간대를 입력해주세요."), false);
      }
      return true;
    }

    if (step === 2) {
      // if (!formData.racketType.trim()) return toast('라켓 종류를 입력해주세요.'), false;
      if (formData.stringTypes.length === 0) {
        return (toast("스트링 종류를 한 개 이상 선택해주세요."), false);
      }
      if (
        !isSingleApplyMode &&
        formData.stringTypes.includes("custom") &&
        !formData.customStringType.trim()
      ) {
        return (toast("직접 입력한 스트링명을 적어주세요."), false);
      }

      const isVisit = normalizeCollection(formData.collectionMethod) === "visit";
      if (isVisit) {
        if (!formData.preferredDate) {
          return (toast("장착 희망일을 선택해주세요."), false);
        }
        if (!formData.preferredTime) {
          return (toast("희망 시간대를 선택해주세요."), false);
        }
      }

      // 주문 기반(orderId) 진입이면, 이 주문에서 허용된 남은 교체 횟수(remainingSlots)를 초과 신청할 수 없음
      if (orderId && typeof orderRemainingSlots === "number") {
        // requiredPassCount = 이번 신청에서 실제로 장착하려는 라켓 수
        if (requiredPassCount > orderRemainingSlots) {
          return (
            toast(
              `이 주문에서 남은 교체 가능 횟수는 ${orderRemainingSlots}회입니다. 장착할 라켓 수를 줄여주세요.`,
            ),
            false
          );
        }
      }

      // 라켓별 세부 장착 정보 필수 검증
      if (linesForSubmit.length > 0) {
        for (let i = 0; i < linesForSubmit.length; i++) {
          const line = linesForSubmit[i];
          const racketName = (line.racketType ?? "").trim();
          const stringName = (line.stringName ?? "").trim();
          const tensionMain = (line.tensionMain ?? "").trim();
          const tensionCross = (line.tensionCross ?? "").trim();

          if (isSingleApplyMode) {
            if (!stringName)
              return (toast(`${i + 1}번 작업 항목의 스트링명을 입력해주세요.`), false);
            if (!racketName)
              return (toast(`${i + 1}번 작업 항목의 라켓 이름을 입력해주세요.`), false);
            if (!tensionMain)
              return (toast(`${i + 1}번 작업 항목의 메인 텐션을 입력해주세요.`), false);
            if (!tensionCross)
              return (toast(`${i + 1}번 작업 항목의 크로스 텐션을 입력해주세요.`), false);
          } else if (!racketName || !tensionMain || !tensionCross) {
            return (toast(`라켓 ${i + 1}의 이름과 메인/크로스 텐션을 모두 입력해주세요.`), false);
          }
        }
      }

      return true;
    }

    if (step === 3) {
      // 대여 기반 신청서는 '대여 결제'에서 이미 결제가 완료됨
      // → 구매 UX처럼 결제 스텝은 유지하되, 입력 검증은 생략
      if (isRentalBased) return true;
      if (!usingPackage && formData.paymentMethod === "bank_transfer") {
        if (!formData.shippingBank) return (toast("은행을 선택해주세요."), false);
        if (!formData.shippingDepositor.trim()) return (toast("입금자명을 입력해주세요."), false);
      }
      return true;
    }

    // step 4는 자유 입력
    return true;
  };
  // ===== UX 보강: 첫 오류 필드로 focus 이동 =====
  const focusFirstInvalidField = (stepId: number) => {
    if (typeof document === "undefined") return;

    const focusEl = (el: HTMLElement) => {
      try {
        // 일부 컴포넌트는 focusable 요소가 내부에 있을 수 있어, 일단 시도
        (el as any).focus?.();
      } catch {
        // ignore
      }
      try {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        // ignore
      }
    };

    const focusById = (id: string) => {
      const el = document.getElementById(id) as HTMLElement | null;
      if (!el) return false;
      // 숨김/비활성 요소는 스킵
      const rects = (el as any).getClientRects?.() as DOMRectList | undefined;
      const isHidden = (el as any).offsetParent === null && (!rects || rects.length === 0);
      if (isHidden) return false;
      focusEl(el);
      return true;
    };

    const focusBySelector = (selector: string) => {
      const el = document.querySelector(selector) as HTMLElement | null;
      if (!el) return false;
      focusEl(el);
      return true;
    };

    // 스텝별 "첫 오류" 위치를 validateStep과 동일한 우선순위로 판정
    const getTarget = (): { id?: string; selector?: string } | null => {
      if (stepId === 1) {
        if (!formData.name.trim()) return { id: "name" };
        if (!formData.email.trim()) return { id: "email" };
        if (!formData.phone.trim()) return { id: "phone" };
        if (!isValidPhone(formData.phone)) return { id: "phone" };

        if (!formData.collectionMethod) return { selector: 'input[name="collectionMethod"]' };

        const normalizedCollection = normalizeCollection(formData.collectionMethod);
        if (normalizedCollection !== "visit") {
          if (!formData.shippingPostcode.trim()) return { id: "shippingPostcode" };
          if (!formData.shippingAddress.trim()) return { id: "shippingPostcode" };
        }

        if (formData.collectionMethod === "courier_pickup") {
          if (!formData.pickupDate) return { id: "pickupDate" };
          if (!formData.pickupTime) return { id: "pickupTime" };
        }
        return null;
      }

      if (stepId === 2) {
        if (formData.stringTypes.length === 0) {
          return { selector: 'input[type="checkbox"]' };
        }
        if (
          !isSingleApplyMode &&
          formData.stringTypes.includes("custom") &&
          !formData.customStringType.trim()
        ) {
          return { selector: 'input[placeholder="직접 입력한 스트링 이름"]' };
        }

        const isVisit = normalizeCollection(formData.collectionMethod) === "visit";
        if (isVisit) {
          if (!formData.preferredDate) return { id: "preferredDate" };
          if (!formData.preferredTime) {
            // TimeSlotSelector는 input이 아닌 버튼 리스트이므로, 첫 유효 버튼으로 focus
            return { selector: "button[aria-pressed]:not([disabled])" };
          }
        }

        if (orderId && typeof orderRemainingSlots === "number") {
          if (requiredPassCount > orderRemainingSlots) {
            // 수량 조절 입력(숫자)로 유도
            return { selector: 'input[type="number"]' };
          }
        }

        if (linesForSubmit.length > 0) {
          for (let i = 0; i < linesForSubmit.length; i++) {
            const line = linesForSubmit[i];
            const racketName = (line.racketType ?? "").trim();
            const stringName = (line.stringName ?? "").trim();
            const tensionMain = (line.tensionMain ?? "").trim();
            const tensionCross = (line.tensionCross ?? "").trim();

            if (isSingleApplyMode && !stringName) {
              return { selector: 'input[placeholder^="예: 알루파워"]' };
            }
            if (!racketName || !tensionMain || !tensionCross) {
              return {
                selector: 'input[placeholder^="예: 윌슨"], input[placeholder="예: 라켓1"]',
              };
            }
          }
        }
        return null;
      }

      if (stepId === 3) {
        if (isRentalBased) return null;
        if (!usingPackage && formData.paymentMethod === "bank_transfer") {
          if (!formData.shippingBank) return { id: "shippingBank" };
          if (!formData.shippingDepositor.trim()) return { id: "shippingDepositor" };
        }
        return null;
      }

      return null;
    };

    const target = getTarget();
    if (!target) return;

    if (target.id && focusById(target.id)) return;
    if (target.selector) focusBySelector(target.selector);
  };

  // “다음” 버튼 disabled 계산용
  const isStepValid = (step: number) => {
    const stepId = steps[step - 1]?.id ?? step;
    const ok = validateStep(stepId, true);
    if (!ok) return false;
    if (step === 2 && !!slotsError) return false;
    return true;
  };

  const {
    formData,
    setFormData,
    handleInputChange,
    handleStringTypesChange,
    handleCustomInputChange,
    handleUseQtyChange,
    handleLineFieldChange,
    linesForSubmit,
    lineCount,
    visitTimeRange,
    setVisitDurationMinutesUi,
    maxNonOrderQty,
  } = useStringingApplySharedState({
    fromPDP,
    orderId,
    rentalId,
    order,
    pdpProductId,
    pdpProduct,
    pdpMountingFee,
    lockedStringStock,
    lockedRacketQuantity,
    isRentalBased,
  });

  // ---- 이탈(탭 닫기/새로고침) 보호: 입력 중 실수로 나가는 케이스 방지 ----
  const fingerprint = useMemo(() => JSON.stringify(formData), [formData]);
  const baselineRef = useRef<string | null>(null);

  // (프리필/로딩이 끝나기 전에 baseline을 잡으면, 자동 입력 때문에 "변경됨"으로 오인될 수 있음)
  const prefillReady = useMemo(() => {
    if (blockedByLoginGate) return false;
    if (!allowGuestCheckout && !authChecked) return false;
    if (isUserLoading) return false;
    if (isLoadingPdpProduct) return false;
    if (fromPDP && pdpProductId) return formData.stringTypes.includes(pdpProductId);
    return true;
  }, [
    blockedByLoginGate,
    allowGuestCheckout,
    authChecked,
    isUserLoading,
    isLoadingPdpProduct,
    fromPDP,
    pdpProductId,
    formData.stringTypes,
  ]);

  const isDirty = useMemo(
    () => baselineRef.current !== null && baselineRef.current !== fingerprint,
    [fingerprint],
  );

  useEffect(() => {
    if (!prefillReady) return;
    if (baselineRef.current !== null) return;
    baselineRef.current = fingerprint;
  }, [prefillReady, fingerprint]);

  const guardEnabled = isDirty && !isSubmitting && !isIntentionalSubmitFlow;

  useUnsavedChangesGuard(guardEnabled);
  useBackNavigationGuard(guardEnabled);
  const safePush = (href: string) => {
    if (isDirty && !window.confirm(UNSAVED_CHANGES_MESSAGE)) return;
    router.push(href);
  };

  // 패키지 미리보기 상태 + 패스조회
  const [packagePreview, setPackagePreview] = useState<null | {
    has: boolean;
    remaining?: number;
    expiresAt?: string;
    passId?: string;
    packageSize?: number;
  }>(null);
  const passPreviewFetchStartedRef = useRef(false);

  // 첫 화면 렌더 이후 idle 시점에 1회 조회 (401이면 무시)
  useEffect(() => {
    if (passPreviewFetchStartedRef.current) return;
    if (blockedByLoginGate) return;
    if (!allowGuestCheckout && !authChecked) return;

    let cancelled = false;
    const request = new AbortController();
    let timerId: number | null = null;
    const win = window as Window & {
      requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
      cancelIdleCallback?: (handle: number) => void;
    };

    const runFetch = () => {
      if (cancelled || passPreviewFetchStartedRef.current) return;
      passPreviewFetchStartedRef.current = true;

      (async () => {
        try {
          const res = await fetch("/api/passes/me", { credentials: "include", signal: request.signal });
          if (!res.ok) return; // 비로그인 등
          const data = await res.json();
          if (cancelled || applicant?.scope.signal.aborted) return;
          if (applicant && await getNiceSubmissionOwner(request.signal) !== applicant.scope.owner) {
            if (!request.signal.aborted) applicant.refresh();
            return;
          }
          if (cancelled || applicant?.scope.signal.aborted) return;
          const items = (data?.items ?? []).filter(
            (p: any) =>
              p.status === "active" &&
              p.remainingCount > 0 &&
              new Date(p.expiresAt).getTime() >= Date.now(),
          );
          items.sort(
            (a: any, b: any) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime(),
          );
          if (items.length > 0) {
            const p = items[0];
            setPackagePreview({
              has: true,
              remaining: p.remainingCount,
              expiresAt: p.expiresAt,
              passId: p.id,
              packageSize: p.packageSize,
            });
          } else {
            setPackagePreview({ has: false });
          }
        } catch {
          // ignore
        }
      })();
    };

    if (typeof win.requestIdleCallback === "function") {
      const idleId = win.requestIdleCallback(() => runFetch(), {
        timeout: 1200,
      });
      return () => {
        cancelled = true;
        request.abort();
        passPreviewFetchStartedRef.current = false;
        if (typeof win.cancelIdleCallback === "function") {
          win.cancelIdleCallback(idleId);
        }
      };
    }

    timerId = window.setTimeout(() => runFetch(), 120);
    return () => {
      cancelled = true;
      request.abort();
      passPreviewFetchStartedRef.current = false;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [allowGuestCheckout, authChecked, blockedByLoginGate]);

  // 수거비 상수

  // === 패키지 사용에 필요한 횟수 계산 ===
  // useMemo 대신 즉시 실행 함수(IIFE)로 계산 (훅 순서 꼬임 방지)
  const requiredPassCount = (() => {
    if (isSingleApplyMode) return linesForSubmit.length;

    const ids = (formData.stringTypes || []).filter(Boolean);
    if (!ids.length) return 0;

    const isOrderMode = !!orderId && !!order;
    let total = 0;

    ids.forEach((id) => {
      if (id === "custom") {
        // 직접 입력 스트링은 개수 설정이 없으면 1회
        const useQty = formData.stringUseCounts["custom"] ?? 1;
        total += useQty;
        return;
      }

      if (isOrderMode && order) {
        const item = order.items.find((it) => it.id === id);
        const orderQty = item?.quantity ?? 1;
        const useQty = formData.stringUseCounts[id] ?? orderQty;
        total += useQty;
      } else {
        // 주문 없는 단독/PDP: 스트링 1개 당 1회
        total += 1;
      }
    });

    return total;
  })();

  // 예약 슬롯(마감 시간) 조회/캐시 로직 분리
  const {
    disabledTimes,
    timeSlots,
    slotsLoading,
    slotsError,
    hasCacheForDate,
    refetchDisabledTimesFor,
  } = useReservedSlots<ApplyFormData>({
    preferredDate: formData.preferredDate,
    preferredTime: formData.preferredTime,
    requiredPassCount,
    setFormData,
  });

  // 패키지 잔여 횟수 & 적용 가능 여부
  const packageRemaining = Math.max(0, packagePreview?.remaining ?? 0);

  // 패키지 자체는 있지만, "이번 신청에 필요한 횟수"만큼 남아 있는지 여부
  // ※ 대여 기반 신청서는 '대여 결제'에서 이미 결제가 완료되므로 패키지(교체권) 적용을 허용하지 않음
  const canApplyPackage = !!(
    !isRentalBased &&
    packagePreview?.has &&
    requiredPassCount > 0 &&
    packageRemaining >= requiredPassCount
  );

  // 실제로 이번 신청에서 패키지를 사용하는지 여부(옵트아웃까지 반영)
  const usingPackage = !!(!isRentalBased && canApplyPackage && !formData.packageOptOut);

  // 재고/수량 정보가 로딩된 뒤, 현재 입력값이 상한을 넘으면 강제로 보정(clamp)
  useEffect(() => {
    if (orderId && order) return;
    if (typeof maxNonOrderQty !== "number") return;

    setFormData((prev) => {
      if (!prev.stringTypes?.length) return prev;

      const next = { ...(prev.stringUseCounts ?? {}) };
      prev.stringTypes.forEach((id) => {
        const cur = typeof next[id] === "number" ? next[id] : 1;
        next[id] = Math.min(Math.max(cur, 1), maxNonOrderQty);
      });

      return { ...prev, stringUseCounts: next };
    });
  }, [maxNonOrderQty, orderId, order]);

  // 패키지가 있지만, 이번 신청에 필요한 횟수보다 적게 남은 경우
  const packageInsufficient = !!(
    !isRentalBased &&
    packagePreview?.has &&
    requiredPassCount > 0 &&
    packageRemaining < requiredPassCount
  );

  // 이런 경우에는 강제적으로 "사용 안 함"으로 고정
  useEffect(() => {
    if (packageInsufficient && !formData.packageOptOut) {
      setFormData((prev) => ({ ...prev, packageOptOut: true }));
    }
  }, [packageInsufficient, formData.packageOptOut]);

  // ===== 가격 표시 계산(표시 전용) =====
  const priceView = useMemo(() => {
    // 교체비(표시용)
    // - 커스텀/보유 스트링: 12,000 (스트링 미포함 작업비)
    // - 주문(orderId) 기반: 선택한 주문 항목의 mountingFee
    // - PDP 기반: pdpMountingFee
    // - 그 외(완전 단독 신청): 35,000 fallback
    let base = 0;

    // 1) 커스텀/보유 스트링 선택 시: 항상 12,000
    if (formData.stringTypes.includes("custom")) {
      base = CUSTOM_STRING_MOUNTING_FEE * Math.max(1, requiredPassCount);
    }
    // 2) 그 외 스트링 상품이 선택된 경우
    else if (formData.stringTypes.length > 0) {
      const firstId = formData.stringTypes[0];

      // 2-1) 주문(orderId)에서 넘어온 경우: 주문 항목의 mountingFee 사용
      if (orderId && order && firstId) {
        const selected = order.items.find((it) => it.id === firstId);
        if (selected?.mountingFee != null) {
          base = selected.mountingFee;
        }
      }

      // 2-2) PDP에서 넘어온 경우: pdpMountingFee 우선 사용
      if (!base && Number.isFinite((formData as any).pdpMountingFee)) {
        base = Number((formData as any).pdpMountingFee);
      }
      // 2-3) 표시용 fallback은 0원 처리(실제 정산은 서버에서 상품 mountingFee 기준으로 확정)
      if (!base) {
        base = 0;
      }
    }

    // 수거비(표시용): 신규 UI에서는 항상 0원
    const pickupFee = 0;

    // 총액(표시용): 패키지 적용 시 교체비 0 (수거비는 표시용 참고)
    const total = usingPackage ? 0 : base + pickupFee;

    return { usingPackage, base, pickupFee, total };
  }, [formData, orderId, order, requiredPassCount, usingPackage]);

  // 선택된 스트링 상품 정보 (orderId 기반 진입용)
  const selectedOrderItem = useMemo(() => {
    // 주문 기반이 아니면 없음
    if (!orderId || !order) return null;
    if (!formData.stringTypes.length) return null;

    const firstId = formData.stringTypes[0];
    if (!firstId || firstId === "custom") return null;

    // 주문 항목에서 현재 선택된 스트링 찾기
    const found = order.items.find((it) => it.id === firstId);
    return found ?? null;
  }, [orderId, order, formData.stringTypes]);
  const selectedColorDisplayLabel =
    selectedOrderItem?.selectedColorLabel?.trim() || formData.selectedColor || "";

  // 4. 디버깅 콘솔 로그 (개발 환경에서만)
  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return;
    console.log("Debug Info:", {
      pdpProductId,
      pdpMountingFee,
      orderId,
      hasOrder: !!order,
      orderItems: order?.items?.map((i) => ({
        id: i.id,
        name: i.name,
        mountingFee: i.mountingFee,
      })),
      stringTypes: formData.stringTypes,
      selectedGauge: formData.selectedGauge || undefined,
      selectedColor:
        formData.stringTypes.length > 0 ? formData.selectedColor || undefined : undefined,
      linesCount: linesForSubmit.length,
      fromPDP,
    });
  }, [pdpProductId, pdpMountingFee, orderId, order, formData.stringTypes, linesForSubmit, fromPDP]);

  // 라켓 금액: orderId 기반 주문에서 가져오기
  const racketPrice = useMemo(() => {
    if (!orderId || !order) return 0;

    // 없으면 items[] 중 라켓/중고라켓 합산
    const items = (order as any)?.items;
    if (Array.isArray(items)) {
      return items
        .filter((it: any) => it?.kind === "racket" || it?.kind === "used_racket")
        .reduce((sum: number, it: any) => {
          const unit = Number(it?.price ?? 0);
          const qty = Number(it?.quantity ?? 1);
          return sum + unit * qty;
        }, 0);
    }
    return 0;
  }, [orderId, order]);

  // 주문 내 스트링 금액: items 중 장착 가능 스트링 품목 합산
  const orderStringPrice = useMemo(() => {
    if (!orderId || !order) return 0;

    const items = (order as any)?.items;
    if (!Array.isArray(items)) return 0;

    return items
      .filter((it: any) => isMountableStringByFee(it?.mountingFee))
      .reduce((sum: number, it: any) => {
        const unit = Number(it?.price ?? 0);
        const qty = Number(it?.quantity ?? 1);
        return sum + unit * qty;
      }, 0);
  }, [orderId, order]);

  // 이미 결제된 주문 금액(정보용) - 라켓 PDP에서 넘어온 주문 기준
  const paidTotal = useMemo(() => {
    if (!orderId || !order) return undefined;

    const raw = (order as any)?.totalPrice;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return undefined;

    return n;
  }, [orderId, order]);

  // PDP 통합(번들) 주문인지 여부: "라켓 + 장착 가능한 스트링 상품"이 함께 결제된 주문
  // - 이 경우 (라켓 수량 = 스트링 수량 = 신청 라인 수) 정합성이 핵심이라 Step2에서 수량을 잠그는 용도로 사용
  const isCombinedPdpMode = useMemo(() => {
    if (!orderId || !order) return false;
    const items = (order as any)?.items;
    if (!Array.isArray(items)) return false;
    const hasRacket = items.some((it: any) => it?.kind === "racket" || it?.kind === "used_racket");
    const hasMountableString = items.some(
      (it: any) => it?.kind === "product" && isMountableStringByFee(it?.mountingFee),
    );
    return hasRacket && hasMountableString;
  }, [orderId, order]);

  // 대여용 계산값 1
  const rentalRacketPrice = useMemo(() => {
    if (!isRentalBased) return 0;
    const d = Number(rentalAmount?.deposit ?? 0);
    const f = Number(rentalAmount?.fee ?? 0);
    return d + f;
  }, [isRentalBased, rentalAmount]);

  // 대여용 계산값 2
  const rentalStringPrice = useMemo(() => {
    if (!isRentalBased) return 0;
    const a = Number(rentalAmount?.stringPrice ?? 0);
    if (a > 0) return a;
    // amount에 없으면 mini price로 fallback
    const p = typeof pdpProduct?.price === "number" ? pdpProduct.price : 0;
    return Number(p ?? 0);
  }, [isRentalBased, rentalAmount, pdpProduct]);

  // 교체비(서비스비): 서버 정산과 동일하게 제출 라인의 장착비 합계를 사용
  const summaryBase = useMemo(() => {
    return linesForSubmit.reduce((sum, line) => {
      const fee = Number(line.mountingFee ?? 0);
      return sum + (Number.isFinite(fee) ? fee : 0);
    }, 0);
  }, [linesForSubmit]);

  // 대여 기반: 교체비(이미 결제된 값)를 우선 사용
  // - amount.stringingFee가 있으면 그 값을 신뢰(결제 당시 스냅샷)
  // - 없으면 (하위호환) 현재 apply 계산값(summaryBase)을 fallback
  const rentalStringingFee = useMemo(() => {
    if (!isRentalBased) return 0;
    const v = Number((rentalAmount as any)?.stringingFee ?? 0);
    if (Number.isFinite(v) && v > 0) return v;
    return Number.isFinite(summaryBase) ? summaryBase : 0;
  }, [isRentalBased, rentalAmount, summaryBase]);

  const rentalPaidTotal = useMemo(() => {
    if (!isRentalBased) return 0;
    return rentalRacketPrice + rentalStringPrice + rentalStringingFee;
  }, [isRentalBased, rentalRacketPrice, rentalStringPrice, rentalStringingFee]);

  // racketPrice: 주문 기반일 때만 의미가 있으니 그대로 사용(이미 0/양수로 잘 계산됨)
  const summaryRacketPrice = isOrderBased ? racketPrice : isRentalBased ? rentalRacketPrice : 0;

  // 라벨도 케이스별로
  const totalLabel = isOrderBased
    ? "이번 주문 총 결제 금액"
    : isRentalBased
      ? "대여 결제 완료 금액"
      : fromPDP
        ? "이번 신청 예상 결제 금액"
        : "이번 교체 서비스 예상 비용";

  /** PDP에서 넘어온 스트링 상품 금액 (없으면 0원) */
  const pdpStringPrice =
    isCombinedPdpMode && pdpProduct && typeof pdpProduct.price === "number" ? pdpProduct.price : 0;
  // stringPrice: 주문 기반이면 주문에서, 아니면 PDP에서(기존 유지)
  const summaryStringPrice = isOrderBased
    ? orderStringPrice
    : isRentalBased
      ? rentalStringPrice
      : pdpStringPrice;

  // 요금요약 카드에 보여줄 base/total은 케이스별로 분리
  const summaryBaseForCard = isRentalBased ? rentalStringingFee : summaryBase;

  // 패키지면 0, 아니면 교체비 그대로
  const serviceCost = priceView.usingPackage ? 0 : summaryBase;

  // 기존 그대로: 패키지면 교체비 0
  const baseTotal = serviceCost;

  // 합계: 주문 기반(or PDP 기반 or 대여 기반)일 때 라켓/스트링을 합산
  const checkoutTotal = isRentalBased
    ? rentalPaidTotal // 대여 기반은 “이미 결제된 합계”로 고정
    : isOrderBased || fromPDP
      ? baseTotal + summaryRacketPrice + summaryStringPrice
      : baseTotal;
  // 스트링 포함 여부(라벨/설명용)
  const stringIncludedForCard = isOrderBased || isRentalBased;
  // 헤더 안내문(혼선 방지)
  const headerHintForCard = isRentalBased
    ? "대여 결제 기준으로 표시됩니다"
    : isOrderBased
      ? "주문 결제 금액 기준으로 표시됩니다"
      : undefined;

  const won = (n: number) => n.toLocaleString("ko-KR") + "원";

  // 'HH:MM' ↔ 분 단위 변환 헬퍼 (UI 표시용)
  const parseTimeToMinutes = (time: string | null | undefined) => {
    if (!time || typeof time !== "string") return null;
    const [h, m] = time.split(":").map((v) => Number(v));
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
  };

  // 현재 슬롯 리스트(timeSlots)에서 간격(분)을 추정
  // - /admin 설정에서 interval 을 바꿔도 자동으로 따라가도록 UI 에서도 계산
  const slotIntervalMinutes = useMemo(() => {
    if (!timeSlots || timeSlots.length < 2) return null;
    const first = parseTimeToMinutes(timeSlots[0]);
    const second = parseTimeToMinutes(timeSlots[1]);
    if (first == null || second == null) return null;
    const diff = Math.abs(second - first);
    return diff > 0 ? diff : null;
  }, [timeSlots]);

  // 이번 신청이 실제로 사용하는 슬롯 개수 (라켓 개수와 동일한 개념)
  const visitSlotCountUi = lineCount || 0;

  // 이번 방문 예상 소요 시간(분) = 슬롯 간격 × 슬롯 개수
  const visitDurationMinutesUi = useMemo(() => {
    if (!slotIntervalMinutes || !visitSlotCountUi) return null;
    return slotIntervalMinutes * visitSlotCountUi;
  }, [slotIntervalMinutes, visitSlotCountUi]);

  useEffect(() => {
    setVisitDurationMinutesUi(visitDurationMinutesUi);
  }, [visitDurationMinutesUi, setVisitDurationMinutesUi]);

  const entryBanner = useMemo(() => {
    if (isRentalBased) {
      return {
        title: "대여 라켓 교체서비스 신청입니다.",
        body: "대여 라켓에 스트링을 장착한 뒤 출고됩니다. 대여 신청 내용을 확인하고 접수해주세요.",
      };
    }

    if (isSingleApplyMode) {
      return {
        title: "보유 장비 교체서비스 신청입니다.",
        body: "보유 라켓을 발송하거나 방문 전달 방식으로 교체서비스를 진행합니다.",
      };
    }

    if (!orderId) {
      return {
        title: "보유 장비 교체서비스 신청입니다.",
        body: "보유 라켓/보유 스트링으로 교체서비스를 신청합니다.",
      };
    }

    if (loading) {
      return {
        title: "주문에 포함된 교체서비스 신청입니다.",
        body: "주문과 연결된 대상 기준으로 신청 내용을 확인해주세요.",
      };
    }

    if (hasOrderApplicationHistory && isOrderSlotBlocked) {
      return {
        title: "이 주문의 교체서비스 신청 가능 대상이 모두 접수되었습니다.",
        body: "추가 신청은 필요하지 않습니다. 주문 상세 또는 기존 신청 내역에서 접수 상태를 확인해주세요.",
      };
    }

    if (hasOrderApplicationHistory) {
      return {
        title: "이미 일부 접수가 완료된 주문입니다.",
        body: "남은 대상에 한해 교체서비스 신청을 이어서 진행할 수 있습니다.",
      };
    }

    return {
      title: "주문에 포함된 교체서비스 신청입니다.",
      body: "주문과 연결된 대상 기준으로 신청 내용을 확인해주세요.",
    };
  }, [
    isRentalBased,
    isSingleApplyMode,
    orderId,
    loading,
    hasOrderApplicationHistory,
    isOrderSlotBlocked,
  ]);

  const shouldShowEntryBanner =
    isRentalBased || Boolean(orderId) || isOrderSlotBlocked || hasOrderApplicationHistory;

  const handleOpenPostcode = async () => {
    try {
      await loadDaumPostcode();
    } catch {
      showErrorToast("주소 검색 모듈을 불러오지 못했습니다. 잠시 후 다시 시도해주세요.");
      return;
    }

    if (!window?.daum?.Postcode) return;
    new window.daum.Postcode({
      oncomplete: (data: any) => {
        setFormData((prev) => ({
          ...prev,
          shippingAddress: data.roadAddress,
          shippingPostcode: data.zonecode,
        }));
      },
    }).open();
  };

  // 구매 UX와 동일한 체감: 대여 기반도 스텝 구성을 동일하게 유지(결제 스텝 포함)
  // 단, 대여 기반은 결제 입력이 아니라 '결제 완료/확인' 단계.
  const steps = useMemo(() => {
    if (!isRentalBased) return APPLY_STEPS;
    return APPLY_STEPS.map((s) =>
      s.id === 3 ? { ...s, description: "결제 내역을 확인해주세요" } : s,
    );
  }, [isRentalBased]);
  const totalSteps = steps.length;
  const currentStepId = steps[currentStep - 1]?.id ?? steps[0]?.id ?? 1;

  // 스텝 이동(재검증 실패) 이후 렌더 반영이 끝나면 첫 오류 필드에 focus
  useEffect(() => {
    const pending = pendingFocusStepIdRef.current;
    if (!pending) return;
    if (pending !== currentStepId) return;

    pendingFocusStepIdRef.current = null;

    window.setTimeout(() => {
      focusFirstInvalidField(pending);
    }, 30);
  }, [currentStepId]);

  const showCardCheckout = isSingleApplyMode && !usingPackage && formData.paymentMethod === "nicepay" && checkoutTotal > 0;
  const existingNiceBlocksCheckout = Boolean(pendingNice?.applicationId && pendingNice.key !== closedNiceKey && !submittedNiceId);
  const existingNiceState = reviewedNice && reviewedNice.identity === resumeNiceIdentity ? reviewedNice.checkout.state : null;
  const existingNiceBlockReason = existingNiceState === "checking" || existingNiceState === "check_required"
    ? "기존 카드 신청의 결제 결과 확인이 필요합니다. 새 카드 신청을 시작하기 전에 고객센터에 문의해 주세요."
    : "저장된 카드 신청을 먼저 확인해 주세요. 해당 신청이 처리될 때까지 새 카드 신청을 시작할 수 없습니다.";
  const niceCheckoutDisabledReason = !isNicePaymentsEnabled() ? "현재 카드/간편결제를 사용할 수 없습니다." : !niceOwner
    ? niceOwnerCheck.pending ? "로그인 및 신청자 정보를 확인 중입니다." : "신청자 정보를 확인할 수 없습니다. 상단에서 다시 확인해 주세요."
    : isSubmitting ? "신청서를 저장 중입니다."
      : isOrderSlotBlocked ? "선택한 예약 슬롯을 이용할 수 없습니다. 신청 정보를 확인해 주세요."
        : isContinuingNice ? "기존 카드 신청을 처리 중입니다."
          : existingNiceBlocksCheckout ? existingNiceBlockReason : undefined;
  const memberCardDisabledReason = !isNicePaymentsEnabled() ? "현재 카드/간편결제를 사용할 수 없습니다." : !serverMemberState
    ? memberLookupFailed ? "서버 신청 상태를 다시 확인해 주세요." : "회원의 카드 신청 상태를 확인 중입니다."
    : serverMemberState.mode === "paused" ? "새 카드 신청을 잠시 중지했습니다. 저장된 신청은 위에서 확인할 수 있습니다."
      : isSubmitting || isStartingIntent || isContinuingNice ? "카드 신청을 처리 중입니다."
        : isOrderSlotBlocked ? "선택한 예약 슬롯을 이용할 수 없습니다."
          : serverMemberState.intent?.status !== "editing" ? "상단에서 새 카드 신청을 먼저 시작해 주세요." : undefined;
  const usesMemberCard = showCardCheckout && !usesLegacyNice && niceOwner !== "guest";
  const verifyApplicant = async (signal?: AbortSignal) => {
    if (!applicant) return true;
    if (!applicant.isCurrent()) return false;
    const owner = await getNiceSubmissionOwner(signal ?? applicant.scope.signal).catch(() => null);
    if (applicant.scope.signal.aborted || signal?.aborted) return false;
    if (owner !== applicant.scope.owner) {
      applicant.refresh();
      return false;
    }
    return applicant.isCurrent();
  };

  const doSubmit = async (navigateOnSuccess = true): Promise<string | null> => {
    if (applicant && !applicant.isCurrent()) return null;
    if (showCardCheckout && !isNicePaymentsEnabled()) return null;
    if (usesMemberCard && (memberCardDisabledReason || memberMutation.current)) return null;
    if (usesLegacyNice && submittedNiceId) return submittedNiceId;
    if (isSingleApplyMode && failedPaymentApplicationId) return null;
    if (showCardCheckout && navigateOnSuccess) return null;
    // 마지막 단계(4단계)가 아니면 제출하지 않음
    if (currentStep !== steps.length) return null;

    if (isOrderSlotBlocked) {
      showErrorToast(
        "이 주문은 추가 신청 가능한 대상이 없습니다. 주문 상세에서 현재 접수 상태를 확인해주세요.",
      );
      return null;
    }

    // 마지막 단계 직전까지 전부 재검증: 실패 스텝으로 이동
    for (let idx = 1; idx <= totalSteps - 1; idx++) {
      const stepId = steps[idx - 1]?.id ?? idx;
      if (!validateStep(stepId, false)) {
        pendingFocusStepIdRef.current = stepId;
        setCurrentStep(idx);
        return null;
      }
    }

    // 연락처 정제(전송용)
    const cleanedApplicantPhone = normalizePhone(formData.phone);

    // shippingInfo 정합성 보장: 비어 있으면 신청자 정보로 fallback
    const shippingName = (formData.shippingName || formData.name || "").trim();
    const shippingEmail = (formData.shippingEmail || formData.email || "").trim();
    const shippingPhone = normalizePhone(formData.shippingPhone || formData.phone);

    setIsSubmitting(true);
    // 이하 payload 생성/POST 로직은 그대로 유지

    const normalizedCollectionMethod = normalizeCollection(formData.collectionMethod);
    const isVisitCollection = normalizedCollectionMethod === "visit";

    const payload = {
      /**
       * 중요:
       * - orderId 기반은 서버가 draft를 orderId로 찾아 승격할 수 있지만,
       * - rentalId 기반은 서버가 draft를 rentalId로 자동 탐색/재사용하지 않으므로
       *   applicationId(=draft _id)를 반드시 함께 보내야 한다.
       */
      applicationId: applicationId ?? undefined,
      expectedApplicantOwner: applicant?.scope.owner,
      name: formData.name,
      email: formData.email,
      phone: cleanedApplicantPhone,
      racketType: formData.racketType,
      stringTypes: formData.stringTypes,
      selectedGauge: formData.selectedGauge || undefined,
      selectedColor:
        formData.stringTypes.length > 0 ? formData.selectedColor || undefined : undefined,
      customStringName: formData.stringTypes.includes("custom") ? formData.customStringType : null,
      preferredDate: formData.preferredDate,
      preferredTime: formData.preferredTime,
      requirements: formData.requirements,
      // 대여 기반 신청서는 결제가 이미 완료되어 있어 패키지 적용을 허용하지 않음
      packageOptOut: isRentalBased ? true : !!formData.packageOptOut,
      paymentMethod: usingPackage ? undefined : formData.paymentMethod,
      orderId,
      rentalId,
      shippingInfo: {
        name: shippingName,
        phone: shippingPhone,
        email: shippingEmail,
        address: isVisitCollection ? "" : formData.shippingAddress,
        addressDetail: isVisitCollection ? "" : formData.shippingAddressDetail,
        postalCode: isVisitCollection ? "" : formData.shippingPostcode,
        depositor: usingPackage ? undefined : formData.shippingDepositor,
        bank: usingPackage ? undefined : formData.shippingBank,
        deliveryRequest: formData.shippingRequest,
        collectionMethod: normalizedCollectionMethod, // 'self_ship' | 'courier_pickup' | 'visit'
        pickup:
          formData.collectionMethod === "courier_pickup"
            ? {
                date: formData.pickupDate,
                time: formData.pickupTime,
                note: formData.pickupNote || undefined,
              }
            : undefined,
      },
      lines: linesForSubmit,
    };

    if (usesMemberCard && serverMemberState?.intent?.status === "editing") {
      const { owner, intent } = serverMemberState;
      const request = new AbortController();
      memberMutation.current = request;
      memberLookup.current?.abort();
      let mayHaveSaved = false;
      setMemberNotice("");
      try {
        if (!await verifyApplicant(request.signal)) {
          throw new Error("APPLICATION_ACCESS_REQUIRED");
        }
        mayHaveSaved = true;
        const response = await fetch("/api/applications/stringing/submit", {
          method: "POST", credentials: "include", signal: request.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, applicationId: undefined, niceSubmissionIntentId: intent.id, niceSubmissionOwner: owner }),
        });
        const result = await response.json();
        if (request.signal.aborted || applicant?.scope.signal.aborted || liveNiceOwner.current !== owner ||
            !await verifyApplicant(request.signal)) return null;
        if (response.status === 409 && result.code === "VISIT_SLOT_UNAVAILABLE") {
          setFormData((prev) => ({ ...prev, preferredTime: "" }));
          await refetchDisabledTimesFor(formData.preferredDate);
          setMemberNotice(result.message ?? "해당 시간대가 마감되었습니다. 다른 시간을 선택해 주세요.");
          return null;
        }
        if (!response.ok || result.applicationId !== intent.id) throw new Error("PAYMENT_CHECK_REQUIRED");
        setSavedMemberApplication({ owner, id: result.applicationId });
        setMemberNotice("신청서를 저장했습니다. 저장된 신청의 상태를 확인한 뒤 결제를 이어가세요.");
      } catch {
        if (!request.signal.aborted && !applicant?.scope.signal.aborted && liveNiceOwner.current === owner) {
          const saved = mayHaveSaved ? await readSavedMemberIntent(owner, intent.id, request.signal).catch(() => null) : null;
          if (!request.signal.aborted && !applicant?.scope.signal.aborted && liveNiceOwner.current === owner) {
            if (saved?.status === "submitted" && saved.applicationId) setSavedMemberApplication({ owner, id: saved.applicationId });
            setMemberNotice(saved?.status === "submitted"
              ? "이미 저장된 신청을 확인했습니다. 신청서에서 저장된 내용을 확인해 주세요."
              : "저장 결과를 확인하지 못했습니다. 최신 신청 상태를 확인한 뒤 다시 시도해 주세요.");
          }
        }
      } finally {
        if (memberMutation.current === request) memberMutation.current = null;
        setIsSubmitting(false);
        if (!request.signal.aborted && !applicant?.scope.signal.aborted) {
          setMemberSnapshot(null);
          refreshMemberIntent();
        }
      }
      return null;
    }

    try {
      if (!await verifyApplicant()) return null;
      const signal = applicant?.scope.signal;
      const owner = showCardCheckout ? await getNiceSubmissionOwner(signal) : null;
      if (showCardCheckout && (!owner || owner !== niceOwner)) {
        showErrorToast("로그인 상태를 다시 확인한 뒤 신청해주세요.");
        return null;
      }
      if (owner?.startsWith("member:")) {
        const snapshot = await readMemberNiceSnapshot(owner, signal ?? new AbortController().signal).catch(() => null);
        if (!snapshot || snapshot.mode !== "legacy" || liveNiceOwner.current !== owner) {
          setMemberSnapshot(null);
          refreshMemberIntent();
          showErrorToast("최신 카드 신청 상태를 확인한 뒤 다시 진행해 주세요.");
          return null;
        }
      }
      const pending = owner ? readNiceSubmission(owner) : null;
      const legacy = owner && !pending ? readNiceSubmission() : null;
      if (owner && legacy) {
        const recovered = await recoverNiceSubmission(owner, legacy.key, signal);
        if (signal?.aborted || (applicant && !applicant.isCurrent())) return null;
        if (recovered.id) {
          await rememberNiceSubmission(owner, legacy.key, recovered.id, true);
          if (signal?.aborted) return null;
          setPendingNice(readNiceSubmission(owner));
          showErrorToast("저장된 신청서를 찾았습니다. 상단에서 신청 상태를 확인해 주세요.");
          return null;
        }
        if (recovered.status !== 403 && recovered.status !== 404) return null;
      }
      const niceSubmissionKey = owner ? await getNiceSubmissionKey(owner) : undefined;
      if (showCardCheckout && !niceSubmissionKey) {
        showErrorToast("저장된 신청이 있으면 상태를 먼저 확인해 주세요. 새 카드 신청에는 탭 간 중복 방지를 지원하는 브라우저가 필요합니다.");
        return null;
      }
      if (applicant && !applicant.isCurrent()) return null;
      if (niceSubmissionKey && owner) setPendingNice(readNiceSubmission(owner));
      const res = await fetch("/api/applications/stringing/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, ...(niceSubmissionKey ? { niceSubmissionKey, niceSubmissionOwner: owner } : {}) }),
        credentials: "include", signal,
      });

      if (!await verifyApplicant()) return null;
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        if (signal?.aborted) return null;
        if (res.status === 409 && data?.code === "VISIT_SLOT_UNAVAILABLE") {
          showErrorToast(data?.message ?? "해당 시간대가 마감되었습니다.");
          setFormData((prev) => ({ ...prev, preferredTime: "" }));
          await refetchDisabledTimesFor(formData.preferredDate);
        } else {
          showErrorToast(data?.message ?? "신청서를 저장하지 못했습니다. 신청 내역을 확인해주세요.");
        }
        return null;
      }
      const result = await res.json();
      if (signal?.aborted) return null;

      if (!result?.applicationId || typeof result.applicationId !== "string") {
        console.error("[apply submit] invalid success payload", result);
        throw new Error("applicationId missing");
      }
      console.debug("[apply submit] success", {
        applicationId: result.applicationId,
        orderId,
        rentalId,
      });
      if (niceSubmissionKey && owner) {
        if (!await rememberNiceSubmission(owner, niceSubmissionKey, result.applicationId) || signal?.aborted) return null;
        setPendingNice(readNiceSubmission(owner));
        setSubmittedNice({ key: niceSubmissionKey, id: result.applicationId });
      } else {
        setApplicationId(result.applicationId);
      }

      if (navigateOnSuccess) {
        setIsIntentionalSubmitFlow(true);
        showSuccessToast("신청이 완료되었습니다!");
        router.push(`/services/success?applicationId=${encodeURIComponent(result.applicationId)}`);
      }
      return result.applicationId;
    } catch (error) {
      if (!applicant?.scope.signal.aborted) showErrorToast("신청서 제출 중 오류가 발생했습니다. 다시 시도해주세요.");
      return null;
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void doSubmit(true);
  };

  const handleNext = () => {
    // 대여 모드에서도 올바른 stepId 검증
    if (!validateStep(currentStepId, false)) {
      focusFirstInvalidField(currentStepId);
      return;
    }
    setCurrentStep((s) => Math.min(totalSteps, s + 1));
  };

  // 방문 수령 여부(한글/영문 데이터 모두 허용)
  const isVisitDelivery =
    (order?.shippingInfo as any)?.deliveryMethod === "방문수령" ||
    order?.shippingInfo?.shippingMethod === "visit"; // 방문이면 매장만 선택 가능
  // 주문 기반 진입 시(= orderId 존재)에는 수거 방식 전체 잠금
  const lockCollection = Boolean(orderId || rentalId);

  const getCurrentStepContent = () => {
    switch (currentStepId) {
      case 1:
        return (
          <Step1ApplicantInfo
            formData={formData}
            setFormData={setFormData}
            handleInputChange={handleInputChange}
            handleOpenPostcode={handleOpenPostcode}
            orderId={orderId}
            isMember={isMember}
            isVisitDelivery={isVisitDelivery}
            lockCollection={lockCollection}
            applicationId={applicationId}
            isUserLoading={isUserLoading}
          />
        );
      case 2:
        return (
          <Step2MountingInfo
            formData={formData}
            setFormData={setFormData}
            handleInputChange={handleInputChange}
            fromPDP={fromPDP}
            orderId={orderId}
            rentalId={rentalId}
            rentalRacketId={rentalRacketId}
            rentalDays={rentalDays}
            pdpProductId={pdpProductId}
            isLoadingPdpProduct={isLoadingPdpProduct}
            pdpProduct={pdpProduct}
            orderRemainingSlots={orderRemainingSlots}
            orderStringService={orderStringService}
            isOrderSlotBlocked={isOrderSlotBlocked}
            order={order}
            lineCount={lineCount}
            price={summaryBase}
            priceView={priceView}
            handleStringTypesChange={handleStringTypesChange}
            handleCustomInputChange={handleCustomInputChange}
            handleUseQtyChange={handleUseQtyChange}
            selectedOrderItem={selectedOrderItem}
            isCombinedPdpMode={isCombinedPdpMode}
            pdpStringPrice={pdpStringPrice}
            racketPrice={racketPrice}
            won={won}
            packagePreview={packagePreview}
            canApplyPackage={canApplyPackage}
            packageInsufficient={packageInsufficient}
            packageRemaining={packageRemaining}
            requiredPassCount={requiredPassCount}
            linesForSubmit={linesForSubmit}
            handleLineFieldChange={handleLineFieldChange}
            timeSlots={timeSlots}
            disabledTimes={disabledTimes}
            slotsLoading={slotsLoading}
            hasCacheForDate={hasCacheForDate}
            slotsError={slotsError}
            visitSlotCountUi={visitSlotCountUi}
            visitDurationMinutesUi={visitDurationMinutesUi}
            visitTimeRange={visitTimeRange}
            lockedStringStock={lockedStringStock}
            lockedRacketQuantity={lockedRacketQuantity}
            maxNonOrderQty={maxNonOrderQty}
            isSingleApplyMode={isSingleApplyMode}
          />
        );

      case 3:
        return isRentalBased ? (
          <Step3PaymentInfoRentalReadonly
            won={won}
            deposit={Number(rentalAmount?.deposit ?? 0)}
            fee={Number(rentalAmount?.fee ?? 0)}
            stringPrice={Number(rentalAmount?.stringPrice ?? 0)}
            stringingFee={Number(rentalAmount?.stringingFee ?? 0)}
            total={Number(rentalAmount?.total ?? checkoutTotal)}
            // rentalId={rentalId}
          />
        ) : (
          <Step3PaymentInfo
            formData={formData}
            setFormData={setFormData}
            handleInputChange={handleInputChange}
            usingPackage={usingPackage}
            packagePreview={packagePreview}
            packageInsufficient={packageInsufficient}
            packageRemaining={packageRemaining}
            requiredPassCount={requiredPassCount}
            allowCardPayment={isSingleApplyMode}
          />
        );

      case 4:
        return (
          <Step4FinalRequest
            formData={formData}
            setFormData={setFormData}
            handleInputChange={handleInputChange}
            orderId={orderId}
            isMember={isMember}
            usingPackage={usingPackage}
            packageInsufficient={packageInsufficient}
            paymentLabel={orderId || rentalId ? "연결 주문·대여 결제" : showCardCheckout ? "카드/간편결제" : "무통장 입금"}
          />
        );

      default:
        return null;
    }
  };

  if (shouldRedirectToServiceStart) {
    return (
      <div className="min-h-full bg-card bp-lg:bg-background">
        <ApplyHero />

        <SiteContainer variant="wide" className="py-6 bp-sm:py-8 bp-lg:py-10">
          <PublicSurface className="mx-auto max-w-xl" padding="md">
            <p className="text-ui-body-sm font-medium text-foreground">
              교체서비스 시작 화면으로 이동하고 있습니다.
            </p>
            <p className="mt-2 text-ui-body-sm text-muted-foreground">
              현재 보유한 장비와 이용 방식에 맞는 신청 경로를 안내합니다.
            </p>
          </PublicSurface>
        </SiteContainer>
      </div>
    );
  }

  // ===== 비회원 주문/신청 차단(LoginGate) =====
  // - 게스트 모드가 꺼져 있을 때: 인증 체크 완료 후 미로그인이라면 LoginGate로 진입 차단
  if (!allowGuestCheckout && !authChecked) {
    return (
      <div className="min-h-full bg-card bp-lg:bg-background">
        <ApplyHero />
        <div className="px-3 bp-sm:px-4 bp-md:px-6 bp-lg:px-6 mx-auto bp-lg:max-w-[1200px] py-6 bp-sm:py-8 bp-lg:py-10">
          <div className="mx-auto max-w-xl">
            <div className="inline-flex items-center gap-2 rounded-md border border-border/60 bg-muted/30 px-3 py-2">
              <span className="h-2 w-2 rounded-full bg-muted-foreground/70" />
              <p className="text-ui-body-sm font-medium text-foreground">
                로그인 상태를 확인하고 있습니다.
              </p>
            </div>
            <p className="mt-3 text-ui-body-sm text-muted-foreground">
              잠시만 기다려주세요. 확인이 끝나면 신청 화면 또는 로그인 안내로 자동 이동합니다.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (blockedByLoginGate) return <LoginGate next={nextUrl} variant="default" />;

  const entryLabel = isOrderBased
    ? "주문 상품으로 신청"
    : isRentalBased
      ? "대여 라켓 신청"
      : "보유 스트링으로 신청";
  const compactSummaryText = `라켓 ${requiredPassCount || "-"}대 · ${collectionMethodLabel(
    formData.collectionMethod,
  )} · ${won(checkoutTotal)}`;

  return (
    <div className="min-h-full bg-card bp-lg:bg-background">
      {/* Hero Section */}
      <ApplyHero entryLabel={entryLabel} />

      {/* Main */}
      <SiteContainer variant="wide" className={`pt-6 bp-sm:pt-8 bp-lg:pb-8 ${
        currentStep === totalSteps && (showCardCheckout || submittedNiceId) ? "pb-8" : "pb-36 bp-sm:pb-40"
      }`}>
        <div className="mx-auto max-w-[1280px]">
          {/* Progress Steps */}
          <div ref={stepsRef} className="mb-4 bp-sm:mb-5 bp-lg:mx-auto bp-lg:max-w-[840px]">
            <ProgressSteps steps={steps} currentStep={currentStep} />
          </div>

          {/* 본문: 데스크톱은 입력 영역과 Sticky 요약을 실제 grid로 분리 */}
          <div className="grid items-start gap-5 bp-lg:grid-cols-[minmax(0,1fr)_320px] bp-xl:grid-cols-[minmax(0,820px)_340px] bp-xl:justify-center">
            {/* 메인 폼 */}
            <div className="min-w-0">
              {isSingleApplyMode && !paymentError && usesLegacyNice && !submittedNiceId && resumeNiceIdentity && (
                <PublicSurface className="mb-4 space-y-3" padding="sm">
                  <div className="space-y-1">
                    <h2 className="text-ui-body font-semibold">기존 카드 신청 확인</h2>
                    {existingNiceBlocksCheckout ? (
                      <p className="text-ui-body-sm text-muted-foreground">
                        {existingNiceState === "checking" || existingNiceState === "check_required"
                          ? "기존 카드 신청의 결제 결과를 확인한 뒤 새 카드 신청을 진행할 수 있습니다."
                          : "새 카드 신청을 시작하기 전에 이 브라우저에 저장된 신청 상태를 확인해 주세요."}
                      </p>
                    ) : !existingNiceState && (
                      <p className="text-ui-body-sm text-muted-foreground">이 브라우저에서 시작한 카드 신청이 있는지 확인할 수 있습니다.</p>
                    )}
                  </div>
                  <ApplicationNiceCheckoutButton
                    key={resumeNiceIdentity}
                    disabled={!niceOwner || isSubmitting}
                    isCheckoutCurrent={isResumeNiceCurrent}
                    verifyCheckoutOwner={applicant ? verifyApplicant : undefined}
                    resolveCheckout={continueNiceSubmission}
                    onCheckoutResolved={(checkout) => setReviewedNice({ identity: resumeNiceIdentity, checkout })}
                    onPaymentFlowStart={() => { setIsContinuingNice(true); setIsIntentionalSubmitFlow(true); }}
                    onPaymentFlowEnd={() => { setIsContinuingNice(false); setIsIntentionalSubmitFlow(false); }}
                  />
                </PublicSurface>
              )}
              {isSingleApplyMode && !paymentError && serverMemberState && (
                <MemberCardRecovery key={serverMemberState.owner} snapshot={serverMemberState}
                  isCurrent={() => (!applicant || applicant.isCurrent()) && liveNiceOwner.current === serverMemberState.owner}
                  onPaymentFlowStart={() => { setIsContinuingNice(true); setIsIntentionalSubmitFlow(true); }}
                  onPaymentFlowEnd={() => { setIsContinuingNice(false); setIsIntentionalSubmitFlow(false); }}
                  disabled={isSubmitting || isContinuingNice || isStartingIntent}
                  onStart={startNewMemberIntent} onRefresh={refreshMemberIntent} />
              )}
              {isSingleApplyMode && !paymentError && niceOwner?.startsWith("member:") && memberLookupFailed && (
                <PublicSurface className="mb-4 space-y-2" padding="sm">
                  <p role="status" className="text-ui-body-sm">카드 신청 상태를 확인하지 못했습니다.</p>
                  <Button type="button" variant="outline" onClick={refreshMemberIntent}>신청 상태 다시 확인</Button>
                </PublicSurface>
              )}
              {isSingleApplyMode && !paymentError && memberNotice && (
                <PublicSurface className="mb-4 space-y-2" padding="sm">
                  <p role="status" className="text-ui-body-sm">{memberNotice}</p>
                  {savedMemberApplication?.owner === niceOwner && (
                    <Button asChild variant="outline"><Link href={`/services/success?applicationId=${encodeURIComponent(savedMemberApplication.id)}`}>저장된 신청서 보기</Link></Button>
                  )}
                </PublicSurface>
              )}
              {isSingleApplyMode && !paymentError && !niceOwner && !niceOwnerCheck.pending && (
                <PublicSurface className="mb-4 space-y-2" padding="sm">
                  <p role="status" className="text-ui-body-sm">카드 신청에 필요한 신청자 정보를 확인할 수 없습니다.</p>
                  <Button type="button" variant="outline" onClick={() => setNiceOwnerCheck((check) => ({ pending: true, attempt: check.attempt + 1 }))}>
                    신청자 정보 다시 확인
                  </Button>
                </PublicSurface>
              )}
              {paymentError ? (
                <PublicSurface
                  className="mb-4 border-destructive/30 bg-destructive/10 text-ui-body-sm text-destructive"
                  padding="sm"
                >
                  <p className="font-semibold">카드/간편결제 처리 내역을 확인해주세요.</p>
                  <p className="mt-1">
                    {failedPaymentApplicationId
                      ? "신청 내역에서 결제 상태를 확인해주세요. 결과를 확인할 때까지 중복 결제하지 마세요."
                      : "결제 결과를 확인할 수 없으면 매장에 문의해 주세요."}
                  </p>
                  <p className="mt-1">{stringingPaymentMessage(paymentError)}</p>
                  {failedPaymentApplicationId && (
                    <Link className="mt-2 inline-block underline" href={`/services/success?applicationId=${encodeURIComponent(failedPaymentApplicationId)}`}>
                      저장된 신청서와 결제 상태 확인
                    </Link>
                  )}
                </PublicSurface>
              ) : null}
              {!(paymentError && failedPaymentApplicationId) && <PublicSurface
                className="-mx-3 rounded-none border-x-0 shadow-none bp-sm:mx-0 bp-sm:rounded-panel bp-sm:border bp-sm:shadow-soft bp-lg:bg-card/90"
                padding="none"
              >
                <div className="p-4 bp-sm:p-5 bp-lg:p-6">
                  {shouldShowEntryBanner ? (
                    <SummaryCard
                      title={entryBanner.title}
                      description={entryBanner.body}
                      className={`mb-4 shadow-none ${isOrderSlotBlocked ? "bg-muted/30" : "bg-muted/20"}`}
                      footer={
                        isOrderSlotBlocked ? (
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              onClick={() => safePush("/mypage?tab=orders")}
                              variant="highlight_soft"
                              className="min-h-11"
                            >
                              주문 상세에서 확인
                            </Button>
                            <span className="px-3 py-2 text-ui-label text-muted-foreground">
                              신청 내역은 주문 상세에서 확인할 수 있습니다.
                            </span>
                          </div>
                        ) : undefined
                      }
                    />
                  ) : null}

                  {/* 라켓 주문 프리필 배지 */}
                  <OrderPrefillBadge orderId={orderId} rentalId={rentalId} />

                  {formData.selectedGauge && formData.stringTypes.length > 0 ? (
                    <PublicSurface
                      className="mt-3 mb-4 text-ui-label text-muted-foreground"
                      variant="muted"
                      padding="sm"
                    >
                      게이지(굵기): {formatGaugeLabel(formData.selectedGauge)}
                      {selectedColorDisplayLabel ? ` · 색상: ${selectedColorDisplayLabel}` : ""}
                    </PublicSurface>
                  ) : null}

                  <form onSubmit={handleSubmit}>
                    {getCurrentStepContent()}

                    {/* 모바일/작은 태블릿: compact 신청 요약 */}
                    <ApplyPriceSummaryMobile
                      preferredDate={formData.preferredDate ?? undefined}
                      preferredTime={formData.preferredTime ?? undefined}
                      collectionMethod={formData.collectionMethod as CollectionMethod}
                      stringTypes={formData.stringTypes}
                      stringIncluded={stringIncludedForCard}
                      headerHint={headerHintForCard}
                      usingPackage={isRentalBased ? false : priceView.usingPackage}
                      base={summaryBaseForCard}
                      pickupFee={priceView.pickupFee}
                      total={checkoutTotal}
                      racketCount={requiredPassCount}
                      racketPrice={isRentalBased ? 0 : summaryRacketPrice}
                      rentalDeposit={isRentalBased ? Number(rentalAmount?.deposit ?? 0) : undefined}
                      rentalFee={isRentalBased ? Number(rentalAmount?.fee ?? 0) : undefined}
                      stringPrice={summaryStringPrice}
                      totalLabel={totalLabel}
                      summaryTitle={
                        isSingleApplyMode && linesForSubmit.length > 0
                          ? "작업 신청 요약"
                          : undefined
                      }
                      workLines={isSingleApplyMode ? linesForSubmit : undefined}
                    />

                    {/* 하단 네비게이션 */}
                    <ApplyStepFooter
                      currentStep={currentStep}
                      totalSteps={totalSteps}
                      onPrev={() => setCurrentStep(Math.max(1, currentStep - 1))}
                      onNext={handleNext}
                      isStepValid={isStepValid}
                      isSubmitting={isSubmitting || (applicant != null && !applicant.ready)}
                      isOrderSlotBlocked={isOrderSlotBlocked}
                      compactSummary={compactSummaryText}
                      handleSubmit={() => void doSubmit(true)}
                      finalAction={
                        usesMemberCard ? (renderActions) => renderActions(
                          <Button type="button" variant="highlight" disabled={Boolean(memberCardDisabledReason)}
                            className="min-h-11 whitespace-normal" onClick={() => void doSubmit(false)}>
                            {isSubmitting ? "신청서 저장 중…" : "카드 신청서 저장"}
                          </Button>,
                          memberCardDisabledReason && <p role="status" className="text-ui-label text-muted-foreground">{memberCardDisabledReason}</p>,
                        ) : showCardCheckout || (usesLegacyNice && submittedNiceId) ? (renderActions) => (
                          <ApplicationNiceCheckoutButton
                            key={niceOwner ?? "checking"}
                            disabled={Boolean(niceCheckoutDisabledReason)}
                            disabledReason={niceCheckoutDisabledReason}
                            renderActions={renderActions}
                            payableAmount={checkoutTotal}
                            isCheckoutCurrent={applicant?.isCurrent}
                            verifyCheckoutOwner={applicant ? verifyApplicant : undefined}
                            submitApplication={() => doSubmit(false)}
                            applicationId={submittedNiceId ?? undefined}
                            onPaymentFlowStart={() => setIsIntentionalSubmitFlow(true)}
                            onPaymentFlowEnd={() => setIsIntentionalSubmitFlow(false)}
                          />
                        ) : undefined
                      }
                    />
                  </form>
                </div>
              </PublicSurface>}
            </div>

            <ApplyPriceSummaryDesktop
              stickyTop={stickyTop}
              preferredDate={formData.preferredDate}
              preferredTime={formData.preferredTime}
              collectionMethod={formData.collectionMethod as any}
              stringTypes={formData.stringTypes}
              stringIncluded={stringIncludedForCard}
              headerHint={headerHintForCard}
              usingPackage={isRentalBased ? false : priceView.usingPackage}
              base={summaryBaseForCard}
              pickupFee={priceView.pickupFee}
              total={checkoutTotal}
              racketPrice={isRentalBased ? 0 : summaryRacketPrice}
              rentalDeposit={isRentalBased ? Number(rentalAmount?.deposit ?? 0) : undefined}
              rentalFee={isRentalBased ? Number(rentalAmount?.fee ?? 0) : undefined}
              stringPrice={summaryStringPrice}
              totalLabel={totalLabel}
              summaryTitle={
                isSingleApplyMode && linesForSubmit.length > 0 ? "작업 신청 요약" : undefined
              }
              workLines={isSingleApplyMode ? linesForSubmit : undefined}
            />
          </div>
        </div>
      </SiteContainer>
    </div>
  );
}
