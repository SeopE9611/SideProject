import { Order } from "@/lib/types/order";
import type { QnaCategory } from "@/lib/types/board";
import { normalizeOrderShippingMethod } from "@/lib/order-shipping";

// 전역 배지 토큰 (크기/정렬/테두리 옵션)
export const badgeSizeSm = "px-2.5 py-0.5 text-xs leading-[1.05] rounded-md";
export const badgeBase = "inline-flex items-center gap-1 font-normal";
export const badgeBaseOutlined = `${badgeBase} border border-border bg-background`;

const SEMANTIC_BADGE = {
  neutral: "bg-card text-foreground border border-border dark:bg-card",
  info: "bg-info/10 text-info border border-info/45 dark:bg-info/18 dark:border-info/55 dark:text-info",
  success:
    "bg-success/10 text-success border border-success/45 dark:bg-success/18 dark:border-success/55 dark:text-success",
  warning:
    "bg-warning/12 text-warning border border-warning/50 dark:bg-warning/20 dark:border-warning/55 dark:text-warning",
  danger:
    "bg-destructive/10 text-destructive border border-destructive/45 dark:bg-destructive/18 dark:border-destructive/55 dark:text-destructive",
  brand:
    "bg-primary/10 text-primary border border-primary/40 dark:bg-primary/18 dark:border-primary/55 dark:text-primary",
  signal: "border-brand-highlight-ink/30 bg-brand-highlight-muted text-brand-highlight-ink",
  destructive:
    "bg-destructive/10 text-destructive border border-destructive/45 dark:bg-destructive/18 dark:border-destructive/55 dark:text-destructive",
} as const;

export type BadgeSemanticTone = keyof typeof SEMANTIC_BADGE;

export function badgeToneClass(tone: BadgeSemanticTone) {
  return SEMANTIC_BADGE[tone];
}

const IMAGE_BADGE_SURFACE = "border-transparent shadow-md ring-1 ring-white/25";

const IMAGE_BADGE = {
  neutral: `${IMAGE_BADGE_SURFACE} bg-foreground text-background`,
  info: `${IMAGE_BADGE_SURFACE} bg-info text-info-foreground`,
  success: `${IMAGE_BADGE_SURFACE} bg-success text-success-foreground`,
  warning: `${IMAGE_BADGE_SURFACE} bg-warning text-warning-foreground`,
  danger: `${IMAGE_BADGE_SURFACE} bg-destructive text-destructive-foreground`,
  brand: `${IMAGE_BADGE_SURFACE} bg-primary text-primary-foreground`,
  signal: `${IMAGE_BADGE_SURFACE} bg-brand-highlight text-brand-highlight-foreground`,
  destructive: `${IMAGE_BADGE_SURFACE} bg-destructive text-destructive-foreground`,
} as const;

export type BadgeSurface = "inline" | "image";

export function imageBadgeClass(tone: BadgeSemanticTone) {
  return IMAGE_BADGE[tone];
}

export type MerchandisingImageBadgeLabel = "NEW" | "추천";

export type MerchandisingImageBadgeVariant = "info_solid" | "success_solid";

export function merchandisingImageBadgeVariant(
  label: MerchandisingImageBadgeLabel,
): MerchandisingImageBadgeVariant {
  return label === "NEW" ? "info_solid" : "success_solid";
}

export const merchandisingImageBadgeClass =
  "h-7 px-3 text-xs font-bold leading-none ring-1 ring-white/25";

export const SEMANTIC_BADGE_VARIANT = {
  neutral: "neutral",
  info: "info",
  success: "success",
  warning: "warning",
  danger: "danger",
  brand: "brand",
  signal: "signal",
  destructive: "danger",
} as const;

export type BadgeSemanticVariant = (typeof SEMANTIC_BADGE_VARIANT)[BadgeSemanticTone];

export function badgeToneVariant(tone: BadgeSemanticTone): BadgeSemanticVariant {
  return SEMANTIC_BADGE_VARIANT[tone];
}

export type BadgeEmphasis = "soft" | "solid" | "outline";
export type BadgeSize = "xs" | "sm" | "md";
export type BadgeShape = "pill" | "rounded";

export type BadgeDisplayVariant =
  | BadgeSemanticVariant
  | "neutral_solid"
  | "info_solid"
  | "success_solid"
  | "warning_solid"
  | "danger_solid"
  | "brand_solid"
  | "signal_solid"
  | "neutral_outline"
  | "info_outline"
  | "success_outline"
  | "warning_outline"
  | "danger_outline"
  | "brand_outline"
  | "signal_outline";

export type BadgeDisplaySpec = {
  label: string;
  tone: BadgeSemanticTone;
  emphasis: BadgeEmphasis;
  size: BadgeSize;
  shape: BadgeShape;
  priority: number;
  variant: BadgeDisplayVariant;
  className?: string;
};

export function badgeVariantForTone(
  tone: BadgeSemanticTone,
  emphasis: BadgeEmphasis = "soft",
): BadgeDisplayVariant {
  const normalizedTone = tone === "destructive" ? "danger" : tone;
  if (emphasis === "solid") return `${normalizedTone}_solid` as BadgeDisplayVariant;
  if (emphasis === "outline") return `${normalizedTone}_outline` as BadgeDisplayVariant;
  return badgeToneVariant(tone);
}

export function badgeDisplaySpec(
  input: Omit<BadgeDisplaySpec, "variant">,
): BadgeDisplaySpec {
  return {
    ...input,
    variant: badgeVariantForTone(input.tone, input.emphasis),
  };
}

export type BadgeStyleSpec = {
  tone: BadgeSemanticTone;
  variant: BadgeSemanticVariant;
  className: string;
};

export function badgeStyleSpec(tone: BadgeSemanticTone): BadgeStyleSpec {
  return {
    tone,
    variant: badgeToneVariant(tone),
    className: badgeToneClass(tone),
  };
}

export type SocialProviderBadgeKind = "kakao" | "naver" | "other";

/** @deprecated 실제 provider identity 표시는 IdentityBadge를 사용하세요. */
export function getSocialProviderBadgeSpec(provider?: string | null) {
  const normalized = String(provider ?? "")
    .trim()
    .toLowerCase();
  if (normalized === "kakao") return badgeStyleSpec("warning");
  if (normalized === "naver") return badgeStyleSpec("success");
  return badgeStyleSpec("neutral");
}

export type MerchandisingBadgeKind = "popular" | "recommended" | "new" | "genuine" | "discount";

export function getMerchandisingBadgeSpec(kind: MerchandisingBadgeKind) {
  if (kind === "genuine") return badgeStyleSpec("info");
  return badgeStyleSpec("brand");
}

export type CommerceBadgeKind =
  | "new"
  | "recommended"
  | "sale"
  | "popular"
  | "genuine"
  | "sold_out";

export type CommerceBadgeInput = {
  isNew?: boolean;
  isRecommended?: boolean;
  isSale?: boolean;
  isPopular?: boolean;
  isGenuine?: boolean;
  isSoldOut?: boolean;
  discountRate?: number;
};

const COMMERCE_BADGE_META: Record<
  CommerceBadgeKind,
  { label: string; tone: BadgeSemanticTone; priority: number }
> = {
  new: { label: "NEW", tone: "info", priority: 70 },
  recommended: { label: "추천", tone: "signal", priority: 80 },
  sale: { label: "SALE", tone: "danger", priority: 90 },
  popular: { label: "인기", tone: "brand", priority: 60 },
  genuine: { label: "정품", tone: "info", priority: 50 },
  sold_out: { label: "품절", tone: "neutral", priority: 100 },
};

export function commerceBadgeSpec(
  kind: CommerceBadgeKind,
  surface: BadgeSurface = "inline",
  discountRate?: number,
): BadgeDisplaySpec {
  const meta = COMMERCE_BADGE_META[kind];
  const normalizedDiscountRate = normalizeCommerceDiscountRate(discountRate);
  const emphasis: BadgeEmphasis =
    kind === "genuine"
      ? "outline"
      : kind === "popular"
        ? surface === "image"
          ? "solid"
          : "soft"
        : "solid";

  return badgeDisplaySpec({
    label:
      kind === "sale" && normalizedDiscountRate !== null
        ? `${normalizedDiscountRate}% 할인`
        : meta.label,
    tone: meta.tone,
    emphasis,
    size: "md",
    shape: "pill",
    priority: meta.priority,
  });
}

export function normalizeCommerceDiscountRate(discountRate?: number): number | null {
  if (typeof discountRate !== "number" || !Number.isFinite(discountRate) || discountRate <= 0)
    return null;
  const roundedRate = Math.round(discountRate);
  if (roundedRate <= 0) return null;
  return Math.min(roundedRate, 100);
}

export function commerceBadgeSpecs(
  input: CommerceBadgeInput,
  surface: BadgeSurface = "inline",
  options?: {
    ensureNew?: boolean;
    excludeKinds?: readonly CommerceBadgeKind[];
  },
): BadgeDisplaySpec[] {
  const kinds: CommerceBadgeKind[] = [];
  if (input.isNew) kinds.push("new");
  if (input.isRecommended) kinds.push("recommended");
  if (input.isSale) kinds.push("sale");
  if (input.isPopular) kinds.push("popular");
  if (input.isGenuine) kinds.push("genuine");
  if (input.isSoldOut) kinds.push("sold_out");

  const excludedKinds = options?.excludeKinds ?? [];
  const includedKinds = kinds.filter((kind) => !excludedKinds.includes(kind));
  const entries = includedKinds
    .map((kind) => ({ kind, spec: commerceBadgeSpec(kind, surface, input.discountRate) }))
    .sort((a, b) => b.spec.priority - a.spec.priority);
  const specs = entries.map(({ spec }) => spec);
  if (surface !== "image") return specs;

  const visibleEntries = entries.slice(0, 2);
  const visible = visibleEntries.map(({ spec }) => spec);
  if (!options?.ensureNew || !includedKinds.includes("new")) {
    return visible;
  }

  if (visibleEntries.some(({ kind }) => kind === "new")) return visible;
  const newSpec = entries.find(({ kind }) => kind === "new")?.spec;
  if (!newSpec) return visible;
  const preservedSoldOut = visibleEntries.find(({ kind }) => kind === "sold_out")?.spec;
  return preservedSoldOut ? [preservedSoldOut, newSpec] : [visible[0], newSpec].filter(Boolean);
}

export type WorkflowMetaBadgeKind =
  "action_required" | "cancel_requested" | "application_linked" | "replacement_service_included";

export function getWorkflowMetaBadgeSpec(kind: WorkflowMetaBadgeKind) {
  if (kind === "action_required" || kind === "cancel_requested") return badgeStyleSpec("warning");
  if (kind === "application_linked") return badgeStyleSpec("info");
  return badgeStyleSpec("brand");
}

export type AuxiliaryMetaBadgeKind = "attached" | "pinned" | "owned" | "linked" | "integrated";

export function getAuxiliaryMetaBadgeSpec(kind: AuxiliaryMetaBadgeKind) {
  if (kind === "pinned") return badgeStyleSpec("brand");
  if (kind === "owned") return badgeStyleSpec("success");
  if (kind === "linked" || kind === "integrated") return badgeStyleSpec("info");
  return badgeStyleSpec("neutral");
}

export type OrderFlowBadgeState = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export type OrderKindBadgeState = "order" | "stringing_application" | "rental_order" | "rental";
export type OrderLinkBadgeState = "integrated" | "standalone" | "linked_order" | "rental" | "error";

export function flowBadgeTone(flow?: OrderFlowBadgeState): BadgeSemanticTone {
  if (!flow || flow === 3) return "neutral";
  if (flow === 8) return "brand";
  if (flow === 4 || flow === 5) return "warning";
  if (flow === 6 || flow === 7) return "info";
  return "neutral";
}

export function kindBadgeTone(kind: OrderKindBadgeState): BadgeSemanticTone {
  if (kind === "order") return "info";
  if (kind === "rental_order" || kind === "rental") return "success";
  return "neutral";
}

export function linkBadgeTone(state: OrderLinkBadgeState): BadgeSemanticTone {
  if (state === "integrated") return "info";
  if (state === "error") return "destructive";
  if (state === "rental") return "success";
  return "neutral";
}

export function flowBadgeClass(flow?: OrderFlowBadgeState) {
  return badgeToneClass(flowBadgeTone(flow));
}

export function kindBadgeClass(kind: OrderKindBadgeState) {
  return badgeToneClass(kindBadgeTone(kind));
}

export function linkBadgeClass(state: OrderLinkBadgeState) {
  return badgeToneClass(linkBadgeTone(state));
}

// 사용자 역할/상태 배지 전역 토큰
export const userRoleColors = {
  admin: SEMANTIC_BADGE.info,
  user: SEMANTIC_BADGE.neutral,
} as const;

export const userStatusColors = {
  active: SEMANTIC_BADGE.success,
  deleted: SEMANTIC_BADGE.destructive,
} as const;

export function getUserStatusBadge(isDeleted: boolean) {
  return {
    label: isDeleted ? "삭제됨" : "활성",
    color: isDeleted ? userStatusColors.deleted : userStatusColors.active,
  };
}

export const orderStatusColors: Record<string, string> = {
  대기중: SEMANTIC_BADGE.warning,
  처리중: SEMANTIC_BADGE.info,
  취소처리중: SEMANTIC_BADGE.warning,
  결제완료: SEMANTIC_BADGE.success,
  배송중: SEMANTIC_BADGE.info,
  배송완료: SEMANTIC_BADGE.success,
  구매확정: SEMANTIC_BADGE.success,
  취소: SEMANTIC_BADGE.destructive,
  환불: SEMANTIC_BADGE.destructive,
};

export function getOrderStatusTone(status?: string | null): BadgeSemanticTone {
  const normalized = String(status ?? "").trim();
  if (!normalized) return "neutral";
  if (normalized === "취소처리중") return "warning";
  const lower = normalized.toLowerCase();
  if (normalized.includes("취소") || normalized.includes("환불") || normalized === "부분취소")
    return "danger";
  if (
    [
      "canceled",
      "cancelled",
      "refunded",
      "refund_completed",
      "partial_canceled",
      "partialcanceled",
      "partial_cancelled",
    ].includes(lower)
  )
    return "danger";
  if (normalized === "결제완료" || normalized === "배송완료" || normalized === "구매확정")
    return "success";
  if (["paid", "payment_completed", "delivered", "confirmed", "purchase_confirmed"].includes(lower))
    return "success";
  if (
    normalized === "상품준비중" ||
    normalized === "배송중" ||
    normalized === "처리중" ||
    normalized === "배송준비중"
  )
    return "info";
  if (["shipped", "shipping_pending"].includes(lower)) return "info";
  if (normalized === "대기중") return "warning";
  if (lower === "pending") return "warning";
  return "neutral";
}

export function getOrderStatusBadgeSpec(status?: string | null) {
  return badgeStyleSpec(getOrderStatusTone(status));
}

export const paymentStatusColors: Record<string, string> = {
  결제완료: SEMANTIC_BADGE.success,
  결제대기: SEMANTIC_BADGE.warning,
  결제실패: SEMANTIC_BADGE.destructive,
  결제취소: SEMANTIC_BADGE.destructive,
  패키지차감: SEMANTIC_BADGE.info,
  주문결제포함: SEMANTIC_BADGE.success,
  대여결제포함: SEMANTIC_BADGE.success,
  확인필요: SEMANTIC_BADGE.warning,
  환불: SEMANTIC_BADGE.destructive,
};

export function getPaymentStatusTone(status?: string | null): BadgeSemanticTone {
  const normalized = String(status ?? "").trim();
  if (!normalized) return "neutral";
  const lower = normalized.toLowerCase();
  if (
    [
      "canceled",
      "cancelled",
      "refunded",
      "refund_completed",
      "partial_canceled",
      "partialcanceled",
      "partial_cancelled",
    ].includes(lower)
  )
    return "danger";
  if (normalized.includes("실패") || normalized.includes("취소") || normalized.includes("환불"))
    return "danger";
  if (
    normalized === "결제완료" ||
    normalized === "결제 완료" ||
    normalized === "결제 불필요" ||
    normalized === "주문결제포함" ||
    normalized === "대여결제포함"
  )
    return "success";
  if (lower === "paid" || lower === "payment_completed") return "success";
  if (normalized === "패키지차감") return "info";
  if (
    normalized === "결제대기" ||
    normalized === "결제 대기" ||
    normalized === "입금 확인 대기" ||
    normalized === "결제 확인 대기" ||
    normalized === "결제 또는 입금 확인 대기"
  )
    return "warning";
  if (lower === "pending") return "warning";
  if (normalized === "확인필요") return "warning";
  return "neutral";
}

export function getPaymentStatusBadgeSpec(status?: string | null) {
  return badgeStyleSpec(getPaymentStatusTone(status));
}

export const orderTypeColors: Record<string, string> = {
  상품: SEMANTIC_BADGE.info,
  서비스: SEMANTIC_BADGE.brand,
  클래스: SEMANTIC_BADGE.warning,
};

export const shippingStatusColors: Record<string, string> = {
  등록됨: SEMANTIC_BADGE.success,
  미등록: SEMANTIC_BADGE.destructive,
  방문수령: SEMANTIC_BADGE.brand,
  퀵배송: SEMANTIC_BADGE.info,
  미입력: SEMANTIC_BADGE.neutral,
};

//"수령방식" 전용 색상(테이블 분리용)
export const shippingMethodColors: Record<string, string> = {
  택배: SEMANTIC_BADGE.neutral,
  방문: shippingStatusColors["방문수령"],
  퀵: shippingStatusColors["퀵배송"],
  "선택 없음": shippingStatusColors["미입력"],
};

export function getShippingMethodTone(label?: string | null): BadgeSemanticTone {
  if (label === "방문") return "brand";
  if (label === "퀵") return "info";
  if (label === "택배") return "neutral";
  return "neutral";
}
// "운송장" 전용 색상(테이블 분리용)
export const trackingStatusColors: Record<string, string> = {
  등록됨: shippingStatusColors["등록됨"],
  미등록: shippingStatusColors["미등록"],
  해당없음: SEMANTIC_BADGE.neutral,
};

export function getTrackingTone(label?: string | null): BadgeSemanticTone {
  if (label === "등록됨") return "success";
  if (label === "미등록") return "danger";
  return "neutral";
}

export function getShippingBadge(order: Order) {
  const shippingRaw =
    (order.shippingInfo as any)?.shippingMethod ?? (order.shippingInfo as any)?.deliveryMethod;
  const code = normalizeOrderShippingMethod(shippingRaw);
  const tn = order.shippingInfo?.invoice?.trackingNumber?.trim() ?? "";

  let label: keyof typeof shippingStatusColors = "미입력";
  if (code === "courier") label = tn ? "등록됨" : "미등록";
  else if (code === "quick") label = "퀵배송";
  else if (code === "visit") label = "방문수령";

  const displayLabel =
    label === "미입력"
      ? "선택 없음"
      : code === "courier" && (label === "등록됨" || label === "미등록")
        ? `택배 · ${label}`
        : label;

  return { label, displayLabel, color: shippingStatusColors[label]! };
}

/**
 * 수령방식 컬럼 전용 배지
 * - courier => 택배
 * - visit   => 방문
 * - quick   => 퀵
 * - null    => 선택 없음
 */
export function getShippingMethodBadge(order: Order) {
  const servicePickupMethod = (order as any)?.servicePickupMethod as
    "SELF_SEND" | "COURIER_VISIT" | "SHOP_VISIT" | null | undefined;

  const codeFromPickup =
    servicePickupMethod === "SHOP_VISIT"
      ? "visit"
      : servicePickupMethod === "SELF_SEND" || servicePickupMethod === "COURIER_VISIT"
        ? "courier"
        : undefined;

  const shippingRaw =
    (order.shippingInfo as any)?.shippingMethod ?? (order.shippingInfo as any)?.deliveryMethod;
  const code = normalizeOrderShippingMethod(shippingRaw) ?? codeFromPickup;

  const label =
    code === "courier" ? "택배" : code === "visit" ? "방문" : code === "quick" ? "퀵" : "선택 없음";
  const displayLabel = label;

  const tone = getShippingMethodTone(label);
  return {
    code,
    label,
    displayLabel,
    tone,
    variant: badgeToneVariant(tone),
    color: shippingMethodColors[label]!,
  };
}

/**
 * 운송장 컬럼 전용 배지
 * - courier(택배)만 등록됨/미등록 의미가 있음
 * - 방문/퀵/선택없음은 운송장 "해당없음"으로 통일
 */
export function getTrackingBadge(order: Order) {
  const shippingRaw =
    (order.shippingInfo as any)?.shippingMethod ?? (order.shippingInfo as any)?.deliveryMethod;
  const code = normalizeOrderShippingMethod(shippingRaw);
  if (code !== "courier") {
    return {
      label: "해당없음" as const,
      tone: "neutral" as const,
      variant: "neutral" as const,
      color: trackingStatusColors["해당없음"],
    };
  }

  const tn = order.shippingInfo?.invoice?.trackingNumber?.trim() ?? "";
  const label: "등록됨" | "미등록" = tn ? "등록됨" : "미등록";
  const tone = getTrackingTone(label);
  return {
    label,
    tone,
    variant: badgeToneVariant(tone),
    color: trackingStatusColors[label],
  };
}

export function getRentalStatusTone(status?: string | null): BadgeSemanticTone {
  const normalized = String(status ?? "")
    .trim()
    .toLowerCase();
  if (!normalized) return "neutral";
  if (normalized === "paid" || normalized === "인도 대기") return "info";
  if (normalized === "결제완료") return "success";
  if (normalized === "out" || normalized === "rented" || normalized === "대여중") return "info";
  if (normalized === "returned" || normalized === "반납완료") return "success";
  if (normalized === "overdue" || normalized === "연체") return "danger";
  if (normalized === "pending" || normalized === "대기중") return "warning";
  if (
    normalized === "canceled" ||
    normalized === "cancelled" ||
    normalized === "취소" ||
    normalized === "취소됨"
  )
    return "danger";
  return "neutral";
}

export function getRentalStatusBadgeSpec(status?: string | null) {
  return badgeStyleSpec(getRentalStatusTone(status));
}

export const applicationStatusColors = {
  접수완료: SEMANTIC_BADGE.info,
  "검토 중": SEMANTIC_BADGE.warning,
  "작업 중": SEMANTIC_BADGE.warning,
  교체완료: SEMANTIC_BADGE.success,
  취소: SEMANTIC_BADGE.destructive,
  default: SEMANTIC_BADGE.neutral,
} as const;

export function getApplicationStatusTone(status?: string | null): BadgeSemanticTone {
  const normalized = String(status ?? "").trim();
  if (!normalized) return "neutral";
  const lower = normalized.toLowerCase();
  if (normalized === "교체완료" || ["completed", "done", "work_done"].includes(lower))
    return "success";
  if (normalized === "작업 중" || lower === "in_progress") return "info";
  if (normalized === "검토 중" || lower === "reviewing") return "info";
  if (normalized === "작업 대기" || lower === "work_pending") return "warning";
  if (normalized === "접수완료" || lower === "received") return "warning";
  if (normalized.includes("취소") || lower === "canceled" || lower === "cancelled") return "danger";
  return "neutral";
}

export function getApplicationStatusBadgeSpec(status?: string | null) {
  return badgeStyleSpec(getApplicationStatusTone(status));
}

/** ---------------------- QnA 배지 (카테고리/답변 상태) ---------------------- */
export const qnaCategoryColors: Record<QnaCategory, string> = {
  상품문의: SEMANTIC_BADGE.info,
  "주문/결제": SEMANTIC_BADGE.brand,
  배송: SEMANTIC_BADGE.warning,
  "환불/교환": SEMANTIC_BADGE.destructive,
  서비스: SEMANTIC_BADGE.success,
  아카데미: SEMANTIC_BADGE.brand,
  회원: SEMANTIC_BADGE.warning,
  일반문의: SEMANTIC_BADGE.neutral,
};

/** 안전 헬퍼: 잘못된 값이 와도 기본 회색으로 */
export function getQnaCategoryColor(label?: QnaCategory | string | null) {
  return getQnaCategoryBadgeSpec(label).className;
}

export function getQnaCategoryTone(label?: QnaCategory | string | null): BadgeSemanticTone {
  if (!label) return "neutral";
  if (label === "상품문의") return "info";
  if (label === "주문/결제" || label === "아카데미") return "brand";
  if (label === "배송" || label === "회원") return "warning";
  if (label === "환불/교환") return "danger";
  if (label === "서비스") return "success";
  return "neutral";
}

export function getQnaCategoryBadgeSpec(label?: QnaCategory | string | null) {
  return badgeStyleSpec(getQnaCategoryTone(label));
}

/** 답변 상태 배지 색상 */
export function getAnswerStatusColor(answered: boolean) {
  return getAnswerStatusBadgeSpec(answered).className;
}

export function getAnswerStatusTone(answered: boolean): BadgeSemanticTone {
  return answered ? "success" : "warning";
}

export function getAnswerStatusBadgeSpec(answered: boolean) {
  return badgeStyleSpec(getAnswerStatusTone(answered));
}

/** ---------------------- Notice / Review 전용 배지 ---------------------- */
export const noticePinColor = SEMANTIC_BADGE.brand;

export type ReviewType = "product" | "service" | "etc";
export const reviewTypeColors: Record<ReviewType, string> = {
  product: SEMANTIC_BADGE.info,
  service: SEMANTIC_BADGE.brand,
  etc: SEMANTIC_BADGE.neutral,
};
export function getReviewTypeColor(t?: string | null) {
  return getReviewTypeBadgeSpec(t).className;
}

export function getReviewTypeTone(t?: string | null): BadgeSemanticTone {
  if (t === "service" || t === "lesson") return "brand";
  if (t === "product" || t === "stringing") return "info";
  return "neutral";
}

export function getReviewTypeBadgeSpec(t?: string | null) {
  return badgeStyleSpec(getReviewTypeTone(t));
}

export function getNoticeCategoryTone(label?: string | null): BadgeSemanticTone {
  const normalized = String(label ?? "").trim();
  if (!normalized) return "neutral";
  if (normalized === "이벤트") return "success";
  if (normalized === "아카데미") return "info";
  if (normalized === "긴급") return "danger";
  return "neutral";
}

export function getNoticeCategoryBadgeSpec(label?: string | null) {
  return badgeStyleSpec(getNoticeCategoryTone(label));
}

export function getUserRoleBadgeSpec(role?: string | null) {
  return badgeStyleSpec(role === "superadmin" ? "warning" : role === "admin" ? "info" : "neutral");
}

export function getCurrentSessionBadgeSpec(isCurrent: boolean) {
  return badgeStyleSpec(isCurrent ? "brand" : "neutral");
}

export function getSessionDeviceBadgeSpec(deviceType?: string | null) {
  if (deviceType === "mobile") return badgeStyleSpec("info");
  if (deviceType === "tablet") return badgeStyleSpec("brand");
  return badgeStyleSpec("neutral");
}

/** ---------------------- Notice 카테고리 & 첨부 배지 ---------------------- */
export const noticeCategoryColors: Record<string, string> = {
  일반: SEMANTIC_BADGE.neutral,
  이벤트: SEMANTIC_BADGE.success,
  아카데미: SEMANTIC_BADGE.info,
  점검: SEMANTIC_BADGE.neutral,
  긴급: SEMANTIC_BADGE.destructive,
};

export function getNoticeCategoryColor(label?: string | null) {
  return getNoticeCategoryBadgeSpec(label).className;
}

/** 첨부(이미지/파일) 배지 색 */
export const attachImageColor = SEMANTIC_BADGE.info;
export const attachFileColor = SEMANTIC_BADGE.neutral;

/** ---------------------- Used Rackets 배지(대여/상태) ---------------------- */
export type UsedBadgeKind = "rental" | "condition";

export type RacketConditionState = "A" | "B" | "C" | "D";
export type RacketAvailabilityState =
  | "purchase_available"
  | "purchase_rental_available"
  | "low_stock"
  | "rented"
  | "all_rented"
  | "sold"
  | "unavailable"
  | "loading"
  | "lookup_failed";

export function getRacketAvailabilityState(input: {
  ready: boolean;
  lookupFailed?: boolean;
  quantity: number;
  available: number;
  rentedCount?: number;
  rentalEnabled?: boolean;
  status?: string | null;
  isVisible?: boolean;
}): RacketAvailabilityState {
  if (input.lookupFailed) return "lookup_failed";
  if (!input.ready) return "loading";
  if (!Number.isFinite(input.quantity) || !Number.isFinite(input.available)) return "lookup_failed";
  const status = String(input.status ?? "").trim().toLowerCase();
  if (status === "sold") return "sold";
  if (status === "rented") return "all_rented";
  if (status === "inactive" || status === "비노출" || input.isVisible === false) {
    return "unavailable";
  }
  if (input.quantity <= 0) return "sold";
  if (input.available <= 0) return (input.rentedCount ?? 0) > 0 ? "all_rented" : "unavailable";
  if (input.available === 1 && input.quantity > 1) return "low_stock";
  return input.rentalEnabled ? "purchase_rental_available" : "purchase_available";
}

export function canPurchaseRacket(state: RacketAvailabilityState) {
  return state === "purchase_available" || state === "purchase_rental_available" || state === "low_stock";
}

const RACKET_CONDITION_META: Record<
  RacketConditionState,
  { label: string; tone: BadgeSemanticTone }
> = {
  A: { label: "A · 최상", tone: "success" },
  B: { label: "B · 양호", tone: "info" },
  C: { label: "C · 보통", tone: "warning" },
  D: { label: "D · 사용감 있음", tone: "danger" },
};

const RACKET_AVAILABILITY_META: Record<
  RacketAvailabilityState,
  { label: string; tone: BadgeSemanticTone; emphasis: BadgeEmphasis }
> = {
  purchase_available: { label: "구매 가능", tone: "success", emphasis: "soft" },
  purchase_rental_available: {
    label: "구매·대여 가능",
    tone: "success",
    emphasis: "soft",
  },
  low_stock: { label: "재고 부족", tone: "warning", emphasis: "soft" },
  rented: { label: "대여 중", tone: "warning", emphasis: "soft" },
  all_rented: { label: "전량 대여 중", tone: "warning", emphasis: "soft" },
  sold: { label: "판매 완료", tone: "neutral", emphasis: "solid" },
  unavailable: { label: "현재 이용 불가", tone: "neutral", emphasis: "outline" },
  loading: { label: "상태 확인 중", tone: "neutral", emphasis: "outline" },
  lookup_failed: { label: "재고 확인 실패", tone: "neutral", emphasis: "outline" },
};

export function racketConditionBadgeSpec(
  state?: string | null,
  surface: BadgeSurface = "inline",
): BadgeDisplaySpec {
  const rawState = String(state ?? "").trim();
  const normalized = rawState.toUpperCase();
  const known = RACKET_CONDITION_META[normalized as RacketConditionState];
  return badgeDisplaySpec({
    label: known?.label ?? (rawState || "상태 확인"),
    tone: known?.tone ?? "neutral",
    emphasis: surface === "image" ? "solid" : "soft",
    size: "md",
    shape: "rounded",
    priority: 0,
  });
}

export function racketAvailabilityBadgeSpec(
  state: RacketAvailabilityState,
  surface: BadgeSurface = "inline",
): BadgeDisplaySpec {
  const meta = RACKET_AVAILABILITY_META[state];
  return badgeDisplaySpec({
    label: meta.label,
    tone: meta.tone,
    emphasis: surface === "image" ? "solid" : meta.emphasis,
    size: "md",
    shape: "rounded",
    priority: 0,
  });
}

export function racketInspectionBadgeSpec(surface: BadgeSurface = "inline"): BadgeDisplaySpec {
  return badgeDisplaySpec({
    label: "검수 완료",
    tone: "info",
    emphasis: surface === "image" ? "solid" : "outline",
    size: "md",
    shape: "rounded",
    priority: 0,
  });
}

const USED_BADGE_PROMINENT = {
  rentalAvailable: "success",
  rentalUnavailable: "danger",
  rentalRented: "neutral",
  rentalPending: "info",
  conditionA: "success",
  conditionB: "info",
  conditionC: "warning",
  conditionD: "danger",
} as const;

const USED_BADGE_META: Record<
  UsedBadgeKind,
  Record<string, { label: string; tone: BadgeSemanticTone }>
> = {
  rental: {
    available: {
      label: "대여 가능",
      tone: USED_BADGE_PROMINENT.rentalAvailable,
    },
    unavailable: {
      label: "대여 불가",
      tone: USED_BADGE_PROMINENT.rentalUnavailable,
    },
    rented: { label: "대여 중", tone: USED_BADGE_PROMINENT.rentalRented },
    pending: {
      label: "예약 대기",
      tone: USED_BADGE_PROMINENT.rentalPending,
    },
  },
  condition: {
    A: { label: "최상", tone: USED_BADGE_PROMINENT.conditionA },
    B: { label: "양호", tone: USED_BADGE_PROMINENT.conditionB },
    C: { label: "보통", tone: USED_BADGE_PROMINENT.conditionC },
    D: { label: "하", tone: USED_BADGE_PROMINENT.conditionD },
  },
};

export function usedBadgeMeta(
  kind: UsedBadgeKind,
  state: string,
  surface: BadgeSurface = "inline",
) {
  const meta = USED_BADGE_META[kind]?.[state];
  const tone = meta?.tone ?? "neutral";
  return {
    label: meta?.label ?? state,
    tone,
    className: surface === "image" ? imageBadgeClass(tone) : badgeToneClass(tone),
  };
}

export type BoardBadgeKind = "free" | "market" | "gear";

export type BoardCategoryTone = "neutral" | "info" | "success" | "warning" | "danger";

export const boardCategoryToneMap: Record<BoardBadgeKind, Record<string, BoardCategoryTone>> = {
  free: {
    general: "neutral",
    info: "info",
    qna: "success",
    tip: "warning",
    etc: "neutral",
  },
  market: {
    racket: "info",
    string: "info",
    equipment: "warning",
  },
  gear: {
    racket: "info",
    string: "info",
    shoes: "warning",
    bag: "neutral",
    apparel: "danger",
    grip: "success",
    accessory: "warning",
    ball: "warning",
    other: "neutral",
  },
};

export function getBoardCategoryTone(
  kind: BoardBadgeKind,
  category?: string | null,
): BoardCategoryTone {
  const categoryKey = category ?? "";
  return boardCategoryToneMap[kind][categoryKey] ?? "neutral";
}

export function academyBadgeVariant() {
  return "brand" as const;
}

export function packagesBadgeVariant(kind: "hero" | "selection" | "benefits" | "faq") {
  if (kind === "hero" || kind === "benefits") return "neutral" as const;
  return "brand" as const;
}

export function racketStockBadgeVariant(state: "sold" | "allRented" | "available" | "rented") {
  if (state === "sold") return "neutral" as const;
  if (state === "allRented") return "danger" as const;
  if (state === "rented") return "warning" as const;
  return "brand" as const;
}

export function adminPostVisibilityBadgeVariant(status: "public" | "hidden") {
  return status === "public" ? ("brand" as const) : ("neutral" as const);
}

export function adminReportTargetBadgeVariant(targetType: "post" | "comment") {
  return targetType === "post" ? ("neutral" as const) : ("info" as const);
}

export function adminReportStatusBadgeVariant(status: "pending" | "resolved" | "rejected") {
  if (status === "pending") return "warning" as const;
  if (status === "resolved") return "success" as const;
  return "danger" as const;
}
