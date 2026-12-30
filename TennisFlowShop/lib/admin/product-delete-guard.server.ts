import "server-only";
import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";
import { isAdminStringingShippingClosed } from "@/app/features/stringing-applications/lib/admin-shipping";
import { needsOrderCancelFinalization } from "@/lib/orders/cancel-finalization";
import { resolveOrderPaymentLifecycle, resolvePaymentLifecycle } from "@/lib/payments/payment-lifecycle-view";
import { isStandaloneNiceStringing, needsStringingNicePaymentCheck } from "@/lib/payments/nice/stringing-payment-policy";
import {
  isOrderCanceledStatus, isOrderConfirmedStatus, isOrderDeliveredStatus, isOrderRefundedStatus,
  isRentalReturnedStatus, isStringingCompletedStatus,
  VISIT_STRINGING_COLLECTION_METHOD_VALUES,
} from "@/lib/status/flow-status";

const reasons = {
  review: ["PRODUCT_DELETE_PAYMENT_REVIEW_REQUIRED", "결제 결과 확인이 필요합니다.", "승인 또는 취소 근거를 확인할 거래가 있습니다. 결제 대사에서 확인해 주세요."],
  followup: ["PRODUCT_DELETE_FOLLOWUP_REQUIRED", "거래 후처리가 남아 있습니다.", "결제 반영, 취소 또는 재고 복구 이력을 먼저 확인해 주세요."],
  payment: ["PRODUCT_DELETE_PAYMENT_IN_PROGRESS", "현재 삭제할 수 없는 상품입니다.", "이 상품을 포함한 결제가 진행 중입니다. 결제가 종료된 후 다시 확인해 주세요."],
  order: ["PRODUCT_DELETE_ACTIVE_TRANSACTION", "처리 중인 주문이 있습니다.", "배송, 교체 작업 또는 취소 처리가 남아 있는 주문을 확인해 주세요."],
  rental: ["PRODUCT_DELETE_ACTIVE_TRANSACTION", "처리 중인 대여가 있습니다.", "대여와 연결된 스트링 교체, 인도 또는 취소 업무를 먼저 확인해 주세요."],
  application: ["PRODUCT_DELETE_ACTIVE_TRANSACTION", "처리 중인 교체 신청이 있습니다.", "스트링 교체 작업과 반송 또는 수령 처리를 확인해 주세요."],
  link: ["PRODUCT_DELETE_FOLLOWUP_REQUIRED", "연결 거래 확인이 필요합니다.", "상품과 연결된 주문·대여 및 교체 신청의 상태를 확인해 주세요."],
} as const;
type Reason = keyof typeof reasons;
const priority: Reason[] = ["review", "followup", "payment", "order", "rental", "application", "link"];
const fields = (names: string) => Object.fromEntries(names.trim().split(/\s+/).map(name => [name, 1]));
const common = `status userId adminCancel.refundRequired adminCancel.canceledAt paymentStatus paymentMethod paidAt payment.method payment.paidAt totalPrice total
  paymentInfo.status paymentInfo.provider paymentInfo.method paymentInfo.tid paymentInfo.paymentKey
  paymentInfo.approvedAt paymentInfo.total paymentInfo.rawSummary.orderId paymentInfo.rawSummary.totalAmount
  paymentInfo.rawSummary.resultCode paymentInfo.niceSync.pgStatus paymentInfo.niceSync.manualActionRequired
  paymentNiceSync.pgStatus paymentNiceSync.manualActionRequired cancelRequest.status cancelRequest.pgCancelClaim.status
  cancelRequest.pgCancelBlocked.reason stockRestore.variantStockRestoredAt stockRestore.colorStockRestoredAt stockRestore.gaugeStockRestoredAt`;
const appFields = fields(`${common} orderId rentalId paymentSource userConfirmedAt packageApplied servicePaid collectionMethod
  shippingInfo.collectionMethod shippingInfo.shippingMethod shippingInfo.deliveryMethod shippingInfo.pickupMethod
  shippingInfo.servicePickupMethod shippingInfo.invoice.trackingNumber shippingInfo.returnInvoice.trackingNumber
  shippingInfo.trackingNumber shippingInfo.trackingNo shippingInfo.returnTrackingNumber shippingInfo.returnTrackingNo
  paymentInfo.niceSync.canceledAt paymentInfo.niceSync.cancelHistory.canceledAt nicePaymentAttempt.status nicePaymentAttempt.resultCode nicePaymentAttempt.id nicePaymentAttempt.tid
  nicePaymentAttempt.orderId nicePaymentAttempt.approvedAt nicePaymentAttempt.amount
  meta.gaugeStockDeductedAt meta.colorStockDeductedAt meta.gaugeStockRestoredAt meta.colorStockRestoredAt
  stockDeduction.mode stringing.stockDeduction.mode selectedString.stockDeduction.mode stringProduct.stockDeduction.mode`);
const sessionFields = fields(`provider flowType status nicePurchaseIntent.scope nicePurchaseIntent.revision expiresAt processingStartedAt failureStage failureCode
  paymentKey niceOrderId tossOrderId amount userId applicationId mongoOrderId niceAutoCancel.status
  niceAutoCancel.resultCode niceApprovalEvidence.resultCode niceApprovedRaw.resultCode niceApprovedRaw.ResultCode
  confirmedPaymentSummary.orderId confirmedPaymentSummary.totalAmount`);

function refs(values: unknown[]) {
  return [...new Set(values.map(String).filter(ObjectId.isValid))].flatMap(id => [id, new ObjectId(id)]);
}
function byId(rows: Document[]) {
  return new Map(rows.map(row => [String(row._id), row]));
}
function expired(value: unknown, now: Date) {
  return value instanceof Date && Number.isFinite(value.getTime()) && value <= now;
}

function paymentReason(s: Document, parent: Document | undefined, now: Date): Reason | null {
  const stringing = s.flowType === "stringing_application";
  const result = s.niceApprovalEvidence?.resultCode ?? s.niceApprovedRaw?.resultCode ?? s.niceApprovedRaw?.ResultCode;
  const approval = result === "0000" || s.confirmedPaymentSummary;
  const started = s.paymentKey || s.processingStartedAt || approval || s.mongoOrderId || s.niceAutoCancel;
  if (s.niceAutoCancel?.status === "failed" || String(s.failureCode).includes("CONFLICT")) return "review";
  if (s.status === "ready") {
    if (started) return "review";
    return expired(s.expiresAt, now) ? null : "payment";
  }
  if (s.status === "failed") {
    if (!started && s.failureStage === "session_expired_before_confirm" && expired(s.expiresAt, now)) return null;
    if (!approval && !s.mongoOrderId && !s.niceAutoCancel &&
        ((!s.paymentKey && (s.failureStage === "verify_auth" || (s.failureCode === "APPROVE_FAILED" && s.failureStage === "approve_payment"))) ||
         (s.failureCode === "APPROVE_FAILED" && result && result !== "0000"))) return null;
    return "review";
  }
  if (stringing && s.status === "expired" && !started && expired(s.expiresAt, now)) return null;
  if (stringing && s.status === "declined" && s.failureCode === "APPROVAL_DECLINED" && !approval) return null;
  if ((stringing && s.status === "canceled") || s.status === "approve_succeeded_auto_cancel_succeeded") {
    return s.niceAutoCancel?.status === "succeeded" && s.niceAutoCancel.resultCode === "0000" && !s.mongoOrderId ? null : "review";
  }
  if (["approve_succeeded_order_failed", "confirm_succeeded_order_failed", "approved_unapplied"].includes(s.status)) return "followup";
  if (s.status === "processing" && !s.paymentKey && !approval && !expired(s.expiresAt, now)) return "payment";
  if (s.status !== "approved" || s.niceAutoCancel) return "review";
  if (!parent) return "followup";
  if (!s.paymentKey || !approval || (s.provider === "nicepay" && result !== "0000" && !stringing) ||
      (s.nicePurchaseIntent && !s.confirmedPaymentSummary)) return "review";
  const session = { ...s, mongoOrderId: s.mongoOrderId && String(s.mongoOrderId),
    applicationId: s.applicationId && String(s.applicationId) } as Parameters<typeof resolveOrderPaymentLifecycle>[2];
  const lifecycle = s.flowType === "checkout_order"
    ? resolveOrderPaymentLifecycle(parent, now, session)
    : resolvePaymentLifecycle({ kind: stringing ? "stringing" : "rental", record: parent, session }, now);
  return lifecycle.needsPaymentCheck || lifecycle.paymentState === "partial_cancel" ? "review" : null;
}

function intentReason(intent: Document, parent: Document | undefined, now: Date): Reason | null {
  switch (intent.state) {
    case "creating":
    case "awaiting_authorization":
      if (intent.paidAt || intent.execution || intent.finalOrderId) return "review";
      return expired(intent.expiresAt, now) ? null : "payment";
    case "cancelled":
    case "failed":
      if (intent.paidAt || intent.finalOrderId) return "review";
      return intent.state === "cancelled" || ["make_payment", "execute_payment"].includes(intent.failureStage) ||
        intent.reconciliationRecovery?.targetState === "failed" ? null : "review";
    case "refunded": return intent.refund?.refundedAt ? null : "review";
    case "paid": return "followup";
    case "finalized":
      if (!parent) return "followup";
      return intent.paidAt && intent.userId && Number.isSafeInteger(intent.pricingSnapshot?.payableAmount) &&
        parent.paymentInfo?.provider === "apps_in_toss_toss_pay" &&
        String(intent.userId) === String(parent.userId) &&
        intent.pricingSnapshot?.payableAmount === (parent.totalPrice ?? parent.amount?.total) ? null : "review";
    default: return "review";
  }
}

function shippingPending(doc: Document) {
  const info = doc.shippingInfo ?? {};
  const methods = [doc.collectionMethod, info.collectionMethod, info.shippingMethod, info.deliveryMethod,
    info.pickupMethod, info.servicePickupMethod];
  return !methods.some(m => VISIT_STRINGING_COLLECTION_METHOD_VALUES.some(v => v === String(m).trim().toLowerCase())) &&
    ![info.invoice?.trackingNumber, info.returnInvoice?.trackingNumber, info.trackingNumber, info.trackingNo,
      info.returnTrackingNumber, info.returnTrackingNo].some(value => typeof value === "string" && value.trim());
}

function missingRestore(doc: Document, kind: "order" | "rental" | "application", id: string) {
  const restored = doc.stockRestore ?? {};
  if (kind === "order") {
    return Array.isArray(doc.items) && doc.items.some((item: Document) => String(item?.productId) === id && (item.kind ?? "product") === "product" &&
      ((item.stockDeduction?.mode ?? item.stockDeductionMode) === "variant"
        ? !restored.variantStockRestoredAt : item.selectedGauge && !restored.gaugeStockRestoredAt));
  }
  if (kind === "rental") {
    // 대여 단일 게이지 복원은 취소 확정과 같은 트랜잭션이며 별도 마커가 없다.
    return doc.stringing?.stockDeduction?.mode === "variant" && !restored.variantStockRestoredAt;
  }
  if ([doc, doc.stringing, doc.selectedString, doc.stringProduct].some(d => d?.stockDeduction?.mode === "variant")) {
    return !restored.variantStockRestoredAt;
  }
  const meta = doc.meta ?? {};
  return (meta.gaugeStockDeductedAt && !meta.gaugeStockRestoredAt) ||
    (meta.colorStockDeductedAt && !meta.colorStockRestoredAt);
}

function workReason(doc: Document, kind: "order" | "rental" | "application", id: string, now: Date): Reason | null {
  const request = doc.cancelRequest;
  const sync = doc.paymentInfo?.niceSync ?? doc.paymentNiceSync;
  if (sync?.manualActionRequired || request?.pgCancelBlocked ||
      ["needs_reconciliation", "processing"].includes(request?.pgCancelClaim?.status)) return "review";
  if (["approved_pending_pg_cancel", "approved_pending_finalization"].includes(request?.status) ||
      doc.status === "취소처리중" || (kind === "order" && needsOrderCancelFinalization(doc))) return "followup";
  if (doc.adminCancel?.refundRequired && !isOrderRefundedStatus(doc.paymentStatus)) return "followup";
  if (["requested", "요청"].includes(request?.status)) return kind;
  const canceled = isOrderCanceledStatus(doc.status) || isOrderRefundedStatus(doc.status);
  if (["부분취소", "partialcanceled", "partial_cancelled"].includes(doc.paymentStatus) && kind !== "rental") return "review";
  if (canceled) {
    if (missingRestore(doc, kind, id)) return "followup";
    if (kind === "application" && doc.adminCancel?.canceledAt && doc.adminCancel.refundRequired === false) return null;
    if (["nicepay", "tosspayments"].includes(doc.paymentInfo?.provider) &&
        ["paid", "결제완료"].includes(doc.paymentStatus) && !isOrderCanceledStatus(sync?.pgStatus)) return "review";
    return request?.status === "approved" || isOrderRefundedStatus(doc.paymentStatus) ||
      isOrderCanceledStatus(doc.paymentInfo?.status) ? null : "link";
  }
  if (request?.status === "approved" || request?.pgCancelClaim?.status === "pg_canceled") return "followup";
  if (kind === "application") {
    if (["approval_unknown", "cancel_failed", "cancel_unknown", "cancel_pending", "approving"].includes(doc.nicePaymentAttempt?.status)) return "review";
    if (doc.nicePaymentAttempt?.status === "approved_unapplied") return "followup";
    if (doc.status === "draft" && !doc.meta?.gaugeStockDeductedAt && !doc.meta?.colorStockDeductedAt && !doc.stockDeduction) return null;
    if (isStandaloneNiceStringing(doc) && needsStringingNicePaymentCheck(doc) &&
        (doc.servicePaid || isStringingCompletedStatus(doc.status))) return "review";
    if (isAdminStringingShippingClosed(doc)) return null;
    if (!isStringingCompletedStatus(doc.status)) return kind;
    return shippingPending(doc) ? kind : null;
  }
  const lifecycle = kind === "order" ? resolveOrderPaymentLifecycle(doc, now)
    : resolvePaymentLifecycle({ kind: "rental", record: doc }, now);
  if (lifecycle.paymentState === "partial_cancel" || lifecycle.reason === "session_mismatch" ||
      (lifecycle.reason === "approval_unverified" && doc.paymentInfo?.provider !== "apps_in_toss_toss_pay")) return "review";
  if (["canceled", "refunded"].includes(lifecycle.paymentState) || isOrderRefundedStatus(doc.paymentStatus)) return "followup";
  if (kind === "rental") return doc.status === "out" || isRentalReturnedStatus(doc.status) ? null : kind;
  if (!isOrderConfirmedStatus(doc.status) && !isOrderDeliveredStatus(doc.status)) return kind;
  return ["waiting", "transfer"].includes(lifecycle.paymentState) ? "review" : null;
}

// 삭제 대상 한 건의 실제 참조만 읽는다. 정상 이력 수나 날짜로 후보를 자르지 않는다.
async function readPair<A, B>(session: ClientSession | undefined, left: () => Promise<A>, right: () => Promise<B>) {
  return session ? [await left(), await right()] as const : Promise.all([left(), right()]);
}

export async function productDeleteBlock(db: Db, productId: ObjectId, now = new Date(), session?: ClientSession) {
  const id = String(productId);
  const product = { $in: refs([id]) };
  const item = { $elemMatch: { productId: product, $or: [{ kind: "product" }, { kind: null }, { kind: "" }] } };
  const apps = db.collection<Document & { _id: string | ObjectId }>("stringing_applications");
  const direct = await apps.find({ $or: [
    { "stringDetails.stringTypes": product }, { "stringItems.productId": product },
    { "stringItems.id": product }, { "stringDetails.lines.stringProductId": product },
    { "stringDetails.racketLines.stringProductId": product }, { "meta.stringProductId": product },
  ] }, { session, projection: appFields }).toArray();
  const appIds = refs(direct.map(a => a._id));
  function parentId(a: Document, kind: "order" | "rental") {
    const prefix = kind + ":";
    return a[kind + "Id"] ?? (String(a.paymentSource).startsWith(prefix) ? String(a.paymentSource).slice(prefix.length) : null);
  }
  const parents = (kind: "order" | "rental") => [
    { _id: { $in: refs(direct.map(a => parentId(a, kind))) } },
    { stringingApplicationId: { $in: appIds } },
  ];
  const [orders, rentals] = await readPair(session,
    () => db.collection<Document & { _id: string | ObjectId }>("orders").find({ $or: [{ items: item }, ...parents("order")] }, {
      session, projection: {
        ...fields(`${common} stringingApplicationId isStringServiceApplied shippingInfo.withStringService items.kind
          items.productId items.stockDeduction.mode items.stockDeductionMode items.selectedGauge`),
        history: { $elemMatch: { status: "결제완료", description: "주문 상태가 '결제완료'(으)로 변경되었습니다." } },
      },
    }).toArray(),
    () => db.collection<Document & { _id: string | ObjectId }>("rental_orders").find({ $or: [
      { "stringing.requested": true, "stringing.stringId": product }, ...parents("rental"),
    ] }, { session, projection: fields(`${common} amount.total amount.deposit stringingApplicationId isStringServiceApplied
      stringing.stringId stringing.requested stringing.stockDeduction.mode stringing.colorStockRestoredAt
      paymentInfo.depositRefund.status paymentInfo.depositRefund.amount paymentInfo.depositRefund.provider
      paymentInfo.depositRefund.tid paymentInfo.depositRefund.pgStatus depositRefundedAt`) }).toArray(),
  );
  // 이전 입금 확인은 최상위 상태와 이력만 기록했다. 조회 결과만 정규화한다.
  for (const order of orders) {
    const info = order.paymentInfo;
    if (order.paymentStatus === "결제완료" && info?.status === "pending" &&
        String(info.method ?? "").replace(/\s+/g, "") === "무통장입금" && !info.tid && !info.paymentKey &&
        ["", "manual_bank_transfer", "bank_transfer"].includes(String(info.provider ?? "")) && order.history?.length) {
      order.paymentInfo = { ...info, status: "paid" };
    }
  }
  const orderMap = byId(orders);
  const rentalMap = byId(rentals);
  const applicationMap = byId(direct);
  const orderIds = refs([...orderMap.keys()]);
  const rentalIds = refs([...rentalMap.keys()]);
  const missing = refs([...orders, ...rentals].map(p => p.stringingApplicationId)
    .filter(value => !applicationMap.has(String(value))));
  if (missing.length) {
    for (const app of await apps.find({ _id: { $in: missing } }, { session, projection: appFields }).toArray()) {
      applicationMap.set(String(app._id), app);
    }
  }
  const linkedIds = refs([...applicationMap.keys()]);
  const [sessions, intents] = await readPair(session,
    () => db.collection("toss_payment_sessions").find({ $or: [
      { guardedProductIds: product },
      { flowType: "checkout_order", $or: [
        { "checkoutPayload.items": item }, { mongoOrderId: { $in: orderIds } },
        { "checkoutPayload.stringingApplicationInput.stringTypes": product },
        { "checkoutPayload.stringingApplicationInput.lines.stringProductId": product },
      ] },
      { flowType: "rental_order", $or: [
        { "rentalPayload.stringing.requested": true, "rentalPayload.stringing.stringId": product },
        { mongoOrderId: { $in: rentalIds } },
      ] },
      { flowType: "stringing_application", applicationId: { $in: linkedIds } },
    ] }, { session, projection: sessionFields }).toArray(),
    () => db.collection("apps_in_toss_payment_intents").find({ $or: [
      { itemSnapshot: item }, { "checkoutPayload.items": item },
      { "rentalSnapshot.stringing.requested": true, "rentalSnapshot.stringing.stringProductId": product },
      { finalOrderId: { $in: [...orderIds, ...rentalIds] } },
    ] }, { session, projection: fields(`state expiresAt paidAt execution.claimedAt finalOrderId paymentPurpose userId
      pricingSnapshot.payableAmount failureStage refund.refundedAt reconciliationRecovery.targetState`) }).toArray(),
  );

  const blocks = new Map<Reason, Set<string>>();
  function add(reason: Reason | null, key: unknown) {
    if (!reason) return;
    const keys = blocks.get(reason) ?? new Set<string>();
    keys.add(String(key));
    blocks.set(reason, keys);
  }
  // 동일 구매 범위가 재사용되어도 현재 세션이 선점한 미해결 건만 확인한다.
  const scoped = sessions.filter(s => typeof s.nicePurchaseIntent?.scope === "string");
  if (scoped.length) {
    const claims = await db.collection<{ _id: string; claim?: { sessionId: ObjectId } }>("nice_purchase_intents")
      .find({ _id: { $in: scoped.map(s => s.nicePurchaseIntent.scope) }, state: "claimed" },
        { session, projection: { "claim.sessionId": 1 } }).toArray();
    const owners = new Set(scoped.map(s => String(s._id)));
    for (const slot of claims) {
      if (!slot.claim?.sessionId || owners.has(String(slot.claim.sessionId))) add("review", slot._id);
    }
  }
  for (const session of sessions) {
    const parent = session.flowType === "stringing_application" ? applicationMap.get(String(session.applicationId))
      : (session.flowType === "rental_order" ? rentalMap : orderMap).get(String(session.mongoOrderId));
    const reason = paymentReason(session, parent, now);
    // 보증금 반환 자체는 이미 인도한 스트링의 업무가 아니다.
    const depositOnly = session.flowType === "rental_order" && parent &&
      (parent.status === "out" || isRentalReturnedStatus(parent.status)) &&
      parent.paymentInfo?.depositRefund && session.status === "approved";
    if (depositOnly && reason === "review") {
      const info = { ...parent.paymentInfo, depositRefund: undefined };
      add(paymentReason(session, { ...parent, paymentInfo: info }, now), session._id);
    } else add(reason, session._id);
  }
  for (const intent of intents) {
    const parent = (intent.paymentPurpose === "racket_rental" ? rentalMap : orderMap).get(String(intent.finalOrderId));
    add(intentReason(intent, parent, now), intent._id);
  }
  for (const [kind, rows] of [["order", orders], ["rental", rentals]] as const) {
    for (const parent of rows) {
      add(workReason(parent, kind, id, now), parent._id);
      const appId = parent.stringingApplicationId;
      if (appId) {
        const child = applicationMap.get(String(appId));
        if (!child || String(parentId(child, kind)) !== String(parent._id)) add("link", parent._id);
      } else if (parent.isStringServiceApplied || parent.shippingInfo?.withStringService) add("link", parent._id);
    }
  }
  const seen = new Set<string>();
  for (const app of applicationMap.values()) {
    const order = parentId(app, "order");
    const rental = parentId(app, "rental");
    if (order || rental) {
      const key = (order ? "order:" : "rental:") + String(order || rental);
      const parent = (order ? orderMap : rentalMap).get(String(order || rental));
      if (!parent || (order && rental) || seen.has(key) || (app.paymentSource && app.paymentSource !== key) ||
          String(parent.userId ?? "") !== String(app.userId ?? "") ||
          String(parent.stringingApplicationId) !== String(app._id)) add("link", app._id);
      seen.add(key);
    }
    add(workReason(app, "application", id, now), app._id);
  }
  const reason = priority.find(key => blocks.has(key));
  if (!reason) return null;
  const [code, title, message] = reasons[reason];
  const keys = blocks.get(reason)!;
  const [key] = keys;
  const relatedId = blocks.size === 1 && keys.size === 1 && ObjectId.isValid(key) &&
    ["order", "rental", "application"].includes(reason) ? key : undefined;
  return { code, title, message, reason, relatedId };
}
