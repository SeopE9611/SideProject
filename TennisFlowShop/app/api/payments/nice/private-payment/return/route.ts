import { PRIVATE_APPROVAL_PRECLAIM, unresolvedPrivateApproval } from "@/lib/payments/nice/private-payment-approval";
import { verifiedStringingNiceResult, verifyStringingNiceSignature } from "@/lib/payments/nice/stringing-attempt";
import { hasNiceSessionApprovalEvidence, niceSessionApprovalEvidence } from "@/lib/payments/nice/session-evidence";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { privatePayments, type PrivatePaymentDocument } from "@/lib/private-payments";
import { sendAdminOperationalAlert } from "@/lib/admin-alerts/sendAdminOperationalAlert";
import {
  approveNicePaymentByTid,
  extractNiceCardInfo,
  extractNiceEasyPayProvider,
} from "@/lib/payments/nice/server";
import {
  ensureTossPaymentSessionIndexes,
  tossPaymentSessions,
  type TossPaymentFailureStage,
} from "@/lib/payments/toss/session";

export const runtime = "nodejs";
export const preferredRegion = ["icn1", "hnd1"];

function pick(raw: Record<string, string>, ...keys: string[]) {
  for (const key of keys) {
    const v = raw[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}
function amountOf(v: string) {
  const n = Number(v || 0);
  return Number.isSafeInteger(n) ? n : 0;
}
function failUrl(code: string, message?: string, paymentId?: string) {
  const qs = new URLSearchParams({ code });
  if (message) qs.set("message", message);
  if (paymentId) qs.set("paymentId", paymentId);
  return `/private-payments/nice/fail?${qs}`;
}
function redirect303(req: Request, path: string) {
  return NextResponse.redirect(new URL(path, req.url), { status: 303 });
}
function creds() {
  return {
    clientKey: String(process.env.NICEPAY_CLIENT_KEY ?? process.env.NICEPAY_CLIENT_ID ?? "").trim(),
    secretKey: String(process.env.NICEPAY_SECRET_KEY ?? "").trim(),
  };
}
function apiBase() {
  return String(process.env.NICEPAY_APPROVE_API_BASE || "https://api.nicepay.co.kr/v1/payments")
    .trim()
    .replace(/\/+$/, "");
}
async function parse(req: Request) {
  const ct = req.headers.get("content-type") || "";
  if (ct.includes("form")) {
    const f = await req.formData();
    const o: Record<string, string> = {};
    for (const [k, v] of f.entries()) o[k] = typeof v === "string" ? v : "";
    return o;
  }
  if (ct.includes("json")) {
    const j = await req.json().catch(() => ({}));
    return Object.fromEntries(Object.entries(j).map(([k, v]) => [k, v == null ? "" : String(v)]));
  }
  if (req.method === "POST") {
    const t = await req.text().catch(() => "");
    if (t.trim()) return Object.fromEntries(new URLSearchParams(t));
  }
  const o: Record<string, string> = {};
  new URL(req.url).searchParams.forEach((v, k) => (o[k] = v));
  return o;
}

async function handle(req: Request) {
  const raw = await parse(req);
  const orderId = pick(raw, "orderId", "OrderId", "MOID", "Moid");
  const tid = pick(raw, "tid", "TID", "TxTid");
  const clientId = pick(raw, "clientId", "ClientId", "CID");
  const authToken = pick(raw, "authToken", "AuthToken");
  const signature = pick(raw, "signature", "Signature");
  const authResultCode = pick(raw, "authResultCode", "AuthResultCode");
  const authResultMsg = pick(raw, "authResultMsg", "AuthResultMsg");
  const amount = amountOf(pick(raw, "amount", "Amt"));
  if (!orderId) return redirect303(req, failUrl("INVALID_QUERY", "orderId 값이 누락되었습니다."));
  const client = await clientPromise;
  const db = client.db();
  await ensureTossPaymentSessionIndexes(db);
  const col = tossPaymentSessions(db);
  let session = await col.findOne({ niceOrderId: orderId });
  const paymentId = session?.privatePaymentId || undefined;
  if (!session || session.provider !== "nicepay" || session.flowType !== "private_payment")
    return redirect303(
      req,
      failUrl("SESSION_NOT_FOUND", "개인결제 세션을 찾을 수 없습니다.", paymentId),
    );
  const checkPayment = () => redirect303(req, failUrl(
    "PAYMENT_PROCESSING_FAILED", "다시 결제하지 말고 결제 상태 또는 고객센터에서 먼저 확인해주세요.", paymentId,
  ));
  if (!paymentId || !ObjectId.isValid(paymentId) || !session._id || session.userId !== null ||
      (session.mongoOrderId != null && session.mongoOrderId !== paymentId)) return checkPayment();

  const privatePaymentId = new ObjectId(paymentId);
  const payments = privatePayments(db);
  const samePaidTransaction = async (paymentKey: string, verifiedAmount = amount) => payments.findOne({
    _id: privatePaymentId, amount: verifiedAmount, paymentStatus: "결제완료",
    "paymentInfo.provider": "nicepay", "paymentInfo.tid": paymentKey,
    "paymentInfo.niceOrderId": orderId, "paymentInfo.total": verifiedAmount,
  });
  const success = () => redirect303(req, `/private-payments/success?paymentId=${privatePaymentId}`);

  const finishStoredApproval = async (saved: NonNullable<typeof session>) => {
    const tid = saved.paymentKey;
    if (!tid || !saved._id || !hasNiceSessionApprovalEvidence(saved) || saved.niceAutoCancel) return false;
    const { amount: total, _id: sessionId } = saved;
    const paidFilter = {
      _id: privatePaymentId, amount: total, paymentStatus: "결제완료" as const, canceledAt: { $exists: false },
      "cancellationInfo.status": null, "paymentInfo.provider": "nicepay", "paymentInfo.status": "paid",
      "paymentInfo.tid": tid, "paymentInfo.niceOrderId": orderId, "paymentInfo.total": total,
      "paymentInfo.rawSummary.orderId": orderId, "paymentInfo.rawSummary.totalAmount": total,
      "paymentInfo.rawSummary.resultCode": "0000",
    };
    const claimFilter = {
      "approvalClaim.sessionId": sessionId, "approvalClaim.orderId": orderId,
      "approvalClaim.tid": tid, "approvalClaim.amount": total,
    };
    const stored = await payments.findOne(paidFilter);
    if (!stored) return false;
    const claim = stored.approvalClaim;
    if (claim && (!sessionId.equals(claim.sessionId) || claim.orderId !== orderId ||
      claim.tid !== tid || claim.amount !== total)) return false;
    if (saved.status === "processing") {
      if (!claim || saved.niceApprovalEvidence?.resultCode !== "0000" || !stored.paidAt) return false;
      const sessionIdentity = {
        _id: sessionId, provider: "nicepay" as const, flowType: "private_payment" as const,
        privatePaymentId: paymentId, niceOrderId: orderId, paymentKey: tid, amount: total,
        "niceApprovalEvidence.resultCode": "0000", niceAutoCancel: { $exists: false },
      };
      const finalized = await col.updateOne({ ...sessionIdentity, status: "processing" }, {
        $set: {
          status: "approved", mongoOrderId: paymentId, updatedAt: new Date(),
          confirmedPaymentSummary: {
            orderId, method: String(stored.paymentInfo?.method ?? "card"), totalAmount: total, approvedAt: stored.paidAt,
          },
        },
      }).catch(() => null);
      if ((!finalized?.acknowledged || finalized.matchedCount !== 1) &&
          !await col.findOne({ ...sessionIdentity, status: "approved", mongoOrderId: paymentId })) return false;
    }
    if (!claim) return true;
    if (saved.niceApprovalEvidence?.resultCode !== "0000") return false;
    const released = await payments.updateOne({ ...paidFilter, ...claimFilter },
      { $unset: { approvalClaim: "" } }, { writeConcern: { w: "majority" } }).catch(() => null);
    return Boolean((released?.acknowledged && released.matchedCount === 1) ||
      await payments.findOne({ ...paidFilter, approvalClaim: { $exists: false } }));
  };

  if (session.status === "approved" || session.status === "processing") {
    if (await finishStoredApproval(session)) return success();
    // 기존 완료 세션은 선점이 없는 기존 결제 기록으로 복귀할 수 있다.
    if (session.status === "approved" && session.paymentKey && !session.niceAutoCancel &&
        (!session.niceApprovalEvidence || session.niceApprovalEvidence.resultCode === "0000")) {
      const stored = await samePaidTransaction(session.paymentKey, session.amount);
      if (stored && !stored.approvalClaim && !stored.cancellationInfo?.status && !stored.canceledAt) return success();
    }
    return checkPayment();
  }
  const markFailure = async (
    stage: TossPaymentFailureStage,
    code: string,
    message: string,
  ) =>
    col.updateOne(
      { _id: session!._id, status: "ready" },
      {
        $set: {
          status: "failed",
          failureStage: stage,
          failureCode: code,
          failureMessage: message,
          updatedAt: new Date(),
        },
      },
    );
  if (session.status === "declined") {
    return redirect303(req, failUrl("APPROVE_FAILED", "결제사에서 승인을 거절했습니다.", paymentId));
  }
  if (session.status !== "ready" || session.paymentKey || session.processingStartedAt ||
      session.niceApprovalEvidence || session.niceApprovedRaw || session.confirmedPaymentSummary ||
      session.niceAutoCancel) return checkPayment();
  if (!(session.expiresAt instanceof Date) || session.expiresAt.getTime() <= Date.now()) {
    await markFailure(
      "session_expired_before_confirm",
      "SESSION_EXPIRED",
      "결제 세션 유효시간이 만료되었습니다.",
    );
    return redirect303(
      req,
      failUrl("SESSION_EXPIRED", "결제 세션 유효시간이 만료되었습니다.", paymentId),
    );
  }
  if (authResultCode !== "0000") {
    await markFailure("verify_auth", "AUTH_FAILED", authResultMsg || "인증 결제에 실패했습니다.");
    return redirect303(
      req,
      failUrl("AUTH_FAILED", authResultMsg || "인증 결제에 실패했습니다.", paymentId),
    );
  }
  const prepared = session.nicePrepared || { clientId: "", orderId: "" };
  if (
    !tid ||
    !authToken ||
    !signature ||
    !clientId ||
    clientId !== prepared.clientId ||
    prepared.orderId !== orderId ||
    session.amount !== amount
  ) {
    await markFailure("verify_auth", "AMOUNT_MISMATCH", "결제 응답 검증에 실패했습니다.");
    return redirect303(
      req,
      failUrl("AMOUNT_MISMATCH", "결제 응답 검증에 실패했습니다.", paymentId),
    );
  }
  const { clientKey, secretKey } = creds();
  if (!clientKey || !secretKey) {
    await markFailure("approve_payment", "APPROVE_FAILED", "결제 승인 설정이 올바르지 않습니다.");
    return redirect303(
      req,
      failUrl("APPROVE_FAILED", "결제 승인 설정이 올바르지 않습니다.", paymentId),
    );
  }
  if (clientId !== clientKey || amount < 1000 ||
      !verifyStringingNiceSignature(signature, authToken + clientId + String(amount) + secretKey)) {
    await markFailure("verify_auth", "AUTH_FAILED", "결제 인증 응답을 검증하지 못했습니다.");
    return redirect303(req, failUrl("AUTH_FAILED", "결제 인증 응답을 검증하지 못했습니다.", paymentId));
  }
  const claimed = await col.findOneAndUpdate(
    { _id: session._id, status: "ready", expiresAt: { $gt: new Date() } },
    { $set: { status: "processing", failureCode: PRIVATE_APPROVAL_PRECLAIM, processingStartedAt: new Date(), updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  if (!claimed)
    return redirect303(
      req,
      failUrl("PAYMENT_PROCESSING_FAILED", "결제 처리가 이미 진행 중입니다.", paymentId),
    );
  session = claimed;
  if (!session._id) return checkPayment();
  const owner = { sessionId: session._id, orderId, tid, amount };
  const owned = {
    _id: privatePaymentId,
    "approvalClaim.sessionId": owner.sessionId,
    "approvalClaim.orderId": orderId,
    "approvalClaim.tid": tid,
    "approvalClaim.amount": amount,
  };
  const claimedAt = new Date();
  if (await col.findOne(unresolvedPrivateApproval(privatePaymentId, session._id), { projection: { _id: 1 } })) {
    return checkPayment();
  }
  const approvalClaim = await payments.updateOne({
    _id: privatePaymentId, status: "active", paymentStatus: "결제대기", amount,
    approvalClaim: { $exists: false }, archivedAt: null, paidAt: { $exists: false },
    "paymentInfo.tid": null, "cancellationInfo.status": null,
    $or: [{ expiresAt: null }, { expiresAt: { $gt: claimedAt } }],
  }, { $set: { approvalClaim: { ...owner, claimedAt } } }, { writeConcern: { w: "majority" } });
  if (!approvalClaim.acknowledged || approvalClaim.matchedCount !== 1) return checkPayment();

  const recordedTid = await col.updateOne(
    { _id: session._id, status: "processing", failureCode: PRIVATE_APPROVAL_PRECLAIM },
    { $set: { paymentKey: tid, updatedAt: new Date() }, $unset: { failureCode: "" } },
  );
  if (!recordedTid.acknowledged || recordedTid.matchedCount !== 1) return checkPayment();
  const sessionFilter = { _id: session._id, status: "processing" as const, paymentKey: tid };

  const approved = await approveNicePaymentByTid({ tid, amount, clientKey, secretKey, apiBaseUrl: apiBase() });
  const verified = verifiedStringingNiceResult(approved, { tid, orderId, amount }, secretKey);
  const declined = verified && verified.code !== "0000" && verified.status === "failed" && verified.failedAt;
  const paid = verified && verified.code === "0000" && verified.status === "paid" &&
    verified.paidAt && verified.balance === String(amount);
  if (!declined && !paid) return checkPayment();

  const evidence = niceSessionApprovalEvidence(approved);
  const savedApproval = await col.updateOne(sessionFilter, {
    $set: {
      niceApprovalEvidence: evidence, updatedAt: new Date(),
      ...(declined ? {
        status: "declined" as const, failureStage: "approve_payment" as const, failureCode: "APPROVAL_DECLINED",
      } : {}),
    },
  });
  if (!savedApproval.acknowledged || savedApproval.matchedCount !== 1) return checkPayment();
  if (declined) {
    const released = await payments.updateOne({ ...owned, paymentStatus: "결제대기" }, { $unset: { approvalClaim: "" } });
    if (!released.acknowledged || released.matchedCount !== 1) return checkPayment();
    return redirect303(req, failUrl("APPROVE_FAILED", "결제사에서 승인을 거절했습니다.", paymentId));
  }

  const card = extractNiceCardInfo(approved);
  const payMethod =
    pick(approved, "payMethod", "PayMethod") || extractNiceEasyPayProvider(approved) || "card";
  const now = new Date();
  let updated: PrivatePaymentDocument | null;
  try {
    updated = await payments.findOneAndUpdate(
      {
        ...owned,
        amount,
        status: "active",
        paymentStatus: "결제대기",
      },
      {
        $set: {
          paymentStatus: "결제완료",
          paidAt: now,
          updatedAt: now,
          paymentInfo: {
            provider: "nicepay",
            method: payMethod,
            status: "paid",
            tid,
            niceOrderId: orderId,
            approvedAt:
              pick(approved, "approvedAt", "ApprovedAt") ||
              niceSessionApprovalEvidence(approved).approvedAt?.toISOString() ||
              now.toISOString(),
            cardDisplayName: card?.displayName || null,
            cardCompany: card?.issuerName || null,
            cardLabel: card?.cardName || null,
            niceCard: card,
            rawSummary: { orderId, totalAmount: amount, resultCode: "0000" },
            total: amount,
          },
        },
        $push: {
          history: { status: "결제완료", date: now, description: "NICEPAY 개인결제 승인 완료" },
        },
      },
      { returnDocument: "after" },
    );
  } catch {
    // 갱신 응답을 잃은 경우 같은 거래의 완료 기록만 확인한다.
    updated = await samePaidTransaction(tid);
  }
  if (!updated) return checkPayment();

  if (!await finishStoredApproval({ ...session, paymentKey: tid, niceApprovalEvidence: evidence })) return checkPayment();

  try {
    await sendAdminOperationalAlert({
      kind: "private_payment_paid",
      title: "💳 개인결제 완료",
      summary: "개인결제가 완료되었습니다. 관리자 개인결제 관리에서 확인해 주세요.",
      href: "/admin/private-payments",
      fields: [
        { name: "결제명", value: updated.title },
        { name: "금액", value: `${amount.toLocaleString()}원` },
        {
          name: "고객명",
          value: updated.customerName || session.privatePaymentPayload?.buyerInfo?.name || "-",
        },
        {
          name: "연락처",
          value: updated.customerPhone || session.privatePaymentPayload?.buyerInfo?.phone || "-",
        },
        { name: "결제수단", value: payMethod },
      ],
      dedupeKey: `private_payment_paid:${updated._id}`,
    });
  } catch {}
  return success();
}

async function safeHandle(req: Request) {
  try {
    return await handle(req);
  } catch {
    return redirect303(req, failUrl("PAYMENT_PROCESSING_FAILED",
      "다시 결제하지 말고 결제 상태 또는 고객센터에서 먼저 확인해주세요."));
  }
}
export async function GET(req: Request) {
  return safeHandle(req);
}
export async function POST(req: Request) {
  return safeHandle(req);
}
