import type { Db, Document } from "mongodb";
import { resolvePaymentLifecycle } from "./payment-lifecycle-view";
import { tossPaymentSessions } from "./toss/session";

export async function readPackagePaymentLifecycle(db: Db, record: Document, packagePass?: Document | null) {
  const info = record.paymentInfo;
  const pgOrderId = info?.rawSummary?.orderId;
  const id = info?.provider === "nicepay" ? { niceOrderId: pgOrderId }
    : info?.provider === "tosspayments" ? { tossOrderId: pgOrderId } : null;
  const now = new Date();
  try {
    const session = id && typeof pgOrderId === "string" && pgOrderId
      ? await tossPaymentSessions(db).findOne({ ...id, flowType: "package_order" }, {
          maxTimeMS: 200,
          projection: {
            provider: 1, userId: 1, status: 1, flowType: 1, amount: 1, niceOrderId: 1, tossOrderId: 1,
            mongoOrderId: 1, paymentKey: 1, niceApprovalEvidence: 1, confirmedPaymentSummary: 1, failureStage: 1,
          },
        })
      : null;
    return resolvePaymentLifecycle({ kind: "package", record, packagePass: packagePass ?? undefined, session: session ?? undefined }, now);
  } catch {
    return resolvePaymentLifecycle({ kind: "package", record, lookupFailed: true }, now);
  }
}
