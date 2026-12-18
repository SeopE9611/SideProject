import { PaymentLifecycleSummary } from "@/components/payments/PaymentLifecycleSummary";
import { resolveOrderPaymentLifecycle } from "@/lib/payments/payment-lifecycle-view";
import { verifiedNicePurchaseForOrder } from "@/lib/payments/nice/purchase-intent";
import { ClearNicePurchaseOnSuccess } from "@/lib/payments/nice/purchase-browser-proof";
import ContinueShoppingButton from "@/app/checkout/_components/ContinueShoppingButton";
import BackButtonGuard from "@/app/checkout/success/_components/BackButtonGuard";
import ClearCartOnMount from "@/app/checkout/success/_components/ClearCartOnMount";
import RacketCareSuccessFeedback from "@/app/checkout/success/_components/RacketCareSuccessFeedback";
import SetGuestOrderToken from "@/app/checkout/success/_components/SetGuestOrderToken";
import SiteContainer from "@/components/layout/SiteContainer";
import { ResultState } from "@/components/public";
import LoginGate from "@/components/system/LoginGate";
import { Button } from "@/components/ui/button";
import { CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { hasGuestOrderAccess, verifyAccessToken, verifyOrderAccessToken } from "@/lib/auth.utils";
import { buildCheckoutSuccessLinks } from "@/lib/checkout-success-links";
import { bankLabelMap } from "@/lib/constants";
import { formatGaugeLabel } from "@/lib/formatGaugeLabel";
import clientPromise from "@/lib/mongodb";
import {
  getOrderDeliveryInfoTitle,
  isVisitPickupOrder,
  shouldShowDeliveryOnlyFields,
} from "@/lib/order-shipping";
import { getPaymentDisplaySummary } from "@/lib/payments/payment-display";
import { formatKoreanPhone } from "@/lib/phone";
import { getCommonPaymentStatusLabel } from "@/lib/status-labels/base";
import {
  ArrowRight,
  CheckCircle,
  Clock,
  CreditCard,
  MapPin,
  Package,
  Phone,
  Shield,
  Star,
} from "lucide-react";
import { ObjectId } from "mongodb";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "주문 접수 결과",
};

type PopulatedItem = {
  name: string;
  price: number;
  quantity: number;
  selectedGauge?: string;
  selectedColor?: string;
  selectedColorLabel?: string;
  selectedColorHex?: string;
};

type NumericLike = number | string | null | undefined;
type OrderItemIdentifier = ObjectId | string | null;

type OrderItemLike =
  | {
      productId?: OrderItemIdentifier;
      _id?: OrderItemIdentifier;
      name?: string;
      price?: NumericLike;
      quantity?: NumericLike;
      selectedGauge?: string;
      selectedColor?: string;
      selectedColorLabel?: string;
      selectedColorHex?: string;
    }
  | null
  | undefined;

type StringingSummary = {
  lineCount: number;
  stringNames: string[];
  tensionSummary: string | null;
  receptionLabel: string;
  reservationLabel: string | null;
  serviceFeeBefore: number | null;
  serviceFeeAfter: number | null;
  packageInfo: {
    applied: boolean;
    useCount: number;
    passId: string | null;
    passTitle: string | null;
    packageSize: number | null;
    usedCount: number | null;
    remainingCount: number | null;
    redeemedAt: string | null;
  };
};

function getApplicationLines(stringDetails: any): any[] {
  if (Array.isArray(stringDetails?.lines)) return stringDetails.lines;
  if (Array.isArray(stringDetails?.racketLines)) return stringDetails.racketLines;
  return [];
}

function getReceptionLabel(collectionMethod?: string | null): string {
  if (collectionMethod === "visit") return "방문 접수";
  if (collectionMethod === "courier_pickup") return "자가 발송(택배)";
  return "발송 접수";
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

function toErrorLog(error: unknown) {
  const err = error as { name?: unknown; message?: unknown; code?: unknown };
  const name = typeof err?.name === "string" ? err.name : "UnknownError";
  const message = typeof err?.message === "string" ? err.message : "Unknown message";
  const code =
    typeof err?.code === "string" || typeof err?.code === "number" ? String(err.code) : undefined;
  const isMongoTimeout =
    name === "MongoServerSelectionError" ||
    message.includes("Server selection timed out") ||
    message.includes("timed out");
  return { name, message, code, isMongoTimeout };
}

async function runMongoQueryWithDiagnosis<T>(params: {
  route: string;
  orderId: string;
  collection: string;
  action: string;
  run: () => Promise<T>;
}): Promise<T> {
  const { route, orderId, collection, action, run } = params;
  console.info("[mongo][diagnose][db_query_start]", {
    route,
    orderId,
    collection,
    action,
  });
  try {
    const result = await run();
    console.info("[mongo][diagnose][db_query_success]", {
      route,
      orderId,
      collection,
      action,
    });
    return result;
  } catch (error) {
    const errorInfo = toErrorLog(error);
    console.error("[mongo][diagnose][db_query_failed]", {
      route,
      orderId,
      collection,
      action,
      ...errorInfo,
    });
    throw error;
  }
}

export default async function CheckoutSuccessPage({
  searchParams,
}: {
  searchParams: Promise<{ orderId?: string }>;
}) {
  const sp = await searchParams;
  const orderId = sp.orderId;
  const route = "/checkout/success";
  console.info("[mongo][diagnose][route_start]", {
    route,
    orderId: orderId ?? null,
  });
  console.info("[checkout][success][start]", { orderId: orderId ?? null });

  if (!orderId || !ObjectId.isValid(orderId)) return notFound();

  // 비회원/게스트 주문 차단 모드면, success 페이지도 "로그인 필수"로 막는다.
  // (orderId만으로 주문 정보가 렌더링되는 것을 DB 조회 전에 차단)
  const guestOrderMode = (
    process.env.GUEST_ORDER_MODE ??
    process.env.NEXT_PUBLIC_GUEST_ORDER_MODE ??
    "legacy"
  ).trim();
  const allowGuestCheckout = guestOrderMode === "on";
  if (!allowGuestCheckout) {
    const cookieStore = await cookies();
    const token = cookieStore.get("accessToken")?.value;
    const payload = safeVerifyAccessToken(token);
    if (!payload?.sub) {
      const qs = new URLSearchParams();
      qs.set("orderId", orderId);
      const next = `/checkout/success?${qs.toString()}`;
      return <LoginGate next={next} variant="checkout" />;
    }
  }

  try {
    console.info("[checkout][success][fetch_order_start]", { orderId });
    const client = await clientPromise;
    const db = client.db();
    const order = await runMongoQueryWithDiagnosis({
      route,
      orderId,
      collection: "orders",
      action: "findOneById",
      run: () => db.collection("orders").findOne({ _id: new ObjectId(orderId) }),
    });
    console.info("[checkout][success][fetch_order_success]", {
      orderId,
      orderFound: Boolean(order),
    });

    if (!order) return notFound();

    const cookieStore = await cookies();
    const accessPayload = safeVerifyAccessToken(cookieStore.get("accessToken")?.value);
    const orderAccessPayload = safeVerifyOrderAccessToken(
      cookieStore.get("orderAccessToken")?.value,
    );
    const ownerUserId = order.userId ? String(order.userId) : null;

    const isMemberOwner = !!(
      accessPayload?.sub &&
      ownerUserId &&
      accessPayload.sub === ownerUserId
    );
    const isGuestOwner = hasGuestOrderAccess(orderAccessPayload, String(order._id));
    if (!isMemberOwner && !isGuestOwner) return notFound();
    const pgOrderId = order.paymentInfo?.rawSummary?.orderId;
    const purchase = (isMemberOwner || isGuestOwner) && order.paymentInfo?.provider === "nicepay" && typeof pgOrderId === "string"
      ? await verifiedNicePurchaseForOrder(db, {
          flow: "checkout_order", orderId: String(order._id), userId: ownerUserId, pgOrderId,
        }).catch(() => null)
      : null;

    const appParams = new URLSearchParams({ orderId: order._id.toString() });
    const appHref = `/services/apply?${appParams.toString()}`;

    const withStringService = order.shippingInfo?.withStringService === true;
    const orderStringingApplicationId =
      typeof order.stringingApplicationId === "string" && order.stringingApplicationId.trim()
        ? order.stringingApplicationId.trim()
        : null;

    const submittedStatusExclusions = ["draft", "canceled", "cancelled", "취소"];
    const latestSubmittedByOrderApp = withStringService
      ? await runMongoQueryWithDiagnosis({
          route,
          orderId,
          collection: "stringing_applications",
          action: "findLatestSubmittedByOrder",
          run: () =>
            db.collection("stringing_applications").findOne(
              {
                $and: [
                  {
                    $or: [{ orderId: order._id }, { orderId: order._id.toString() }],
                  },
                  { status: { $nin: submittedStatusExclusions } },
                ],
              },
              {
                projection: {
                  _id: 1,
                  inboundRequired: 1,
                  needsInboundTracking: 1,
                  shippingInfo: 1,
                  collectionMethod: 1,
                  status: 1,
                  orderId: 1,
                  rentalId: 1,
                },
                sort: { createdAt: -1, _id: -1 },
              },
            ),
        })
      : null;

    const orderLinkedSubmittedApp =
      withStringService &&
      orderStringingApplicationId &&
      ObjectId.isValid(orderStringingApplicationId)
        ? await runMongoQueryWithDiagnosis({
            route,
            orderId,
            collection: "stringing_applications",
            action: "findLinkedSubmittedByApplicationId",
            run: () =>
              db.collection("stringing_applications").findOne(
                {
                  _id: new ObjectId(orderStringingApplicationId),
                  status: { $nin: submittedStatusExclusions },
                },
                {
                  projection: {
                    _id: 1,
                    inboundRequired: 1,
                    needsInboundTracking: 1,
                    shippingInfo: 1,
                    collectionMethod: 1,
                    status: 1,
                    orderId: 1,
                    rentalId: 1,
                  },
                },
              ),
          })
        : null;

    const representativeStringingApplicationId =
      (orderLinkedSubmittedApp?._id ? String(orderLinkedSubmittedApp._id) : null) ??
      (latestSubmittedByOrderApp?._id ? String(latestSubmittedByOrderApp._id) : null);
    const hasSubmittedApplication = Boolean(representativeStringingApplicationId);

    const { isLoggedIn, orderDetailHref, stringingApplicationHref } = buildCheckoutSuccessLinks({
      accessSub: accessPayload?.sub,
      orderId: order._id.toString(),
      stringingApplicationId: representativeStringingApplicationId,
    });
    const isGuest = !isLoggedIn && (!order.userId || order.guest === true);
    const shouldShowApplyCta = withStringService && !hasSubmittedApplication;
    const isVisitPickup = isVisitPickupOrder(order.shippingInfo);

    // ======= 무통장 입금 여부 계산
    const normalizedPaymentMethod = String(order.paymentInfo?.method ?? "")
      .replace(/\s+/g, "")
      .toLowerCase();

    const normalizedPaymentProvider = String(order.paymentInfo?.provider ?? "")
      .trim()
      .toLowerCase();

    const isOnlinePaymentOrder =
      normalizedPaymentProvider === "tosspayments" ||
      normalizedPaymentProvider === "toss" ||
      normalizedPaymentProvider === "nicepay";

    const successPayableAmount = Number(order.totalPrice ?? 0);
    const isZeroPaymentOrder = Number.isFinite(successPayableAmount) && successPayableAmount <= 0;

    const isBankTransferOrder =
      !isZeroPaymentOrder &&
      !isOnlinePaymentOrder &&
      (normalizedPaymentMethod.includes("무통장") ||
        normalizedPaymentMethod === "bank_transfer" ||
        normalizedPaymentMethod === "bank-transfer" ||
        normalizedPaymentMethod === "manual_bank_transfer");
    // ======= 무통장 입금 여부 계산 끝

    const representativeApp = (orderLinkedSubmittedApp ?? latestSubmittedByOrderApp) as any;
    const orderHasPurchasedRacket = Array.isArray(order.items)
      ? order.items.some((it: any) => ["racket", "used_racket"].includes(String(it?.kind ?? "")))
      : false;
    const inboundRequired =
      typeof representativeApp?.inboundRequired === "boolean"
        ? Boolean(representativeApp.inboundRequired)
        : representativeApp?.rentalId
          ? false
          : representativeApp?.orderId
            ? !orderHasPurchasedRacket
            : withStringService && !isVisitPickup;
    const needsInboundTracking =
      typeof representativeApp?.needsInboundTracking === "boolean"
        ? Boolean(representativeApp.needsInboundTracking)
        : inboundRequired && representativeApp?.collectionMethod !== "visit";
    const hasTracking = Boolean(
      representativeApp?.shippingInfo?.selfShip?.trackingNo ||
      representativeApp?.shippingInfo?.selfShip?.trackingNumber ||
      representativeApp?.shippingInfo?.selfShip?.invoiceNumber ||
      representativeApp?.shippingInfo?.trackingNo ||
      representativeApp?.shippingInfo?.trackingNumber,
    );
    const applicationShippingHref = representativeStringingApplicationId
      ? `/services/applications/${representativeStringingApplicationId}/shipping?return=${encodeURIComponent(orderDetailHref)}`
      : appHref;
    const progressGuide = (() => {
      if (withStringService && !hasSubmittedApplication) {
        return {
          status: "교체서비스 신청서 작성 필요",
          todo: "장착 정보를 입력해 교체서비스 신청을 완료해주세요.",
          next: "신청서가 접수되면 주문과 연결해 교체서비스 진행 상태를 안내합니다.",
          primaryLabel: "교체서비스 신청서 작성하기",
          primaryHref: appHref,
        };
      }
      if (withStringService && needsInboundTracking && !hasTracking) {
        return {
          status: "라켓 발송 대기",
          todo: "보유 라켓을 매장으로 보내고 라켓 발송 운송장을 등록해주세요.",
          next: "매장에서 입고 확인 후 교체 작업을 진행합니다.",
          primaryLabel: "라켓 발송 운송장 등록하기",
          primaryHref: applicationShippingHref,
        };
      }
      if (withStringService && needsInboundTracking && hasTracking) {
        return {
          status: "매장 입고 확인 중",
          todo: "등록한 운송장 기준으로 매장 도착 확인을 기다려주세요.",
          next: "매장에서 입고 확인 후 교체 작업을 진행합니다.",
          primaryLabel: "마이페이지의 주문 내역 확인",
          primaryHref: orderDetailHref,
        };
      }
      if (withStringService && inboundRequired === false) {
        return {
          status: "매장 작업 대기",
          todo: "사용자가 별도로 라켓을 발송하지 않아도 됩니다.",
          next: orderHasPurchasedRacket
            ? "매장에서 구매한 라켓에 스트링을 장착해 발송합니다."
            : "매장에서 라켓에 스트링을 장착해 준비합니다.",
          primaryLabel: "마이페이지의 주문 내역 확인",
          primaryHref: orderDetailHref,
        };
      }
      return {
        status: isBankTransferOrder ? "입금 확인 대기" : "결제 완료",
        todo: isBankTransferOrder
          ? "안내된 계좌로 주문 금액을 입금해주세요."
          : isVisitPickup
            ? "수령 준비가 완료되면 방문 수령 안내를 확인해주세요."
            : "현재 추가로 진행할 작업은 없습니다.",
        next: isBankTransferOrder
          ? isVisitPickup
            ? "입금 확인 후 상품을 준비하고 방문 수령 일정을 안내합니다."
            : "입금 확인 후 상품을 준비하며, 배송이 시작되면 배송정보를 확인할 수 있습니다."
          : isVisitPickup
            ? "매장에서 상품 수령 준비 후 수령정보 확인이 가능하도록 안내합니다."
            : "배송이 시작되면 배송정보를 확인할 수 있습니다.",
        primaryLabel: "마이페이지의 주문 내역 확인",
        primaryHref: orderDetailHref,
      };
    })();
    const showDeliveryOnlyFields = shouldShowDeliveryOnlyFields(order.shippingInfo);

    let stringingSummary: StringingSummary | null = null;
    if (
      hasSubmittedApplication &&
      representativeStringingApplicationId &&
      ObjectId.isValid(representativeStringingApplicationId)
    ) {
      const app = await runMongoQueryWithDiagnosis({
        route,
        orderId,
        collection: "stringing_applications",
        action: "findOneByRepresentativeApplicationId",
        run: () =>
          db.collection("stringing_applications").findOne(
            { _id: new ObjectId(representativeStringingApplicationId) },
            {
              projection: {
                stringDetails: 1,
                collectionMethod: 1,
                packageApplied: 1,
                packagePassId: 1,
                packageRedeemedAt: 1,
                packageUseCount: 1,
                serviceFeeBefore: 1,
                serviceFee: 1,
                totalPrice: 1,
              },
            },
          ),
      });
      if (app) {
        const lines = getApplicationLines((app as any).stringDetails);
        const stringNames = Array.from(
          new Set(lines.map((line: any) => String(line?.stringName ?? "").trim()).filter(Boolean)),
        );
        const tensionSet = Array.from(
          new Set(
            lines
              .map((line: any) => {
                const main = String(line?.tensionMain ?? "").trim();
                const cross = String(line?.tensionCross ?? "").trim();
                if (!main && !cross) return "";
                return cross && cross !== main ? `${main}/${cross}` : main || cross;
              })
              .filter(Boolean),
          ),
        );
        const preferredDate = String((app as any)?.stringDetails?.preferredDate ?? "").trim();
        const preferredTime = String((app as any)?.stringDetails?.preferredTime ?? "").trim();
        const packagePassId = (app as any)?.packagePassId
          ? String((app as any).packagePassId)
          : null;
        const passDoc =
          packagePassId && ObjectId.isValid(packagePassId)
            ? await runMongoQueryWithDiagnosis({
                route,
                orderId,
                collection: "service_passes",
                action: "findOneByPackagePassId",
                run: () =>
                  db.collection("service_passes").findOne(
                    { _id: new ObjectId(packagePassId) },
                    {
                      projection: {
                        packageSize: 1,
                        usedCount: 1,
                        remainingCount: 1,
                        meta: 1,
                      },
                    },
                  ),
              })
            : null;
        const serviceFeeBeforeRaw = Number((app as any)?.serviceFeeBefore);
        const serviceFeeAfterCandidates = [
          Number((app as any)?.serviceFee),
          Number((app as any)?.totalPrice),
        ];
        const serviceFeeAfterRaw = serviceFeeAfterCandidates.find((v) => Number.isFinite(v));

        stringingSummary = {
          lineCount: lines.length,
          stringNames,
          tensionSummary: tensionSet.length ? tensionSet.join(", ") : null,
          receptionLabel: getReceptionLabel((app as any).collectionMethod),
          reservationLabel:
            preferredDate && preferredTime ? `${preferredDate} ${preferredTime}` : null,
          serviceFeeBefore: Number.isFinite(serviceFeeBeforeRaw) ? serviceFeeBeforeRaw : null,
          serviceFeeAfter: Number.isFinite(serviceFeeAfterRaw)
            ? (serviceFeeAfterRaw as number)
            : null,
          packageInfo: {
            applied: Boolean((app as any)?.packageApplied),
            useCount:
              typeof (app as any)?.packageUseCount === "number"
                ? (app as any).packageUseCount
                : lines.length > 0
                  ? lines.length
                  : 1,
            passId: packagePassId,
            passTitle: String((passDoc as any)?.meta?.planTitle ?? "").trim() || null,
            packageSize:
              typeof (passDoc as any)?.packageSize === "number"
                ? (passDoc as any).packageSize
                : null,
            usedCount:
              typeof (passDoc as any)?.usedCount === "number" ? (passDoc as any).usedCount : null,
            remainingCount:
              typeof (passDoc as any)?.remainingCount === "number"
                ? (passDoc as any).remainingCount
                : null,
            redeemedAt: (app as any)?.packageRedeemedAt
              ? new Date((app as any).packageRedeemedAt).toISOString()
              : null,
          },
        };
      }
    }

    // 안전한 가격 표시 함수
    const formatPrice = (price: NumericLike): string => {
      const numPrice = Number(price);
      return isNaN(numPrice) || numPrice === null || numPrice === undefined
        ? "0"
        : numPrice.toLocaleString();
    };

    // 안전한 수량 표시 함수
    const formatQuantity = (quantity: NumericLike): number => {
      const numQuantity = Number(quantity);
      return isNaN(numQuantity) || numQuantity === null || numQuantity === undefined
        ? 1
        : numQuantity;
    };

    const populatedItems: PopulatedItem[] = (order.items || []).map((it: OrderItemLike) => {
      const quantity = formatQuantity(it?.quantity);
      const price = Number(it?.price);

      return {
        name: it?.name ?? "상품명 없음",
        price: Number.isFinite(price) ? price : 0,
        quantity,
        selectedGauge: typeof it?.selectedGauge === "string" ? it.selectedGauge : undefined,
        selectedColor: typeof it?.selectedColor === "string" ? it.selectedColor : undefined,
        selectedColorLabel:
          typeof it?.selectedColorLabel === "string" ? it.selectedColorLabel : undefined,
        selectedColorHex:
          typeof it?.selectedColorHex === "string" ? it.selectedColorHex : undefined,
      };
    });
    const orderProductIds = (order.items || [])
      .map((it: OrderItemLike) => String(it?.productId ?? it?._id ?? ""))
      .filter(Boolean);

    // 포인트/적용 전 금액 안전 추출(필드가 없을 수도 있으니 fallback)
    const originalTotal =
      order.originalTotalPrice ?? order.paymentInfo?.originalTotal ?? order.totalPrice ?? 0;
    const pointsUsed = order.pointsUsed ?? order.paymentInfo?.pointsUsed ?? 0;
    const totalPrice = Number(order.totalPrice ?? 0);
    const normalizedTotalPrice = Number.isFinite(totalPrice) ? totalPrice : 0;
    const originalTotalNumber = Number(originalTotal);
    const normalizedOriginalTotal = Number.isFinite(originalTotalNumber) ? originalTotalNumber : 0;
    const pointsUsedNumber = Number(pointsUsed);
    const normalizedPointsUsed = Number.isFinite(pointsUsedNumber) ? pointsUsedNumber : 0;
    const serviceFeeRaw = Number(order.paymentInfo?.serviceFee ?? order.serviceFee ?? 0);
    const normalizedServiceFee = Number.isFinite(serviceFeeRaw) ? serviceFeeRaw : 0;
    const shippingFeeRaw = Number(order.paymentInfo?.shippingFee ?? order.shippingFee ?? 0);
    const normalizedShippingFee = Number.isFinite(shippingFeeRaw) ? shippingFeeRaw : 0;
    const productAmount = Math.max(
      0,
      normalizedOriginalTotal - normalizedServiceFee - normalizedShippingFee,
    );
    // 0원 결제 시 입금 안내 오해 방지
    const isZeroPayment = isZeroPaymentOrder;
    const paymentProvider = String(order.paymentInfo?.provider ?? "")
      .trim()
      .toLowerCase();
    const paymentSummary = getPaymentDisplaySummary({
      method: order.paymentInfo?.method,
      provider: order.paymentInfo?.provider,
      easyPayProvider:
        order.paymentInfo?.easyPayProvider ?? order.paymentInfo?.rawSummary?.easyPay?.provider,
      cardDisplayName: order.paymentInfo?.cardDisplayName,
      cardCompany: order.paymentInfo?.cardCompany,
      cardLabel: order.paymentInfo?.cardLabel,
      niceCard: order.paymentInfo?.niceCard,
      rawSummary: order.paymentInfo?.rawSummary,
      bank: order.paymentInfo?.bank,
      depositor: order.paymentInfo?.depositor,
    });
    const easyPayProviderLabel = paymentSummary.easyPayProviderLabel;
    const cardDisplayName = paymentSummary.cardDisplayName;
    const isTossPayment = paymentProvider === "tosspayments" || paymentProvider === "toss";
    const isNicePayment = paymentProvider === "nicepay";
    const paymentMethodLabel = isZeroPayment ? "결제 불필요" : paymentSummary.userLabel;
    const paymentStatusLabel =
      getCommonPaymentStatusLabel(order.paymentStatus) ?? order.paymentStatus ?? "결제완료";

    console.info("[checkout][success][render_success_with_details]", {
      orderId,
      hasOrderDetail: true,
      renderMode: "with_details",
    });

    return (
      <>
        <BackButtonGuard />
        <ClearCartOnMount />
        <ClearNicePurchaseOnSuccess flow="checkout_order" intent={purchase?.nicePurchaseIntent} />
        <SetGuestOrderToken orderId={order._id.toString()} isGuest={isGuest} />
        <div className="min-h-full bg-background text-foreground">
          <SiteContainer variant="wide" className="py-6 bp-sm:py-8">
            <div className="mx-auto max-w-3xl">
              <PaymentLifecycleSummary view={resolveOrderPaymentLifecycle(order, new Date())} />
            </div>
            <ResultState
              status="success"
              icon={<CheckCircle className="h-6 w-6" />}
              title={
                withStringService && hasSubmittedApplication
                  ? "주문과 교체서비스 신청이 접수되었습니다"
                  : "주문이 접수되었습니다"
              }
              description={
                isBankTransferOrder
                  ? withStringService && hasSubmittedApplication
                    ? "입금 확인 후 상품 준비와 교체 작업이 진행됩니다. 아래에서 입금 계좌와 다음 단계를 확인해주세요."
                    : withStringService
                      ? "주문이 접수되었습니다. 아래에서 입금 계좌와 교체서비스 신청서 작성 단계를 확인해주세요."
                      : "입금 확인 후 상품 준비가 시작됩니다. 아래에서 입금 계좌와 다음 단계를 확인해주세요."
                  : isZeroPaymentOrder
                    ? withStringService && hasSubmittedApplication
                      ? "결제 금액이 0원으로 확인되었으며, 교체서비스 신청도 함께 접수되었습니다."
                      : withStringService
                        ? "결제 금액이 0원으로 확인되어 주문이 접수되었습니다. 아래에서 교체서비스 신청서를 작성해주세요."
                        : "결제 금액이 0원으로 확인되어 추가 입금 없이 주문이 접수되었습니다."
                    : withStringService && hasSubmittedApplication
                      ? "결제가 완료되었으며, 주문과 연결된 교체서비스 진행 상태를 확인할 수 있습니다."
                      : withStringService
                        ? "결제가 완료되어 주문이 접수되었습니다. 아래에서 교체서비스 신청서를 작성해주세요."
                        : "결제가 완료되었습니다. 주문 번호와 다음 단계를 확인해주세요."
              }
              className="py-4 bp-sm:py-6"
            />
          </SiteContainer>

          <SiteContainer variant="wide" className="pb-8">
            <div className="mx-auto max-w-4xl space-y-6">
              <section
                data-cy="checkout-success-order-card"
                className="border-y border-border/80 bg-card"
              >
                <div className="p-4 bp-sm:p-5 bp-lg:p-6">
                  {/* 문서 정보 */}
                  <div className="mb-6">
                    <h3 className="mb-4 flex items-center gap-2 text-ui-card-title-lg font-ui-medium text-foreground">
                      <Shield className="h-5 w-5 text-primary" />
                      {withStringService ? "주문·교체서비스 정보" : "주문 번호"}
                    </h3>
                    <div className="space-y-3 border-y border-border/60 py-4">
                      <div>
                        <span className="text-ui-body-sm text-muted-foreground">주문 번호:</span>{" "}
                        <span
                          data-cy="checkout-order-id"
                          className="break-all font-mono font-ui-medium text-foreground"
                        >
                          {order._id.toString()}
                        </span>
                      </div>
                      {withStringService &&
                        hasSubmittedApplication &&
                        representativeStringingApplicationId && (
                          <div>
                            <span className="text-ui-body-sm text-muted-foreground">
                              교체서비스 접수 번호:
                            </span>{" "}
                            <span className="break-all font-mono font-ui-medium text-foreground">
                              {representativeStringingApplicationId}
                            </span>
                          </div>
                        )}
                      {withStringService && (
                        <p className="text-ui-body-sm text-muted-foreground">
                          {hasSubmittedApplication
                            ? "주문과 함께 교체서비스 신청이 접수되었습니다."
                            : "현재 주문에 교체서비스가 포함되어 있습니다."}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="mb-6 bg-muted/20 p-4 bp-sm:p-5">
                    <h3 className="text-ui-card-title font-ui-medium text-foreground">
                      현재 상태와 다음 단계
                    </h3>
                    <div className="mt-3 grid gap-0 text-ui-body-sm leading-relaxed bp-lg:grid-cols-3 bp-lg:divide-x bp-lg:divide-border/70">
                      <div className="border-b border-border/70 px-0 py-3 last:border-b-0 bp-lg:border-b-0 bp-lg:px-4">
                        <p className="font-ui-medium text-foreground">현재 상태</p>
                        <p className="mt-1 text-muted-foreground">{progressGuide.status}</p>
                      </div>
                      <div className="border-b border-border/70 px-0 py-3 last:border-b-0 bp-lg:border-b-0 bp-lg:px-4">
                        <p className="font-ui-medium text-foreground">지금 할 일</p>
                        <p className="mt-1 text-muted-foreground">{progressGuide.todo}</p>
                      </div>
                      <div className="border-b border-border/70 px-0 py-3 last:border-b-0 bp-lg:border-b-0 bp-lg:px-4">
                        <p className="font-ui-medium text-foreground">다음 단계</p>
                        <p className="mt-1 text-muted-foreground">{progressGuide.next}</p>
                      </div>
                    </div>
                    <div className="mt-4 flex flex-col gap-3 bp-lg:flex-row">
                      <Button
                        asChild
                        variant="highlight"
                        size="lg"
                        className="flex-1"
                        wrap="responsive"
                      >
                        <Link href={progressGuide.primaryHref}>{progressGuide.primaryLabel}</Link>
                      </Button>
                      <Button
                        asChild
                        variant="outline"
                        size="lg"
                        className="flex-1"
                        wrap="responsive"
                      >
                        <Link href="/support">고객센터 문의하기</Link>
                      </Button>
                      {withStringService && hasSubmittedApplication && stringingApplicationHref ? (
                        <Button
                          variant="highlight_soft"
                          size="lg"
                          wrap="responsive"
                          className="flex-1"
                          asChild
                        >
                          <Link href={stringingApplicationHref} className="flex items-center gap-2">
                            신청 내역 보기
                            <ArrowRight className="h-4 w-4" />
                          </Link>
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  <RacketCareSuccessFeedback
                    enabled={withStringService}
                    expectedProductIds={orderProductIds}
                  />

                  <Separator className="my-6" />

                  {/* 주문 상품 */}
                  <div className="mb-6">
                    <h3 className="font-ui-medium text-ui-card-title-lg mb-4 flex items-center gap-2">
                      <Package className="h-5 w-5 text-primary" /> 주문 상품
                    </h3>
                    <div className="divide-y divide-border/70">
                      {populatedItems.map((item: PopulatedItem, index: number) => {
                        const itemPrice = formatPrice(item.price);
                        const itemQuantity = formatQuantity(item.quantity);
                        const totalItemPrice = formatPrice(item.price * itemQuantity);

                        return (
                          <div
                            key={index}
                            className="flex flex-col gap-3 py-4 bp-sm:flex-row bp-sm:items-center bp-sm:justify-between"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="break-keep break-words font-ui-medium leading-relaxed text-foreground">
                                {item.name}
                              </p>
                              <p className="text-ui-body-sm text-muted-foreground">
                                수량: {itemQuantity}개
                              </p>
                              {item.selectedGauge && (
                                <p className="text-ui-label text-muted-foreground">
                                  선택 옵션: 게이지(굵기) {formatGaugeLabel(item.selectedGauge)}
                                </p>
                              )}
                              {(item.selectedColorLabel || item.selectedColor) && (
                                <p className="flex min-w-0 flex-wrap items-center gap-2 text-ui-label leading-relaxed text-muted-foreground">
                                  <span>선택 옵션: 색상</span>
                                  {item.selectedColorHex && (
                                    <span
                                      className="h-3 w-3 rounded-full border border-border"
                                      style={{
                                        backgroundColor: item.selectedColorHex,
                                      }}
                                      aria-hidden="true"
                                    />
                                  )}
                                  <span className="min-w-0 break-keep break-words">
                                    {item.selectedColorLabel || item.selectedColor}
                                  </span>
                                </p>
                              )}
                            </div>
                            <div className="shrink-0 text-left bp-sm:text-right">
                              <p className="text-ui-price font-ui-medium text-foreground tabular-nums">
                                {totalItemPrice}원
                              </p>
                              <p className="text-ui-body-sm text-muted-foreground">
                                단가: {itemPrice}원
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="mb-6 grid grid-cols-1 gap-5 bp-lg:grid-cols-2 bp-lg:gap-6">
                    <div className="grid gap-4 border-b border-border/70 pb-5 bp-lg:grid-cols-2 bp-lg:gap-5">
                      <div className="flex items-start gap-3">
                        <Clock className="h-5 w-5 text-primary" />
                        <div>
                          <p className="text-ui-body-sm text-muted-foreground">주문일자</p>
                          <p className="font-ui-medium text-foreground">
                            {new Date(order.createdAt).toLocaleDateString("ko-KR", {
                              year: "numeric",
                              month: "long",
                              day: "numeric",
                              weekday: "short",
                            })}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-start gap-3">
                        <CreditCard className="h-5 w-5 text-primary" />
                        <div>
                          <p className="text-ui-body-sm text-muted-foreground">결제 방법</p>
                          {isZeroPayment ? (
                            <>
                              <p className="font-ui-medium text-foreground">
                                결제 완료 (결제 금액 0원)
                              </p>
                              <p className="text-ui-body-sm text-muted-foreground">
                                포인트 전액 사용 등으로 추가 입금이 필요하지 않습니다.
                              </p>
                            </>
                          ) : (
                            <>
                              <p className="font-ui-medium text-foreground">{paymentMethodLabel}</p>
                              {isTossPayment && (
                                <p className="text-ui-body-sm text-muted-foreground">
                                  결제 제공사: Toss Payments
                                </p>
                              )}
                              {isNicePayment && cardDisplayName && (
                                <p className="text-ui-body-sm text-muted-foreground">
                                  카드사: {cardDisplayName}
                                </p>
                              )}
                              {isNicePayment && !cardDisplayName && easyPayProviderLabel && (
                                <p className="text-ui-body-sm text-muted-foreground">
                                  간편결제: {easyPayProviderLabel}
                                </p>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="border-b border-border/70 pb-5">
                      <div className="flex items-center gap-2 mb-4">
                        <CreditCard className="h-5 w-5 text-primary" />
                        <h3 className="font-ui-medium text-foreground">
                          {isZeroPayment
                            ? "결제 안내"
                            : isTossPayment || isNicePayment
                              ? "결제 완료 정보"
                              : "입금 계좌 정보"}
                        </h3>
                      </div>
                      {isZeroPayment ? (
                        <div className="space-y-2 text-ui-body-sm">
                          <p className="font-ui-medium text-foreground">추가 입금 불필요</p>
                          <p className="text-ui-body-sm text-muted-foreground">
                            결제 금액이 0원으로 확인되어 입금 안내가 생략되었습니다.
                          </p>
                        </div>
                      ) : isTossPayment ? (
                        <div className="space-y-2 text-ui-body-sm">
                          <p>
                            <span className="text-muted-foreground">결제 상태:</span>{" "}
                            <span className="font-ui-medium text-foreground">
                              {paymentStatusLabel}
                            </span>
                          </p>
                          <p>
                            <span className="text-muted-foreground">결제 방식:</span>{" "}
                            <span className="font-ui-medium text-foreground">
                              {paymentMethodLabel}
                            </span>
                          </p>
                          <p>
                            <span className="text-muted-foreground">결제 제공사:</span>{" "}
                            <span className="font-ui-medium text-foreground">Toss Payments</span>
                          </p>
                          {easyPayProviderLabel && (
                            <p>
                              <span className="text-muted-foreground">간편결제:</span>{" "}
                              <span className="font-ui-medium text-foreground">
                                {easyPayProviderLabel}
                              </span>
                            </p>
                          )}
                          <p className="text-muted-foreground">
                            결제가 정상 승인되었습니다. 추가 입금은 필요하지 않습니다.
                          </p>
                        </div>
                      ) : isNicePayment ? (
                        <div className="space-y-2 text-ui-body-sm">
                          <p>
                            <span className="text-muted-foreground">결제 상태:</span>{" "}
                            <span className="font-ui-medium text-foreground">
                              {paymentStatusLabel}
                            </span>
                          </p>
                          <p>
                            <span className="text-muted-foreground">결제 방식:</span>{" "}
                            <span className="font-ui-medium text-foreground">
                              {paymentMethodLabel}
                            </span>
                          </p>
                          {cardDisplayName && (
                            <p>
                              <span className="text-muted-foreground">카드사:</span>{" "}
                              <span className="font-ui-medium text-foreground">
                                {cardDisplayName}
                              </span>
                            </p>
                          )}
                          {easyPayProviderLabel && (
                            <p>
                              <span className="text-muted-foreground">간편결제:</span>{" "}
                              <span className="font-ui-medium text-foreground">
                                {easyPayProviderLabel}
                              </span>
                            </p>
                          )}
                          <p className="text-muted-foreground">
                            결제가 정상 승인되었습니다. 추가 입금은 필요하지 않습니다.
                          </p>
                        </div>
                      ) : order.paymentInfo?.bank && bankLabelMap[order.paymentInfo.bank] ? (
                        <>
                          <div className="space-y-2">
                            <div className="font-ui-medium text-foreground">
                              {bankLabelMap[order.paymentInfo.bank].label}
                            </div>
                            <div className="break-all font-mono text-ui-price font-ui-medium text-foreground">
                              {bankLabelMap[order.paymentInfo.bank].account}
                            </div>
                            <div className="text-ui-body-sm text-muted-foreground">
                              예금주: {bankLabelMap[order.paymentInfo.bank].holder}
                            </div>
                          </div>
                          <div className="mt-4 border-l-2 border-border bg-muted/30 px-3 py-2">
                            <p className="flex items-center gap-1.5 text-ui-body-sm font-ui-medium text-foreground">
                              <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
                              <span>
                                입금 기한: {new Date(order.createdAt).toLocaleDateString("ko-KR")}{" "}
                                23:59까지
                              </span>
                            </p>
                          </div>
                        </>
                      ) : (
                        <p className="text-muted-foreground">선택된 은행 없음</p>
                      )}
                    </div>
                  </div>

                  <Separator className="my-6" />

                  {/* 교체 서비스 정보 */}
                  {withStringService && (
                    <>
                      <div className="mb-6">
                        <h3 className="mb-4 flex items-center gap-2 text-ui-card-title-lg font-ui-medium text-foreground">
                          <Package className="h-5 w-5 text-primary" />
                          교체서비스 정보
                        </h3>
                        {hasSubmittedApplication && stringingSummary ? (
                          <div className="grid gap-3 bg-muted/20 p-4 text-ui-body-sm text-foreground bp-lg:grid-cols-2">
                            <p>
                              <span className="text-muted-foreground">접수 방식:</span>{" "}
                              <span className="font-ui-medium">
                                {stringingSummary.receptionLabel}
                              </span>
                            </p>
                            <p>
                              <span className="text-muted-foreground">작업 수량:</span>{" "}
                              <span className="font-ui-medium">
                                {stringingSummary.lineCount}자루
                              </span>
                            </p>
                            {stringingSummary.stringNames.length > 0 && (
                              <p>
                                <span className="text-muted-foreground">선택 스트링:</span>{" "}
                                <span className="font-ui-medium">
                                  {stringingSummary.stringNames.join(", ")}
                                </span>
                              </p>
                            )}
                            {stringingSummary.tensionSummary && (
                              <p>
                                <span className="text-muted-foreground">텐션:</span>{" "}
                                <span className="font-ui-medium">
                                  {stringingSummary.tensionSummary}
                                </span>
                              </p>
                            )}
                            {stringingSummary.reservationLabel && (
                              <p>
                                <span className="text-muted-foreground">예약 정보:</span>{" "}
                                <span className="font-ui-medium">
                                  {stringingSummary.reservationLabel}
                                </span>
                              </p>
                            )}
                            <Separator className="hidden" />
                            <div className="space-y-1.5 border-t border-border/60 pt-3 bp-lg:col-span-2">
                              <p className="font-ui-medium text-foreground">패키지 적용 정보</p>
                              {stringingSummary.packageInfo.applied ? (
                                <>
                                  <p>
                                    <span className="text-muted-foreground">패키지 사용:</span>{" "}
                                    <span className="font-ui-medium text-foreground">적용됨</span>
                                  </p>
                                  <p>
                                    <span className="text-muted-foreground">사용 패키지:</span>{" "}
                                    <span className="font-ui-medium">
                                      {stringingSummary.packageInfo.passTitle ??
                                        "패키지명 확인 불가"}
                                    </span>
                                  </p>
                                  <p>
                                    <span className="text-muted-foreground">이번 차감 횟수:</span>{" "}
                                    <span className="font-ui-medium">
                                      {stringingSummary.packageInfo.useCount}회
                                    </span>
                                  </p>
                                  {typeof stringingSummary.packageInfo.remainingCount ===
                                    "number" && (
                                    <p>
                                      <span className="text-muted-foreground">남은 횟수:</span>{" "}
                                      <span className="font-ui-medium">
                                        {stringingSummary.packageInfo.remainingCount}회
                                      </span>
                                    </p>
                                  )}
                                  <p>
                                    <span className="text-muted-foreground">교체서비스 비용:</span>{" "}
                                    <span className="font-ui-medium text-foreground">무료</span>
                                  </p>
                                </>
                              ) : (
                                <>
                                  <p>
                                    <span className="text-muted-foreground">패키지 사용:</span>{" "}
                                    <span className="font-ui-medium">적용 안 됨</span>
                                  </p>
                                  {(() => {
                                    const serviceFee =
                                      stringingSummary.serviceFeeAfter ?? normalizedServiceFee;
                                    return (
                                      <>
                                        <p className="text-muted-foreground">
                                          {serviceFee > 0
                                            ? "사용 가능한 패키지가 없거나 이번 주문에 패키지가 적용되지 않아 교체서비스 비용이 일반 결제로 반영되었습니다."
                                            : "별도 교체서비스 비용이 발생하지 않습니다."}
                                        </p>
                                        <p>
                                          <span className="text-muted-foreground">
                                            교체서비스 비용:
                                          </span>{" "}
                                          <span className="font-ui-medium">
                                            {formatPrice(serviceFee)}원
                                          </span>
                                        </p>
                                      </>
                                    );
                                  })()}
                                </>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-3 bg-muted/20 p-4">
                            <p className="text-ui-body-sm text-muted-foreground">
                              {isVisitPickup
                                ? "방문 수령 시 현장 장착으로 진행됩니다. 평균 15~20분 소요."
                                : "택배 수령을 선택하셨으므로 라켓 발송 후 작업 완료 시 완성 라켓 배송으로 진행됩니다."}
                            </p>
                            {shouldShowApplyCta ? (
                              <Button
                                variant="highlight_soft"
                                size="lg"
                                wrap="responsive"
                                className="w-full font-ui-medium bp-sm:w-auto"
                                asChild
                              >
                                <Link href={appHref} className="flex items-center gap-2">
                                  장착 서비스 신청서 작성하기
                                  <ArrowRight className="h-4 w-4" />
                                </Link>
                              </Button>
                            ) : null}
                          </div>
                        )}
                      </div>

                      <Separator className="my-6" />
                    </>
                  )}

                  {/* 수령/배송 정보 */}
                  <div className="mb-6">
                    <h3 className="mb-4 flex items-center gap-2 text-ui-card-title-lg font-ui-medium text-foreground">
                      <MapPin className="h-5 w-5 text-primary" />
                      {getOrderDeliveryInfoTitle(order.shippingInfo)}
                    </h3>
                    <div className="grid gap-3">
                      <div className="grid grid-cols-1 gap-0 bp-lg:grid-cols-2 bp-lg:divide-x bp-lg:divide-border/70">
                        <div className="py-3 bp-lg:pr-4">
                          <span className="text-ui-body-sm text-muted-foreground">수령인:</span>
                          <span className="ml-2 font-ui-medium text-foreground">
                            {order.shippingInfo?.name || "정보 없음"}
                          </span>
                        </div>
                        <div className="py-3 bp-lg:pl-4">
                          <span className="text-ui-body-sm text-muted-foreground">연락처:</span>
                          <span className="ml-2 font-ui-medium text-foreground">
                            {formatKoreanPhone(order.shippingInfo?.phone) || "정보 없음"}
                          </span>
                        </div>
                      </div>
                      {showDeliveryOnlyFields && (
                        <div className="py-3">
                          <span className="text-ui-body-sm text-muted-foreground">주소:</span>
                          <span className="ml-2 font-ui-medium text-foreground">
                            {order.shippingInfo?.address || "정보 없음"}
                          </span>
                        </div>
                      )}
                      {!showDeliveryOnlyFields && (
                        <p className="py-3 text-ui-body-sm text-muted-foreground">
                          매장 방문 시 주문번호를 제시해주세요.
                        </p>
                      )}
                      {showDeliveryOnlyFields && order.shippingInfo?.deliveryRequest && (
                        <div className="py-3">
                          <span className="text-ui-body-sm text-muted-foreground">
                            배송 요청사항:
                          </span>
                          <span className="ml-2 font-ui-medium text-foreground">
                            {order.shippingInfo.deliveryRequest}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  <Separator className="my-6" />

                  {/* 결제 금액 - 안전한 데이터 처리 */}
                  <div className="border-t border-border/70 pt-4">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0 break-words text-muted-foreground">상품 금액</span>
                        <span className="shrink-0 whitespace-nowrap text-right font-ui-medium tabular-nums">
                          {formatPrice(productAmount)}원
                        </span>
                      </div>

                      {withStringService && (
                        <div className="flex items-center justify-between gap-3">
                          <span className="min-w-0 break-words text-muted-foreground">
                            교체서비스 비용
                          </span>
                          <span className="shrink-0 whitespace-nowrap text-right font-ui-medium tabular-nums">
                            {formatPrice(normalizedServiceFee)}원
                          </span>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0 break-words text-muted-foreground">
                          {isVisitPickup ? "추가 비용" : "배송비"}
                        </span>
                        <span className="shrink-0 whitespace-nowrap text-right font-ui-medium tabular-nums">
                          {formatPrice(normalizedShippingFee)}원
                        </span>
                      </div>

                      {normalizedPointsUsed > 0 && (
                        <div className="flex items-center justify-between gap-3">
                          <span className="min-w-0 break-words text-muted-foreground">
                            포인트 사용
                          </span>
                          <span className="shrink-0 whitespace-nowrap text-right font-ui-medium tabular-nums text-foreground">
                            -{formatPrice(normalizedPointsUsed)}원
                          </span>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-3 rounded-control bg-surface-inverse px-4 py-3 text-ui-price-lg font-ui-medium text-surface-inverse-foreground">
                        <span className="min-w-0 break-words">총 결제 금액</span>
                        <span className="shrink-0 whitespace-nowrap text-right tabular-nums text-brand-highlight">
                          {formatPrice(order.totalPrice)}원
                        </span>
                      </div>

                      <p className="text-ui-body-sm text-muted-foreground">
                        ({isVisitPickup ? "추가 비용" : "배송비"}{" "}
                        {formatPrice(normalizedShippingFee)}원 포함)
                      </p>
                    </div>
                  </div>
                </div>

                <div className="border-t border-border/80 bg-background p-4 bp-sm:p-5 bp-lg:p-6">
                  <div className="flex w-full flex-col gap-3 bp-sm:flex-row">
                    <Button
                      variant="highlight_soft"
                      size="lg"
                      className="flex-1"
                      asChild
                      wrap="responsive"
                    >
                      <Link
                        href={
                          isLoggedIn ? "/mypage?tab=orders" : `/order-lookup/details/${order._id}`
                        }
                        className="flex items-center gap-2"
                      >
                        <Package className="h-5 w-5" />
                        주문 내역 확인
                        <ArrowRight className="h-4 w-4" />
                      </Link>
                    </Button>
                    <div className="flex-1">
                      <ContinueShoppingButton
                        deliveryMethod={order.shippingInfo?.deliveryMethod}
                        withStringService={order.shippingInfo?.withStringService}
                      />
                    </div>
                  </div>
                </div>
              </section>

              {/* 안내사항 */}
              <section className="border-t border-border/80">
                <div className="bg-muted/20 px-4 py-4 bp-sm:px-5">
                  <CardTitle className="flex items-center gap-3">
                    <Shield className="h-5 w-5 text-primary" />
                    주문 안내사항
                  </CardTitle>
                </div>
                <div className="p-4 bp-sm:p-5 bp-lg:p-6">
                  <div className="grid grid-cols-1 gap-3 bp-lg:grid-cols-2 bp-lg:gap-4">
                    <div className="space-y-3">
                      <div className="flex items-start gap-3 border-l-2 border-primary/30 bg-muted/20 px-3 py-3">
                        <CreditCard className="mt-0.5 h-5 w-5 text-primary" />
                        <div>
                          <h4 className="mb-1 font-ui-medium text-foreground">
                            {isZeroPayment
                              ? "결제 안내"
                              : isBankTransferOrder
                                ? "입금 안내"
                                : "결제 완료 안내"}
                          </h4>

                          <p className="text-ui-body-sm text-muted-foreground">
                            {isZeroPayment
                              ? "결제 금액이 0원으로 확인되어 추가 입금이 필요하지 않습니다."
                              : isBankTransferOrder
                                ? "주문하신 상품의 결제 금액을 위 계좌로 입금해주세요."
                                : "결제가 정상 완료되어 추가 입금이 필요하지 않습니다."}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-start gap-3 border-l-2 border-primary/30 bg-muted/20 px-3 py-3">
                        <Package className="mt-0.5 h-5 w-5 text-primary" />
                        <div>
                          <h4 className="mb-1 font-ui-medium text-foreground">
                            {isVisitPickup ? "방문 수령 안내" : "배송 안내"}
                          </h4>
                          <p className="text-ui-body-sm text-muted-foreground">
                            {isBankTransferOrder
                              ? isVisitPickup
                                ? "입금 확인 후 매장에서 수령 준비가 진행됩니다."
                                : "입금 확인 후 상품을 준비하며 배송이 시작되면 배송정보를 안내합니다."
                              : isVisitPickup
                                ? "매장에서 상품 수령 준비가 진행됩니다."
                                : "상품 준비 후 배송이 시작되면 배송정보를 안내합니다."}
                          </p>
                        </div>
                      </div>
                    </div>
                    <div className="space-y-3">
                      <div className="flex items-start gap-3 border-l-2 border-primary/30 bg-muted/20 px-3 py-3">
                        <Star className="mt-0.5 h-5 w-5 text-primary" />
                        <div>
                          <h4 className="mb-1 font-ui-medium text-foreground">주문 확인</h4>
                          <p className="text-ui-body-sm text-muted-foreground">
                            주문 내역은 마이페이지의 주문 내역에서 확인하실 수 있습니다.
                          </p>
                        </div>
                      </div>
                      <div className="flex items-start gap-3 border-l-2 border-primary/30 bg-muted/20 px-3 py-3">
                        <Phone className="mt-0.5 h-5 w-5 text-primary" />
                        <div>
                          <h4 className="mb-1 font-ui-medium text-foreground">고객 지원</h4>
                          <p className="text-ui-body-sm text-muted-foreground">
                            {isVisitPickup
                              ? "방문 수령 관련 문의사항은 고객센터(010-5218-5248)로 연락주세요."
                              : "배송 관련 문의사항은 고객센터(010-5218-5248)로 연락주세요."}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </SiteContainer>
        </div>
      </>
    );
  } catch (error) {
    const errorInfo = toErrorLog(error);
    console.error("[checkout][success][fetch_order_failed]", {
      orderId,
      ...errorInfo,
    });
    console.info("[checkout][success][render_success_without_details]", {
      orderId,
      hasOrderDetail: false,
      renderMode: "without_details",
      isMongoTimeout: errorInfo.isMongoTimeout,
    });
    console.info("[mongo][diagnose][render_fallback]", {
      route,
      orderId,
      isMongoTimeout: errorInfo.isMongoTimeout,
      errorName: errorInfo.name,
      errorMessage: errorInfo.message,
    });

    return (
      <>
        <BackButtonGuard />
        <ClearCartOnMount />
        <div className="min-h-full bg-background text-foreground">
          <SiteContainer variant="wide" className="flex min-h-[60vh] items-center py-8 bp-md:py-12">
            <ResultState
              status="warning"
              icon={<CheckCircle className="h-6 w-6" />}
              title="주문이 접수되었습니다"
              description="주문 상세 정보를 불러오는 중 일시적인 문제가 발생했습니다. 잠시 후 다시 시도하거나 마이페이지에서 확인해주세요."
              actions={
                <>
                  <Button
                    asChild
                    variant="highlight"
                    size="lg"
                    className="w-full bp-sm:w-auto"
                    wrap="responsive"
                  >
                    <Link href={`/checkout/success?orderId=${encodeURIComponent(orderId)}`}>
                      다시 시도
                    </Link>
                  </Button>
                  <Button
                    asChild
                    variant="outline"
                    size="lg"
                    className="w-full bp-sm:w-auto"
                    wrap="responsive"
                  >
                    <Link href="/mypage?tab=orders">마이페이지의 주문 내역 이동</Link>
                  </Button>
                  <Button
                    asChild
                    variant="outline"
                    size="lg"
                    className="w-full bp-sm:w-auto"
                    wrap="responsive"
                  >
                    <Link href="/">홈으로</Link>
                  </Button>
                </>
              }
            >
              <div className="rounded-panel border border-border/70 bg-muted/20 p-4 text-ui-body-sm text-muted-foreground">
                <p>
                  주문번호:{" "}
                  <span className="break-all font-mono font-ui-medium text-foreground">
                    {orderId}
                  </span>
                </p>
              </div>
            </ResultState>
          </SiteContainer>
        </div>
      </>
    );
  }
}
