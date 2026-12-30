import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";
import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { approveNicePaymentByTid, cancelNicePaymentByTid, extractNiceCardInfo, extractNiceEasyPayProvider } from "@/lib/payments/nice/server";
import { isStringingCanceledStatus } from "@/lib/status/flow-status";
import {
  canStartStringingNiceAttempt, checkStringingNiceVisit, isStringingNiceApplication, matchesStringingNiceSession,
  saveStringingNiceAttempt, saveStringingNiceSession, stringingNiceSessionFilter,
  StringingNiceAttemptError, STRINGING_PAYMENT_CHECK_REQUIRED, type StringingNiceAttempt,
  verifiedStringingNiceResult, verifyStringingNiceSignature,
} from "@/lib/payments/nice/stringing-attempt";
import { tossPaymentSessions, type TossPaymentSession } from "@/lib/payments/toss/session";

export const runtime = "nodejs";
export const preferredRegion = ["icn1", "hnd1"];

function paymentError(req: Request, code: string, id?: string, message = STRINGING_PAYMENT_CHECK_REQUIRED) {
  const query = new URLSearchParams({ mode: "single", paymentError: code, message });
  if (id) query.set("applicationId", id);
  return NextResponse.redirect(new URL(`/services/apply?${query}`, req.url), { status: 303 });
}

function success(req: Request, id: string) {
  return NextResponse.redirect(new URL(`/services/success?applicationId=${encodeURIComponent(id)}`, req.url), { status: 303 });
}

function credentials() {
  return {
    clientKey: String(process.env.NICEPAY_CLIENT_KEY ?? process.env.NICEPAY_CLIENT_ID ?? "").trim(),
    secretKey: String(process.env.NICEPAY_SECRET_KEY ?? "").trim(),
  };
}

async function callbackFields(req: Request): Promise<Record<string, unknown>> {
  if (req.method !== "POST") return Object.fromEntries(new URL(req.url).searchParams);
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data") || contentType.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(await req.formData());
  }
  if (contentType.includes("application/json")) {
    const body: unknown = await req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  }
  return Object.fromEntries(new URLSearchParams(await req.text()));
}

function readText(value: unknown) { return typeof value === "string" ? value : ""; }

function alreadyApplied(application: Document | null, prepared: TossPaymentSession) {
  return !!application && isStringingNiceApplication(application) &&
    !application.cancelRequest?.pgCancelClaim &&
    [null, undefined, "none", "rejected", "거절"].includes(application.cancelRequest?.status) &&
    !isStringingCanceledStatus(application.status) && application.servicePaid === true &&
    application.paymentStatus === "결제완료" && application.paymentInfo?.tid === prepared.paymentKey &&
    ["paid", "결제완료"].includes(application.paymentInfo?.status) &&
    (!application.paymentInfo?.niceSync?.pgStatus || application.paymentInfo.niceSync.pgStatus === "paid") &&
    !!prepared.paymentKey && application.paymentInfo?.rawSummary?.orderId === prepared.niceOrderId &&
    application.totalPrice === prepared.amount;
}

type RelatedAttempt = { application: Document; attempt: StringingNiceAttempt; paymentSession: TossPaymentSession };

async function currentAttempt(db: Db, tx: ClientSession, applicationId: string, id: string) {
  const application = await db.collection("stringing_applications").findOne({ _id: new ObjectId(applicationId) }, { session: tx });
  const attempt = application?.nicePaymentAttempt as StringingNiceAttempt | undefined;
  if (!application || !attempt || attempt.id !== id) throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
  const paymentSession = await tossPaymentSessions(db).findOne({
    ...stringingNiceSessionFilter(applicationId), _id: new ObjectId(id),
  }, { session: tx });
  if (!matchesStringingNiceSession(attempt, paymentSession) || paymentSession.status !== attempt.status ||
      (paymentSession.paymentKey ?? undefined) !== attempt.tid) {
    throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
  }
  return { application, attempt, paymentSession } satisfies RelatedAttempt;
}

async function transition(
  db: Db, tx: ClientSession, current: RelatedAttempt, next: StringingNiceAttempt,
  sessionFields: Partial<TossPaymentSession> = {}, appFields: Document = {},
) {
  await saveStringingNiceAttempt(db, tx, current.application, next, appFields);
  await saveStringingNiceSession(db, tx, current.paymentSession, { ...sessionFields, status: next.status });
}

async function handleNiceStringingReturn(req: Request) {
  let applicationId: string | undefined;
  try {
    const raw = await callbackFields(req);
    const orderId = readText(raw.orderId);
    if (!orderId) return paymentError(req, "SESSION_NOT_FOUND");
    const client = await clientPromise;
    const db = client.db();
    const prepared = await tossPaymentSessions(db).findOne({ provider: "nicepay", flowType: "stringing_application", niceOrderId: orderId });
    if (!prepared?.applicationId || !ObjectId.isValid(prepared.applicationId)) return paymentError(req, "SESSION_NOT_FOUND");
    applicationId = prepared.applicationId;

    if (prepared.status === "approved") {
      const application = await db.collection("stringing_applications").findOne({ _id: new ObjectId(applicationId) });
      return alreadyApplied(application, prepared) ? success(req, applicationId) : paymentError(req, "PAYMENT_CHECK_REQUIRED", applicationId);
    }
    if (!prepared.stringingAttemptId || !ObjectId.isValid(prepared.stringingAttemptId)) {
      // 구버전의 ready/failed에는 승인 요청 전후를 구분할 증거가 없다.
      return paymentError(req, "PAYMENT_CHECK_REQUIRED", applicationId);
    }

    const id = applicationId;
    const attemptId = prepared.stringingAttemptId;
    const keys = credentials();
    const tx = client.startSession({ defaultTransactionOptions: { writeConcern: { w: "majority" } } });
    try {
      const locked = await tx.withTransaction(async () => {
        const current = await currentAttempt(db, tx, id, attemptId);
        const { application, attempt } = current;
        if (attempt.orderId !== orderId) throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
        if (attempt.status === "approved" && alreadyApplied(application, current.paymentSession)) return { status: "approved" } as const;
        if (attempt.status === "canceled") return { status: "canceled" } as const;
        if (attempt.status === "declined") return { status: "declined" } as const;
        if (attempt.status === "expired") return { status: "expired" } as const;
        if (attempt.status !== "ready" || attempt.tid || attempt.approvalStartedAt || current.paymentSession.processingStartedAt) {
          throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
        }
        const expire = async () => {
          await transition(db, tx, current, { ...attempt, status: "expired" }, {
            failureStage: "session_expired_before_confirm", failureCode: "SESSION_EXPIRED",
          });
          return { status: "expired" } as const;
        };
        if (attempt.expiresAt <= new Date()) return expire();
        const tid = readText(raw.tid);
        const clientId = readText(raw.clientId);
        const amount = raw.amount;
        const authToken = readText(raw.authToken);
        if (req.method !== "POST" || raw.authResultCode !== "0000" || !tid || tid.length > 30 || !/^[A-Za-z0-9]+$/.test(tid) ||
            !authToken || !keys.clientKey || !keys.secretKey || clientId !== keys.clientKey ||
            clientId !== current.paymentSession.nicePrepared?.clientId ||
            orderId !== current.paymentSession.nicePrepared.orderId ||
            String(amount) !== String(attempt.amount) || (typeof amount !== "string" && typeof amount !== "number") ||
            !verifyStringingNiceSignature(readText(raw.signature), authToken + clientId + String(amount) + keys.secretKey)) {
          throw new StringingNiceAttemptError("PAYMENT_AUTH_UNVERIFIED", "카드 인증을 확인하지 못했습니다. 신청 내역을 확인해주세요.");
        }
        if (!canStartStringingNiceAttempt(application) || application.totalPrice !== attempt.amount) {
          throw new StringingNiceAttemptError("PAYMENT_NOT_AVAILABLE");
        }
        await checkStringingNiceVisit(db, application, tx, new Date());
        const now = new Date();
        if (attempt.expiresAt <= now) return expire();
        // 두 문서에 식별자와 승인 요청 의도를 커밋한 후에만 PG에 요청한다.
        const approving: StringingNiceAttempt = { ...attempt, status: "approving", tid, approvalStartedAt: now };
        await transition(db, tx, current, approving, { paymentKey: tid, processingStartedAt: now });
        return { status: "approving", attempt: approving, tid } as const;
      });

      if (locked.status === "approved") return success(req, id);
      if (locked.status === "expired") return paymentError(req, "SESSION_EXPIRED", id, "결제 시도가 만료되었습니다. 신청 내역을 확인해주세요.");
      if (locked.status === "declined") return paymentError(req, "APPROVAL_DECLINED", id, "결제사에서 승인을 거절했습니다. 신청 내역을 확인해주세요.");
      if (locked.status === "canceled") return paymentError(req, "AUTO_CANCEL_CONFIRMED", id, "결제사에서 전액 취소를 확인했습니다. 신청 내역을 확인해주세요.");
      const { attempt, tid } = locked;
      const update = (
        expected: StringingNiceAttempt["status"], next: StringingNiceAttempt,
        fields?: Partial<TossPaymentSession>, appFields?: Document,
      ) => tx.withTransaction(async () => {
        const current = await currentAttempt(db, tx, id, attemptId);
        if (current.attempt.status !== expected || current.attempt.tid !== tid) throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
        await transition(db, tx, current, next, fields, appFields);
      });

      let approval: Record<string, string> = {};
      try { approval = await approveNicePaymentByTid({ tid, amount: attempt.amount, ...keys, quiet: true }); }
      catch { /* 네트워크·HTTP 오류는 승인 거절의 증거가 아니다. */ }
      const verified = verifiedStringingNiceResult(approval, attempt, keys.secretKey);
      if (verified && verified.code !== "0000" && verified.status === "failed" && verified.failedAt) {
        await update("approving", { ...attempt, status: "declined", resultCode: verified.code }, {
          failureStage: "approve_payment", failureCode: "APPROVAL_DECLINED",
        });
        return paymentError(req, "APPROVAL_DECLINED", id, "결제사에서 승인을 거절했습니다. 신청 내역을 확인해주세요.");
      }
      if (!verified || verified.code !== "0000" || verified.status !== "paid" || !verified.paidAt ||
          verified.balance !== String(attempt.amount)) {
        await update("approving", { ...attempt, status: "approval_unknown" }, {
          failureStage: "approve_payment", failureCode: "APPROVAL_RESULT_UNKNOWN",
        });
        return paymentError(req, "APPROVAL_RESULT_UNKNOWN", id);
      }

      const approved = { ...attempt, status: "approved_unapplied", approvedAt: verified.paidAt, resultCode: verified.code } as const;
      const method = approval.payMethod || "card";
      const summary = { orderId: attempt.orderId, method, totalAmount: attempt.amount, approvedAt: verified.paidAt };
      await update("approving", approved, { confirmedPaymentSummary: summary, failureCode: "APPROVAL_NOT_APPLIED" });
      const card = extractNiceCardInfo(approval);
      const easyPayProvider = extractNiceEasyPayProvider(approval);

      const applied = await tx.withTransaction(async () => {
        const current = await currentAttempt(db, tx, id, attemptId);
        if (current.attempt.status !== "approved_unapplied") throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
        const { application } = current;
        // 취소·변경 충돌은 승인 증거를 남기고 기존 취소 흐름에서 대사한다.
        if (isStringingCanceledStatus(application.status) || application.cancelRequest?.pgCancelClaim ||
            ![null, undefined, "none", "rejected", "거절"].includes(application.cancelRequest?.status) ||
            application.servicePaid === true || application.paymentStatus !== "결제대기" ||
            application.paymentInfo?.tid || application.paymentInfo?.approvedAt || application.paymentInfo?.niceSync?.pgStatus) {
          throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
        }
        if (!canStartStringingNiceAttempt(application) || application.totalPrice !== attempt.amount) {
          const pending = { ...approved, status: "cancel_pending", cancelStartedAt: new Date() } as const;
          await transition(db, tx, current, pending);
          return pending;
        }
        await transition(db, tx, current, { ...approved, status: "approved" }, {
          mongoOrderId: id, failureCode: "",
        }, {
          servicePaid: true,
          paymentStatus: "결제완료",
          paymentMethod: "nicepay",
          paymentInfo: {
            provider: "nicepay", method, status: "결제완료", approvedAt: verified.paidAt, tid,
            easyPayProvider: easyPayProvider || null,
            cardDisplayName: card?.displayName ?? null, cardCompany: card?.issuerName ?? null,
            cardLabel: card?.cardName ?? null, niceCard: card,
            rawSummary: { orderId, totalAmount: attempt.amount, card: card ?? undefined },
          },
        });
        return null;
      });
      if (!applied) return success(req, id);

      let cancellation: Record<string, string> = {};
      try {
        cancellation = await cancelNicePaymentByTid({ tid, orderId, reason: "승인 후 스트링 신청 반영 불가", ...keys, quiet: true });
      } catch { /* 결과 불명은 자동 재취소하지 않는다. */ }
      const result = verifiedStringingNiceResult(cancellation, attempt, keys.secretKey);
      if (result?.code === "0000" && result.status === "canceled" && result.balance === "0" &&
          result.canceledAt && result.canceledAt >= approved.approvedAt) {
        await update("cancel_pending", { ...applied, status: "canceled", canceledAt: result.canceledAt, resultCode: result.code }, {
          failureStage: "create_order_after_approve", failureCode: "AUTO_CANCEL_CONFIRMED",
          niceAutoCancel: { attemptedAt: applied.cancelStartedAt, resultCode: result.code, status: "succeeded" },
        });
        return paymentError(req, "AUTO_CANCEL_CONFIRMED", id, "결제사에서 전액 취소를 확인했습니다. 신청 내역을 확인해주세요.");
      }
      const knownFailure = result && result.code !== "0000" && result.status === "paid" && result.balance === String(attempt.amount);
      await update("cancel_pending", {
        ...applied, status: knownFailure ? "cancel_failed" : "cancel_unknown", resultCode: result?.code ?? "UNKNOWN",
      }, {
        failureStage: "create_order_after_approve", failureCode: knownFailure ? "AUTO_CANCEL_FAILED" : "AUTO_CANCEL_RESULT_UNKNOWN",
        niceAutoCancel: { attemptedAt: applied.cancelStartedAt, resultCode: result?.code ?? "UNKNOWN", status: "failed" },
      });
      return paymentError(req, knownFailure ? "AUTO_CANCEL_FAILED" : "AUTO_CANCEL_RESULT_UNKNOWN", id);
    } finally {
      await tx.endSession();
    }
  } catch (error: unknown) {
    if (error instanceof StringingNiceAttemptError) return paymentError(req, error.code, applicationId, error.message);
    return paymentError(req, "PAYMENT_CHECK_REQUIRED", applicationId);
  }
}

export const GET = handleNiceStringingReturn;
export const POST = handleNiceStringingReturn;
