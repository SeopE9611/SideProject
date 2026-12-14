import { findBlockingPackageOrderByUserId } from "@/lib/package-order-ownership";
import { claimNicePurchase, completeNicePurchase, releaseDeclinedNicePurchase, verifiedNiceServiceOrder } from "@/lib/payments/nice/purchase-intent";
import { matchesNiceOrderApproval, niceOrderReturnProof } from "@/lib/payments/nice/order-return-recovery";
import { verifiedStringingNiceResult, verifyStringingNiceSignature } from "@/lib/payments/nice/stringing-attempt";
import { niceSessionApprovalEvidence } from "@/lib/payments/nice/session-evidence";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { getPackagePricingInfo } from "@/app/features/packages/api/db";
import { markPackageOrderPaid } from "@/lib/package-orders/mark-paid";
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

export const runtime = "nodejs";
export const preferredRegion = ["icn1", "hnd1"];

function pick(raw: Record<string, string>, ...keys: string[]) {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

function toFailUrl(code: string, message?: string) {
  const qs = new URLSearchParams({ code });
  if (message) qs.set("message", message);
  return `/services/packages/nice/fail?${qs.toString()}`;
}

function redirect303(req: Request, path: string) {
  return NextResponse.redirect(new URL(path, req.url), { status: 303 });
}

function toAmount(value: string) {
  return /^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0;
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

async function handleNicePackageReturn(req: Request) {
  const checkPayment = () => redirect303(req, toFailUrl("PAYMENT_PROCESSING_FAILED",
    "다시 결제하지 말고 내 패키지권 또는 고객센터에서 결제 상태를 확인해주세요."));
  let recordUncertain: (() => Promise<unknown>) | undefined;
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

    if (!orderId) {
      return redirect303(req, toFailUrl("INVALID_QUERY", "orderId 값이 누락되었습니다."));
    }

    const lookup = await (async () => {
      const db = (await clientPromise).db();
      await ensureTossPaymentSessionIndexes(db);
      const col = tossPaymentSessions(db);
      return { db, col, session: await col.findOne({ niceOrderId: orderId }) };
    })().catch(() => null);
    if (!lookup) return checkPayment();
    const { db, col } = lookup;
    let { session } = lookup;
    if (!session) {
      return redirect303(req, toFailUrl("SESSION_NOT_FOUND", "결제 세션을 찾을 수 없습니다."));
    }

    if (session.provider !== "nicepay" || session.flowType !== "package_order") {
      return redirect303(req, toFailUrl("SESSION_NOT_FOUND", "패키지 Nice 결제 세션이 아닙니다."));
    }

    const completedPackage = async (saved: TossPaymentSession) => {
      if (saved.nicePurchaseIntent) {
        if (!saved.mongoOrderId || !saved.paymentKey ||
          !await verifiedNiceServiceOrder(db, saved, saved.mongoOrderId)) return null;
        return redirect303(req, `/services/packages/success?packageOrderId=${saved.mongoOrderId}`);
      }
      if (!saved.mongoOrderId || !ObjectId.isValid(saved.mongoOrderId) || !saved.userId ||
        !ObjectId.isValid(saved.userId) || !saved.paymentKey) return null;
      const packageOrderId = new ObjectId(saved.mongoOrderId);
      const userId = new ObjectId(saved.userId);
      const order = await db.collection("packageOrders").findOne({
        _id: packageOrderId, userId, paymentStatus: "결제완료", status: "결제완료",
        "paymentInfo.provider": "nicepay", "paymentInfo.tid": saved.paymentKey,
        "meta.niceOrderId": orderId,
      });
      if (!order) return null;
      const pass = await db.collection("service_passes").findOne({
        orderId: packageOrderId, userId,
        orderItemId: `package:${order.packageInfo?.id}:${order.packageInfo?.sessions}`,
      });
      if (!pass) return null;
      return redirect303(req, `/services/packages/success?packageOrderId=${packageOrderId}`);
    };

    const canceledResponse = () => redirect303(req, toFailUrl(
      "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE", "패키지 처리 실패 후 자동 취소가 완료되었습니다.",
    ));
    const settledResponse = (saved: TossPaymentSession) =>
      saved.status === "approve_succeeded_auto_cancel_succeeded" ? canceledResponse() : checkPayment();

    const recoveredPackage = async (saved: TossPaymentSession) => {
      const response = await completedPackage(saved);
      return response && saved.mongoOrderId && saved.paymentKey
        ? completeNicePurchase(db, saved, saved.paymentKey, saved.mongoOrderId, response)
        : response;
    };
    if (session.status === "approved") return (await recoveredPackage(session).catch(() => null)) ?? checkPayment();

    if (session.status === "failed" && session.niceApprovalEvidence?.resultCode === "0000") return checkPayment();
    if (session.status === "failed") {
      return redirect303(
        req,
        toFailUrl(
          session.failureCode || "APPROVE_FAILED",
          session.failureMessage || "이미 실패 처리된 결제 세션입니다.",
        ),
      );
    }

    if (session.status === "approve_succeeded_order_failed" ||
      session.status === "approve_succeeded_auto_cancel_succeeded" ||
      session.status === "approve_succeeded_auto_cancel_failed") return settledResponse(session);
    if (session.status === "ready" && (session.paymentKey || session.niceApprovalEvidence?.resultCode === "0000")) return checkPayment();

    const now = new Date();
    if (session.status === "processing") {
      await new Promise((resolve) => setTimeout(resolve, 1200));

      const latest = await col.findOne({ niceOrderId: orderId }).catch(() => null);

      if (latest?.status === "approved") return (await recoveredPackage(latest).catch(() => null)) ?? checkPayment();

      if (
        latest?.status === "approve_succeeded_order_failed" ||
        latest?.status === "approve_succeeded_auto_cancel_succeeded" ||
        latest?.status === "approve_succeeded_auto_cancel_failed"
      ) return settledResponse(latest);

      return redirect303(
        req,
        toFailUrl(
          "PAYMENT_PROCESSING_FAILED",
          "결제 처리가 진행 중입니다. 중복 결제하지 말고 잠시 후 주문 내역을 확인해주세요.",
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
      return redirect303(req, toFailUrl("SESSION_EXPIRED", "결제 세션 유효시간이 만료되었습니다."));
    }

    if (session.status !== "ready") {
      return redirect303(
        req,
        toFailUrl(
          "INVALID_PAYMENT_SESSION_STATUS",
          "이미 처리 중이거나 처리 완료된 결제 세션입니다.",
        ),
      );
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
      const latest = await col.findOne({ niceOrderId: orderId }).catch(() => null);

      if (latest?.status === "approved") return (await recoveredPackage(latest).catch(() => null)) ?? checkPayment();

      if (
        latest?.status === "approve_succeeded_order_failed" ||
        latest?.status === "approve_succeeded_auto_cancel_succeeded" ||
        latest?.status === "approve_succeeded_auto_cancel_failed"
      ) return settledResponse(latest);

      return redirect303(
        req,
        toFailUrl(
          "PAYMENT_PROCESSING_FAILED",
          "결제 처리가 이미 진행 중입니다. 중복 결제하지 말고 주문 내역을 확인해주세요.",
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
        toFailUrl("AUTH_FAILED", authResultMsg || "인증 결제에 실패했습니다."),
      );
    }

    const returnProof = niceOrderReturnProof({ tid, orderId, amount, clientId, authToken, signature });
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
      return redirect303(req, toFailUrl("AUTH_FAILED", "인증 응답 필수값 검증에 실패했습니다."));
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
      return redirect303(req, toFailUrl("AMOUNT_MISMATCH", "결제 금액 검증에 실패했습니다."));
    }

    const { clientKey, secretKey } = getApproveCredentials();
    const approveApiBase = getApproveApiBase();
    if (!clientKey || !secretKey || !session.userId || !ObjectId.isValid(session.userId)) {
      await markFailure({
        stage: "approve_payment",
        code: "APPROVE_FAILED",
        message: "결제 승인 설정이 올바르지 않습니다.",
      });
      return redirect303(req, toFailUrl("APPROVE_FAILED", "결제 승인 설정이 올바르지 않습니다."));
    }

    if (clientId !== clientKey || !returnProof ||
      !verifyStringingNiceSignature(signature, authToken + clientId + String(amount) + secretKey)) return checkPayment();
    if (await findBlockingPackageOrderByUserId(session.userId).catch(() => true)) return checkPayment();
    if (!await claimNicePurchase(db, session, tid).catch(() => false)) return checkPayment();

    const approvalClaim = await col.updateOne(
      { _id: session._id, status: "processing", paymentKey: { $exists: false } },
      { $set: { paymentKey: tid, updatedAt: new Date() } },
      { writeConcern: { w: "majority" } },
    );
    if (!approvalClaim.acknowledged || approvalClaim.matchedCount !== 1) return checkPayment();
    let failureStage: TossPaymentFailureStage = "approve_payment";
    let packageOrderId: string | undefined;
    const insertCandidate = new ObjectId();
    recordUncertain = async () => {
      if (!packageOrderId && failureStage === "insert_package_after_approve") {
        const inserted = await db.collection("packageOrders").findOne({
          _id: insertCandidate, "meta.niceOrderId": orderId, "paymentInfo.tid": tid,
        }).catch(() => null);
        if (inserted) packageOrderId = String(inserted._id);
      }
      await col.updateOne({ _id: session._id, status: "processing", paymentKey: tid }, {
        $set: {
          failureStage, failureCode: "PAYMENT_PROCESSING_FAILED",
          ...(packageOrderId ? { mongoOrderId: packageOrderId } : {}),
          updatedAt: new Date(),
        },
      });
    };

    const approvedRaw = await approveNicePaymentByTid({ tid, amount, clientKey, secretKey, apiBaseUrl: approveApiBase });
    const approveResultCode = pick(approvedRaw, "resultCode", "ResultCode");
    if (!/^[a-z0-9_-]{1,32}$/i.test(approveResultCode)) throw new Error("PACKAGE_APPROVAL_RESULT_UNKNOWN");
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

    failureStage = "save_package_approval";
    const approvalEvidence = niceSessionApprovalEvidence(approvedRaw);
    const sameTransaction = matchesNiceOrderApproval(approvedRaw, tid, orderId, amount);
    const confirmedPaymentSummary = {
      orderId, method: pick(approvedRaw, "payMethod", "PayMethod") || "card",
      totalAmount: amount, approvedAt: approvalEvidence.approvedAt ?? new Date(),
    };
    const savedApproval = await col.updateOne(
      { _id: session._id, status: "processing", paymentKey: tid },
      { $set: {
        niceApprovalEvidence: approvalEvidence,
        ...(sameTransaction ? { confirmedPaymentSummary } : {}),
        updatedAt: new Date(),
      } },
      { writeConcern: { w: "majority" } },
    );
    if (!savedApproval.acknowledged || savedApproval.matchedCount !== 1 || !sameTransaction) throw new Error("PACKAGE_APPROVAL_UNCONFIRMED");

    failureStage = "load_package_after_approve";
    const packagePayload = session.packagePayload;
    const packageId = String(packagePayload?.packageId ?? "");
    const serviceInfo = packagePayload?.serviceInfo;

    const tryAutoCancelAfterApprove = async (
      failureMessage: string,
      failureStage: TossPaymentFailureStage,
    ) => {
      try {
        const canceled = await cancelNicePaymentByTid({
          tid,
          orderId,
          reason: "승인 후 내부 패키지 주문 생성 실패로 자동 취소",
          clientKey,
          secretKey,
          apiBaseUrl: approveApiBase,
        });
        const cancelCode = pick(canceled, "resultCode", "ResultCode");
        const cancelMsg = pick(canceled, "resultMsg", "ResultMsg");
        const canceledOk = cancelCode === "0000";
        await col.updateOne(
          { _id: session._id },
          {
            $set: {
              status: canceledOk
                ? "approve_succeeded_auto_cancel_succeeded"
                : "approve_succeeded_auto_cancel_failed",
              failureStage,
              failureCode: "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
              failureMessage,
              niceApprovalEvidence: niceSessionApprovalEvidence(approvedRaw),
              updatedAt: new Date(),
              niceAutoCancel: {
                attemptedAt: new Date(),
                resultCode: cancelCode || "UNKNOWN",
                resultMsg: cancelMsg || undefined,
                status: canceledOk ? "succeeded" : "failed",
              },
            },
          },
        );
        return canceledOk;
      } catch (cancelError: any) {
        await col.updateOne(
          { _id: session._id },
          {
            $set: {
              status: "approve_succeeded_auto_cancel_failed",
              failureStage,
              failureCode: "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
              failureMessage,
              niceApprovalEvidence: niceSessionApprovalEvidence(approvedRaw),
              updatedAt: new Date(),
              niceAutoCancel: {
                attemptedAt: new Date(),
                resultCode: String(
                  cancelError?.resultCode || cancelError?.code || "AUTO_CANCEL_REQUEST_ERROR",
                ),
                resultMsg: "자동 취소 결과를 확인하지 못했습니다.",
                status: "failed",
              },
            },
          },
        );
        return false;
      }
    };

    if (!packageId || !serviceInfo?.name || !serviceInfo?.email || !serviceInfo?.phone) {
      await col.updateOne(
        { _id: session._id },
        {
          $set: {
            status: "approve_succeeded_order_failed",
            failureStage: "create_order_after_approve",
            failureCode: "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
            failureMessage: "결제 승인 후 패키지 주문 데이터를 복원하지 못했습니다.",
            niceApprovalEvidence: niceSessionApprovalEvidence(approvedRaw),
            updatedAt: new Date(),
          },
        },
      );
      const canceled = await tryAutoCancelAfterApprove(
        "결제 승인 후 패키지 주문 데이터를 복원하지 못했습니다.",
        "create_order_after_approve",
      );
      return canceled ? canceledResponse() : checkPayment();
    }

    const { configById } = await getPackagePricingInfo();
    const config = configById[packageId];
    if (!config || !config.isActive || Number(config.price) !== amount) {
      await col.updateOne(
        { _id: session._id },
        {
          $set: {
            status: "approve_succeeded_order_failed",
            failureStage: "create_order_after_approve",
            failureCode: "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
            failureMessage: "결제 승인 후 패키지 가격 검증에 실패했습니다.",
            niceApprovalEvidence: niceSessionApprovalEvidence(approvedRaw),
            updatedAt: new Date(),
          },
        },
      );
      const canceled = await tryAutoCancelAfterApprove(
        "결제 승인 후 패키지 가격 검증에 실패했습니다.",
        "create_order_after_approve",
      );
      return canceled ? canceledResponse() : checkPayment();
    }

    if (!session.userId || !ObjectId.isValid(String(session.userId))) {
      await col.updateOne(
        { _id: session._id },
        {
          $set: {
            status: "approve_succeeded_order_failed",
            failureStage: "create_order_after_approve",
            failureCode: "ORDER_CREATION_FAILED_AFTER_PAYMENT_APPROVE",
            failureMessage: "결제 승인 후 사용자 정보를 검증하지 못했습니다.",
            niceApprovalEvidence: niceSessionApprovalEvidence(approvedRaw),
            updatedAt: new Date(),
          },
        },
      );
      const canceled = await tryAutoCancelAfterApprove(
        "결제 승인 후 사용자 정보를 검증하지 못했습니다.",
        "create_order_after_approve",
      );
      return canceled ? canceledResponse() : checkPayment();
    }

    const packageOrders = db.collection("packageOrders");
    const niceCard = extractNiceCardInfo(approvedRaw);
    const easyPayProvider = extractNiceEasyPayProvider(approvedRaw);
    const paymentCardSummary = niceCard
      ? {
          issuerCode: niceCard.issuerCode ?? undefined,
          acquirerCode: niceCard.acquirerCode ?? undefined,
          issuerName: niceCard.issuerName ?? undefined,
          acquirerName: niceCard.acquirerName ?? undefined,
          cardName: niceCard.cardName ?? undefined,
        }
      : undefined;
    const paymentEasyPaySummary = easyPayProvider ? { provider: easyPayProvider } : undefined;
    failureStage = "insert_package_after_approve";
    const insertRes = await packageOrders.insertOne({
      _id: insertCandidate,
      userId: new ObjectId(String(session.userId)),
      createdAt: now,
      updatedAt: now,
      status: "주문접수",
      paymentStatus: "결제대기",
      totalPrice: amount,
      packageInfo: {
        id: config.id,
        title: config.name,
        sessions: Number(config.sessions),
        price: Number(config.price),
        validityPeriod: Number(config.validityDays ?? 365),
      },
      serviceInfo: {
        depositor: null,
        serviceRequest: serviceInfo.serviceRequest || "",
        serviceMethod: "방문이용",
        name: serviceInfo.name,
        phone: serviceInfo.phone,
        email: serviceInfo.email,
      },
      paymentInfo: {
        provider: "nicepay",
        method: pick(approvedRaw, "payMethod", "PayMethod") || "card",
        approvedAt: new Date(),
        cardDisplayName:
          niceCard?.displayName ??
          niceCard?.cardName ??
          niceCard?.issuerName ??
          niceCard?.acquirerName ??
          undefined,
        cardCompany: niceCard?.issuerName ?? niceCard?.acquirerName ?? undefined,
        cardLabel: niceCard?.cardName ?? niceCard?.displayName ?? undefined,
        niceCard: niceCard ?? undefined,
        easyPayProvider: easyPayProvider ?? undefined,
        rawSummary: {
          orderId,
          totalAmount: amount,
          card: paymentCardSummary,
          easyPay: paymentEasyPaySummary,
        },
        tid,
      },
      history: [
        {
          status: "주문접수",
          date: now,
          description: `${config.sessions}회 패키지 주문 접수`,
        },
      ],
      userSnapshot: { name: serviceInfo.name, email: serviceInfo.email },
      meta: { niceOrderId: orderId },
    });

    if (!insertRes.acknowledged) throw new Error("PACKAGE_ORDER_INSERT_UNCONFIRMED");
    packageOrderId = insertRes.insertedId.toString();
    failureStage = "apply_package_and_pass_after_approve";
    const linked = await col.updateOne({ _id: session._id, status: "processing", paymentKey: tid }, {
      $set: { mongoOrderId: packageOrderId, updatedAt: new Date() },
    });
    if (!linked.matchedCount) throw new Error("PACKAGE_ORDER_LINK_UNCONFIRMED");

    await markPackageOrderPaid(db, {
      packageOrderId,
      actorLabel: "nicepay-return",
      reason: `Nice 결제 승인(${orderId})`,
      paymentInfoPatch: {
        provider: "nicepay",
        method: pick(approvedRaw, "payMethod", "PayMethod") || "card",
        approvedAt: new Date(),
        cardDisplayName:
          niceCard?.displayName ??
          niceCard?.cardName ??
          niceCard?.issuerName ??
          niceCard?.acquirerName ??
          undefined,
        cardCompany: niceCard?.issuerName ?? niceCard?.acquirerName ?? undefined,
        cardLabel: niceCard?.cardName ?? niceCard?.displayName ?? undefined,
        niceCard: niceCard ?? undefined,
        easyPayProvider: easyPayProvider ?? undefined,
        rawSummary: {
          orderId,
          totalAmount: amount,
          card: paymentCardSummary,
          easyPay: paymentEasyPaySummary,
        },
        tid,
      },
    });

    const completed = await completedPackage({ ...session, paymentKey: tid, niceApprovalEvidence: approvalEvidence, confirmedPaymentSummary, mongoOrderId: packageOrderId });
    if (!completed) {
      throw new Error("PACKAGE_ORDER_OR_PASS_UNCONFIRMED");
    }
    failureStage = "finalize_package_session";
    const finalized = await col.updateOne(
      { _id: session._id, status: "processing", paymentKey: tid },
      {
        $set: { status: "approved", updatedAt: new Date() },
        $unset: { failureStage: "", failureCode: "", failureMessage: "" },
      },
      { writeConcern: { w: "majority" } },
    );
    if (!finalized.acknowledged || finalized.matchedCount !== 1) throw new Error("PACKAGE_SESSION_FINALIZE_UNCONFIRMED");
    return completeNicePurchase(db, session, tid, packageOrderId, completed);
  } catch {
    if (recordUncertain) {
      await recordUncertain().catch(() => null);
      return checkPayment();
    }
    return redirect303(req, toFailUrl("APPROVE_FAILED", "결제 승인 처리 중 오류가 발생했습니다."));
  }
}

export async function GET(req: Request) {
  return handleNicePackageReturn(req);
}

export async function POST(req: Request) {
  return handleNicePackageReturn(req);
}
