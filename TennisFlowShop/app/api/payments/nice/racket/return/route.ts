import { normalizeNiceCancelHistory, verifiedNiceCancelEvents } from "@/lib/payments/nice/cancel-events";
import { claimNicePurchase, completeNicePurchase, releaseDeclinedNicePurchase, releaseNicePurchaseClaim } from "@/lib/payments/nice/purchase-intent";
import { findPaymentOrder, ORDER_IDEMPOTENCY_CONFLICT, orderPaymentContext } from "@/app/features/orders/api/order-recovery";
import { matchesNiceOrderApproval, niceOrderReturnProof, recoverApprovedNiceOrder } from "@/lib/payments/nice/order-return-recovery";
import { verifiedStringingNiceResult, verifyStringingNiceSignature } from "@/lib/payments/nice/stringing-attempt";
import { hasNiceSessionApprovalEvidence, niceSessionApprovalEvidence } from "@/lib/payments/nice/session-evidence";
import { createOrder } from "@/app/features/orders/api/handlers";
import clientPromise from "@/lib/mongodb";
import {
  approveNicePaymentByTid,
  cancelNicePaymentByTid,
  extractNiceCardInfo,
  extractNiceEasyPayProvider,
} from "@/lib/payments/nice/server";
import {
  ensureTossPaymentSessionIndexes,
  tossPaymentSessions,
  type TossPaymentFailureStage,
  type TossPaymentSession,
} from "@/lib/payments/toss/session";
import { ObjectId } from "mongodb";
import { niceOrderWriteFilter } from "@/lib/payments/nice/order-write-guard";
import { NextResponse } from "next/server";
import {
  ENABLE_RACKET_STANDALONE_ORDER,
  RACKET_STANDALONE_ORDER_DISABLED_RESPONSE,
} from "@/lib/orders/racket-standalone-policy";

export const runtime = "nodejs";
export const preferredRegion = ["icn1", "hnd1"];

const confirmedOrderRejections = new Set([
  "GUEST_ORDER_DISABLED",
  "VARIANT_SELECTION_REQUIRED", "VARIANT_NOT_FOUND", "VARIANT_SOLD_OUT",
  "VARIANT_INSUFFICIENT_STOCK", "VARIANT_STOCK_UPDATE_FAILED",
  "COLOR_NOT_FOUND", "COLOR_SOLD_OUT", "COLOR_INSUFFICIENT_STOCK", "COLOR_STOCK_UPDATE_FAILED",
  "GAUGE_NOT_FOUND", "GAUGE_SOLD_OUT", "GAUGE_INSUFFICIENT_STOCK", "GAUGE_STOCK_UPDATE_FAILED",
  "INSUFFICIENT_STOCK", "INVALID_ITEM_KIND", "RACKET_STANDALONE_ORDER_DISABLED",
  "STRING_ONLY_ORDER_DISABLED", "BUNDLE_QTY_MISMATCH", "PAYMENT_AMOUNT_MISMATCH", "INSUFFICIENT_POINTS",
]);

function pick(raw: Record<string, string>, ...keys: string[]) {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

function toFailUrl(code: string, message?: string, fallback?: string) {
  const qs = new URLSearchParams({ code });
  if (message) qs.set("message", message);
  if (fallback) qs.set("fallback", fallback);
  return `/rackets/nice/fail?${qs.toString()}`;
}

function redirect303(req: Request, path: string) {
  return NextResponse.redirect(new URL(path, req.url), { status: 303 });
}

function toAmount(value: string) {
  const amount = Math.floor(Number(value || 0));
  return Number.isFinite(amount) ? amount : 0;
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

  if (req.method.toUpperCase() === "POST") {
    const text = await req.text().catch(() => "");
    if (text.trim()) return Object.fromEntries(new URLSearchParams(text));
  }

  const url = new URL(req.url);
  const obj: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    obj[k] = v;
  });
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

async function handleNiceRacketReturn(req: Request) {
  let approvalStarted = false;
  try {
    const raw = await parseRequestPayload(req);

    const authResultCode = pick(raw, "authResultCode", "AuthResultCode");
    const authResultMsg = pick(raw, "authResultMsg", "AuthResultMsg");
    const tid = pick(raw, "tid", "TID", "TxTid");
    const clientId = pick(raw, "clientId", "ClientId", "CID");
    const orderId = pick(raw, "orderId", "OrderId", "MOID", "Moid");
    const amount = toAmount(pick(raw, "amount", "Amt"));
    const authToken = pick(raw, "authToken", "AuthToken");
    const signature = pick(raw, "signature", "Signature");
    const returnProof = niceOrderReturnProof({ tid, orderId, amount, clientId, authToken, signature });

    if (!orderId) {
      return redirect303(req, toFailUrl("INVALID_QUERY", "orderId 값이 누락되었습니다."));
    }

    const client = await clientPromise;
    const db = client.db();
    await ensureTossPaymentSessionIndexes(db);
    const col = tossPaymentSessions(db);

    let session = await col.findOne({ niceOrderId: orderId });
    if (!session) {
      return redirect303(req, toFailUrl("SESSION_NOT_FOUND", "결제 세션을 찾을 수 없습니다."));
    }

    const fallbackPath = session.racketPayload?.racketId
      ? `/rackets/${encodeURIComponent(session.racketPayload.racketId)}/select-string`
      : "/rackets";

    if (session.provider !== "nicepay" || session.flowType !== "racket_order") {
      return redirect303(
        req,
        toFailUrl("SESSION_NOT_FOUND", "라켓 Nice 결제 세션이 아닙니다.", fallbackPath),
      );
    }

    const paymentConflict = () => redirect303(req,
      toFailUrl("NICE_PAYMENT_STATE_CONFLICT", "다시 결제하지 말고 주문 내역 또는 고객센터에서 결제 상태를 확인해주세요.", fallbackPath));
    const redirectRecoveredOrder = async (savedSession: TossPaymentSession) => {
      const order = await recoverApprovedNiceOrder(db, savedSession, returnProof).catch(() => null);
      if (!order || niceOrderWriteFilter(order, "paid").$expr) return paymentConflict();
      const orderId = String(order._id);
      const response = redirect303(req, `/racket-orders/${encodeURIComponent(orderId)}/select-string`);
      return savedSession.paymentKey ? completeNicePurchase(db, savedSession, savedSession.paymentKey, orderId, response) : response;
    };
    if (session.status === "approved") return redirectRecoveredOrder(session);

    if (session.status === "failed") {
      return redirect303(
        req,
        toFailUrl(
          session.failureCode || "APPROVE_FAILED",
          session.failureMessage || "이미 실패 처리된 결제 세션입니다.",
          fallbackPath,
        ),
      );
    }

    if (
      session.status === "approve_succeeded_order_failed" ||
      session.status === "approve_succeeded_auto_cancel_succeeded" ||
      session.status === "approve_succeeded_auto_cancel_failed"
    ) return paymentConflict();

    const now = new Date();
    if (session.status === "processing") {
      await new Promise((resolve) => setTimeout(resolve, 1200));

      const latest = await col.findOne({ niceOrderId: orderId });

      if (latest?.status === "approved" ||
        (latest?.status === "processing" && hasNiceSessionApprovalEvidence(latest))) {
        return redirectRecoveredOrder(latest);
      }

      if (
        latest?.status === "approve_succeeded_order_failed" ||
        latest?.status === "approve_succeeded_auto_cancel_succeeded" ||
        latest?.status === "approve_succeeded_auto_cancel_failed"
      ) return paymentConflict();

      if (latest?.status === "failed") {
        return redirect303(
          req,
          toFailUrl(
            latest.failureCode || "PAYMENT_PROCESSING_FAILED",
            latest.failureMessage || "결제 처리 결과를 확인해주세요.",
            fallbackPath,
          ),
        );
      }

      return redirect303(
        req,
        toFailUrl(
          "PAYMENT_PROCESSING_FAILED",
          "결제 처리가 진행 중입니다. 중복 결제하지 말고 잠시 후 주문 내역을 확인해주세요.",
          fallbackPath,
        ),
      );
    }

    if (session.expiresAt && session.expiresAt.getTime() < now.getTime()) {
      await col.updateOne(
        { _id: session._id, status: "ready" },
        {
          $set: {
            status: "failed",
            failureStage: "session_expired_before_confirm",
            failureCode: "SESSION_EXPIRED",
            failureMessage: "결제 세션 유효시간이 만료되었습니다.",
            updatedAt: now,
          },
        },
      );
      return redirect303(
        req,
        toFailUrl("SESSION_EXPIRED", "결제 세션 유효시간이 만료되었습니다.", fallbackPath),
      );
    }

    if (session.status !== "ready") {
      return redirect303(
        req,
        toFailUrl(
          "INVALID_PAYMENT_SESSION_STATUS",
          "이미 처리 중이거나 처리 완료된 결제 세션입니다.",
          fallbackPath,
        ),
      );
    }

    const { clientKey, secretKey } = getApproveCredentials();
    if (authResultCode === "0000" && secretKey &&
      (!returnProof || !verifyStringingNiceSignature(signature, authToken + clientId + String(amount) + secretKey))) {
      return redirect303(req, toFailUrl("AUTH_FAILED", "결제 인증 응답을 확인할 수 없습니다.", fallbackPath));
    }

    const claimedSession = await col.findOneAndUpdate(
      {
        _id: session._id,
        status: "ready",
      },
      {
        $set: {
          status: "processing",
          processingStartedAt: now,
          updatedAt: now,
        },
      },
      { returnDocument: "after" },
    );

    if (!claimedSession) {
      const latest = await col.findOne({ niceOrderId: orderId });

      if (latest?.status === "approved" ||
        (latest?.status === "processing" && hasNiceSessionApprovalEvidence(latest))) {
        return redirectRecoveredOrder(latest);
      }

      if (
        latest?.status === "approve_succeeded_order_failed" ||
        latest?.status === "approve_succeeded_auto_cancel_succeeded" ||
        latest?.status === "approve_succeeded_auto_cancel_failed"
      ) return paymentConflict();

      if (latest?.status === "failed") {
        return redirect303(
          req,
          toFailUrl(
            latest.failureCode || "PAYMENT_PROCESSING_FAILED",
            latest.failureMessage || "결제 처리 결과를 확인해주세요.",
            fallbackPath,
          ),
        );
      }

      return redirect303(
        req,
        toFailUrl(
          "PAYMENT_PROCESSING_FAILED",
          "결제 처리가 이미 진행 중입니다. 중복 결제하지 말고 주문 내역을 확인해주세요.",
          fallbackPath,
        ),
      );
    }

    session = claimedSession;

    const markFailure = async (params: {
      stage: TossPaymentFailureStage;
      code: string;
      message: string;
      includeApproveRaw?: Record<string, string>;
    }) => {
      await col.updateOne(
        { _id: session._id },
        {
          $set: {
            status: "failed",
            failureStage: params.stage,
            failureCode: params.code,
            failureMessage: params.message,
            ...(params.includeApproveRaw ? { niceApprovalEvidence: niceSessionApprovalEvidence(params.includeApproveRaw) } : {}),
            updatedAt: new Date(),
          },
        },
      );
    };

    if (authResultCode !== "0000") {
      await markFailure({
        stage: "verify_auth",
        code: "AUTH_FAILED",
        message: authResultMsg || "인증 결제에 실패했습니다.",
      });
      return redirect303(
        req,
        toFailUrl("AUTH_FAILED", authResultMsg || "인증 결제에 실패했습니다.", fallbackPath),
      );
    }

    const prepared = session.nicePrepared || { clientId: "", orderId: "" };
    if (
      !tid ||
      !authToken ||
      !signature ||
      !clientId ||
      !prepared.clientId ||
      clientId !== prepared.clientId
    ) {
      await markFailure({
        stage: "verify_auth",
        code: "AUTH_FAILED",
        message: "인증 응답 필수값 검증에 실패했습니다.",
      });
      return redirect303(
        req,
        toFailUrl("AUTH_FAILED", "인증 응답 필수값 검증에 실패했습니다.", fallbackPath),
      );
    }

    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      session.amount !== amount ||
      prepared.orderId !== orderId
    ) {
      await markFailure({
        stage: "verify_auth",
        code: "AMOUNT_MISMATCH",
        message: "결제 금액 검증에 실패했습니다.",
      });
      return redirect303(
        req,
        toFailUrl("AMOUNT_MISMATCH", "결제 금액 검증에 실패했습니다.", fallbackPath),
      );
    }

    const approveApiBase = getApproveApiBase();
    if (!clientKey || !secretKey) {
      await markFailure({
        stage: "approve_payment",
        code: "APPROVE_FAILED",
        message: "결제 승인 설정이 올바르지 않습니다.",
      });
      return redirect303(
        req,
        toFailUrl("APPROVE_FAILED", "결제 승인 설정이 올바르지 않습니다.", fallbackPath),
      );
    }

    if (hasNiceSessionApprovalEvidence(session) || !returnProof) {
      return paymentConflict();
    }
    const payment = orderPaymentContext(session, "nicepay", tid);
    if (!payment) return paymentConflict();
    if (!await claimNicePurchase(db, session, tid).catch(() => false)) return paymentConflict();
    const approvalClaim = await col.updateOne(
      { _id: session._id, status: "processing" },
      { $set: { paymentKey: tid, updatedAt: new Date() } },
    );
    if (!approvalClaim.acknowledged || approvalClaim.matchedCount !== 1) return redirect303(req, toFailUrl("PAYMENT_PROCESSING_FAILED", "결제 처리 결과를 확인해주세요."));
    approvalStarted = true;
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
        toFailUrl("PAYMENT_PROCESSING_FAILED", "결제 결과를 확인하지 못했습니다. 다시 결제하지 말고 고객센터에 문의해 주세요.", fallbackPath),
      );
    }

    const approveResultCode = pick(approvedRaw, "resultCode", "ResultCode");
    if (approveResultCode !== "0000") {
      const decline = verifiedStringingNiceResult(approvedRaw, { tid, orderId, amount }, secretKey);
      if (!decline || decline.code === "0000" || decline.status !== "failed" || !decline.failedAt) {
        return paymentConflict();
      }
      const saved = await col.updateOne({ _id: session._id, status: "processing", paymentKey: tid }, {
        $set: { status: "failed", failureStage: "approve_payment", failureCode: "APPROVE_FAILED",
          niceApprovalEvidence: niceSessionApprovalEvidence(approvedRaw), updatedAt: new Date() },
      }).catch(() => null);
      if (!saved?.acknowledged || saved.matchedCount !== 1 ||
        !await releaseDeclinedNicePurchase(db, session, tid).catch(() => false)) return paymentConflict();
      return redirect303(req, toFailUrl("APPROVE_FAILED", "결제사에서 승인을 거절했습니다.", fallbackPath));
    }

    const approvalMatches = matchesNiceOrderApproval(approvedRaw, tid, orderId, amount);
    const savedApproval = await col.updateOne(
      { _id: session._id, status: "processing", paymentKey: tid },
      { $set: {
        niceApprovalEvidence: niceSessionApprovalEvidence(approvedRaw),
        ...(approvalMatches ? { niceOrderReturnProof: returnProof } : { failureCode: "NICE_PAYMENT_STATE_CONFLICT" }),
        updatedAt: new Date(),
      } },
    ).catch(() => null);
    if (!savedApproval?.acknowledged || savedApproval.matchedCount !== 1) return redirect303(req, toFailUrl("PAYMENT_PROCESSING_FAILED", "결제 처리 결과를 확인해주세요."));

    if (!approvalMatches) return paymentConflict();

    const tryAutoCancelAfterApprove = async (failureMessage: string) => {
      const trade = {
        _id: session._id,
        provider: "nicepay" as const,
        niceOrderId: orderId,
        paymentKey: tid,
        amount,
        mongoOrderId: { $exists: false },
        "niceApprovalEvidence.resultCode": "0000",
      };
      const failure = {
        failureStage: "create_order_after_approve" as const,
        failureCode: "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
        failureMessage,
      };
      const writeOptions = { writeConcern: { w: "majority" as const } };
      const staged = await col.updateOne({ ...trade, status: "processing" }, {
        $set: {
          ...failure,
          status: "approve_succeeded_order_failed",
          confirmedPaymentSummary: { orderId, totalAmount: amount },
          updatedAt: new Date(),
        },
      }, writeOptions).catch(() => null);
      if (!staged?.acknowledged || staged.matchedCount !== 1) return false;

      const attemptedAt = new Date();
      const canceled = await cancelNicePaymentByTid({
        tid, orderId, reason: "승인 후 내부 라켓 주문 생성 실패로 자동 취소",
        clientKey, secretKey, apiBaseUrl: approveApiBase,
      }).catch(() => null);
      const cancelCode = canceled ? pick(canceled, "resultCode", "ResultCode") : "AUTO_CANCEL_REQUEST_ERROR";
      let confirmed = false;
      if (canceled && cancelCode === "0000") {
        try {
          const { history } = normalizeNiceCancelHistory(canceled, { tid, orderId, amount });
          confirmed = Boolean(verifiedNiceCancelEvents(history, amount, "canceled")?.length);
        } catch {
          // 거래나 취소 증거가 일치하지 않으면 선점을 유지한다.
        }
      }
      const saved = await col.updateOne({
        ...trade,
        status: "approve_succeeded_order_failed",
        failureStage: failure.failureStage,
        failureCode: failure.failureCode,
        "confirmedPaymentSummary.orderId": orderId,
        "confirmedPaymentSummary.totalAmount": amount,
      }, {
        $set: {
          status: confirmed ? "approve_succeeded_auto_cancel_succeeded" : "approve_succeeded_auto_cancel_failed",
          updatedAt: new Date(),
          niceAutoCancel: {
            attemptedAt,
            resultCode: cancelCode || "UNKNOWN",
            resultMsg: confirmed ? undefined : "자동 취소 결과를 확인하지 못했습니다.",
            status: confirmed ? "succeeded" : "failed",
          },
        },
      }, writeOptions).catch(() => null);
      if (!confirmed || !saved?.acknowledged || saved.matchedCount !== 1) return false;
      return releaseNicePurchaseClaim(db, session, tid).catch(() => false);
    };

    const racketPayload = session.racketPayload;
    if (
      !racketPayload?.racketId ||
      !Array.isArray(racketPayload.items) ||
      !racketPayload.shippingInfo
    ) {
      const recovered = await findPaymentOrder(db, payment).catch(() => null);
      if (recovered?.state !== "missing") return paymentConflict();
      if (!await tryAutoCancelAfterApprove("결제 승인 후 라켓 주문 데이터를 복원하지 못했습니다.")) return paymentConflict();
      return redirect303(
        req,
        toFailUrl(
          "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
          "결제 승인 후 주문 처리에 실패했습니다.",
          fallbackPath,
        ),
      );
    }

    const createOrderPayload = {
      items: racketPayload.items,
      shippingInfo: racketPayload.shippingInfo,
      totalPrice: racketPayload.totalPrice,
      shippingFee: racketPayload.shippingFee,
      paymentInfo: racketPayload.paymentInfo,
      servicePickupMethod: racketPayload.servicePickupMethod,
      guestInfo: racketPayload.guestInfo ?? undefined,
      expectedPayableAmount: amount,
    };

    const orderReq = new Request("http://internal/api/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(createOrderPayload),
    });

    const orderRes = await createOrder(orderReq, payment).catch(() => null);
    if (!orderRes) return paymentConflict();
    const orderJson = await orderRes.json().catch(() => null);
    if (!orderRes.ok || !orderJson?.orderId) {
      if (orderJson?.code === ORDER_IDEMPOTENCY_CONFLICT || !orderJson) return paymentConflict();
      const recovered = await findPaymentOrder(db, payment).catch(() => null);
      if (!recovered || recovered.state === "conflict") return paymentConflict();
      if (recovered.state === "matched") {
        return redirectRecoveredOrder({
          ...session,
          paymentKey: tid,
          niceOrderReturnProof: returnProof,
          niceApprovalEvidence: niceSessionApprovalEvidence(approvedRaw),
          mongoOrderId: String(recovered.order._id),
        });
      }
      // createOrder의 명시적 업무 거절만 미반영 근거로 사용한다.
      if (orderJson?.orderId || orderRes.status < 400 || orderRes.status >= 500 ||
        !confirmedOrderRejections.has(orderJson?.code)) return paymentConflict();
      if (!await tryAutoCancelAfterApprove(orderJson?.error ?? "주문 생성에 실패했습니다.")) return paymentConflict();
      return redirect303(
        req,
        toFailUrl(
          "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
          "결제 승인 후 주문 처리에 실패했습니다.",
          fallbackPath,
        ),
      );
    }

    const mongoOrderId = String(orderJson.orderId);

    const orders = db.collection("orders");
    const order = await orders.findOne({ _id: new ObjectId(mongoOrderId) });
    if (!order) return paymentConflict();
    const updatedOrder = await orders.updateOne(
      niceOrderWriteFilter(order, "paid"),
      {
        $set: {
          paymentStatus: "결제완료",
          paymentInfo: {
            provider: "nicepay",
            method: pick(approvedRaw, "payMethod", "PayMethod") || "card",
            status: "paid",
            tid,
            approvedAt: new Date(),
            cardDisplayName:
              extractNiceCardInfo(approvedRaw)?.displayName ??
              extractNiceCardInfo(approvedRaw)?.cardName ??
              extractNiceCardInfo(approvedRaw)?.issuerName ??
              extractNiceCardInfo(approvedRaw)?.acquirerName ??
              undefined,
            cardCompany:
              extractNiceCardInfo(approvedRaw)?.issuerName ??
              extractNiceCardInfo(approvedRaw)?.acquirerName ??
              undefined,
            cardLabel:
              extractNiceCardInfo(approvedRaw)?.cardName ??
              extractNiceCardInfo(approvedRaw)?.displayName ??
              undefined,
            niceCard: extractNiceCardInfo(approvedRaw) ?? undefined,
            easyPayProvider: extractNiceEasyPayProvider(approvedRaw) ?? undefined,
            rawSummary: {
              orderId,
              totalAmount: amount,
              card: (() => {
                const card = extractNiceCardInfo(approvedRaw);
                if (!card) return undefined;
                return {
                  issuerCode: card.issuerCode ?? undefined,
                  acquirerCode: card.acquirerCode ?? undefined,
                  issuerName: card.issuerName ?? undefined,
                  acquirerName: card.acquirerName ?? undefined,
                  cardName: card.cardName ?? undefined,
                };
              })(),
              easyPay: (() => {
                const provider = extractNiceEasyPayProvider(approvedRaw);
                return provider ? { provider } : undefined;
              })(),
            },
          },
          updatedAt: new Date(),
        },
      },
    );

    if (!updatedOrder.matchedCount) return paymentConflict();

    const finalized = await col.updateOne(
      { _id: session._id, status: "processing", paymentKey: tid },
      {
        $set: {
          status: "approved",
          mongoOrderId,
          paymentKey: tid,
          niceApprovalEvidence: niceSessionApprovalEvidence(approvedRaw),
          confirmedPaymentSummary: {
            orderId,
            method: pick(approvedRaw, "payMethod", "PayMethod") || "card",
            totalAmount: amount,
            approvedAt: new Date(),
          },
          updatedAt: new Date(),
        },
        $unset: {
          failureStage: "",
          failureCode: "",
          failureMessage: "",
        },
      },
    );

    if (!finalized.acknowledged || finalized.matchedCount !== 1) return paymentConflict();
    return completeNicePurchase(db, session, tid, mongoOrderId,
      redirect303(req, `/racket-orders/${encodeURIComponent(mongoOrderId)}/select-string`));
  } catch {
    return redirect303(
      req,
      approvalStarted
        ? toFailUrl("PAYMENT_PROCESSING_FAILED", "다시 결제하지 말고 주문 내역 또는 고객센터에서 결제 상태를 확인해주세요.")
        : toFailUrl("APPROVE_FAILED", "결제 승인 처리 중 오류가 발생했습니다."),
    );
  }
}

export async function GET(req: Request) {
  if (!ENABLE_RACKET_STANDALONE_ORDER) {
    return NextResponse.json(RACKET_STANDALONE_ORDER_DISABLED_RESPONSE, {
      status: 410,
    });
  }
  return handleNiceRacketReturn(req);
}

export async function POST(req: Request) {
  if (!ENABLE_RACKET_STANDALONE_ORDER) {
    return NextResponse.json(RACKET_STANDALONE_ORDER_DISABLED_RESPONSE, {
      status: 410,
    });
  }
  return handleNiceRacketReturn(req);
}
