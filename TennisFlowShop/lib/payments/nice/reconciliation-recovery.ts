import { ObjectId, type ClientSession, type Db } from "mongodb";
import { appendAudit } from "@/lib/audit";
import { compareNiceReconciliation } from "@/lib/payments/nice/reconciliation-compare";
import { readNiceReconciliationTarget, readNiceReconciliationWork, type NiceReconciliationSelection } from "@/lib/payments/nice/reconciliation";
import { niceRecoveryEnabled, niceRecoveryOffer, type NiceRecoveryAction } from "@/lib/payments/nice/reconciliation-recovery-policy";
import { recoverNicePurchaseClaim } from "@/lib/payments/nice/purchase-intent";
import type { TossPaymentSession } from "@/lib/payments/toss/session";

export type NiceRecoveryRequest = {
  selection: NiceReconciliationSelection & { sessionId: string };
  action: NiceRecoveryAction;
  version: string;
};

const recheck = "거래의 현재 복구 조건을 확인할 수 없습니다. 목록을 새로고침하고 거래를 다시 대조해 주세요.";
const unresolved = "복구 결과를 확인할 수 없습니다. 거래를 다시 대조해 현재 상태를 확인해 주세요.";
class RecoveryConflict extends Error {}

export async function recoverNiceReconciliation(db: Db, actorId: ObjectId, request: NiceRecoveryRequest) {
  if (!niceRecoveryEnabled()) return { ok: false as const, status: 403, message: "결제 대사 복구가 비활성화되어 있습니다." };

  const { selection, action, version } = request;
  const targetId = new ObjectId(selection.sessionId);
  const sessions = db.collection("toss_payment_sessions");
  const key = `${action}:${version}`;
  const marker = `adminNiceRecovery.${action}`;
  const audit = (outcome: string, evidence: Record<string, unknown> = {}, transaction?: ClientSession) => appendAudit(db, {
    type: "nice_reconciliation_recovery", actorId, targetId, message: "결제 대사 복구",
    diff: { outcome, action, key, workId: selection.workId ?? null, ...evidence },
  }, undefined, transaction);
  const readCompleted = () => sessions.findOne({
    _id: targetId, provider: "nicepay", [`${marker}.key`]: key,
    [`${marker}.workId`]: selection.workId ?? null,
    ...(selection.flow ? { flowType: selection.flow } : {}),
  }, { projection: { _id: 1 }, readConcern: { level: "majority" }, readPreference: "primary" });
  const success = (replayed: boolean) => ({ ok: true as const, replayed });

  try {
    await audit("attempted");
    if (await readCompleted()) {
      await audit("already_applied");
      return success(true);
    }
    const comparison = await compareNiceReconciliation(db, selection);
    if (!("recovery" in comparison) || comparison.recovery?.action !== action || comparison.recovery.version !== version) {
      throw new RecoveryConflict();
    }

    await db.client.withSession((transaction) => transaction.withTransaction(async () => {
      const current = await readNiceReconciliationTarget(db, selection, transaction);
      if (!("target" in current) || !current.target.tid) throw new RecoveryConflict();
      const { target } = current;
      const work = await readNiceReconciliationWork(db, target, comparison.pg, transaction);
      const offered = niceRecoveryOffer(target, comparison.pg, work);
      if (offered?.action !== action || offered.version !== version ||
        selection.workId !== (target.work ? String(target.work._id) : undefined)) throw new RecoveryConflict();

      const before = await sessions.findOne({ _id: targetId }, { session: transaction });
      if (!before) throw new RecoveryConflict();
      const orderId = action === "link_completion" ? String(target.work?._id) : null;
      const now = new Date();
      const evidence = { pgState: comparison.pg.state, amount: target.amount, balance: comparison.pg.balance,
        canceledTotal: comparison.pg.canceledTotal, cancelCount: comparison.pg.cancelCount };

      if (orderId) {
        // Serialize against cancellation and other writers of the existing order.
        const locked = await db.collection("orders").updateOne({ _id: new ObjectId(orderId), paymentStatus: "결제완료" },
          { $set: { niceReconciliationLinkedAt: now } }, { session: transaction });
        if (!locked.acknowledged || locked.matchedCount !== 1) throw new RecoveryConflict();
      }

      const saved = await sessions.updateOne({
        _id: targetId, status: target.session.status, updatedAt: target.session.updatedAt,
        provider: "nicepay", flowType: target.flow, paymentKey: target.tid, niceOrderId: target.orderId,
        amount: target.amount, "nicePurchaseIntent.scope": target.session.nicePurchaseIntent.scope,
        "nicePurchaseIntent.revision": target.session.nicePurchaseIntent.revision,
        [marker]: { $exists: false },
      }, { $set: { [marker]: { key, workId: orderId, at: now, ...(orderId ? {} : { evidence }) }, updatedAt: now } },
      { session: transaction });
      if (!saved.acknowledged || saved.matchedCount !== 1) throw new RecoveryConflict();
      if (!await recoverNicePurchaseClaim(db, before as TossPaymentSession, current.target.tid, orderId, transaction)) {
        throw new RecoveryConflict();
      }
      await audit("succeeded", {
        flow: target.flow, ...evidence,
        before: { claim: "claimed", session: target.session.status },
        after: { claim: orderId ? "completed" : "ready", session: target.session.status },
      }, transaction);
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, readPreference: "primary", timeoutMS: 5000 }));

    return success(false);
  } catch (error) {
    // A matching majority-visible marker and its success audit commit atomically.
    if (await readCompleted().catch(() => null)) return success(true);
    const conflict = error instanceof RecoveryConflict;
    await audit(conflict ? "rejected" : "failed").catch(() => {});
    return { ok: false as const, status: conflict ? 409 : 503, message: conflict ? recheck : unresolved };
  }
}
