import { canAccessStringingApplicationById } from "@/app/api/applications/stringing/_helpers/access-gate";
import clientPromise from "@/lib/mongodb";
import { buildNiceOrderName, createNiceOrderId } from "@/lib/payments/nice/server";
import {
  canStartStringingNiceAttempt, checkStringingNiceVisit, matchesStringingNiceSession,
  saveStringingNiceAttempt, saveStringingNiceSession, stringingNiceSessionFilter,
  StringingNiceAttemptError, type StringingNiceAttempt,
} from "@/lib/payments/nice/stringing-attempt";
import { STRINGING_NICE_HOLD_MS } from "@/app/features/stringing-applications/lib/slotEngine";
import { isNicePaymentsEnabled } from "@/lib/payments/provider-flags";
import { ensureTossPaymentSessionIndexes, tossPaymentSessions } from "@/lib/payments/toss/session";
import { getBaseUrl } from "@/lib/getBaseUrl";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const preferredRegion = ["icn1", "hnd1"];

function resolveClientId() {
  return String(process.env.NICEPAY_CLIENT_KEY ?? process.env.NICEPAY_CLIENT_ID ?? "").trim();
}

function resolveAppUrl() {
  return String(getBaseUrl()).trim().replace(/\/+$/, "");
}

export async function POST(req: Request) {
  try {
    if (!isNicePaymentsEnabled()) {
      return NextResponse.json(
        { success: false, error: "현재 카드/간편결제를 사용할 수 없습니다." },
        { status: 503 },
      );
    }

    const body = await req.json().catch(() => ({}));
    const expectedAttemptId = body?.expectedAttemptId;
    const releaseOnly = body?.releaseOnly === true;
    if ((expectedAttemptId !== undefined && (typeof expectedAttemptId !== "string" || !ObjectId.isValid(expectedAttemptId))) ||
        (releaseOnly && !expectedAttemptId)) {
      throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
    }
    const requestedId = String(body?.applicationId ?? "").trim();
    const access = await canAccessStringingApplicationById(requestedId, {
      allowGuestOrder: false,
      allowGuestRental: false,
    });
    if (!access.ok) return access.response;
    const applicationId = new ObjectId(requestedId).toHexString();

    const clientId = resolveClientId();
    if (!clientId) {
      return NextResponse.json(
        { success: false, error: "카드/간편결제 설정이 누락되었습니다." },
        { status: 500 },
      );
    }

    const client = await clientPromise;
    const db = client.db();
    await ensureTossPaymentSessionIndexes(db);
    const tx = client.startSession({ defaultTransactionOptions: { writeConcern: { w: "majority" } } });
    try {
      const nice = await tx.withTransaction(async () => {
        const application = await db.collection("stringing_applications")
          .findOne({ _id: new ObjectId(applicationId) }, { session: tx });
        if (!access.isAdmin && (application?.userId ? String(application.userId) : null) !== access.ownerUserId) {
          throw new StringingNiceAttemptError("PAYMENT_NOT_AVAILABLE", "신청서의 접근 권한을 확인해주세요.");
        }
        if (application?.servicePaid === true && application.paymentStatus === "결제완료") {
          throw new StringingNiceAttemptError("PAYMENT_ALREADY_APPROVED", "결제완료된 신청입니다. 신청 내역을 확인해주세요.");
        }
        if (!application || !canStartStringingNiceAttempt(application)) {
          throw new StringingNiceAttemptError("PAYMENT_NOT_AVAILABLE", "카드/간편결제 가능한 신청 상태가 아닙니다.");
        }

        const now = new Date();
        const sessions = tossPaymentSessions(db);
        const current = application.nicePaymentAttempt as StringingNiceAttempt | { status: "unstarted" } | undefined;
        if (!current) throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
        if (expectedAttemptId && (current.status !== "ready" || current.id !== expectedAttemptId)) {
          throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
        }
        if (current.status === "unstarted") {
          // 이 표식은 새 신청에서만 부여한다. 기존 문서나 세션 누락을 미승인으로 추정하지 않는다.
          if (await sessions.findOne(stringingNiceSessionFilter(applicationId), { session: tx })) {
            throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
          }
        } else {
          if (await sessions.findOne({
            ...stringingNiceSessionFilter(applicationId), stringingAttemptId: { $exists: false },
          }, { session: tx })) {
            throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
          }
          if (current.status !== "ready" && current.status !== "expired" && current.status !== "declined" && current.status !== "canceled") {
            throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
          }
          const prior = ObjectId.isValid(current.id) ? await sessions.findOne({
            ...stringingNiceSessionFilter(applicationId), _id: new ObjectId(current.id),
          }, { session: tx }) : null;
          if (!matchesStringingNiceSession(current, prior) || current.status !== prior.status) {
            throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
          }
          if (current.amount !== application.totalPrice) throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
          if (current.status === "ready") {
            if (current.tid || current.approvalStartedAt || current.approvedAt || current.cancelStartedAt ||
                current.canceledAt || current.resultCode || current.releasedAt || prior.paymentKey ||
                prior.processingStartedAt || prior.confirmedPaymentSummary || prior.niceAutoCancel) {
              throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
            }
            if (current.expiresAt > now && !expectedAttemptId) {
              return { activeAttemptId: current.id } as const;
            }
            await saveStringingNiceSession(db, tx, prior, {
              status: "expired", failureStage: "session_expired_before_confirm", failureCode: "SESSION_EXPIRED",
            });
            if (releaseOnly) {
              await saveStringingNiceAttempt(db, tx, application, { ...current, status: "expired", releasedAt: now });
              return { released: true } as const;
            }
          } else if (
            (current.status === "expired" && (current.tid || current.approvalStartedAt || prior.paymentKey || prior.processingStartedAt)) ||
            (current.status === "declined" && (!current.tid || !current.resultCode || current.resultCode === "0000" ||
              !current.approvalStartedAt || prior.paymentKey !== current.tid || prior.failureCode !== "APPROVAL_DECLINED")) ||
            (current.status === "canceled" && (!current.tid || !current.canceledAt || !current.approvedAt ||
              !current.cancelStartedAt || prior.paymentKey !== current.tid || prior.niceAutoCancel?.status !== "succeeded"))
          ) {
            throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
          }
        }

        await checkStringingNiceVisit(db, application, tx, now);
        const id = new ObjectId();
        const expiresAt = new Date(now.getTime() + STRINGING_NICE_HOLD_MS);
        const attempt: StringingNiceAttempt = {
          id: String(id), status: "ready", orderId: createNiceOrderId(), amount: application.totalPrice,
          createdAt: now, expiresAt,
        };
        const goodsName = buildNiceOrderName([{ name: "스트링 장착 서비스", quantity: 1 }]);
        const returnUrl = `${resolveAppUrl()}/api/payments/nice/stringing/return`;
        await saveStringingNiceAttempt(db, tx, application, attempt);
        const inserted = await sessions.insertOne({
          ...stringingNiceSessionFilter(applicationId), _id: id, stringingAttemptId: attempt.id,
          niceOrderId: attempt.orderId, amount: attempt.amount, status: "ready",
          userId: application.userId ? String(application.userId) : null,
          nicePrepared: { clientId, orderId: attempt.orderId, returnUrl, goodsName },
          createdAt: now, updatedAt: now, expiresAt,
        }, { session: tx });
        if (!inserted.acknowledged) throw new StringingNiceAttemptError("PAYMENT_CHECK_REQUIRED");
        return {
          attemptId: attempt.id, clientId, orderId: attempt.orderId, amount: attempt.amount, goodsName, returnUrl,
          buyerName: String(application.name ?? ""),
          buyerTel: String(application.phone ?? "").replace(/\D/g, ""),
          buyerEmail: String(application.email ?? ""),
        };
      });
      if (nice.activeAttemptId) return NextResponse.json({
        success: false, code: "PAYMENT_ATTEMPT_ACTIVE", attemptId: nice.activeAttemptId,
        error: "진행 중인 결제 시도가 있습니다. 결제창을 닫았다면 이전 시도를 종료하고 새로 시작할 수 있습니다.",
      }, { status: 409 });
      if (nice.released) return NextResponse.json({ success: true, released: true });
      return NextResponse.json({ success: true, nice });
    } finally {
      await tx.endSession();
    }
  } catch (error: unknown) {
    if (error instanceof StringingNiceAttemptError || (error instanceof Error && "code" in error && error.code === "VISIT_SLOT_UNAVAILABLE")) {
      return NextResponse.json({ success: false, code: error.code, error: error.message }, { status: 409 });
    }
    return NextResponse.json(
      {
        success: false,
        code: "PAYMENT_CHECK_REQUIRED",
        error: "결제 준비 결과를 확인할 수 없습니다. 신청 내역을 확인해주세요.",
      },
      { status: 500 },
    );
  }
}
