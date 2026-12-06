import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { cookies } from "next/headers";
import clientPromise from "@/lib/mongodb";
import { verifyAccessToken } from "@/lib/auth.utils";
import { getPortfolioDemoAdminMutationBlock } from "@/lib/admin/portfolio-demo-readonly.server";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { toKstYmd } from "@/lib/date/kst";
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
    const verified = orderId && verifiedStringingNiceResult(pgRaw, { tid, orderId, amount: application.totalPrice }, secretKey);
    if (!verified || verified.code !== "0000" || application.cancelRequest?.pgCancelClaim ||
        ![null, undefined, "none", "rejected", "거절"].includes(application.cancelRequest?.status) ||
        !["paid", "canceled", "partialcanceled"].includes(normalizeNicePgStatus(verified.status ?? "")) ||
        (verified.status === "canceled" && (verified.balance !== "0" || !verified.canceledAt)) ||
        (verified.status === "paid" && (!verified.paidAt || application.servicePaid !== true ||
          application.paymentStatus !== "결제완료"))) {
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
    const cancelAmount = Math.floor(
      Number(pick(pgRaw, "cancAmt", "cancelAmount", "cancelAmt")) || 0,
    );
    const canceledAt = pick(pgRaw, "canceledAt", "cancelledAt", "cancelDate", "cancelDt");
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
            lastSyncedAt: nowIso,
            source: "manual_sync_api",
            pgStatus: pgStatus || null,
            resultCode: resultCode || "0000",
            resultMsg: null,
            canceledAt: canceledAt || null,
            cancelAmount,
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
