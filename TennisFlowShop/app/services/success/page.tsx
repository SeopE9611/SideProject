import { PaymentLifecycleSummary } from "@/components/payments/PaymentLifecycleSummary";
import { PaymentDeadline } from "@/components/payments/PaymentDeadline";
import { resolvePaymentLifecycle, type PaymentLifecycleInput } from "@/lib/payments/payment-lifecycle-view";
import { stringingCheckoutCheckReason, stringingCheckoutLabel } from "@/app/services/apply/_components/stringing-payment-copy";
import ApplicationNiceCheckoutButton, { CompletedNiceSubmission } from "@/app/services/apply/_components/ApplicationNiceCheckoutButton";
import { getStringingNiceCheckoutView } from "@/lib/payments/nice/stringing-checkout-view";
import { getNiceStringingPaymentLabel, needsStringingNicePaymentCheck } from "@/lib/payments/nice/stringing-payment-policy";
import { normalizeCollection } from "@/app/features/stringing-applications/lib/collection";
import {
  getStringingAddressReadLabels,
  withAddressValue,
  withPostalValue,
} from "@/app/features/stringing-applications/lib/fulfillment-labels";
import BackButtonGuard from "@/app/services/_components/BackButtonGuard";
import SiteContainer from "@/components/layout/SiteContainer";
import LoginGate from "@/components/system/LoginGate";
import { SemanticBadge as Badge } from "@/components/badges/SemanticBadge";
import { Button } from "@/components/ui/button";
import {
  verifyAccessToken,
  verifyApplicationAccessToken,
  hasGuestOrderAccess,
  verifyOrderAccessToken,
} from "@/lib/auth.utils";
import { bankLabelMap, racketBrandLabel } from "@/lib/constants";
import { hasGuestRentalCookieAccess } from "@/lib/auth/guest-resource-access.server";
import clientPromise from "@/lib/mongodb";
import { formatKoreanPhone } from "@/lib/phone";
import { CheckCircle, FileText } from "lucide-react";
import { isStringingCanceledStatus } from "@/lib/status/flow-status";
import type { ReactNode } from "react";
import { ObjectId, type Document } from "mongodb";
import { cookies } from "next/headers";
import Link from "next/link";
import RacketCareSuccessFeedback from "@/app/checkout/success/_components/RacketCareSuccessFeedback";
import { notFound } from "next/navigation";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "교체서비스 신청 결과",
};

interface Props {
  searchParams: Promise<{
    applicationId?: string;
  }>;
}

function ResultField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1">
      <dt className="text-ui-body-sm text-muted-foreground">{label}</dt>
      <dd className="break-words [overflow-wrap:anywhere] font-ui-medium">{children}</dd>
    </div>
  );
}

function isValidObjectId(id: string | undefined): boolean {
  return typeof id === "string" && /^[a-fA-F0-9]{24}$/.test(id);
}

// verifyAccessToken은 throw 가능 → 안전하게 null 처리(500 방지)
function safeVerifyAccessToken(token?: string) {
  if (!token) return null;
  try {
    return verifyAccessToken(token);
  } catch {
    return null;
  }
}

function safeVerifyOrderAccessToken(token?: string) {
  if (!token) return null;
  try {
    return verifyOrderAccessToken(token);
  } catch {
    return null;
  }
}

function safeVerifyApplicationAccessToken(token?: string) {
  if (!token) return null;
  try {
    return verifyApplicationAccessToken(token) as {
      applicationId?: string;
    } | null;
  } catch {
    return null;
  }
}

// 시간 2자리 포맷
const pad2 = (n: number) => String(n).padStart(2, "0");

// 방문 예약 일시를 "YYYY-MM-DD HH:mm ~ HH:mm (n슬롯 / 총 m분)" 형태로
function formatVisitTimeRange(
  preferredDate?: string,
  preferredTime?: string,
  durationMinutes?: number | null,
  slotCount?: number | null,
): string {
  if (!preferredDate || !preferredTime) {
    return "예약 일시 미입력";
  }

  const [hh, mm] = preferredTime.split(":");
  const h = Number(hh);
  const m = Number(mm);

  if (!Number.isFinite(h) || !Number.isFinite(m) || !durationMinutes || durationMinutes <= 0) {
    return `${preferredDate} ${preferredTime}`;
  }

  const startTotal = h * 60 + m;
  const endTotal = startTotal + durationMinutes;

  const endH = Math.floor(endTotal / 60) % 24;
  const endM = endTotal % 60;
  const endTimeStr = `${pad2(endH)}:${pad2(endM)}`;

  const baseRange = `${preferredDate} ${preferredTime} ~ ${endTimeStr}`;

  if (slotCount && slotCount > 0) {
    return `${baseRange} (${slotCount}슬롯 / 총 ${durationMinutes}분)`;
  }
  return `${baseRange} (총 ${durationMinutes}분)`;
}

export default async function StringServiceSuccessPage(props: Props) {
  const searchParams = await props.searchParams;
  const applicationId = searchParams.applicationId;

  if (!isValidObjectId(applicationId)) return notFound();

  // 비회원 주문/신청 차단 모드면, success 페이지도 로그인 필수로 막는다.
  // (applicationId/orderId/rentalId만으로 신청서/주문 정보가 렌더링되는 것을 DB 조회 전에 차단)
  const guestOrderMode = (
    process.env.GUEST_ORDER_MODE ??
    process.env.NEXT_PUBLIC_GUEST_ORDER_MODE ??
    "legacy"
  ).trim();
  const allowGuestCheckout = guestOrderMode === "on";
  if (!allowGuestCheckout) {
    const token = (await cookies()).get("accessToken")?.value;
    const payload = safeVerifyAccessToken(token);
    if (!payload?.sub) {
      const qs = new URLSearchParams();
      qs.set("applicationId", String(applicationId));
      const next = `/services/success?${qs.toString()}`;
      return <LoginGate next={next} variant="checkout" />;
    }
  }

  const client = await clientPromise;

  /**
   * 배포 환경에서 기본 DB 선택이 꼬일 수 있으므로
   * MONGODB_DB가 있으면 명시적으로 그 DB를 사용합니다.
   */
  const dbName = process.env.MONGODB_DB?.trim();
  const db = dbName ? client.db(dbName) : client.db();

  const application = await db.collection("stringing_applications").findOne({
    _id: new ObjectId(applicationId),
  });

  // applicationId는 유효하지만, 실제 문서가 없으면 404 처리
  if (!application) return notFound();

  const cookieStore = await cookies();
  const accessPayload = safeVerifyAccessToken(cookieStore.get("accessToken")?.value);
  const orderAccessPayload = safeVerifyOrderAccessToken(cookieStore.get("orderAccessToken")?.value);
  const applicationAccessPayload = safeVerifyApplicationAccessToken(
    cookieStore.get("applicationAccessToken")?.value,
  );

  const ownerUserId = application.userId ? String(application.userId) : null;
  const ownerOrderId = application.orderId ? String(application.orderId) : null;
  const ownerRentalId = application.rentalId ? String(application.rentalId) : null;
  const ownerApplicationId = String(application._id);

  const isMemberOwner = !!(accessPayload?.sub && ownerUserId && accessPayload.sub === ownerUserId);
  const isGuestOrderOwner = !!(
    ownerOrderId && hasGuestOrderAccess(orderAccessPayload, ownerOrderId)
  );
  const isGuestRentalOwner = !!(
    ownerRentalId && hasGuestRentalCookieAccess(cookieStore, ownerRentalId)
  );
  const isApplicationTokenOwner = !ownerUserId && !ownerOrderId && !ownerRentalId &&
    applicationAccessPayload?.applicationId === ownerApplicationId;

  if (!isMemberOwner && !isGuestOrderOwner && !isGuestRentalOwner && !isApplicationTokenOwner)
    return notFound();

  /**
   * 중첩 필드 방어
   * - stringDetails / shippingInfo 가 없거나
   * - 예전 문서 shape 가 달라도
   * 페이지가 죽지 않게 기본값을 만듭니다.
   */
  const stringDetails =
    application.stringDetails && typeof application.stringDetails === "object"
      ? application.stringDetails
      : {};

  const shippingInfo =
    application.shippingInfo && typeof application.shippingInfo === "object"
      ? application.shippingInfo
      : {};

  /**
   * createdAt 이 비어 있거나 이상한 값이어도
   * 화면에서 안전하게 표시하기 위한 라벨입니다.
   */
  const createdAtDate = application.createdAt ? new Date(application.createdAt) : null;
  const createdAtLabel =
    createdAtDate && !Number.isNaN(createdAtDate.getTime())
      ? createdAtDate.toLocaleDateString("ko-KR")
      : "-";

  // 수거 방식 표준화
  const rawMethod = shippingInfo?.collectionMethod ?? application?.collectionMethod ?? null; // (레거시 대비)
  const cm = normalizeCollection(typeof rawMethod === "string" ? rawMethod : "self_ship"); // 'visit' | 'self_ship' | 'courier_pickup'
  const isVisit = cm === "visit";
  const isSelfShip = cm === "self_ship";
  const isCourierPickup = cm === "courier_pickup";

  const shippingReadLabels = getStringingAddressReadLabels(cm);
  const shippingSectionTitle = shippingReadLabels.sectionTitle;
  const shippingPrimaryLabel = shippingReadLabels.primaryLabel;
  const shippingPrimaryValue = withAddressValue(cm, shippingInfo?.address);
  const shippingSecondaryLabel = shippingReadLabels.secondaryLabel;
  const shippingSecondaryValue = withPostalValue(cm, shippingInfo?.postalCode);

  // 방문 예약 희망 일시 라벨
  const visitTimeLabel = isVisit
    ? formatVisitTimeRange(
        stringDetails?.preferredDate,
        stringDetails?.preferredTime,
        (application as any)?.visitDurationMinutes ?? null,
        (application as any)?.visitSlotCount ?? null,
      )
    : "예약 불필요";

  // 패키지 정보 조회
  let appliedPass: any = null;
  if (application?.packageApplied && application?.packagePassId) {
    try {
      appliedPass = await db
        .collection("service_passes")
        .findOne(
          { _id: new ObjectId(application.packagePassId) },
          { projection: { remainingCount: 1, packageSize: 1, expiresAt: 1 } },
        );
    } catch {}
  }

  // 여러 개 선택/커스텀 이름까지 합쳐 표시용 이름 랜더
  const stringTypes: string[] = Array.isArray(stringDetails?.stringTypes)
    ? stringDetails.stringTypes
    : [];

  const productIds = stringTypes
    .filter((id: string) => id && id !== "custom" && ObjectId.isValid(id))
    .map((id: string) => new ObjectId(id));
  const expectedRacketCareProductIds = productIds.map((id) => id.toString());

  let stringNames: string[] = [];

  // products 컬렉션에서 name만
  if (productIds.length) {
    const prods = await db
      .collection("products")
      .find({ _id: { $in: productIds } }, { projection: { name: 1 } })
      .toArray();

    stringNames = prods.map((p: any) => p.name).filter(Boolean);
  }

  // 커스텀 이름이 포함되어 있다면 맨 앞에 붙임
  if (stringTypes.includes("custom") && stringDetails?.customStringName) {
    stringNames.unshift(String(stringDetails.customStringName));
  }

  // 최종 표시 문자열 (여러 개면 " + "로 연결)
  const stringDisplay = stringNames.join(" + ") || "-";

  const racketLines = Array.isArray(stringDetails?.lines)
    ? stringDetails.lines
    : Array.isArray(stringDetails?.racketLines)
      ? stringDetails.racketLines
      : [];

  const paymentSource = typeof application.paymentSource === "string" ? application.paymentSource.trim() : "";
  const hasLinkedPayment = Boolean(ownerOrderId || ownerRentalId || /^(order|rental):/.test(paymentSource));
  const canReadParent = (kind: "order" | "rental", id: string | null, otherId: string | null): id is string =>
    Boolean(id && !otherId && ObjectId.isValid(id) && (!paymentSource || paymentSource === `${kind}:${id}`));
  const ownsParent = (record: Document) => ownerUserId
    ? String(record.userId ?? "") === ownerUserId
    : record.userId === null || (record.userId === undefined && Boolean(record.guestInfo));

  const orderRecord = canReadParent("order", ownerOrderId, ownerRentalId)
    ? await db.collection("orders").findOne({ _id: new ObjectId(ownerOrderId) }).catch(() => null)
    : null;
  const order = orderRecord && ownsParent(orderRecord) ? orderRecord : null;
  const orderHasRacket =
    Array.isArray((order as any)?.items) &&
    (order as any).items.some((it: any) =>
      ["racket", "used_racket"].includes(String(it?.kind ?? "")),
    );
  const inboundRequired =
    typeof (application as any)?.inboundRequired === "boolean"
      ? Boolean((application as any).inboundRequired)
      : application.rentalId
        ? false
        : application.orderId
          ? !orderHasRacket
          : true;
  const needsInboundTracking =
    typeof (application as any)?.needsInboundTracking === "boolean"
      ? Boolean((application as any).needsInboundTracking)
      : inboundRequired && cm === "self_ship";
  const hasTracking = Boolean(
    (application as any)?.shippingInfo?.selfShip?.trackingNo ||
    (application as any)?.shippingInfo?.selfShip?.trackingNumber ||
    (application as any)?.shippingInfo?.selfShip?.invoiceNumber ||
    (application as any)?.shippingInfo?.trackingNo ||
    (application as any)?.shippingInfo?.trackingNumber,
  );

  // 합계 계산 유틸
  const sumBy = (items: any[], pred: (it: any) => boolean) =>
    (items ?? [])
      .filter(pred)
      .reduce((acc, it) => acc + Number(it.price ?? 0) * Number(it.quantity ?? 1), 0);

  const racketSubtotal = order?.items
    ? sumBy(order.items, (it) => ["racket", "used_racket"].includes(it.kind))
    : 0;
  const stringSubtotal = order?.items
    ? sumBy(order.items, (it) => !["racket", "used_racket"].includes(it.kind))
    : 0;

  // 교체비(신청서 기준) — 패키지면 0
  const serviceSubtotal = application.packageApplied ? 0 : Number(application.totalPrice ?? 0);

  const combinedTotal = order ? racketSubtotal + stringSubtotal + serviceSubtotal : serviceSubtotal;

  // (대여 기반 신청서) rentalId가 있으면 대여 주문을 조회해서
  // 결제 요약을 '대여 결제 완료 금액' 기준으로 표시한다.
  const rentalRecord = canReadParent("rental", ownerRentalId, ownerOrderId)
    ? await db.collection("rental_orders").findOne({ _id: new ObjectId(ownerRentalId) }).catch(() => null)
    : null;
  const rental = rentalRecord && ownsParent(rentalRecord) ? rentalRecord : null;

  const rentalDeposit = rental ? Number(rental.amount?.deposit ?? 0) : 0;
  const rentalFee = rental ? Number(rental.amount?.fee ?? 0) : 0;
  const rentalStringPrice = rental ? Number(rental.amount?.stringPrice ?? 0) : 0;
  const rentalStringingFee = rental ? Number(rental.amount?.stringingFee ?? 0) : 0;
  const rentalTotal = rental
    ? Number(
        rental.amount?.total ?? rentalDeposit + rentalFee + rentalStringPrice + rentalStringingFee,
      )
    : 0;

  const displayTotal = rental ? rentalTotal : Number(order ? combinedTotal : serviceSubtotal);

  const parentRecord = rental ?? order;
  const bankRecord = hasLinkedPayment ? parentRecord : application;
  const bankKey = bankRecord?.payment?.bank ?? bankRecord?.paymentInfo?.bank ??
    (!hasLinkedPayment ? shippingInfo?.bank : null);
  const depositor = bankRecord?.payment?.depositor ?? bankRecord?.paymentInfo?.depositor ??
    (!hasLinkedPayment ? shippingInfo?.depositor : null);
  const bankInfo = bankKey ? (bankLabelMap as any)[bankKey] : null;
  const depositDate = hasLinkedPayment && parentRecord?.createdAt
    ? new Date(parentRecord.createdAt)
    : hasLinkedPayment ? null : createdAtDate;
  const depositDateLabel = depositDate && Number.isFinite(depositDate.getTime())
    ? depositDate.toLocaleDateString("ko-KR") : null;
  const isNicePayment =
    (application as any)?.paymentInfo?.provider === "nicepay" ||
    (application as any)?.paymentMethod === "nicepay";
  const needsStandaloneCardPaymentCheck = needsStringingNicePaymentCheck(application);
  const isNicePaymentConfirmed = isNicePayment && application.servicePaid === true &&
    application.paymentStatus === "결제완료" && !!application.paymentInfo?.approvedAt &&
    !!application.paymentInfo?.tid &&
    (!application.paymentInfo?.niceSync?.pgStatus || application.paymentInfo.niceSync.pgStatus === "paid") &&
    !needsStandaloneCardPaymentCheck;
  const isCanceledStandaloneCard = needsStandaloneCardPaymentCheck && application.status === "취소";
  const niceCheckout = await getStringingNiceCheckoutView(db, application);
  // 대여 신청의 무통장입금 대기는 부모 거래의 pending 상태에 기록된다.
  const rentalBankPending = rental?.status === "pending" && rental.payment?.method === "bank_transfer" &&
    !rental.paymentStatus && !rental.paymentInfo?.status && !rental.paidAt;
  const parent: PaymentLifecycleInput["parent"] = rental
    ? { kind: "rental", record: rentalBankPending ? { ...rental, paymentStatus: "입금대기" } : rental }
    : order ? { kind: orderHasRacket ? "racket_stringing_order" : "product_stringing_order", record: order } : undefined;
  const paymentLifecycleView = resolvePaymentLifecycle({
    kind: "stringing",
    record: hasLinkedPayment ? { ...application, userId: ownerUserId } : application,
    stringingCheckout: niceCheckout,
    parent,
  }, new Date());
  const nicePaymentLabel = stringingCheckoutLabel(niceCheckout?.state) ?? getNiceStringingPaymentLabel(application);
  const canContinueNicePayment = niceCheckout?.state === "available" || niceCheckout?.state === "visit_required";

  const applicationFlowHref = `/mypage?tab=orders&flowType=application&flowId=${encodeURIComponent(String(application._id))}&from=orders`;
  const orderFlowHref = order?._id
    ? `/mypage?tab=orders&flowType=order&flowId=${encodeURIComponent(String(order._id))}&from=orders&focus=stringing`
    : applicationFlowHref;
  const rentalFlowHref = rental?._id
    ? `/mypage?tab=orders&flowType=rental&flowId=${encodeURIComponent(String(rental._id))}&from=orders&focus=stringing`
    : applicationFlowHref;
  const isOrderBasedApplication = Boolean(order);
  const isRentalBasedApplication = Boolean(rental);
  const mypageFlowHref = isRentalBasedApplication
    ? rentalFlowHref
    : isOrderBasedApplication
      ? orderFlowHref
      : applicationFlowHref;
  const shippingRegisterHref = `/services/applications/${applicationId}/shipping?return=${encodeURIComponent(mypageFlowHref)}`;
  const progressGuide = (() => {
    if (isRentalBasedApplication) {
      return {
        status: "대여 라켓 준비 중",
        todo: "사용자가 별도로 라켓을 발송하지 않아도 됩니다.",
        next: "매장에서 대여 라켓에 스트링을 장착해 준비합니다.",
        primaryLabel: "마이페이지 > 주문/신청 내역 확인",
        primaryHref: mypageFlowHref,
      };
    }
    if (isOrderBasedApplication && inboundRequired === false) {
      return {
        status: "매장 작업 대기",
        todo: "사용자가 별도로 라켓을 발송하지 않아도 됩니다.",
        next: "매장에서 구매한 라켓에 스트링을 장착해 준비합니다.",
        primaryLabel: "마이페이지 > 주문/신청 내역 확인",
        primaryHref: mypageFlowHref,
      };
    }
    if (needsInboundTracking && !hasTracking) {
      return {
        status: "접수 완료",
        todo: "보유 라켓을 매장으로 보내고 라켓 발송 운송장을 등록해주세요.",
        next: "매장에서 입고 확인 후 교체 작업을 진행합니다.",
        primaryLabel: "라켓 발송 운송장 등록하기",
        primaryHref: shippingRegisterHref,
      };
    }
    if (needsInboundTracking && hasTracking) {
      return {
        status: "매장 입고 확인 중",
        todo: "등록한 운송장 기준으로 매장 도착 확인을 기다려주세요.",
        next: "매장에서 입고 확인 후 교체 작업을 진행합니다.",
        primaryLabel: "마이페이지 > 주문/신청 내역 확인",
        primaryHref: mypageFlowHref,
      };
    }
    if (isVisit) {
      return {
        status: "방문 접수 완료",
        todo: "예약/희망 일시에 맞춰 매장 방문을 준비해주세요.",
        next: "매장에서 방문 접수 후 교체 작업을 진행합니다.",
        primaryLabel: "마이페이지 > 주문/신청 내역 확인",
        primaryHref: mypageFlowHref,
      };
    }
    return {
      status: "접수 완료",
      todo: "현재 추가로 진행할 작업은 없습니다.",
      next: "매장에서 신청 내용을 확인한 뒤 다음 진행 상태를 안내합니다.",
      primaryLabel: "마이페이지 > 주문/신청 내역 확인",
      primaryHref: mypageFlowHref,
    };
  })();

  const paymentState = paymentLifecycleView.paymentState;
  const applicationCanceled = isCanceledStandaloneCard || isStringingCanceledStatus(application.status);
  const canceled = applicationCanceled || niceCheckout?.state === "canceled" || paymentState === "canceled";
  const refunded = paymentState === "refunded" || paymentState === "partial_cancel";
  const cardCanContinue = !canceled && !refunded && !hasLinkedPayment && !application.packageApplied && isNicePayment &&
    !isNicePaymentConfirmed && application.status !== "취소" && canContinueNicePayment;
  const cardNeedsReview = !canceled && !refunded && !isNicePaymentConfirmed &&
    (isNicePayment || needsStandaloneCardPaymentCheck) && !cardCanContinue;
  const depositAmount = paymentLifecycleView.amount;
  const bankAwaitingPayment = !canceled && !application.packageApplied && !isNicePayment && Boolean(bankInfo) &&
    paymentState === "transfer" && depositAmount !== null && depositAmount > 0;
  const paymentNeedsReview = !canceled && !refunded && !cardCanContinue && !bankAwaitingPayment &&
    (cardNeedsReview || paymentState === "checking" || paymentState === "transfer" ||
      (hasLinkedPayment && paymentState !== "paid" && paymentState !== "not_applicable"));
  const resultTitle = applicationCanceled ? "신청이 취소되었습니다"
    : canceled ? "결제가 취소되었습니다"
      : refunded || paymentNeedsReview || cardCanContinue || bankAwaitingPayment ? "신청서가 저장되었습니다"
        : "신청이 완료되었습니다";
  const statusLabel = canceled ? (applicationCanceled ? "신청 취소" : "결제 취소")
    : refunded ? (paymentState === "refunded" ? "환불 완료" : "부분 취소")
      : paymentNeedsReview ? (niceCheckout?.state === "checking" ? "승인 결과 확인 중" : "결제 확인 필요")
        : isNicePaymentConfirmed ? "카드/간편결제 완료"
          : cardCanContinue ? (nicePaymentLabel ?? "카드 결제 대기")
            : bankAwaitingPayment ? "입금 대기"
              : !hasLinkedPayment && paymentState === "paid" && !isNicePayment ? "결제 완료"
                : application.packageApplied ? "패키지 적용"
                : rental ? "대여 연계" : order ? "구매 연계" : progressGuide.status;
  const showFulfillmentGuide = !canceled && !refunded && !paymentNeedsReview && !cardCanContinue && !bankAwaitingPayment;
  const trackingAction = showFulfillmentGuide && !needsStandaloneCardPaymentCheck && needsInboundTracking && !hasTracking;
  const sectionClass = "min-w-0 space-y-4 rounded-panel border border-border bg-card p-4 bp-sm:p-6";
  const headingClass = "text-ui-section-title font-ui-medium";

  return (
    <>
      <BackButtonGuard />
      <SiteContainer className="py-6 bp-md:py-10">
        <div className="mx-auto grid max-w-5xl gap-5 bp-md:gap-6">
          <div data-cy="service-success-summary-card" className="grid gap-5 bp-md:gap-6">
            <header className="space-y-4">
              <div className="flex flex-wrap items-start gap-3 bp-sm:items-center">
                <span className={`grid size-10 shrink-0 place-items-center rounded-control ${isNicePaymentConfirmed && showFulfillmentGuide ? "bg-success/10 text-success" : "bg-muted text-foreground"}`}>
                  {isNicePaymentConfirmed && showFulfillmentGuide ? <CheckCircle className="size-5" aria-hidden="true" /> : <FileText className="size-5" aria-hidden="true" />}
                </span>
                <div className="min-w-0 space-y-2">
                  <h1 className="text-ui-page-title font-ui-medium">{resultTitle}</h1>
                  <Badge variant={canceled || refunded ? "neutral" : paymentNeedsReview ? "warning" : isNicePaymentConfirmed ? "success" : "info"} wrap="normal">
                    {statusLabel}
                  </Badge>
                </div>
              </div>
              <dl className="grid gap-3 border-t border-border pt-3 bp-sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div data-cy="service-success-amount-card">
                  <ResultField label="신청일">{createdAtLabel}</ResultField>
                </div>
                <ResultField label="신청번호">
                  <span className="font-mono">{String(application._id)}</span>
                </ResultField>
              </dl>
            </header>

            <section aria-labelledby="service-next-title" className={sectionClass}>
              <div className="space-y-2">
                <h2 id="service-next-title" className={headingClass}>
                  {canceled || refunded ? "결제 내역 확인"
                    : paymentNeedsReview ? (niceCheckout?.state === "checking" ? "결제 결과를 확인 중입니다" : "결제 결과 확인이 필요합니다")
                      : cardCanContinue ? (niceCheckout?.state === "visit_required" ? "방문 시간을 다시 선택해 주세요" : "카드/간편결제를 진행해 주세요")
                        : bankAwaitingPayment ? "무통장 입금 안내" : "다음 단계"}
                </h2>
                {canceled || refunded ? (
                  <p className="text-ui-body-sm text-muted-foreground">신청 내역에서 취소 및 환불 상태를 확인해 주세요.</p>
                ) : paymentNeedsReview ? (
                  <div className="space-y-1 text-ui-body-sm text-muted-foreground">
                    <p>{cardNeedsReview && niceCheckout ? stringingCheckoutCheckReason(niceCheckout) : "신청 내역에서 결제 상태와 다음 안내를 확인해 주세요."}</p>
                    <p>결제 결과를 확인할 때까지 같은 신청을 다시 결제하지 마세요. 추가 입금도 하지 마세요.</p>
                  </div>
                ) : cardCanContinue && niceCheckout?.state === "visit_required" ? (
                  <p className="text-ui-body-sm text-muted-foreground">새 방문 시간을 저장한 뒤 결제를 이어갈 수 있습니다.</p>
                ) : showFulfillmentGuide ? (
                  <div className="space-y-1 text-ui-body-sm">
                    {isNicePaymentConfirmed && <p>카드/간편결제가 정상 승인되었습니다. 추가 입금은 필요하지 않습니다.</p>}
                    <p>{progressGuide.todo}</p>
                    <p className="text-muted-foreground">{progressGuide.next}</p>
                  </div>
                ) : null}
              </div>

              {application.packageApplied ? null : isNicePayment ? (
                isNicePaymentConfirmed || application.status === "취소" ? (
                  <CompletedNiceSubmission applicationId={ownerApplicationId} owner={ownerUserId ? `member:${ownerUserId}` : "guest"} />
                ) : cardCanContinue && niceCheckout ? (
                  <div className="space-y-3">
                    {niceCheckout.paymentDeadline ? <PaymentDeadline {...niceCheckout.paymentDeadline} /> : null}
                    <div className="bp-sm:flex bp-sm:justify-end">
                      <ApplicationNiceCheckoutButton key={ownerApplicationId} applicationId={ownerApplicationId} payableAmount={application.totalPrice}
                        readyAttemptId={niceCheckout.readyAttemptId} visit={niceCheckout.visit} visitChangeRequired={niceCheckout.state === "visit_required"} />
                    </div>
                  </div>
                ) : null
              ) : bankAwaitingPayment ? (
                <div className="space-y-3 text-ui-body-sm">
                  <p className="text-muted-foreground">아래 계좌로 입금해 주세요. 입금을 확인하면 결제 상태가 갱신됩니다.</p>
                  <dl className="grid gap-3 rounded-control bg-muted/40 p-3 bp-sm:grid-cols-2">
                    <ResultField label="은행">{bankInfo.label}</ResultField>
                    <ResultField label="계좌번호"><span className="font-mono">{bankInfo.account}</span></ResultField>
                    <ResultField label="예금주">{bankInfo.holder}</ResultField>
                    <ResultField label="입금 금액">{depositAmount?.toLocaleString()}원</ResultField>
                    {depositor && <ResultField label="입금자명">{String(depositor)}</ResultField>}
                  </dl>
                  {depositDateLabel && <p className="text-warning">입금 기한 {depositDateLabel} 23:59까지</p>}
                </div>
              ) : null}

              <div className="flex flex-col gap-2 bp-sm:flex-row bp-sm:flex-wrap bp-sm:justify-end">
                {trackingAction && (
                  <Button asChild variant="highlight" size="lg" wrap="responsive">
                    <Link href={progressGuide.primaryHref}>{progressGuide.primaryLabel}</Link>
                  </Button>
                )}
                <Button asChild variant={trackingAction || cardCanContinue ? "outline" : "highlight"} size="lg" wrap="responsive">
                  <Link data-cy="service-success-application-link" href={mypageFlowHref}>주문/신청 내역 보기</Link>
                </Button>
                {(paymentNeedsReview || trackingAction) && (
                  <Button asChild variant="outline" size="lg" wrap="responsive"><Link href="/support">고객센터 문의</Link></Button>
                )}
              </div>
            </section>
          </div>

          <RacketCareSuccessFeedback enabled={expectedRacketCareProductIds.length > 0} expectedProductIds={expectedRacketCareProductIds}
            title={!showFulfillmentGuide ? "라켓 케어" : undefined} />

          <section aria-labelledby="service-payment-title" className={sectionClass}>
            <h2 id="service-payment-title" className={headingClass}>신청 및 결제 요약</h2>
            <div data-cy="service-success-collection-card" className="grid gap-4 bp-md:grid-cols-2">
              {cardCanContinue ? (
                <div className="[&_dl>div:first-child>dd]:text-ui-page-title">
                  <PaymentLifecycleSummary view={paymentLifecycleView} />
                </div>
              ) : (
                <dl className="space-y-3 rounded-control bg-muted/40 p-4">
                  <div>
                    <dt className="text-ui-body-sm text-muted-foreground">
                      {rental || order ? "합계" : "서비스 금액"}
                    </dt>
                    <dd className="break-words [overflow-wrap:anywhere] text-ui-page-title font-ui-medium tabular-nums">
                      {Number(displayTotal).toLocaleString()}원
                    </dd>
                  </div>
                  {(!rental && !order) && (application.packageApplied || isNicePayment || bankInfo) && (
                    <ResultField label="결제수단">{application.packageApplied ? "교체 패키지" : isNicePayment ? "카드/간편결제" : "무통장입금"}</ResultField>
                  )}
                </dl>
              )}
              <dl className="grid content-start gap-3 bp-sm:grid-cols-2">
                <ResultField label="수령·접수 방식">{shippingSectionTitle}</ResultField>
                <ResultField label="작업 수">{racketLines.length}자루</ResultField>
                {isVisit && <ResultField label="방문 희망 일시">{visitTimeLabel}</ResultField>}
              </dl>
            </div>
          </section>

          {(rental || order) && (
            <section className={sectionClass}>
              <h2 className={headingClass}>{rental ? "대여 정보" : "구매 정보"}</h2>
              <dl className="grid gap-4 bp-sm:grid-cols-2">
                <ResultField label={rental ? "대여 번호" : "주문 번호"}>
                  <span className="font-mono">{String(rental?._id ?? order?._id)}</span>
                </ResultField>
                {rental ? (
                  <>
                    <ResultField label="대여 라켓">
                      {rental.brand ? `${racketBrandLabel(rental.brand)} ${rental.model ?? ""}` : "라켓 정보 없음"}
                      <span className="ml-2 text-muted-foreground">대여 {Number(rental.days ?? 0)}일</span>
                    </ResultField>
                    <ResultField label="대여료">{rentalFee.toLocaleString()}원</ResultField>
                    <ResultField label="보증금">{rentalDeposit.toLocaleString()}원</ResultField>
                    <ResultField label="스트링 상품">{rentalStringPrice.toLocaleString()}원</ResultField>
                    <ResultField label="교체서비스">{rentalStringingFee.toLocaleString()}원</ResultField>
                  </>
                ) : (
                  <>
                    <ResultField label="라켓">{racketSubtotal.toLocaleString()}원</ResultField>
                    <ResultField label="스트링">{stringSubtotal.toLocaleString()}원</ResultField>
                    <ResultField label="교체서비스">{serviceSubtotal.toLocaleString()}원</ResultField>
                  </>
                )}
              </dl>
              {rental && <p className="text-ui-body-sm text-muted-foreground">반납 완료 후 보증금을 환불합니다. 연체 또는 파손 시 차감될 수 있습니다.</p>}
            </section>
          )}

          {application.packageApplied && (
            <section className={sectionClass}>
              <h2 className={headingClass}>패키지 적용 정보</h2>
              <p className="text-ui-body-sm">패키지로 교체비 0원이 적용되어 교체비 입금이 필요하지 않습니다.</p>
              <dl className="grid gap-3 bp-sm:grid-cols-2">
                {appliedPass?.packageSize && (
                  <ResultField label="사용 횟수">총 {appliedPass.packageSize}회 중 {Math.max(0, Number(appliedPass.packageSize) - Number(appliedPass.remainingCount))}회 사용</ResultField>
                )}
                <ResultField label="잔여 횟수">{appliedPass?.remainingCount ?? "-"}회</ResultField>
                <ResultField label="만료일">{appliedPass?.expiresAt ? new Date(appliedPass.expiresAt).toLocaleDateString("ko-KR") : "-"}</ResultField>
              </dl>
            </section>
          )}

          <div className="grid gap-5 bp-md:grid-cols-2 bp-md:gap-6">
            <section className={sectionClass}>
              <h2 className={headingClass}>신청자 정보</h2>
              <dl className="grid gap-3">
                <ResultField label="이름">{application.name}</ResultField>
                <ResultField label="이메일">{application.email}</ResultField>
                <ResultField label="연락처">{formatKoreanPhone(application.phone) || application.phone}</ResultField>
              </dl>
            </section>
            <section className={sectionClass}>
              <h2 className={headingClass}>{shippingSectionTitle}</h2>
              <dl className="grid gap-3">
                <ResultField label={shippingPrimaryLabel}>
                  {shippingPrimaryValue}
                  {!isVisit && shippingInfo?.addressDetail && <span className="mt-1 block">{shippingInfo.addressDetail}</span>}
                </ResultField>
                <ResultField label={shippingSecondaryLabel}>{shippingSecondaryValue}</ResultField>
              </dl>
            </section>
          </div>

          {racketLines.length > 0 && (
            <section className={sectionClass}>
              <h2 className={headingClass}>라켓·스트링별 작업 정보</h2>
              <ul className="grid gap-3 bp-md:grid-cols-2">
                {racketLines.map((line: any, idx: number) => (
                  <li key={line.id ?? idx} className="min-w-0 space-y-3 rounded-control bg-muted/40 p-3">
                    <h3 className="break-words [overflow-wrap:anywhere] font-ui-medium">라켓 {line.racketType || line.racketLabel || `${idx + 1}번`}</h3>
                    <dl className="grid gap-2 text-ui-body-sm">
                      <ResultField label="스트링">{line.stringName || "스트링명 미입력"}</ResultField>
                      {(line.tensionMain || line.tensionCross) && (
                        <ResultField label="텐션">
                          메인 {line.tensionMain ? `${line.tensionMain}LB` : "-"} / 크로스 {line.tensionCross ? `${line.tensionCross}LB` : "-"}
                        </ResultField>
                      )}
                      {typeof line.mountingFee === "number" && <ResultField label="장착비">{line.mountingFee.toLocaleString("ko-KR")}원</ResultField>}
                      {line.note && <ResultField label="메모"><span className="whitespace-pre-wrap">{line.note}</span></ResultField>}
                    </dl>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {stringDetails?.requirements && (
            <section className={sectionClass}>
              <h2 className={headingClass}>추가 요청사항</h2>
              <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{String(stringDetails.requirements)}</p>
            </section>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-ui-body-sm">
            {!paymentNeedsReview && !trackingAction && (
              <p className="text-muted-foreground">문의 사항은 <Link href="/support" className="underline underline-offset-2">고객센터</Link>로 연락해 주세요.</p>
            )}
            <Button asChild variant="outline" className="ml-auto"><Link href="/">홈으로 돌아가기</Link></Button>
          </div>
        </div>
      </SiteContainer>
    </>
  );
}
