import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { cookies } from "next/headers";
import clientPromise from "@/lib/mongodb";
import { verifyAccessToken } from "@/lib/auth.utils";
import { getPortfolioDemoAdminMutationBlock } from "@/lib/admin/portfolio-demo-readonly.server";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { toKstYmd } from "@/lib/date/kst";
import { parsePaymentEventDate } from "@/lib/date/payment-event-date";
import { normalizeNiceCancelHistory, verifiedNiceCancelEvents } from "@/lib/payments/nice/cancel-events";
import {
  extractNiceCardInfo,
  getNicePaymentByOrderId,
  getNicePaymentByTid,
} from "@/lib/payments/nice/server";
import {
  isStringingNiceApplication, stringingNiceApplicationSnapshot, STRINGING_PAYMENT_CHECK_REQUIRED,
  verifiedStringingNiceResult, type StringingNiceAttempt,
} from "@/lib/payments/nice/stringing-attempt";

function pick(raw: Record<string, string>, ...keys: string[]) {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

function getNiceCredentials() {
  const clientKey = String(
    process.env.NICEPAY_CLIENT_KEY ?? process.env.NICEPAY_CLIENT_ID ?? "",
  ).trim();
  const secretKey = String(process.env.NICEPAY_SECRET_KEY ?? "").trim();
  const apiBaseUrl = String(
    process.env.NICEPAY_APPROVE_API_BASE || "https://api.nicepay.co.kr/v1/payments",
  )
    .trim()
    .replace(/\/+$/, "");
  return { clientKey, secretKey, apiBaseUrl };
}

function normalizeNicePgStatus(rawStatus: string): string {
  const normalized = String(rawStatus ?? "")
    .trim()
    .toLowerCase();
  if (!normalized) return "";
  if (normalized === "cancelled") return "canceled";
  if (normalized === "partialcancelled") return "partialcanceled";
  return normalized;
}

function fullCancelEvidence(
  raw: Record<string, string>, expected: { tid: string; orderId: string; amount: number },
  approvedAt: Date | null, previous: Record<string, unknown> | undefined,
) {
  const hasRows = Boolean(raw.cancels) || Object.keys(raw).some((key) => key.startsWith("cancels."));
  const history = hasRows ? normalizeNiceCancelHistory(raw, expected) : null;
  if (history && !history.history.verified) return null;
  const topDate = parsePaymentEventDate(raw.cancelledAt);
  if (raw.cancelledAt && !topDate) return null;
  const canceledAt = history?.canceledAt ?? topDate?.toISOString();
  if (!canceledAt || (approvedAt && new Date(canceledAt) < approvedAt) ||
      history?.history.events.some((event) => approvedAt && new Date(event.canceledAt) < approvedAt)) return null;

  const oldEvents = verifiedNiceCancelEvents(previous?.cancelHistory, expected.amount, "canceled");
  if (Object.hasOwn(previous ?? {}, "cancelHistory") && !oldEvents && !history) return null;
  const oldDate = oldEvents?.at(-1)?.canceledAt ?? parsePaymentEventDate(previous?.canceledAt)?.toISOString();
  const oldScalar = previous?.cancelAmount === expected.amount && oldDate;
  if ((oldEvents || oldScalar) && oldDate !== canceledAt) return null;
  if (oldEvents && history && JSON.stringify(oldEvents) !== JSON.stringify(history.history.events)) return null;

  const cancelAmount = history ? history.cancelAmount : oldEvents ? previous?.cancelAmount ?? null : expected.amount;
  const amounts = [raw.cancAmt, raw.cancelAmount, raw.cancelAmt].filter((value) => value != null && value !== "");
  if (amounts.some((value) => !/^\d+$/.test(value) || Number(value) !== cancelAmount)) return null;

  return {
    canceledAt, cancelAmount,
    ...(history ? { cancelHistory: history.history } : {}),
  };
}

function mapNicePgStatusToInternalPaymentStatus(params: {
  pgStatusRaw: string;
  previousPaymentStatus: string;
  previousPaymentInfoStatus: string;
}) {
  const normalizedPgStatus = normalizeNicePgStatus(params.pgStatusRaw);
  const previousPaymentStatus = String(params.previousPaymentStatus ?? "").trim();
  const previousPaymentInfoStatus = String(params.previousPaymentInfoStatus ?? "").trim();

  if (normalizedPgStatus === "paid") {
    return {
      normalizedPgStatus,
      nextPaymentStatus: "결제완료",
      nextPaymentInfoStatus: "paid",
    };
  }
  if (normalizedPgStatus === "ready") {
    return {
      normalizedPgStatus,
      nextPaymentStatus: "결제대기",
      nextPaymentInfoStatus: "ready",
    };
  }
  if (normalizedPgStatus === "canceled") {
    return {
      normalizedPgStatus,
      nextPaymentStatus: "결제취소",
      nextPaymentInfoStatus: "canceled",
    };
  }
  if (normalizedPgStatus === "partialcanceled") {
    return {
      normalizedPgStatus,
      nextPaymentStatus: "부분취소",
      nextPaymentInfoStatus: "partialCanceled",
    };
  }
  if (normalizedPgStatus === "failed") {
    return {
      normalizedPgStatus,
      nextPaymentStatus: "결제실패",
      nextPaymentInfoStatus: "failed",
    };
  }

  return {
    normalizedPgStatus,
    nextPaymentStatus: previousPaymentStatus || "결제대기",
    nextPaymentInfoStatus: previousPaymentInfoStatus || null,
  };
}

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id: applicationId } = await params;
    if (!ObjectId.isValid(applicationId)) {
      return NextResponse.json(
        {
          success: false,
          code: "INVALID_APPLICATION_ID",
          error: "유효하지 않은 신청서 ID입니다.",
        },
        { status: 400 },
      );
    }

    const cookieStore = await cookies();
    const token = cookieStore.get("accessToken")?.value;
    let payload: any = null;
    try {
      payload = token ? verifyAccessToken(token) : null;
    } catch {
      payload = null;
    }
    if (!payload?.sub || payload?.role !== "admin") {
      return NextResponse.json(
        {
          success: false,
          code: "FORBIDDEN",
          error: "관리자 권한이 필요합니다.",
        },
        { status: 403 },
      );
    }

    const demoMutationBlock = getPortfolioDemoAdminMutationBlock(_req);
    if (demoMutationBlock) return demoMutationBlock;
    const csrf = verifyAdminCsrf(_req);
    if (!csrf.ok) return csrf.res;

    const { clientKey, secretKey, apiBaseUrl } = getNiceCredentials();
    if (!clientKey || !secretKey) {
      return NextResponse.json(
        {
          success: false,
          code: "NICE_CONFIG_MISSING",
          error: "NicePay 설정이 누락되었습니다.",
        },
        { status: 500 },
      );
    }

    const client = await clientPromise;
    const db = client.db();
    const application = await db
      .collection("stringing_applications")
      .findOne({ _id: new ObjectId(applicationId) });
    if (!application) {
      return NextResponse.json(
        {
          success: false,
          code: "APPLICATION_NOT_FOUND",
          error: "신청서를 찾을 수 없습니다.",
        },
        { status: 404 },
      );
    }

    const paymentSource = String((application as any)?.paymentSource ?? "").trim();
    if (
      (application as any)?.orderId ||
      (application as any)?.rentalId ||
      paymentSource.startsWith("order:") ||
      paymentSource.startsWith("rental:")
    ) {
      return NextResponse.json(
        {
          success: false,
          code: "LINKED_APPLICATION_PAYMENT_SYNC_FORBIDDEN",
          error: "주문/대여와 연결된 신청서는 연결된 주문/대여 상세에서 PG 상태를 확인해주세요.",
        },
        { status: 409 },
      );
    }

    const attempt = application.nicePaymentAttempt as StringingNiceAttempt | undefined;
    if (attempt && attempt.status !== "approved" && isStringingNiceApplication(application)) {
      if (!attempt.orderId || !Number.isSafeInteger(attempt.amount) || attempt.amount <= 0 ||
          attempt.amount !== application.totalPrice || !(attempt.createdAt instanceof Date) ||
          !Number.isFinite(attempt.createdAt.getTime())) {
        return NextResponse.json({ success: false, code: "PAYMENT_CHECK_REQUIRED", error: STRINGING_PAYMENT_CHECK_REQUIRED }, { status: 409 });
      }
      const credentials = { clientKey, secretKey, apiBaseUrl };
      const pgRaw = attempt.tid
        ? await getNicePaymentByTid({ tid: attempt.tid, ...credentials, quiet: true })
        : await getNicePaymentByOrderId({ orderId: attempt.orderId, orderDate: toKstYmd(attempt.createdAt).replace(/-/g, ""), ...credentials });
      const verified = verifiedStringingNiceResult(pgRaw, attempt, secretKey);
      if (!verified || verified.code !== "0000") {
        return NextResponse.json({ success: false, code: "PAYMENT_CHECK_REQUIRED", error: STRINGING_PAYMENT_CHECK_REQUIRED }, { status: 409 });
      }
      return NextResponse.json({
        success: true, code: "PAYMENT_LOOKUP_ONLY", applicationId,
        attemptStatus: attempt.status, pgStatus: normalizeNicePgStatus(verified.status ?? ""),
        paymentStatus: application.paymentStatus, paymentInfoStatus: application.paymentInfo?.status,
      });
    }

    const tid = String((application as any)?.paymentInfo?.tid ?? "").trim();
    const provider = String((application as any)?.paymentInfo?.provider ?? "")
      .trim()
      .toLowerCase();
    if (!tid || provider !== "nicepay") {
      return NextResponse.json(
        {
          success: false,
          code: "PAYMENT_CHECK_REQUIRED",
          error: STRINGING_PAYMENT_CHECK_REQUIRED,
        },
        { status: 400 },
      );
    }

    const pgRaw = await getNicePaymentByTid({
      tid,
      clientKey,
      secretKey,
      apiBaseUrl,
      quiet: true,
    });
    const resultCode = pick(pgRaw, "resultCode", "ResultCode");
    const orderId = String(application.paymentInfo?.rawSummary?.orderId ?? application.paymentInfo?.orderId ?? "");
    const amount = application.totalPrice;
    const storedAmounts = [application.paymentInfo?.total, application.paymentInfo?.rawSummary?.totalAmount];
    const expected = { tid, orderId, amount };
    const verified = orderId && Number.isSafeInteger(amount) && amount > 0 &&
      storedAmounts.every((value) => value == null || String(value) === String(amount)) &&
      verifiedStringingNiceResult(pgRaw, expected, secretKey);
    const verifiedStatus = verified ? normalizeNicePgStatus(verified.status ?? "") : "";
    if (!verified || verified.code !== "0000" || application.cancelRequest?.pgCancelClaim ||
        ![null, undefined, "none", "rejected", "거절"].includes(application.cancelRequest?.status) ||
        !["paid", "canceled"].includes(verifiedStatus) ||
        (verifiedStatus === "canceled" && verified.balance !== "0") ||
        (verifiedStatus === "paid" && (!verified.paidAt || application.servicePaid !== true ||
          verified.balance !== String(amount) || application.paymentStatus !== "결제완료"))) {
      return NextResponse.json(
        {
          success: false,
          code: "PAYMENT_CHECK_REQUIRED",
          error: STRINGING_PAYMENT_CHECK_REQUIRED,
        },
        { status: 502 },
      );
    }

    const pgStatus = pick(pgRaw, "status", "Status");
    const previousPaymentStatus = String((application as any)?.paymentStatus ?? "").trim();
    const previousPaymentInfoStatus = String(
      (application as any)?.paymentInfo?.status ?? "",
    ).trim();
    const syncValue = application.paymentInfo?.niceSync;
    const previousSync = syncValue && typeof syncValue === "object" && !Array.isArray(syncValue) ? syncValue : undefined;
    const isFullCancel = verifiedStatus === "canceled";
    const storedApprovedAt = parsePaymentEventDate(application.paymentInfo?.approvedAt);
    const approvedAt = verified.paidAt && (!storedApprovedAt || verified.paidAt > storedApprovedAt)
      ? verified.paidAt : storedApprovedAt;
    const cancelEvidence = isFullCancel ? fullCancelEvidence(pgRaw, expected, approvedAt, previousSync) : null;
    if ((isFullCancel && !cancelEvidence) || (!isFullCancel && (
      ["canceled", "결제취소"].includes(normalizeNicePgStatus(previousSync?.pgStatus ?? "")) ||
      Object.hasOwn(previousSync ?? {}, "cancelHistory")
    ))) {
      return NextResponse.json({ success: false, code: "PAYMENT_CHECK_REQUIRED", error: STRINGING_PAYMENT_CHECK_REQUIRED }, { status: 409 });
    }
    const mapped = mapNicePgStatusToInternalPaymentStatus({
      pgStatusRaw: pgStatus,
      previousPaymentStatus,
      previousPaymentInfoStatus,
    });
    const syncCardInfo = extractNiceCardInfo(pgRaw);
    const currentCardDisplayName = String(
      (application as any)?.paymentInfo?.cardDisplayName ?? "",
    ).trim();
    const currentCardCompany = String((application as any)?.paymentInfo?.cardCompany ?? "").trim();
    const currentCardLabel = String((application as any)?.paymentInfo?.cardLabel ?? "").trim();
    const currentNiceCard = (application as any)?.paymentInfo?.niceCard ?? null;

    const nextCardDisplayName = currentCardDisplayName || syncCardInfo?.displayName || "";
    const nextCardCompany = currentCardCompany || syncCardInfo?.issuerName || "";
    const nextCardLabel = currentCardLabel || syncCardInfo?.cardName || "";
    const nextNiceCard = currentNiceCard || syncCardInfo || null;

    const nowIso = new Date().toISOString();
    const updateResult = await db.collection("stringing_applications").updateOne(
      stringingNiceApplicationSnapshot(application),
      {
        $set: {
          paymentStatus: mapped.nextPaymentStatus,
          "paymentInfo.status": mapped.nextPaymentInfoStatus,
          ...(nextCardDisplayName ? { "paymentInfo.cardDisplayName": nextCardDisplayName } : {}),
          ...(nextCardCompany ? { "paymentInfo.cardCompany": nextCardCompany } : {}),
          ...(nextCardLabel ? { "paymentInfo.cardLabel": nextCardLabel } : {}),
          ...(nextNiceCard ? { "paymentInfo.niceCard": nextNiceCard } : {}),
          ...(nextNiceCard
            ? {
                "paymentInfo.rawSummary.card": {
                  cardName: nextNiceCard.cardName ?? undefined,
                  issuerName: nextNiceCard.issuerName ?? undefined,
                  issuerCode: nextNiceCard.issuerCode ?? undefined,
                  acquirerName: nextNiceCard.acquirerName ?? undefined,
                  acquirerCode: nextNiceCard.acquirerCode ?? undefined,
                  cardCode: nextNiceCard.cardCode ?? undefined,
                },
              }
            : {}),
          "paymentInfo.niceSync": {
            ...previousSync,
            lastSyncedAt: nowIso,
            source: "manual_sync_api",
            pgStatus: pgStatus || null,
            resultCode: resultCode || "0000",
            resultMsg: null,
            ...cancelEvidence,
          },
          updatedAt: new Date(),
        },
      },
    );

    if (!updateResult.matchedCount) {
      return NextResponse.json({ success: false, code: "PAYMENT_CHECK_REQUIRED", error: STRINGING_PAYMENT_CHECK_REQUIRED }, { status: 409 });
    }
    return NextResponse.json({
      success: true,
      applicationId,
      pgStatus: pgStatus || null,
      paymentStatus: mapped.nextPaymentStatus,
      paymentInfoStatus: mapped.nextPaymentInfoStatus,
      matchedCount: updateResult.matchedCount,
      modifiedCount: updateResult.modifiedCount,
    });
  } catch {
    return NextResponse.json(
      {
        success: false,
        code: "PAYMENT_CHECK_REQUIRED",
        error: STRINGING_PAYMENT_CHECK_REQUIRED,
      },
      { status: 500 },
    );
  }
}
