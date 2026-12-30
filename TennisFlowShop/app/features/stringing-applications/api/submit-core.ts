import { isNicePaymentsEnabled } from "@/lib/payments/provider-flags";
import { createHash } from "node:crypto";
import type { ClientSession, Db, Document, ObjectId } from "mongodb";
import { ObjectId as MongoObjectId } from "mongodb";

import {
  finalizeMemberIntent, getMemberIntentMode, intentError, isMemberIntentId, readMemberIntent,
} from "@/app/features/stringing-applications/api/member-submission-intent";
import { normalizeCollection } from "@/app/features/stringing-applications/lib/collection";
import {
  applyPackageToServiceFee,
  resolvePackageUsage,
  resolveRequiredPassCountFromInput,
} from "@/app/features/stringing-applications/lib/package-pricing";
import {
  loadStringingSettings,
  resolveDaySchedule,
  STRINGING_NICE_HOLD_MS,
} from "@/app/features/stringing-applications/lib/slotEngine";
import { normalizeEmail } from "@/lib/claims";
import { calcStringingMountingFeeByProductId, calcStringingTotal } from "@/lib/pricing";
import { consumePass, findOneActivePassForUser } from "@/lib/passes.service";
import { productVisibilityFilterFor } from "@/lib/public-visibility";
import { createPortfolioDemoInteractionMeta, shouldPreservePortfolioDemoInventory } from "@/lib/portfolio-demo/interactive.server";
import { getVisibilityViewerFromCookies } from "@/lib/public-visibility-viewer";
import { normalizeEmailForSearch } from "@/lib/search-email";
import { guardVisitReservation } from "@/app/features/stringing-applications/lib/visitReservationGuard";
import { isOrderCancellationInFlight, orderCancelSnapshot, OrderCancelConflict } from "@/lib/orders/cancel-write-guard";

// 생성·재사용·제출과 주문 취소가 같은 부모 문서에 실제 쓰기를 수행하게 한다.
export async function saveStringingParentOrder(
  db: Db,
  order: Document,
  session: ClientSession,
  linkage: { isStringServiceApplied?: boolean; stringingApplicationId?: string } = {},
): Promise<void> {
  if (isOrderCancellationInFlight(order)) {
    throw Object.assign(new OrderCancelConflict("취소 처리 중이거나 종료된 주문에는 신청할 수 없습니다."), { status: 409 });
  }
  const previousTime = order.updatedAt instanceof Date ? order.updatedAt.getTime()
    : typeof order.updatedAt === "string" ? Date.parse(order.updatedAt) : NaN;
  const updatedAt = new Date(Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0));
  if (!Number.isFinite(updatedAt.getTime())) {
    throw Object.assign(new OrderCancelConflict("주문의 수정 시각을 확인해야 합니다."), { status: 409 });
  }
  const saved = await db.collection("orders").updateOne({
    ...orderCancelSnapshot(order), updatedAt: order.updatedAt ?? null,
  }, {
    $set: { ...linkage, updatedAt: typeof order.updatedAt === "string" ? updatedAt.toISOString() : updatedAt },
  }, { session });
  if (!saved.acknowledged || saved.matchedCount !== 1 || saved.modifiedCount !== 1) {
    throw Object.assign(new OrderCancelConflict(), { status: 409 });
  }
}

export type StringingApplicationInput = {
  applicationId?: string;
  niceSubmissionKey?: string;
  niceSubmissionIntentId?: string;
  niceSubmissionOwner?: string;
  expectedApplicantOwner?: string;
  recoverNiceSubmission?: boolean;
  orderId?: string;
  rentalId?: string;
  name: string;
  phone: string;
  email?: string;
  shippingInfo?: {
    name?: string;
    phone?: string;
    email?: string;
    address?: string;
    addressDetail?: string;
    postalCode?: string;
    depositor?: string;
    bank?: string;
    deliveryRequest?: string;
    collectionMethod?: string;
  };
  racketType?: string;
  stringTypes: string[];
  customStringName?: string;
  preferredDate?: string;
  preferredTime?: string;
  requirements?: string;
  packageOptOut?: boolean;
  paymentMethod?: "bank_transfer" | "nicepay";
  selectedGauge?: string;
  selectedColor?: string;
  selectedColorLabel?: string;
  selectedColorHex?: string;
  selectedColorImage?: string;
  lines?: Array<{
    racketType?: string;
    stringProductId?: string;
    stringName?: string;
    tensionMain?: string;
    tensionCross?: string;
    note?: string;
    mountingFee?: number;
  }>;
};

type SubmitCoreParams = {
  db: Db;
  input: StringingApplicationInput;
  userId: ObjectId | null;
  guestOrderId?: string | null;
  guestRentalId?: string | null;
  session?: ClientSession;
};

export type SubmitCoreResult = {
  applicationId: ObjectId;
  orderObjectId: ObjectId | null;
  rentalObjectId: ObjectId | null;
  stringingSubmitted: true;
  replayed?: boolean;
};

function toObjectIdOrThrow(id: unknown, fieldName: string): ObjectId | null {
  if (typeof id !== "string" || !id.trim()) return null;
  if (!MongoObjectId.isValid(id)) {
    throw Object.assign(new Error(`유효하지 않은 ${fieldName}입니다.`), {
      status: 400,
    });
  }
  return new MongoObjectId(id);
}

function isSameObjectId(a: unknown, b: ObjectId): boolean {
  return !!a && MongoObjectId.isValid(String(a)) && String(a) === String(b);
}

async function applyStringingVariantInventoryDeduction(params: {
  db: Db;
  productId: ObjectId;
  product: any;
  selectedColor?: string;
  selectedGauge?: string;
  quantity: number;
  session?: ClientSession;
}) {
  const { db, productId, product, selectedColor, selectedGauge, quantity, session } = params;
  const variantInventories = Array.isArray(product?.variantInventories)
    ? product.variantInventories
    : [];
  if (variantInventories.length === 0) {
    return { status: "not_managed" as const };
  }

  if (!selectedColor || !selectedGauge) {
    throw Object.assign(new Error("색상과 게이지(굵기)를 모두 선택해주세요."), {
      status: 400,
      code: "VARIANT_SELECTION_REQUIRED",
    });
  }

  const variantRow = variantInventories.find(
    (row: any) =>
      String(row?.colorValue ?? "").trim() === selectedColor &&
      String(row?.gaugeValue ?? "").trim() === selectedGauge,
  );
  if (!variantRow) {
    throw Object.assign(new Error("선택한 옵션 조합 정보를 찾을 수 없습니다."), {
      status: 400,
      code: "VARIANT_NOT_FOUND",
    });
  }
  if (variantRow?.isSoldOut === true) {
    throw Object.assign(new Error("선택한 옵션 조합은 현재 품절입니다."), {
      status: 409,
      code: "VARIANT_SOLD_OUT",
    });
  }
  if (Number(variantRow?.stock ?? 0) < quantity) {
    throw Object.assign(new Error("선택한 옵션 조합의 재고가 부족합니다."), {
      status: 409,
      code: "VARIANT_INSUFFICIENT_STOCK",
    });
  }

  if (shouldPreservePortfolioDemoInventory()) return { status: "preserved" as const };

  const result = await db.collection("products").updateOne(
    {
      _id: productId,
      ...productVisibilityFilterFor(await getVisibilityViewerFromCookies()),
      "inventory.stock": { $gte: quantity },
      variantInventories: {
        $elemMatch: {
          colorValue: selectedColor,
          gaugeValue: selectedGauge,
          isSoldOut: { $ne: true },
          stock: { $gte: quantity },
        },
      },
    },
    {
      $inc: {
        productRevision: 1,
        "variantInventories.$[variant].stock": -quantity,
        "colorInventories.$[color].stock": -quantity,
        "gaugeInventories.$[gauge].stock": -quantity,
        "inventory.stock": -quantity,
        sold: quantity,
      },
    },
    {
      arrayFilters: [
        {
          "variant.colorValue": selectedColor,
          "variant.gaugeValue": selectedGauge,
        },
        { "color.value": selectedColor },
        { "gauge.value": selectedGauge },
      ],
      session,
    },
  );

  if (!result.matchedCount || !result.modifiedCount) {
    throw Object.assign(new Error("선택한 옵션 조합의 재고가 부족합니다."), {
      status: 409,
      code: "VARIANT_INSUFFICIENT_STOCK",
    });
  }

  return { status: "deducted" as const };
}

export async function submitStringingApplicationCore({
  db,
  input,
  userId,
  guestOrderId,
  guestRentalId,
  session,
}: SubmitCoreParams): Promise<SubmitCoreResult> {
  if (!session?.inTransaction()) {
    const transaction = session ?? db.client.startSession();
    try {
      const result = await transaction.withTransaction(() => submitStringingApplicationCore({
        db, input, userId, guestOrderId, guestRentalId, session: transaction,
      }));
      if (!result) throw new Error("STRINGING_APPLICATION_TRANSACTION_FAILED");
      return result;
    } finally {
      if (!session) await transaction.endSession();
    }
  }
  const {
    applicationId: bodyAppId,
    orderId,
    rentalId,
    name,
    phone,
    email,
    shippingInfo,
    racketType,
    stringTypes,
    customStringName,
    preferredDate,
    preferredTime,
    requirements,
    packageOptOut,
    paymentMethod,
    selectedGauge,
    selectedColor,
    selectedColorLabel,
    selectedColorHex,
    selectedColorImage,
    lines,
  } = input;

  if (input.expectedApplicantOwner !== undefined &&
      input.expectedApplicantOwner !== (userId ? `member:${userId}` : "guest")) {
    throw intentError("OWNER_CHANGED", "신청자가 변경되었습니다. 다시 확인해 주세요.", 403);
  }

  const hashSubmissionRequest = () => createHash("sha256").update(JSON.stringify([
    name, phone, email, shippingInfo, racketType, stringTypes, customStringName, preferredDate, preferredTime,
    requirements, packageOptOut, paymentMethod, selectedGauge, selectedColor, selectedColorLabel, selectedColorHex,
    selectedColorImage, lines,
  ])).digest("hex");
  let memberIntent: Awaited<ReturnType<typeof readMemberIntent>> | undefined;
  if (input.niceSubmissionIntentId !== undefined) {
    if (!userId) throw intentError("MEMBER_REQUIRED", "로그인 후 이용해 주세요.", 401);
    if (input.niceSubmissionOwner !== `member:${userId}`) {
      throw intentError("OWNER_CHANGED", "로그인 상태를 다시 확인해 주세요.", 403);
    }
    if (!isMemberIntentId(input.niceSubmissionIntentId) || bodyAppId !== undefined ||
        orderId || rentalId || input.niceSubmissionKey !== undefined || input.recoverNiceSubmission ||
        paymentMethod !== "nicepay") {
      throw intentError("INVALID_INTENT", "단독 카드 신청 의도를 확인해 주세요.", 400);
    }
    memberIntent = await readMemberIntent(db, userId, new MongoObjectId(input.niceSubmissionIntentId), session);
    if (memberIntent.status === "submitted") {
      if (memberIntent.requestHash !== hashSubmissionRequest() || !memberIntent.applicationId?.equals(memberIntent._id)) {
        throw intentError("INTENT_CONFLICT", "이미 저장된 신청과 요청이 다릅니다.");
      }
      const saved = await db.collection("stringing_applications").findOne({
        _id: memberIntent.applicationId, userId, niceSubmissionIntentId: memberIntent._id,
        orderId: null, rentalId: null, paymentMethod: "nicepay", status: { $ne: "draft" },
      }, { session, projection: { _id: 1 } });
      if (!saved) throw intentError("INTENT_CONFLICT", "저장된 신청을 확인할 수 없습니다.");
      return { applicationId: saved._id, orderObjectId: null, rentalObjectId: null, stringingSubmitted: true, replayed: true };
    }
    if (memberIntent.status !== "editing") throw intentError("INTENT_CONFLICT", "종료된 신청 의도입니다.");
    if (await getMemberIntentMode(db, session) !== "enabled") {
      throw intentError("INTENT_DISABLED", "새 카드 신청을 저장할 수 없습니다.", 503);
    }
  }

  let niceSubmission: { id: ObjectId; hash: string; requestHash: string } | undefined;
  if (input.niceSubmissionKey !== undefined || input.recoverNiceSubmission) {
    const key = input.niceSubmissionKey;
    if (typeof key !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key) ||
        bodyAppId || orderId || rentalId || paymentMethod !== "nicepay") {
      throw Object.assign(new Error("카드 신청 요청 정보를 확인해주세요."), { status: 400 });
    }
    const owner = userId ? `member:${userId}` : "guest";
    if (input.niceSubmissionOwner !== undefined && input.niceSubmissionOwner !== owner) {
      throw Object.assign(new Error("현재 로그인 상태를 다시 확인해주세요."), { status: 403 });
    }
    const hash = createHash("sha256").update(`stringing-nice:${key}`).digest("hex");
    const requestHash = hashSubmissionRequest();
    niceSubmission = { id: new MongoObjectId(hash.slice(0, 24)), hash, requestHash };
    const saved = await db.collection("stringing_applications").findOne({
      _id: niceSubmission.id, niceSubmissionKeyHash: hash, orderId: null, rentalId: null,
      paymentMethod: "nicepay", status: { $ne: "draft" },
    }, { session });
    if (saved && String(saved.userId ?? "") !== String(userId ?? "")) {
      throw Object.assign(new Error("처음 신청한 계정으로 신청 내역을 확인해주세요."), { status: 403 });
    }
    if (saved && !input.recoverNiceSubmission && saved.niceSubmissionRequestHash !== requestHash) {
      throw Object.assign(new Error("이미 저장된 카드 신청이 있습니다. 기존 카드 신청 이어가기에서 내용을 확인해주세요."), { status: 409 });
    }
    if (saved) return {
      applicationId: saved._id, orderObjectId: null, rentalObjectId: null, stringingSubmitted: true, replayed: true,
    };
    if (input.recoverNiceSubmission) {
      throw Object.assign(new Error("저장된 카드 신청을 찾지 못했습니다."), { status: 404 });
    }
  }

  if (!name || !phone || !Array.isArray(stringTypes) || stringTypes.length === 0) {
    throw Object.assign(new Error("필수 항목 누락"), { status: 400 });
  }

  const cm = normalizeCollection(shippingInfo?.collectionMethod ?? "self_ship");
  const orderObjectId = toObjectIdOrThrow(orderId, "orderId");
  const rentalObjectId = toObjectIdOrThrow(rentalId, "rentalId");

  if (orderObjectId && rentalObjectId) {
    throw Object.assign(new Error("orderId와 rentalId는 동시에 제출할 수 없습니다."), {
      status: 400,
    });
  }

  const bodyApplicationObjectId = toObjectIdOrThrow(bodyAppId, "applicationId");

  let requestedApplication: Document | null = null;
  if (bodyApplicationObjectId) {
    const existingApp = await db
      .collection("stringing_applications")
      .findOne(
        { _id: bodyApplicationObjectId },
        { session },
      );

    if (!existingApp) {
      throw Object.assign(new Error("수정 권한이 없는 신청서입니다."), {
        status: 403,
      });
    }

    const isMemberOwner = !!userId && isSameObjectId((existingApp as any).userId, userId);
    const isGuestOrderOwner =
      !userId &&
      !!guestOrderId &&
      !!(existingApp as any).orderId &&
      String((existingApp as any).orderId) === String(guestOrderId);
    const isGuestRentalOwner =
      !userId &&
      !!guestRentalId &&
      !!(existingApp as any).rentalId &&
      String((existingApp as any).rentalId) === String(guestRentalId);

    if (String(existingApp.orderId ?? "") !== String(orderObjectId ?? "") ||
        String(existingApp.rentalId ?? "") !== String(rentalObjectId ?? "")) {
      throw Object.assign(new Error("신청서 연결 대상이 다릅니다."), { status: 409 });
    }
    requestedApplication = existingApp;
    if (!isMemberOwner && !isGuestOrderOwner && !isGuestRentalOwner) {
      throw Object.assign(new Error("수정 권한이 없는 신청서입니다."), {
        status: 403,
      });
    }
  }

  let parentOrder: Document | null = null;
  if (orderObjectId) {
    const order = await db
      .collection("orders")
      .findOne({ _id: orderObjectId }, { projection: {
        _id: 1, userId: 1, guest: 1, status: 1, paymentStatus: 1,
        paymentInfo: 1, paymentNiceSync: 1, cancelRequest: 1, shippingInfo: 1, updatedAt: 1,
      }, session });
    if (!order) {
      throw Object.assign(new Error("접근할 수 없는 주문입니다."), {
        status: 403,
      });
    }

    const isOwner = !!userId && isSameObjectId((order as any).userId, userId);
    const isGuestOrder = !userId && (!(order as any).userId || (order as any).guest === true);
    const guestOwns =
      !!isGuestOrder && !!guestOrderId && String(guestOrderId) === String((order as any)._id);
    if (!isOwner && !guestOwns) {
      throw Object.assign(new Error("접근할 수 없는 주문입니다."), {
        status: 403,
      });
    }
    if (isOrderCancellationInFlight(order)) {
      throw Object.assign(new OrderCancelConflict("취소 처리 중이거나 종료된 주문에는 신청할 수 없습니다."), { status: 409 });
    }
    parentOrder = order;
  }

  if (rentalObjectId) {
    const rental = await db
      .collection("rental_orders")
      .findOne({ _id: rentalObjectId }, { projection: { _id: 1, userId: 1 }, session });
    if (!rental) {
      throw Object.assign(new Error("접근할 수 없는 대여입니다."), {
        status: 403,
      });
    }

    const isOwner = !!userId && isSameObjectId((rental as any).userId, userId);
    const guestOwns =
      !userId &&
      !(rental as any).userId &&
      !!guestRentalId &&
      String(guestRentalId) === String((rental as any)._id);
    if (!isOwner && !guestOwns) {
      throw Object.assign(new Error("접근할 수 없는 대여입니다."), {
        status: 403,
      });
    }
  }

  // Resolve the persisted ID before consuming a pass or reserving a slot.
  // Both historical orderId representations refer to the same parent.
  const linkedFilter = orderObjectId
    ? { orderId: { $in: [orderObjectId, String(orderObjectId)] } }
    : null;
  if (linkedFilter && await db.collection("stringing_applications").findOne({
    ...linkedFilter, status: { $in: ["검토 중", "접수완료", "작업 중", "교체완료"] },
  }, { session })) {
    throw Object.assign(new Error("이미 제출된 주문 신청서입니다."), { status: 409 });
  }
  if (requestedApplication && requestedApplication.status !== "draft") {
    throw Object.assign(new Error("이미 제출되었거나 변경된 신청서입니다."), { status: 409 });
  }
  const existingDraft = linkedFilter
    ? await db.collection("stringing_applications").findOne({
        ...linkedFilter, status: "draft",
      }, { session, sort: { _id: 1 } })
    : null;
  const canonicalApplication = existingDraft ?? requestedApplication;
  if (canonicalApplication && (
    canonicalApplication.status !== "draft" ||
    (canonicalApplication.userId && (!userId || !isSameObjectId(canonicalApplication.userId, userId))) ||
    ![undefined, null, "none", "rejected"].includes(canonicalApplication.cancelRequest?.status)
  )) {
    throw Object.assign(new Error("이미 제출되었거나 변경된 신청서입니다."), { status: 409 });
  }
  const applicationId: ObjectId = canonicalApplication?._id ?? bodyApplicationObjectId ?? niceSubmission?.id ?? memberIntent?._id ?? new MongoObjectId();
  const targetId = applicationId;
  if (canonicalApplication) {
    const claimed = await db.collection("stringing_applications").updateOne({
      _id: targetId, status: "draft",
      userId: canonicalApplication.userId ?? null,
      orderId: canonicalApplication.orderId ?? null,
      rentalId: canonicalApplication.rentalId ?? null,
      paymentSource: canonicalApplication.paymentSource ?? null,
      cancelRequest: canonicalApplication.cancelRequest ?? null,
    }, { $set: { status: "검토 중" } }, { session });
    if (!claimed.matchedCount) {
      throw Object.assign(new Error("신청서가 변경되었습니다. 다시 확인해주세요."), { status: 409 });
    }
  }

  const usingLines = Array.isArray(lines) && lines.length > 0;
  const normalizedLines = usingLines
    ? await Promise.all(
        lines.map(async (line) => {
          const stringProductId = line.stringProductId ?? "custom";
          const serverMountingFee = await calcStringingMountingFeeByProductId(db, stringProductId);
          return {
            racketType: line.racketType ?? "",
            stringProductId,
            stringName:
              line.stringName ??
              (stringProductId === "custom"
                ? (customStringName ?? "커스텀 스트링")
                : "선택한 스트링"),
            tensionMain: line.tensionMain ?? "",
            tensionCross: line.tensionCross ?? "",
            note: line.note ?? "",
            mountingFee: serverMountingFee,
          };
        }),
      )
    : [];

  const normalizedStringItems = usingLines
    ? normalizedLines.map((line) => ({
        productId: line.stringProductId,
        name: line.stringName,
        quantity: 1,
        mountingFee: line.mountingFee,
      }))
    : stringTypes.map((id) => ({
        productId: id,
        name: id === "custom" ? customStringName?.trim() || "커스텀 스트링" : "선택한 스트링",
        quantity: 1,
      }));

  const stringDetails = {
    racketType: racketType ?? "",
    stringTypes,
    customStringName: customStringName ?? "",
    preferredDate: preferredDate ?? "",
    preferredTime: preferredTime ?? "",
    requirements: requirements ?? "",
    lines: normalizedLines,
  };

  const normalizedShippingInfo = {
    ...(shippingInfo ?? {}),
    collectionMethod: cm,
    address: cm === "visit" ? "" : (shippingInfo?.address ?? ""),
    addressDetail: cm === "visit" ? "" : (shippingInfo?.addressDetail ?? ""),
    postalCode: cm === "visit" ? "" : (shippingInfo?.postalCode ?? ""),
  };

  const serviceFeeBeforeRaw = usingLines
    ? normalizedLines.reduce((sum, line) => sum + Number(line.mountingFee ?? 0), 0)
    : await calcStringingTotal(db, stringTypes);
  const serviceFeeBefore = Math.max(
    0,
    Math.round(Number.isFinite(serviceFeeBeforeRaw) ? serviceFeeBeforeRaw : 0),
  );

  const packageUseCount = resolveRequiredPassCountFromInput({
    lines: normalizedLines,
    stringTypes,
  });

  // 멀티 슬롯 예약 정확도: 방문 예약은 라인 수(패스 사용량)만큼 슬롯 점유 길이가 늘어나므로
  // 신청서 저장 시 슬롯 수/총 소요시간을 함께 기록해 예약 엔진의 점유 계산과 일치시킨다.
  let visitSlotCount: number | null = null;
  let visitDurationMinutes: number | null = null;
  if (cm === "visit") {
    const slotCount = Math.max(1, Math.floor(packageUseCount || 1));
    let intervalMinutes = 30;

    if (preferredDate) {
      const settings = await loadStringingSettings(db);
      const schedule = resolveDaySchedule(settings, preferredDate);
      const resolvedInterval = Number(schedule.interval);
      if (Number.isFinite(resolvedInterval) && resolvedInterval > 0) {
        intervalMinutes = resolvedInterval;
      }
    }

    visitSlotCount = slotCount;
    visitDurationMinutes = slotCount * intervalMinutes;
  }

  let packageApplied = false;
  let packagePassId: ObjectId | null = null;
  let packageRedeemedAt: Date | null = null;

  if (userId) {
    const pass = await findOneActivePassForUser(db, userId);
    const packageUsage = resolvePackageUsage({
      hasPackage: !!pass,
      packageRemaining: Number(pass?.remainingCount ?? 0),
      requiredPassCount: packageUseCount,
      packageOptOut: !!packageOptOut,
    });

    if (pass && packageUsage.usingPackage && !shouldPreservePortfolioDemoInventory()) {
      await consumePass(db, pass._id, applicationId, packageUseCount, {
        session,
      });
      packageApplied = true;
      packagePassId = pass._id;
      packageRedeemedAt = new Date();
    }
  }

  const totalPriceRaw = applyPackageToServiceFee(serviceFeeBefore, {
    usingPackage: packageApplied,
  });
  const totalPrice = Math.max(0, Math.round(Number.isFinite(totalPriceRaw) ? totalPriceRaw : 0));
  const paymentSource = orderObjectId
    ? `order:${String(orderObjectId)}`
    : rentalObjectId
      ? `rental:${String(rentalObjectId)}`
      : undefined;
  const standalonePaymentMethod =
    !orderObjectId && !rentalObjectId && !packageApplied
      ? paymentMethod === "nicepay"
        ? "nicepay"
        : "bank_transfer"
      : null;
  if (standalonePaymentMethod === "nicepay" && !isNicePaymentsEnabled()) {
    throw intentError("PAYMENT_DISABLED", "현재 카드/간편결제를 사용할 수 없습니다.", 503);
  }
  if ((niceSubmission || memberIntent) && standalonePaymentMethod !== "nicepay") {
    throw Object.assign(new Error("적용할 결제수단을 다시 확인해주세요."), { status: 409 });
  }
  if (memberIntent && (!Number.isSafeInteger(totalPrice) || totalPrice <= 0)) {
    throw intentError("INTENT_CONFLICT", "카드로 결제할 서비스 금액을 확인해 주세요.");
  }
  if (userId && standalonePaymentMethod === "nicepay" && !memberIntent && await getMemberIntentMode(db, session) !== "legacy") {
    throw intentError("INTENT_REQUIRED", "최신 신청 상태를 확인하고 새 카드 신청을 시작해 주세요.");
  }
  const standalonePaymentInfo = standalonePaymentMethod
    ? {
        provider: standalonePaymentMethod === "nicepay" ? "nicepay" : "bank",
        method: standalonePaymentMethod === "nicepay" ? "card" : "무통장입금",
        status: "결제대기",
        ...(standalonePaymentMethod === "bank_transfer"
          ? {
              bank: normalizedShippingInfo.bank ?? null,
              depositor: normalizedShippingInfo.depositor ?? null,
            }
          : {}),
      }
    : null;

  const standalonePaymentFields = packageApplied
    ? {
        paymentMethod: "package",
        paymentStatus: "패키지 적용 완료",
        paymentInfo: {
          provider: "package",
          method: "패키지 사용",
          status: "패키지 적용 완료",
        },
      }
    : standalonePaymentInfo
      ? {
          paymentMethod: standalonePaymentMethod,
          paymentStatus: standalonePaymentInfo.status,
          paymentInfo: standalonePaymentInfo,
        }
      : {};

  const normalizedSelectedGauge =
    typeof selectedGauge === "string" && selectedGauge.trim() ? selectedGauge.trim() : undefined;
  const normalizedSelectedColor =
    typeof selectedColor === "string" && selectedColor.trim() ? selectedColor.trim() : undefined;
  const orderForGauge =
    orderObjectId && !rentalObjectId
      ? await db.collection("orders").findOne(
          { _id: orderObjectId },
          {
            projection: {
              items: 1,
            },
            session,
          },
        )
      : null;

  if (cm === "visit") {
    await guardVisitReservation({
      db,
      date: preferredDate ?? "",
      time: preferredTime ?? "",
      slotCount: visitSlotCount ?? 1,
      session,
      excludeApplicationId: targetId,
    });
  }

  const submittedAt = new Date();
  const updateDoc: Record<string, unknown> = {
    ...(shouldPreservePortfolioDemoInventory() ? createPortfolioDemoInteractionMeta() : {}),
    orderId: orderObjectId,
    rentalId: rentalObjectId,
    paymentSource,
    name,
    phone,
    email: email ?? "",
    searchEmailLower: normalizeEmailForSearch(email),
    contactEmail: normalizeEmail(email),
    contactPhone: phone.replace(/\D/g, "") || null,
    shippingInfo: normalizedShippingInfo,
    collectionMethod: cm,
    stringDetails,
    stringItems: normalizedStringItems,
    totalPrice,
    serviceFeeBefore,
    serviceFee: totalPrice,
    serviceAmount: totalPrice,
    ...standalonePaymentFields,
    packageApplied,
    packagePassId,
    packageRedeemedAt,
    status: "검토 중",
    submittedAt,
    userId,
    guestName: userId ? null : name,
    guestEmail: userId ? null : (email ?? ""),
    guestPhone: userId ? null : phone,
    userSnapshot: userId ? { name, email: email ?? "" } : null,
    updatedAt: new Date(),
    ...(cm === "visit" ? { visitSlotCount, visitDurationMinutes } : {}),
  };

  const existingApplication = await db
    .collection("stringing_applications")
    .findOne({ _id: targetId }, { projection: { _id: 1, meta: 1 }, session });

  const alreadyDeductedGaugeStock = Boolean(
    (existingApplication as any)?.meta?.gaugeStockDeductedAt,
  );
  const alreadyDeductedColorStock = Boolean(
    (existingApplication as any)?.meta?.colorStockDeductedAt,
  );

  const selectedProductIdCandidate =
    (Array.isArray(stringTypes) ? stringTypes.find((id) => id && id !== "custom") : undefined) ??
    normalizedStringItems.find((item) => item.productId && item.productId !== "custom")
      ?.productId ??
    normalizedLines.find((line) => line.stringProductId && line.stringProductId !== "custom")
      ?.stringProductId;

  const normalizedStringProductId =
    typeof selectedProductIdCandidate === "string" && selectedProductIdCandidate.trim()
      ? selectedProductIdCandidate.trim()
      : "";

  if (orderObjectId && !rentalObjectId && normalizedStringProductId) {
    const stringProductObjectId = toObjectIdOrThrow(normalizedStringProductId, "stringProductId");

    if (!stringProductObjectId) {
      throw Object.assign(new Error("유효하지 않은 stringProductId입니다."), {
        status: 400,
      });
    }

    const purchasedStringItem = Array.isArray((orderForGauge as any)?.items)
      ? (orderForGauge as any).items.find((item: any) => {
          const kind = item?.kind ?? "product";
          const productId = String(item?.productId ?? "");
          return kind === "product" && productId === String(stringProductObjectId);
        })
      : null;

    const selectedGaugeFromOrderItem =
      typeof purchasedStringItem?.selectedGauge === "string" &&
      purchasedStringItem.selectedGauge.trim()
        ? purchasedStringItem.selectedGauge.trim()
        : undefined;
    const selectedColorFromOrderItem =
      typeof purchasedStringItem?.selectedColor === "string" &&
      purchasedStringItem.selectedColor.trim()
        ? purchasedStringItem.selectedColor.trim()
        : undefined;

    const effectiveSelectedGauge = normalizedSelectedGauge ?? selectedGaugeFromOrderItem;
    const effectiveSelectedColor = normalizedSelectedColor ?? selectedColorFromOrderItem;

    const isStockAlreadyDeductedByOrderItem =
      Boolean(selectedGaugeFromOrderItem) && selectedGaugeFromOrderItem === effectiveSelectedGauge;
    const isColorStockAlreadyDeductedByOrderItem =
      Boolean(selectedColorFromOrderItem) && selectedColorFromOrderItem === effectiveSelectedColor;
    const isVariantStockAlreadyDeductedByOrderItem =
      isStockAlreadyDeductedByOrderItem && isColorStockAlreadyDeductedByOrderItem;

    const stringProduct = await db.collection("products").findOne(
      {
        _id: stringProductObjectId,
        ...productVisibilityFilterFor(await getVisibilityViewerFromCookies()),
      },
      {
        projection: {
          _id: 1,
          gaugeInventories: 1,
          gaugeOptions: 1,
          color: 1,
          colorOptions: 1,
          colorInventories: 1,
          variantInventories: 1,
        },
        session,
      },
    );

    const hasGaugeInventories =
      Array.isArray((stringProduct as any)?.gaugeInventories) &&
      (stringProduct as any).gaugeInventories.length > 0;
    const hasGaugeOptions =
      Array.isArray((stringProduct as any)?.gaugeOptions) &&
      (stringProduct as any).gaugeOptions.length > 0;
    const isGaugeSelectableProduct = hasGaugeInventories || hasGaugeOptions;

    if (isGaugeSelectableProduct && !effectiveSelectedGauge) {
      throw Object.assign(new Error("게이지(굵기)를 선택해주세요."), {
        status: 400,
        code: "GAUGE_REQUIRED",
      });
    }

    if (effectiveSelectedGauge) {
      updateDoc["meta.selectedGauge"] = effectiveSelectedGauge;
    }
    if (effectiveSelectedColor) {
      updateDoc["meta.selectedColor"] = effectiveSelectedColor;
    }
    if (typeof selectedColorLabel === "string" && selectedColorLabel.trim()) {
      updateDoc["meta.selectedColorLabel"] = selectedColorLabel.trim();
    }
    if (typeof selectedColorHex === "string" && selectedColorHex.trim()) {
      updateDoc["meta.selectedColorHex"] = selectedColorHex.trim();
    }
    if (typeof selectedColorImage === "string" && selectedColorImage.trim()) {
      updateDoc["meta.selectedColorImage"] = selectedColorImage.trim();
    }

    const existingSelectedGauge = (existingApplication as any)?.meta?.selectedGauge;
    if (
      isGaugeSelectableProduct &&
      alreadyDeductedGaugeStock &&
      effectiveSelectedGauge &&
      existingSelectedGauge &&
      existingSelectedGauge !== effectiveSelectedGauge
    ) {
      throw Object.assign(
        new Error("이미 재고가 차감된 신청서의 게이지(굵기)는 변경할 수 없습니다."),
        {
          status: 409,
          code: "GAUGE_ALREADY_DEDUCTED",
        },
      );
    }

    const existingSelectedColor = (existingApplication as any)?.meta?.selectedColor;
    if (
      alreadyDeductedColorStock &&
      effectiveSelectedColor &&
      existingSelectedColor &&
      existingSelectedColor !== effectiveSelectedColor
    ) {
      throw Object.assign(new Error("이미 재고가 차감된 신청서의 색상은 변경할 수 없습니다."), {
        status: 409,
        code: "COLOR_ALREADY_DEDUCTED",
      });
    }

    const hasManagedColorInventories =
      Array.isArray((stringProduct as any)?.colorInventories) &&
      (stringProduct as any).colorInventories.length > 0;
    const hasVariantInventories =
      Array.isArray((stringProduct as any)?.variantInventories) &&
      (stringProduct as any).variantInventories.length > 0;

    let didVariantDeduct = false;

    if (
      hasVariantInventories &&
      !alreadyDeductedGaugeStock &&
      !isVariantStockAlreadyDeductedByOrderItem
    ) {
      const variantDeduction = await applyStringingVariantInventoryDeduction({
        db,
        productId: stringProductObjectId,
        product: stringProduct,
        selectedColor: effectiveSelectedColor,
        selectedGauge: effectiveSelectedGauge,
        quantity: 1,
        session,
      });

      if (variantDeduction.status === "deducted") {
        didVariantDeduct = true;
        updateDoc["meta.gaugeStockDeductedAt"] = new Date();
        updateDoc["meta.colorStockDeductedAt"] = new Date();
        updateDoc["stockDeduction"] = {
          mode: "variant",
          colorValue: effectiveSelectedColor ?? null,
          gaugeValue: effectiveSelectedGauge ?? null,
        };
      }
    } else if (
      effectiveSelectedColor &&
      !alreadyDeductedColorStock &&
      !isColorStockAlreadyDeductedByOrderItem &&
      hasManagedColorInventories
    ) {
      const colorRow = (stringProduct as any).colorInventories.find(
        (row: any) => String(row?.value ?? "").trim() === effectiveSelectedColor,
      );
      if (!colorRow) {
        throw Object.assign(new Error("선택한 색상 정보를 찾을 수 없습니다."), {
          status: 400,
          code: "COLOR_NOT_FOUND",
        });
      }
      if (colorRow?.isSoldOut === true) {
        throw Object.assign(new Error("선택한 색상은 현재 품절입니다."), {
          status: 409,
          code: "COLOR_SOLD_OUT",
        });
      }
      if (Number(colorRow?.stock ?? 0) < 1) {
        throw Object.assign(new Error("선택한 색상의 구매 가능 수량을 초과했습니다."), {
          status: 409,
          code: "COLOR_INSUFFICIENT_STOCK",
        });
      }

      const shouldAdjustGlobalInventory = !effectiveSelectedGauge;
      const colorDeductResult = await db.collection("products").updateOne(
        {
          _id: stringProductObjectId,
          ...productVisibilityFilterFor(await getVisibilityViewerFromCookies()),
          ...(shouldAdjustGlobalInventory ? { "inventory.stock": { $gte: 1 } } : {}),
          colorInventories: {
            $elemMatch: {
              value: effectiveSelectedColor,
              isSoldOut: { $ne: true },
              stock: { $gte: 1 },
            },
          },
        },
        {
          $inc: shouldAdjustGlobalInventory
            ? { productRevision: 1, "colorInventories.$.stock": -1, "inventory.stock": -1, sold: 1 }
            : { productRevision: 1, "colorInventories.$.stock": -1 },
        },
        { session },
      );

      if (!colorDeductResult.matchedCount || !colorDeductResult.modifiedCount) {
        throw Object.assign(new Error("선택한 색상의 구매 가능 수량을 초과했습니다."), {
          status: 409,
          code: "COLOR_INSUFFICIENT_STOCK",
        });
      }
      updateDoc["meta.colorStockDeductedAt"] = new Date();
    }

    if (
      !didVariantDeduct &&
      isGaugeSelectableProduct &&
      effectiveSelectedGauge &&
      !alreadyDeductedGaugeStock &&
      !isStockAlreadyDeductedByOrderItem
    ) {
      const stringQuantity = 1;

      const gaugeRow = (
        Array.isArray((stringProduct as any)?.gaugeInventories)
          ? (stringProduct as any).gaugeInventories
          : []
      ).find((row: any) => String(row?.value ?? "").trim() === effectiveSelectedGauge);

      if (!gaugeRow) {
        throw Object.assign(new Error("선택한 게이지(굵기)를 찾을 수 없습니다."), {
          status: 400,
          code: "GAUGE_NOT_FOUND",
        });
      }

      if (gaugeRow?.isSoldOut === true) {
        throw Object.assign(new Error("선택한 게이지(굵기)는 품절입니다."), {
          status: 409,
          code: "GAUGE_SOLD_OUT",
        });
      }

      if (Number(gaugeRow?.stock ?? 0) < stringQuantity) {
        throw Object.assign(new Error("선택한 게이지(굵기)의 재고가 부족합니다."), {
          status: 409,
          code: "GAUGE_INSUFFICIENT_STOCK",
        });
      }

      const gaugeDeductResult = await db.collection("products").updateOne(
        {
          _id: stringProductObjectId,
          ...productVisibilityFilterFor(await getVisibilityViewerFromCookies()),
          "inventory.stock": { $gte: stringQuantity },
          gaugeInventories: {
            $elemMatch: {
              value: effectiveSelectedGauge,
              isSoldOut: { $ne: true },
              stock: { $gte: stringQuantity },
            },
          },
        },
        {
          $inc: {
            productRevision: 1,
            "gaugeInventories.$.stock": -stringQuantity,
            "inventory.stock": -stringQuantity,
            sold: stringQuantity,
          },
        },
        { session },
      );

      if (!gaugeDeductResult.matchedCount || !gaugeDeductResult.modifiedCount) {
        throw Object.assign(new Error("선택한 게이지(굵기)의 재고가 부족합니다."), {
          status: 409,
          code: "GAUGE_INSUFFICIENT_STOCK",
        });
      }

      updateDoc["meta.gaugeStockDeductedAt"] = new Date();
    }
  }

  if (memberIntent) await finalizeMemberIntent(db, memberIntent, targetId, hashSubmissionRequest(), session);
  const updateResult = await db.collection("stringing_applications").updateOne(
    {
      _id: targetId,
      ...(niceSubmission ? { niceSubmissionKeyHash: niceSubmission.hash, submittedAt: { $exists: false } } : {}),
      ...(memberIntent ? { niceSubmissionIntentId: memberIntent._id, submittedAt: { $exists: false } } : {}),
    },
    {
      $unset: { expireAt: "" },
      $set: updateDoc,
      $setOnInsert: {
        createdAt: new Date(), servicePaid: false,
        ...(memberIntent ? { niceSubmissionIntentId: memberIntent._id } : {}),
        ...(niceSubmission ? { niceSubmissionKeyHash: niceSubmission.hash, niceSubmissionRequestHash: niceSubmission.requestHash } : {}),
        ...(standalonePaymentMethod === "nicepay" && !packageApplied
          ? {
              nicePaymentAttempt: { status: "unstarted" },
              ...(cm === "visit" ? { niceVisitHoldUntil: new Date(submittedAt.getTime() + STRINGING_NICE_HOLD_MS) } : {}),
            }
          : {}),
      },
    },
    { upsert: true, session },
  );

  if (!updateResult.acknowledged) {
    throw Object.assign(new Error("신청서 저장 실패"), { status: 500 });
  }

  if (parentOrder) {
    await saveStringingParentOrder(db, parentOrder, session, {
      isStringServiceApplied: true,
      stringingApplicationId: String(targetId),
    });
  }

  if (rentalObjectId) {
    await db.collection("rental_orders").updateOne(
      { _id: rentalObjectId },
      {
        $set: {
          isStringServiceApplied: true,
          stringingApplicationId: String(targetId),
          updatedAt: new Date(),
        },
      },
      { session },
    );
  }

  return {
    applicationId: targetId,
    orderObjectId,
    rentalObjectId,
    stringingSubmitted: true,
  };
}
