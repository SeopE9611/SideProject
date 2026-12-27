import { NextResponse } from "next/server";
import { ObjectId, type Document } from "mongodb";
import { requireAdmin } from "@/lib/admin.guard";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import clientPromise from "@/lib/mongodb";
import { isOrderCancellationInFlight } from "@/lib/orders/cancel-write-guard";
import { issuePassesForPaidOrder } from "@/lib/passes.service";
import {
  buildLinkedFlowStagePreview,
  inferLinkedFlowStage,
  isLinkedFlowStage,
  isOrderBlockedForLinkedAutomation,
  mapStageToApplicationStatus,
  mapStageToOrderStatus,
} from "@/lib/admin/linked-flow-stage";
import {
  getLinkedOrderStageRevision, getLinkedOrderStageShipping, getUniqueLinkedOrderStageApplication, readLinkedOrderStagePayment,
} from "@/lib/admin/linked-order-stage-policy";
import { isOrderConfirmedStatus, isOrderDeliveredStatus, normalizeStatusText } from "@/lib/status/flow-status";

export const dynamic = "force-dynamic";

type StageDocument = {
  status: string;
  orderId?: ObjectId | string;
  updatedAt?: Date | null;
  paymentStatus?: string | null;
  paymentInfo?: Document | null;
  paymentNiceSync?: Document | null;
  totalPrice?: number | null;
  total?: number | null;
  paidAt?: Date | null;
  cancelRequest?: Document | null;
  shippingInfo?: Document | null;
  stringingApplicationId?: ObjectId | string | null;
  history?: { status: string; date: Date; description: string }[];
};

class StageConflict extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;
  const csrf = verifyAdminCsrf(req);
  if (!csrf.ok) return csrf.res;

  const { orderId } = await params;
  if (!ObjectId.isValid(orderId)) {
    return NextResponse.json({ success: false, message: "유효하지 않은 주문 ID입니다." }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const { stage, action, applicationId, expectedRevision } = body ?? {};
  const confirmBankTransfer = action === "confirm_bank_transfer" && stage === undefined;
  if ((action !== undefined && !confirmBankTransfer) || (!confirmBankTransfer && !isLinkedFlowStage(stage)) ||
    typeof applicationId !== "string" || !ObjectId.isValid(applicationId) ||
    typeof expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(expectedRevision)) {
    return NextResponse.json({ success: false, message: "변경 요청을 확인할 수 없습니다. 화면을 새로고침해 주세요." }, { status: 400 });
  }

  const _id = new ObjectId(orderId);
  const client = await clientPromise;
  const session = client.startSession();
  const now = new Date();
  let result;

  try {
    result = await session.withTransaction(async () => {
      const orders = guard.db.collection<StageDocument>("orders");
      const apps = guard.db.collection<StageDocument>("stringing_applications");
      const order = await orders.findOne({ _id }, { session });
      if (!order) throw new StageConflict("주문을 찾을 수 없습니다.", 404);
      if (isOrderCancellationInFlight(order) || isOrderBlockedForLinkedAutomation(order.status) ||
        isOrderConfirmedStatus(order.status) || ["요청", "requested"].includes(order.cancelRequest?.status)) {
        throw new StageConflict("취소 또는 종료 상태에서는 진행 단계를 변경할 수 없습니다.");
      }

      const linked = await apps.find({ orderId: { $in: [_id, _id.toHexString()] } }, {
        projection: { orderId: 1, status: 1, updatedAt: 1, cancelRequest: 1, shippingInfo: 1 },
        session,
      }).toArray();
      const app = getUniqueLinkedOrderStageApplication(order, linked);
      if (!app || String(app._id) !== applicationId) {
        throw new StageConflict("변경할 연결 신청서를 확정할 수 없습니다. 최신 연결 정보를 확인해 주세요.");
      }
      if (["요청", "requested", "approved_pending_pg_cancel", "approved_pending_finalization"].includes(
        normalizeStatusText(app.cancelRequest?.status),
      )) {
        throw new StageConflict("연결 신청서의 취소 요청을 먼저 확인해 주세요.");
      }

      const payment = await readLinkedOrderStagePayment(guard.db, order, now, session);
      const matchesPreview = getLinkedOrderStageRevision(order, app, payment) === expectedRevision;
      const stale = "확인창을 연 뒤 주문 또는 신청서가 변경되었습니다. 최신 상태를 확인해 주세요.";
      const orderFilter = {
        _id,
        status: order.status,
        paymentStatus: order.paymentStatus ?? null,
        cancelRequest: order.cancelRequest ?? null,
        updatedAt: order.updatedAt ?? null,
        paymentInfo: order.paymentInfo ?? null,
        paymentNiceSync: order.paymentNiceSync ?? null,
        totalPrice: order.totalPrice ?? null,
        total: order.total ?? null,
        paidAt: order.paidAt ?? null,
        stringingApplicationId: order.stringingApplicationId ?? null,
        shippingInfo: order.shippingInfo ?? null,
      };

      if (confirmBankTransfer) {
        if (payment.verified && payment.view.evidence.approval === "not_applicable") {
          return { noop: true, message: "이미 입금이 확인되었습니다." };
        }
        if (!payment.canConfirmBankTransfer || isOrderDeliveredStatus(order.status)) {
          throw new StageConflict("입금 대기 중인 무통장입금 주문만 입금을 확인할 수 있습니다.");
        }
        if (!matchesPreview) throw new StageConflict(stale);
        const saved = await orders.updateOne(orderFilter, {
          $set: { paymentStatus: "결제완료", "paymentInfo.status": "paid", updatedAt: now },
          $push: { history: {
            status: order.status,
            date: now,
            description: "관리자가 무통장입금 내역을 확인했습니다.",
          } },
        }, { session });
        if (!saved.matchedCount) throw new StageConflict(stale);
        return { bankConfirmed: true, message: "입금 확인을 완료했습니다." };
      }

      if (!isLinkedFlowStage(stage)) throw new StageConflict("변경할 단계가 올바르지 않습니다.", 400);
      if (stage === "결제대기") {
        if (payment.paymentNeedsReview || !["transfer", "waiting"].includes(payment.view.paymentState)) {
          throw new StageConflict("결제 상태가 확인되었거나 확인이 필요한 거래는 결제대기로 보정할 수 없습니다.");
        }
      } else if (!payment.verified) {
        throw new StageConflict("확인된 결제 근거가 없습니다. 결제 정보를 먼저 확인해 주세요.");
      }
      if (stage === "인도준비" || stage === "인도완료") {
        const shipping = getLinkedOrderStageShipping(order, app);
        if (!shipping.ok) throw new StageConflict(shipping.message || "배송·수령 정보를 먼저 등록해 주세요.");
      }

      const previousOrderStatus = String(order.status ?? "").trim();
      const previousApplicationStatus = String(app.status).trim();
      const nextOrderStatus = mapStageToOrderStatus(stage);
      const nextApplicationStatus = mapStageToApplicationStatus(stage);
      const response = {
        stage,
        order: { id: orderId, previousStatus: previousOrderStatus, nextStatus: nextOrderStatus, paymentStatus: order.paymentStatus ?? null },
        application: { id: applicationId, previousStatus: previousApplicationStatus, nextStatus: nextApplicationStatus },
        previewText: buildLinkedFlowStagePreview({
          stage, orderPreviousStatus: previousOrderStatus, orderNextStatus: nextOrderStatus,
          applicationPreviousStatus: previousApplicationStatus, applicationNextStatus: nextApplicationStatus,
          shippingLike: order.shippingInfo,
        }),
      };
      if (previousOrderStatus === nextOrderStatus && previousApplicationStatus === nextApplicationStatus) {
        return { ...response, noop: true, message: "변경 사항이 없습니다." };
      }
      if (!matchesPreview) throw new StageConflict(stale);
      if (stage === "인도완료" && !isOrderDeliveredStatus(previousOrderStatus) &&
        (previousOrderStatus !== "배송중" || previousApplicationStatus !== "교체완료")) {
        throw new StageConflict("교체 작업 완료와 인도 준비를 먼저 처리해 주세요.");
      }

      const current = inferLinkedFlowStage(previousOrderStatus, previousApplicationStatus);
      const history = { date: now, description: `[관리자 연결 진행 단계 변경] ${current ? `${current} → ` : ""}${stage} (연결 주문·신청서 동기화)` };
      const orderSaved = await orders.updateOne(orderFilter, {
        $set: { status: nextOrderStatus, updatedAt: now },
        $push: { history: { ...history, status: nextOrderStatus } },
      }, { session });
      if (!orderSaved.matchedCount) throw new StageConflict(stale);

      const appSaved = await apps.updateOne({
        _id: app._id, orderId: app.orderId, status: app.status, updatedAt: app.updatedAt ?? null,
        cancelRequest: app.cancelRequest ?? null, shippingInfo: app.shippingInfo ?? null,
      }, {
        $set: { status: nextApplicationStatus, updatedAt: now },
        $push: { history: { ...history, status: nextApplicationStatus } },
        $unset: { expireAt: "" },
      }, { session });
      if (!appSaved.matchedCount) throw new StageConflict(stale);
      return response;
    });
  } catch (error) {
    if (error instanceof StageConflict) {
      return NextResponse.json({ success: false, message: error.message }, { status: error.status });
    }
    console.error("[admin linked-flow stage] transaction failed:", error);
    return NextResponse.json({ success: false, message: "변경을 저장하지 못했습니다." }, { status: 500 });
  } finally {
    await session.endSession();
  }

  if ("bankConfirmed" in result && result.bankConfirmed) {
    try {
      const order = await guard.db.collection("orders").findOne({ _id });
      if (order && !isOrderCancellationInFlight(order)) {
        const payment = await readLinkedOrderStagePayment(guard.db, order, now);
        if (payment.verified && payment.view.evidence.approval === "not_applicable") {
          await issuePassesForPaidOrder(guard.db, order);
        }
      }
    } catch (error) {
      console.error("[admin linked-flow stage] pass issuance failed:", error);
    }
  }

  const payload = "bankConfirmed" in result ? { message: result.message } : result;
  return NextResponse.json({ ...payload, success: true, noop: "noop" in result && result.noop === true });
}
