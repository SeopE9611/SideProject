import { ObjectId, type Db, type Document } from "mongodb";
import { rentalStringingOptionError, rentalStringingOptionProjection, type RentalStringStock } from "@/app/features/rentals/api/rental-stringing-options";
import { productVisibilityFilterFor } from "@/lib/public-visibility";
import { getVisibilityViewerFromUserId } from "@/lib/public-visibility-viewer";
import { tossPaymentSessions, type TossPaymentSession } from "@/lib/payments/toss/session";
import { incrementPaymentGuard, productKey, ProductUnavailable } from "./product-prepare";
import { claimNicePurchase } from "./purchase-intent";

class ClaimConflict extends Error {}

function approvalProducts(payment: TossPaymentSession) {
  const ids = new Set<string>();
  if (payment.flowType === "rental_order") {
    const rental = payment.rentalPayload;
    if (!rental?.racketId || !rental.days) throw new ClaimConflict();
    if (rental.stringing?.requested) ids.add(productKey(rental.stringing.stringId));
  } else {
    const payload = payment.checkoutPayload;
    if (!Array.isArray(payload?.items) || !payload.items.length) throw new ClaimConflict();
    for (const item of payload.items) {
      if (item?.kind === "racket") continue;
      if ((item?.kind ?? "product") !== "product") throw new ClaimConflict();
      ids.add(productKey(item?.productId));
    }
    const options = payload.stringingApplicationInput as Document | undefined;
    const types = options?.stringTypes ?? [];
    const lines = options?.lines ?? [];
    if (!Array.isArray(types) || !Array.isArray(lines)) throw new ClaimConflict();
    for (const ref of [...types, ...lines.map(line => line?.stringProductId ?? "custom")]) {
      if (ref !== "custom") ids.add(productKey(ref));
    }
  }
  if (payment.guardedProductIds !== undefined) {
    if (!Array.isArray(payment.guardedProductIds)) throw new ClaimConflict();
    const saved = new Set(payment.guardedProductIds.map(productKey));
    if (saved.size !== ids.size || [...ids].some(id => !saved.has(id))) throw new ClaimConflict();
  }
  return [...ids].sort();
}

export function approvalWindow(payment: TossPaymentSession, now = Date.now()) {
  if (!(payment.expiresAt instanceof Date) || !Number.isFinite(payment.expiresAt.getTime())) return "invalid";
  return payment.expiresAt.getTime() > now ? "open" : "expired";
}

// 승인 흔적이 있는 세션은 만료 또는 인증 실패로 덮어쓰지 않는다.
function readyFilter(payment: TossPaymentSession) {
  return {
    _id: payment._id, provider: "nicepay" as const, flowType: payment.flowType,
    niceOrderId: payment.niceOrderId, userId: payment.userId, amount: payment.amount,
    status: "ready" as const, paymentKey: null, processingStartedAt: { $exists: false },
    niceApprovalEvidence: { $exists: false }, niceApprovedRaw: { $exists: false },
    confirmedPaymentSummary: { $exists: false }, mongoOrderId: { $exists: false },
    niceAutoCancel: { $exists: false }, failureCode: { $exists: false },
  };
}

export async function closeUnclaimed(db: Db, payment: TossPaymentSession, expired: boolean) {
  const now = new Date();
  const result = await tossPaymentSessions(db).updateOne({
    ...readyFilter(payment),
    expiresAt: expired ? { $lte: now } : { $gt: now },
  }, { $set: {
    status: "failed", updatedAt: now,
    failureStage: expired ? "session_expired_before_confirm" : "verify_auth",
    failureCode: expired ? "SESSION_EXPIRED" : "AUTH_FAILED",
    failureMessage: expired ? "결제 세션 유효시간이 만료되었습니다." : "인증 결제에 실패했습니다.",
  } });
  return result.matchedCount === 1;
}

export async function claimProductApproval(db: Db, original: TossPaymentSession, tid: string) {
  const tx = db.client.startSession();
  const sessions = tossPaymentSessions(db);
  try {
    return await tx.withTransaction(async () => {
      const filter = {
        ...readyFilter(original),
        "nicePrepared.orderId": original.niceOrderId,
        "nicePrepared.clientId": original.nicePrepared?.clientId,
        "nicePurchaseIntent.scope": original.nicePurchaseIntent?.scope,
        "nicePurchaseIntent.revision": original.nicePurchaseIntent?.revision,
      };
      if (!original._id || !original.nicePurchaseIntent || !tid ||
          !["checkout_order", "rental_order"].includes(original.flowType)) throw new ClaimConflict();
      const current = await sessions.findOne(filter, { session: tx });
      if (!current || approvalWindow(current) !== "open") throw new ClaimConflict();
      const ids = approvalProducts(current);
      const viewer = ids.length && current.userId
        ? await getVisibilityViewerFromUserId(db, current.userId, tx) : { isAdmin: false };
      for (const id of ids) {
        const _id = new ObjectId(id);
        const selection = current.rentalPayload?.stringing;
        const product = await db.collection<RentalStringStock & Document>("products").findOne(
          { _id, ...productVisibilityFilterFor(viewer) },
          { session: tx, projection: { paymentGuardRevision: 1,
            ...(selection?.requested ? rentalStringingOptionProjection : {}) } },
        );
        if (!product || (selection?.requested && rentalStringingOptionError(product, selection))) {
          throw new ProductUnavailable();
        }
        await incrementPaymentGuard(db, tx, _id, product);
      }
      // 상품 쓰기 대기와 재시도 시간을 반영하고 DB에서 실행되는 순간에도 만료를 확인한다.
      const now = new Date();
      const claimed = await sessions.findOneAndUpdate({
        ...filter, expiresAt: { $gt: now }, $expr: { $gt: ["$expiresAt", "$$NOW"] },
      }, { $set: {
        status: "processing", processingStartedAt: now,
        paymentKey: tid, updatedAt: now,
      } }, { session: tx, returnDocument: "after" });
      if (!claimed || !await claimNicePurchase(db, claimed, tid, tx)) throw new ClaimConflict();
      return { kind: "claimed", payment: claimed } as const;
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
  } catch (error) {
    if (error instanceof ProductUnavailable) return { kind: "product" } as const;
    if (error instanceof ClaimConflict) return { kind: "conflict" } as const;
    // 커밋 결과 불명도 승인 권한을 부여하지 않는다. 호출부에서 최신 상태로 복구한다.
    if (error && typeof error === "object" && "hasErrorLabel" in error &&
        typeof error.hasErrorLabel === "function" && error.hasErrorLabel("UnknownTransactionCommitResult")) {
      return { kind: "unknown" } as const;
    }
    return { kind: "database" } as const;
  } finally {
    await tx.endSession();
  }
}
