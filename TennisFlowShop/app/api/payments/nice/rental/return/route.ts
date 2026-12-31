import { getVisibilityViewerFromUserId } from "@/lib/public-visibility-viewer";
import { approvalWindow, claimProductApproval, closeUnclaimed } from "@/lib/payments/nice/product-approval";
import { cookies } from "next/headers";
import { verifyAccessToken } from "@/lib/auth.utils";
import type { TossPaymentSession } from "@/lib/payments/toss/session";
import { completeNicePurchase, releaseDeclinedNicePurchase, verifiedNiceServiceOrder } from "@/lib/payments/nice/purchase-intent";
import { matchesNiceOrderApproval, niceOrderReturnProof } from "@/lib/payments/nice/order-return-recovery";
import { verifiedStringingNiceResult, verifyStringingNiceSignature } from "@/lib/payments/nice/stringing-attempt";
import { niceSessionApprovalEvidence } from "@/lib/payments/nice/session-evidence";
import {
  createRentalOrderCore,
  type RentalCreatePayload,
} from "@/app/features/rentals/api/create-rental-order-core";
import { hasGuestRentalCookieAccess, setGuestRentalAccessCookie } from "@/lib/auth/guest-resource-access.server";
import clientPromise from "@/lib/mongodb";
import {
  approveNicePaymentByTid,
  extractNiceCardInfo,
  extractNiceEasyPayProvider,
} from "@/lib/payments/nice/server";
import {
  ensureTossPaymentSessionIndexes,
  tossPaymentSessions,
} from "@/lib/payments/toss/session";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const preferredRegion = ["icn1", "hnd1"];

function pick(raw: Record<string, string>, ...keys: string[]) {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

function toAmount(value: string) {
  return /^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0;
}

function toFailUrl(code: string, message?: string, options?: { racketId?: string }) {
  const qs = new URLSearchParams({ code });
  if (message) qs.set("message", message);
  if (options?.racketId) qs.set("racketId", options.racketId);
  return `/rentals/nice/fail?${qs.toString()}`;
}

function redirect303(req: Request, path: string) {
  return NextResponse.redirect(new URL(path, req.url), { status: 303 });
}

function redirectToRentalSuccess(req: Request, rentalId: string, isGuest: boolean) {
  const response = redirect303(req, `/rentals/success?id=${encodeURIComponent(rentalId)}`);
  if (isGuest) {
    setGuestRentalAccessCookie(response, rentalId);
  }
  return response;
}

async function parseRequestPayload(req: Request): Promise<Record<string, string>> {
  const contentType = req.headers.get("content-type") || "";
  if (
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data")
  ) {
    const formData = await req.formData();
    const obj: Record<string, string> = {};
    for (const [k, v] of formData.entries()) obj[k] = typeof v === "string" ? v : "";
    return obj;
  }
  if (contentType.includes("application/json")) {
    const json = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    return Object.entries(json).reduce<Record<string, string>>((acc, [k, v]) => {
      acc[k] = typeof v === "string" ? v : v === undefined || v === null ? "" : String(v);
      return acc;
    }, {});
  }
  const text = await req.text().catch(() => "");
  if (text.trim()) return Object.fromEntries(new URLSearchParams(text));
  const url = new URL(req.url);
  const obj: Record<string, string> = {};
  url.searchParams.forEach((v, k) => (obj[k] = v));
  return obj;
}

function getApproveCredentials() {
  const clientKey = String(
    process.env.NICEPAY_CLIENT_KEY ?? process.env.NICEPAY_CLIENT_ID ?? "",
  ).trim();
  const secretKey = String(process.env.NICEPAY_SECRET_KEY ?? "").trim();
  return { clientKey, secretKey };
}

function getApproveApiBase() {
  return String(process.env.NICEPAY_APPROVE_API_BASE || "https://api.nicepay.co.kr/v1/payments")
    .trim()
    .replace(/\/+$/, "");
}

export async function POST(req: Request) {
  try {
    const raw = await parseRequestPayload(req);
    const authResultCode = pick(raw, "authResultCode", "AuthResultCode");
    const tid = pick(raw, "tid", "TID", "TxTid");
    const clientId = pick(raw, "clientId", "ClientId", "CID");
    const orderId = pick(raw, "orderId", "OrderId", "MOID", "Moid");
    const amount = toAmount(pick(raw, "amount", "Amt"));
    const authToken = pick(raw, "authToken", "AuthToken");
    const signature = pick(raw, "signature", "Signature");

    if (!orderId)
      return redirect303(req, toFailUrl("INVALID_QUERY", "orderId 값이 누락되었습니다."));

    const client = await clientPromise;
    const db = client.db();
    await ensureTossPaymentSessionIndexes(db);
    const col = tossPaymentSessions(db);
    let session = await col.findOne({ niceOrderId: orderId });
    if (!session)
      return redirect303(req, toFailUrl("SESSION_NOT_FOUND", "결제 세션을 찾을 수 없습니다."));

    const failOptions = {
      racketId:
        typeof (session.rentalPayload as { racketId?: unknown } | undefined)?.racketId === "string"
          ? (session.rentalPayload as { racketId?: string }).racketId
          : undefined,
    };
    if (session.provider !== "nicepay" || session.flowType !== "rental_order") {
      return redirect303(
        req,
        toFailUrl("SESSION_NOT_FOUND", "라켓 대여 Nice 결제 세션이 아닙니다.", failOptions),
      );
    }
    const returnProof = niceOrderReturnProof({ tid, orderId, amount, clientId, authToken, signature });
    const checkPayment = () => redirect303(req, toFailUrl(
      "PAYMENT_PROCESSING_FAILED", "결제 처리 결과를 확인해주세요.", failOptions,
    ));
    const completedRental = async (saved: TossPaymentSession) => {
      if (!saved.paymentKey) return checkPayment();
      const rentalId = await verifiedNiceServiceOrder(db, saved, saved.mongoOrderId);
      if (!rentalId) return checkPayment();
      const cookieStore = await cookies();
      const token = cookieStore.get("accessToken")?.value;
      if (saved.userId === null) {
        const sameReturn = !token && saved.expiresAt instanceof Date && saved.expiresAt.getTime() > Date.now() &&
          Boolean(returnProof && saved.niceOrderReturnProof === returnProof);
        if (!sameReturn && (token || !hasGuestRentalCookieAccess(cookieStore, rentalId))) return checkPayment();
      } else if (!token || verifyAccessToken(token)?.sub !== saved.userId) {
        return checkPayment();
      }
      if (saved.status === "processing") {
        await col.updateOne(
          { _id: saved._id, status: "processing", paymentKey: saved.paymentKey },
          { $set: { status: "approved", mongoOrderId: rentalId, updatedAt: new Date() } },
          { writeConcern: { w: "majority" } },
        ).catch(() => null);
      }
      return completeNicePurchase(db, saved, saved.paymentKey, rentalId,
        redirectToRentalSuccess(req, rentalId, saved.userId === null));
    };
    if (session.status === "approved") return completedRental(session).catch(checkPayment);

    if (session.status === "failed") {
      return redirect303(
        req,
        toFailUrl(
          session.failureCode || "APPROVE_FAILED",
          session.failureMessage || "이미 실패 처리된 결제 세션입니다.",
          failOptions,
        ),
      );
    }

    if (session.status === "approve_succeeded_order_failed") {
      return redirect303(
        req,
        toFailUrl(
          "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
          session.failureMessage || "승인 이후 대여 처리 실패 상태입니다.",
          failOptions,
        ),
      );
    }

    if (session.status === "approve_succeeded_auto_cancel_succeeded") {
      return redirect303(
        req,
        toFailUrl(
          "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
          "승인 후 대여 처리 실패로 자동 취소가 완료되었습니다.",
          failOptions,
        ),
      );
    }

    if (session.status === "approve_succeeded_auto_cancel_failed") {
      return redirect303(
        req,
        toFailUrl(
          "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
          "승인 후 대여 처리 실패가 발생했고 자동 취소 상태 확인이 필요합니다.",
          failOptions,
        ),
      );
    }

    if (session.status === "ready" && (session.paymentKey || session.niceApprovalEvidence?.resultCode === "0000")) return checkPayment();
    if (session.status === "processing") {
      if (session.nicePurchaseIntent && session.niceApprovalEvidence?.resultCode === "0000") {
        return completedRental(session).catch(checkPayment);
      }
      await new Promise((resolve) => setTimeout(resolve, 1200));

      const latest = await col.findOne({ niceOrderId: orderId });

      if (latest?.status === "approved" && latest.mongoOrderId) {
        return completedRental(latest).catch(checkPayment);
      }

      if (
        latest?.status === "approve_succeeded_order_failed" ||
        latest?.status === "approve_succeeded_auto_cancel_succeeded" ||
        latest?.status === "approve_succeeded_auto_cancel_failed" ||
        latest?.status === "failed"
      ) {
        return redirect303(
          req,
          toFailUrl(
            latest.failureCode || "PAYMENT_PROCESSING_FAILED",
            latest.failureMessage || "결제 처리 결과를 확인해주세요.",
            failOptions,
          ),
        );
      }

      return redirect303(
        req,
        toFailUrl(
          "PAYMENT_PROCESSING_FAILED",
          "결제 처리가 진행 중입니다. 중복 결제하지 말고 잠시 후 주문 내역을 확인해주세요.",
          failOptions,
        ),
      );
    }

    const expired = () => redirect303(req, toFailUrl("SESSION_EXPIRED", "결제 세션 유효시간이 만료되었습니다.", failOptions));
    const recoverClaim = async (reason = "conflict") => {
      const latest = await col.findOne({ niceOrderId: orderId }).catch(() => null);
      if (!latest) return checkPayment();
      if (latest.status === "ready") {
        if (approvalWindow(latest) === "expired" && await closeUnclaimed(db, latest, true)) return expired();
        if (reason === "database") return redirect303(req, toFailUrl(
          "PAYMENT_PROCESSING_FAILED", "일시적인 처리 오류입니다. 중복 결제하지 말고 결제 내역을 확인해 주세요.", failOptions,
        ));
        if (reason === "product") return redirect303(req, toFailUrl(
          "PAYMENT_PROCESSING_FAILED", "상품 판매 상태와 선택 옵션을 확인해 주세요. 중복 결제하지 마세요.", failOptions,
        ));
        return checkPayment();
      }
      if (latest?.status === "approved" && latest.mongoOrderId) {
        return completedRental(latest).catch(checkPayment);
      }

      if (
        latest?.status === "approve_succeeded_order_failed" ||
        latest?.status === "approve_succeeded_auto_cancel_succeeded" ||
        latest?.status === "approve_succeeded_auto_cancel_failed" ||
        latest?.status === "failed"
      ) {
        return redirect303(
          req,
          toFailUrl(
            latest.failureCode || "PAYMENT_PROCESSING_FAILED",
            latest.failureMessage || "결제 처리 결과를 확인해주세요.",
            failOptions,
          ),
        );
      }

      return redirect303(
        req,
        toFailUrl(
          "PAYMENT_PROCESSING_FAILED",
          "결제 처리가 이미 진행 중입니다. 중복 결제하지 말고 주문 내역을 확인해주세요.",
          failOptions,
        ),
      );
    };

    if (session.status !== "ready" || session.provider !== "nicepay" || approvalWindow(session) === "invalid") {
      return checkPayment();
    }
    if (approvalWindow(session) === "expired") {
      if (await closeUnclaimed(db, session, true)) return expired();
      return await recoverClaim();
    }

    const { clientKey, secretKey } = getApproveCredentials();
    const approveApiBase = getApproveApiBase();
    if (!clientKey || !secretKey || (session.userId !== null && !ObjectId.isValid(session.userId))) {
      return checkPayment();
    }
    const authenticated = !!tid && !!returnProof && !!authToken && !!signature &&
      clientId === clientKey && clientId === session.nicePrepared?.clientId &&
      session.nicePrepared?.orderId === orderId && Number.isFinite(amount) && amount > 0 && amount === session.amount &&
      verifyStringingNiceSignature(signature, authToken + clientId + String(amount) + secretKey);
    if (authResultCode !== "0000") {
      // 서명 없는 결제창 종료도 안내하되 정상 ready를 변경하지 않는다.
      if (authenticated && authResultCode && !await closeUnclaimed(db, session, false)) return await recoverClaim();
      return redirect303(req, toFailUrl("AUTH_FAILED", "결제 인증이 완료되지 않았습니다.", failOptions));
    }
    if (!authenticated || !returnProof) {
      if (session.amount !== amount) return redirect303(req, toFailUrl("AMOUNT_MISMATCH", "결제 금액 검증에 실패했습니다.", failOptions));
      return checkPayment();
    }
    const claim = await claimProductApproval(db, session, tid);
    if (claim.kind !== "claimed") return await recoverClaim(claim.kind);
    session = claim.payment;
    const rentalPayload = session.rentalPayload as RentalCreatePayload;
    let approvedRaw: Record<string, string>;
    try {
      approvedRaw = await approveNicePaymentByTid({
        tid,
        amount,
        clientKey,
        secretKey,
        apiBaseUrl: approveApiBase,
      });
    } catch {
      // 승인 응답 유실 가능성이 있으므로 결제 실패로 확정하지 않는다.
      return redirect303(
        req,
        toFailUrl("PAYMENT_PROCESSING_FAILED", "결제 결과를 확인하지 못했습니다. 다시 결제하지 말고 고객센터에 문의해 주세요.", failOptions),
      );
    }

    const approveResultCode = pick(approvedRaw, "resultCode", "ResultCode");
    if (approveResultCode !== "0000") {
      const decline = verifiedStringingNiceResult(approvedRaw, { tid, orderId, amount }, secretKey);
      if (!decline || decline.code === "0000" || decline.status !== "failed" || !decline.failedAt) return checkPayment();
      const saved = await col.updateOne({ _id: session._id, status: "processing", paymentKey: tid }, {
        $set: { status: "failed", failureStage: "approve_payment", failureCode: "APPROVE_FAILED",
          niceApprovalEvidence: niceSessionApprovalEvidence(approvedRaw), updatedAt: new Date() },
      }, { writeConcern: { w: "majority" } }).catch(() => null);
      if (!saved?.acknowledged || saved.matchedCount !== 1 ||
        !await releaseDeclinedNicePurchase(db, session, tid).catch(() => false)) return checkPayment();
      return redirect303(req, toFailUrl("APPROVE_FAILED", "결제사에서 승인을 거절했습니다."));
    }


    const approvalEvidence = niceSessionApprovalEvidence(approvedRaw);
    if (!matchesNiceOrderApproval(approvedRaw, tid, orderId, amount)) return checkPayment();
    const confirmedPaymentSummary = {
      orderId, totalAmount: amount, method: pick(approvedRaw, "payMethod", "PayMethod") || "card",
      approvedAt: approvalEvidence.approvedAt ?? new Date(),
    };
    const savedApproval = await col.updateOne(
      { _id: session._id, status: "processing", paymentKey: tid },
      { $set: { niceApprovalEvidence: approvalEvidence, confirmedPaymentSummary, niceOrderReturnProof: returnProof, updatedAt: new Date() } },
      { writeConcern: { w: "majority" } },
    ).catch(() => null);
    if (!savedApproval?.acknowledged || savedApproval.matchedCount !== 1) return checkPayment();

    const approvedSession = { ...session, status: "processing" as const, paymentKey: tid, niceApprovalEvidence: approvalEvidence, confirmedPaymentSummary };

    try {
      const card = extractNiceCardInfo(approvedRaw);
      const easyPayProvider = extractNiceEasyPayProvider(approvedRaw);
      const rentalPayloadAny = rentalPayload as Record<string, any>;
      const visibilityViewer = session.userId
        ? await getVisibilityViewerFromUserId(db, session.userId)
        : { isAdmin: false };
      const rental = await createRentalOrderCore({
        db,
        client,
        userObjectId:
          session.userId && ObjectId.isValid(session.userId) ? new ObjectId(session.userId) : null,
        payload: {
          ...rentalPayload,
          payment: { method: "nicepay" },
        },
        idemKey: `nice:rental:${orderId}`,
        initialStatus: "paid",
        visibilityViewer,
        paidMetadata: {
          paidAt: new Date(),
          paymentStatus: "결제완료",
          paymentInfo: {
            ...(rentalPayloadAny?.paymentInfo && typeof rentalPayloadAny.paymentInfo === "object"
              ? (rentalPayloadAny.paymentInfo as Record<string, unknown>)
              : {}),
            originalTotal: Number(rentalPayloadAny?.originalTotal ?? session.amount ?? amount ?? 0),
            pointsUsed: Number(rentalPayloadAny?.pointsToUse ?? 0),
            deposit: Number(rentalPayloadAny?.amount?.deposit ?? 0),
            rentalFee: Number(rentalPayloadAny?.amount?.fee ?? 0),
            stringPrice: Number(rentalPayloadAny?.amount?.stringPrice ?? 0),
            serviceFee: Number(rentalPayloadAny?.amount?.stringingFee ?? 0),
            total: Number(session.amount ?? amount ?? 0),
            status: "결제완료",
            provider: "nicepay",
            method: pick(approvedRaw, "payMethod", "PayMethod") || "card",
            tid,
            approvedAt: pick(approvedRaw, "approvedAt", "authDate") || new Date().toISOString(),
            easyPayProvider: easyPayProvider || undefined,
            cardDisplayName: card?.displayName ?? undefined,
            cardCompany: card?.issuerName ?? card?.acquirerName ?? undefined,
            cardLabel: card?.cardName ?? card?.displayName ?? undefined,
            rawSummary: {
              orderId,
              totalAmount: amount,
            },
          },
        },
      });

      if (await verifiedNiceServiceOrder(db, approvedSession, rental.id) !== rental.id) return checkPayment();
      await col.updateOne(
        { _id: session._id, status: "processing", paymentKey: tid },
        { $set: { status: "approved", mongoOrderId: rental.id, updatedAt: new Date() } },
        { writeConcern: { w: "majority" } },
      ).catch(() => null);
      if (session.userId === null && (await cookies()).has("accessToken")) return checkPayment();
      return completeNicePurchase(db, approvedSession, tid, rental.id,
        redirectToRentalSuccess(req, rental.id, session.userId === null));
    } catch {
      return checkPayment();
    }

  } catch {
    return redirect303(
      req,
      toFailUrl("PAYMENT_PROCESSING_FAILED", "결제 처리 결과를 확인해 주세요."),
    );
  }
}

export async function GET(req: Request) {
  return POST(req);
}
