import { resolvePaymentLifecycle } from "@/lib/payments/payment-lifecycle-view";
import { NextResponse } from "next/server";
import { classifyPortfolioDemoData } from "@/lib/portfolio-demo/data-kind.server";
import { getVerifiedPortfolioDemoTourContext } from "@/lib/portfolio-demo/tour.server";
import { ObjectId, type Document, type Filter } from "mongodb";
import { z } from "zod";

import { requireAdmin } from "@/lib/admin.guard";
import { adminRentalQuickViews, type AdminRentalListItemDto, type AdminRentalsListResponseDto } from "@/types/admin/rentals";
import { getRentalOverdueDays } from "@/app/features/rentals/utils/status";
import { getLinkedRentalStringingStatus } from "@/lib/admin/rental-stringing-flow.server";
import { hasRentalStringingService, isRentalStringingComplete } from "@/lib/rental-stringing-flow";
import {
  normalizeRentalAmountBreakdown,
  normalizeRentalPaymentMeta,
} from "@/lib/admin-ops-normalize";
import { buildRentalPaymentFilterExpression } from "@/lib/admin/rental-payment-filter";
import { getRefundBankLabel } from "@/lib/cancel-request/refund-account";

export const dynamic = "force-dynamic";

function hasRefundAccount(account: any): boolean {
  if (!account || typeof account !== "object") return false;
  const bank = String(account.bank ?? "").trim();
  const number = String(account.account ?? "").trim();
  const holder = String(account.holder ?? "").trim();
  return Boolean(bank && number && holder);
}

function resolveRefundBankLabel(account: any): string | null {
  if (!account || typeof account !== "object") return null;
  const bank = String(account.bank ?? "").trim();
  if (!bank) return null;
  return getRefundBankLabel(bank);
}

function getApplicationLines(stringDetails: any): any[] {
  if (Array.isArray(stringDetails?.lines)) return stringDetails.lines;
  if (Array.isArray(stringDetails?.racketLines)) return stringDetails.racketLines;
  return [];
}

function getReceptionLabel(collectionMethod?: string | null): string {
  if (collectionMethod === "visit") return "방문 접수";
  if (collectionMethod === "courier_pickup") return "자가 발송(택배)";
  return "발송 접수";
}

function normalizeServicePickupMethod(v: any): "SELF_SEND" | "COURIER_VISIT" | "SHOP_VISIT" | null {
  const raw = String(v ?? "")
    .trim()
    .toUpperCase();
  if (raw === "SELF_SEND" || raw === "COURIER_VISIT" || raw === "SHOP_VISIT") return raw;
  if (raw === "DELIVERY") return "SELF_SEND";
  if (raw === "PICKUP") return "SHOP_VISIT";
  return null;
}

function getPickupMethodLabel(method: "SELF_SEND" | "COURIER_VISIT" | "SHOP_VISIT" | null): string {
  if (method === "SHOP_VISIT") return "방문 수령";
  if (method === "COURIER_VISIT") return "자가 발송(택배)";
  return "택배 발송";
}

function getStringNameCandidates(...values: unknown[]): string[] {
  return Array.from(
    new Set(
      values
        .flatMap((value) => {
          if (Array.isArray(value)) return value;
          if (typeof value === "string") return value.split(/[,+/]/);
          return [];
        })
        .map((value) => String(value ?? "").trim())
        .filter(Boolean),
    ),
  );
}

function getRentalStringNames(rentalDoc: any): string[] {
  return getStringNameCandidates(
    rentalDoc?.stringing?.stringName,
    rentalDoc?.stringing?.stringProductName,
    rentalDoc?.stringing?.name,
    rentalDoc?.stringName,
    rentalDoc?.stringProductName,
    rentalDoc?.stringingStringName,
    rentalDoc?.selectedStringName,
  );
}

function normalizeShippingSide(side: any) {
  if (!side || typeof side !== "object") return null;
  const trackingNumber = String(
    side.trackingNumber ?? side.trackingNo ?? side.tracking_no ?? "",
  ).trim();
  const courier = String(side.courier ?? side.carrier ?? "").trim();
  const shippedAt = side.shippedAt ?? side.shipped_at ?? null;
  if (!trackingNumber && !courier && !shippedAt && !side.note) return null;
  return {
    courier,
    trackingNumber,
    shippedAt,
    note: side.note ?? null,
  };
}

function getTensionSummary(lines: any[]): string | null {
  const set = Array.from(
    new Set(
      lines
        .map((line: any) => {
          const main = String(line?.tensionMain ?? "").trim();
          const cross = String(line?.tensionCross ?? "").trim();
          if (!main && !cross) return "";
          return cross && cross !== main ? `${main}/${cross}` : main || cross;
        })
        .filter(Boolean),
    ),
  );
  return set.length ? set.join(", ") : null;
}

function parseIntParam(v: string | null, opts: { defaultValue: number; min: number; max: number }) {
  const n = Number(v);
  const base = Number.isFinite(n) ? n : opts.defaultValue;
  return Math.min(opts.max, Math.max(opts.min, Math.trunc(base)));
}

function getRentalWork(doc: Document, now: Date, stringingStatus: string | null) {
  const lifecycle = resolvePaymentLifecycle({ kind: "rental", record: doc }, now);
  const state = lifecycle.paymentState;
  const status = String(doc.status ?? "").trim().toLowerCase();
  const canceled = ["canceled", "cancelled", "취소", "환불완료"].includes(status) ||
    state === "canceled" || state === "refunded";
  const cancel = ["requested", "요청"].includes(lifecycle.cancelRequestStatus ?? "");
  const paid = state === "paid";
  const payment = !canceled && !cancel && ["waiting", "transfer", "failed", "interrupted", "checking"].includes(state);
  const needsStringing = hasRentalStringingService(doc) || stringingStatus !== null;
  const stringingBlocked = needsStringing && !isRentalStringingComplete(stringingStatus);
  const out = status === "out" || status === "대여중";
  const returned = doc.status === "returned";
  const overdue = getRentalOverdueDays(status, doc.dueAt, now) !== null;
  const awaitingHandover = doc.status === "paid" && paid && !cancel && !canceled && !doc.outAt;
  const handover = awaitingHandover && !stringingBlocked;
  const refundState = lifecycle.rentalDepositRefundStatus;
  const depositAmount = Math.floor(Number(doc.amount?.deposit));
  const hasDeposit = Number.isFinite(depositAmount) && depositAmount > 0;
  const provider = String(doc.paymentInfo?.provider ?? "").trim().toLowerCase();
  const depositPending = paid && !doc.depositRefundedAt && !refundState;
  const deposit = returned && !cancel && !canceled && hasDeposit && (depositPending || refundState === "checking");
  const depositLabel = refundState === "completed" ? "환불 완료"
    : refundState === "checking" ? "환불 처리 결과 확인"
    : doc.depositRefundedAt ? "환불 기록 확인"
    : canceled ? "별도 보증금 처리 대상 아님"
    : !hasDeposit ? "보증금 없음"
    : !paid ? "결제 확인 전"
    : returned ? "반납 후 환불 확인" : "보관 중";
  const depositActionLabel = refundState === "checking" ? "보증금 환불 처리 상태 보기"
    : deposit ? provider === "nicepay" ? "보증금 부분취소 조건 확인"
      : provider === "manual_bank_transfer" ? "수동 환불 완료 기록 확인" : "보증금 환불 근거 확인"
    : returned && doc.depositRefundedAt && !canceled
      ? "보증금 환불 기록 보기"
      : null;

  const attention = cancel || payment || (!canceled && (stringingBlocked || overdue || deposit || refundState === "checking"));
  const nextAction = cancel ? "취소 요청 확인"
    : refundState === "checking" ? "보증금 환불 처리 결과 확인"
    : payment ? state === "checking" ? "결제·PG 처리 결과 확인" : "결제 확인 필요"
    : canceled ? "후속 조치 없음"
    : stringingBlocked ? !stringingStatus ? "연결 신청서 확인 필요"
      : out || returned ? "교체 작업 상태 확인 필요" : "교체 작업 완료 필요"
    : overdue ? "연체 · 반납 확인 필요"
    : deposit ? "보증금 환불 확인 필요"
    : out ? doc.shipping?.return?.trackingNumber ? "반납 배송 확인" : doc.dueAt ? "대여 진행 중 · 반납 예정" : "대여 진행 중"
    : handover ? normalizeServicePickupMethod(doc.servicePickupMethod) === "SHOP_VISIT" ? "방문 수령 처리 필요"
      : normalizeShippingSide(doc.shipping?.outbound)?.trackingNumber ? "고객 수령 확인 필요" : "인도 운송장 등록 필요"
    : status === "paid" && !paid ? "결제 근거 확인 필요"
    : "후속 조치 없음";

  return { lifecycle, awaitingHandover, matches: { payment, handover, out, overdue, deposit, cancel }, work: { nextAction, attention, depositLabel, depositActionLabel } };
}

const querySchema = z.object({
  q: z.string().default(""),
  view: z.enum(adminRentalQuickViews).catch("all"),
  pay: z.enum(["all", "paid", "unpaid"]).default("all"),
  ship: z.enum(["all", "outbound-set", "return-set", "both-set", "none"]).default("all"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z.string().default(""),
  brand: z.string().default(""),
  from: z.string().default(""),
  to: z.string().default(""),
  sort: z.string().default("-createdAt"),
});

export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (!("ok" in guard) || !guard.ok) return guard.res;
  const db = guard.db;
  const tourContext = await getVerifiedPortfolioDemoTourContext();

  const sp = new URL(req.url).searchParams;
  const parsed = querySchema.parse({
    q: sp.get("q") ?? "",
    view: sp.get("view") ?? "all",
    pay: sp.get("pay") ?? "all",
    ship: sp.get("ship") ?? "all",
    page: parseIntParam(sp.get("page"), {
      defaultValue: 1,
      min: 1,
      max: 10_000,
    }),
    pageSize: parseIntParam(sp.get("pageSize"), {
      defaultValue: 20,
      min: 1,
      max: 100,
    }),
    status: sp.get("status") ?? "",
    brand: sp.get("brand") ?? "",
    from: sp.get("from") ?? "",
    to: sp.get("to") ?? "",
    sort: sp.get("sort") ?? "-createdAt",
  });

  const q: Filter<Document> = {};
  if (parsed.pay === "paid") {
    q.$expr = buildRentalPaymentFilterExpression("paid");
  } else if (parsed.pay === "unpaid") {
    q.$expr = buildRentalPaymentFilterExpression("unpaid");
  }

  if (parsed.ship === "outbound-set") {
    q["shipping.outbound.trackingNumber"] = { $exists: true, $ne: "" };
  } else if (parsed.ship === "return-set") {
    q["shipping.return.trackingNumber"] = { $exists: true, $ne: "" };
  } else if (parsed.ship === "both-set") {
    q["shipping.outbound.trackingNumber"] = { $exists: true, $ne: "" };
    q["shipping.return.trackingNumber"] = { $exists: true, $ne: "" };
  } else if (parsed.ship === "none") {
    q.$and = (q.$and ?? []).concat([
      {
        $or: [
          {
            "shipping.outbound.trackingNumber": { $in: [null, "", undefined] },
          },
          { "shipping.outbound": { $exists: false } },
        ],
      },
      {
        $or: [
          { "shipping.return.trackingNumber": { $in: [null, "", undefined] } },
          { "shipping.return": { $exists: false } },
        ],
      },
    ]);
  }

  if (parsed.status) q.status = parsed.status;
  if (parsed.brand) q.brand = { $regex: parsed.brand, $options: "i" };
  if (parsed.from || parsed.to) {
    const createdAtCond: Record<string, Date> = {};
    if (parsed.from) createdAtCond.$gte = new Date(`${parsed.from}T00:00:00+09:00`);
    if (parsed.to) createdAtCond.$lte = new Date(`${parsed.to}T23:59:59.999+09:00`);
    q.createdAt = createdAtCond;
  }

  const searchText = parsed.q.trim();
  if (searchText) {
    const escaped = searchText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, "i");
    const searchOr: Filter<Document>[] = [
      { brand: { $regex: regex } },
      { model: { $regex: regex } },
      { "guest.name": { $regex: regex } },
      { "guest.email": { $regex: regex } },
      { stringingApplicationId: { $regex: regex } },
    ];

    if (ObjectId.isValid(searchText)) {
      const oid = new ObjectId(searchText);
      searchOr.push({ _id: oid });
      searchOr.push({ stringingApplicationId: oid });
    }

    const matchedUsers = await db
      .collection("users")
      .find({
        $or: [{ name: { $regex: regex } }, { email: { $regex: regex } }],
      })
      .project({ _id: 1 })
      .toArray();
    const matchedUserIds = matchedUsers.map((u) => u._id).filter(Boolean);
    if (matchedUserIds.length > 0) {
      searchOr.push({ userId: { $in: matchedUserIds } });
    }

    q.$and = (q.$and ?? []).concat([{ $or: searchOr }]);
  }

  const sortAllowlist: Record<string, Record<string, 1 | -1>> = {
    createdAt: { createdAt: 1 },
    "-createdAt": { createdAt: -1 },
    total: { "amount.total": 1 },
    "-total": { "amount.total": -1 },
  };
  const sort = { ...(sortAllowlist[parsed.sort] ?? sortAllowlist["-createdAt"]), _id: 1 as const };

  const now = new Date();
  const collection = db.collection("rental_orders");
  const offset = (parsed.page - 1) * parsed.pageSize;
  const linkedStatuses = new Map<string, string | null>();
  const docs: Document[] = [];
  let total = 0;

  if (parsed.view === "all") {
    docs.push(...await collection.find(q).sort(sort).skip(offset).limit(parsed.pageSize).toArray());
    total = await collection.countDocuments(q);
  } else {
    const view = parsed.view;
    const statusFilter = view === "handover" ? "paid" : view === "deposit" ? "returned" : null;
    if (statusFilter) q.$and = [...(q.$and ?? []), { status: statusFilter }];
    for await (const doc of collection.find(q).sort(sort)) {
      const candidate = getRentalWork(doc, now, null);
      let stringingStatus: string | null = null;
      if (view === "handover") {
        if (!candidate.awaitingHandover) continue;
        stringingStatus = await getLinkedRentalStringingStatus(db, doc, String(doc._id));
        if (!getRentalWork(doc, now, stringingStatus).matches.handover) continue;
      } else if (!candidate.matches[view]) continue;
      if (total >= offset && docs.length < parsed.pageSize) {
        docs.push(doc);
        if (view === "handover") linkedStatuses.set(String(doc._id), stringingStatus);
      }
      total += 1;
    }
  }

  await Promise.all(docs.map(async (doc) => {
    const id = String(doc._id);
    if (!linkedStatuses.has(id)) {
      linkedStatuses.set(id, await getLinkedRentalStringingStatus(db, doc, id));
    }
  }));

  const userIds = Array.from(new Set(docs.map((d) => d.userId).filter(Boolean)));
  const userMap = new Map<string, { name?: string; email?: string }>();

  if (userIds.length > 0) {
    const users = await db
      .collection("users")
      .find({ _id: { $in: userIds } })
      .project({ name: 1, email: 1 })
      .toArray();
    users.forEach((u) => userMap.set(String(u._id), { name: u.name, email: u.email }));
  }

  // 대여 목록에서 통합 플로우 핵심 요약을 즉시 보여주기 위해 신청서 읽기용 필드를 병합
  const appIds = Array.from(
    new Set(
      docs
        .map((doc) => {
          const raw = (doc as Record<string, unknown>).stringingApplicationId;
          const id = raw ? String(raw) : "";
          return ObjectId.isValid(id) ? id : "";
        })
        .filter(Boolean),
    ),
  );

  const appSummaryMap = new Map<
    string,
    {
      status: string;
      receptionLabel: string;
      racketCount: number;
      tensionSummary: string | null;
      stringNames: string[];
      reservationLabel: string | null;
    }
  >();

  if (appIds.length > 0) {
    const apps = await db
      .collection("stringing_applications")
      .find(
        { _id: { $in: appIds.map((id) => new ObjectId(id)) } },
        {
          projection: {
            status: 1,
            collectionMethod: 1,
            stringDetails: 1,
            stringNames: 1,
            applicationSummary: 1,
          },
        },
      )
      .toArray();

    apps.forEach((app: any) => {
      const lines = getApplicationLines(app?.stringDetails);
      const preferredDate = String(app?.stringDetails?.preferredDate ?? "").trim();
      const preferredTime = String(app?.stringDetails?.preferredTime ?? "").trim();
      appSummaryMap.set(String(app._id), {
        status: String(app?.status ?? "draft"),
        receptionLabel: getReceptionLabel(app?.collectionMethod),
        racketCount: lines.length,
        tensionSummary: getTensionSummary(lines),
        stringNames: getStringNameCandidates(
          lines.map((line: any) => line?.stringName),
          app?.stringNames,
          app?.applicationSummary?.stringNames,
        ),
        reservationLabel:
          preferredDate && preferredTime ? `${preferredDate} ${preferredTime}` : null,
      });
    });
  }

  const items: AdminRentalListItemDto[] = docs.map((rentalDoc) => {
    const out = rentalDoc?.shipping?.outbound ?? null;
    const ret = rentalDoc?.shipping?.return ?? null;
    const cust =
      (rentalDoc.userId && userMap.get(String(rentalDoc.userId))) ||
      (rentalDoc.guest
        ? { name: rentalDoc.guest.name, email: rentalDoc.guest.email }
        : { name: "", email: "" });

    const amount = normalizeRentalAmountBreakdown(rentalDoc);

    const record = rentalDoc as Record<string, unknown>;
    const rawAppId = record.stringingApplicationId ?? null;
    const withStringService =
      Boolean(rentalDoc?.stringing?.requested) ||
      Boolean(record.isStringServiceApplied) ||
      Boolean(rawAppId);
    const stringingApplicationId = rawAppId
      ? typeof rawAppId === "string"
        ? rawAppId
        : String(rawAppId)
      : null;

    const paymentMeta = normalizeRentalPaymentMeta(rentalDoc);
    const appSummary = stringingApplicationId ? appSummaryMap.get(stringingApplicationId) : null;
    const servicePickupMethod = normalizeServicePickupMethod(
      (rentalDoc as any)?.servicePickupMethod,
    );

    const linkedStatus = linkedStatuses.get(String(rentalDoc._id)) ?? null;
    const { lifecycle, work } = getRentalWork(rentalDoc, now, linkedStatus);
    return {
      paymentLifecycle: lifecycle,
      work,
      portfolioDemoDataKind: classifyPortfolioDemoData({ marker: rentalDoc, tourContext, ownerId: rentalDoc.userId }),
      id: rentalDoc._id?.toString(),
      racketId: rentalDoc.racketId?.toString(),
      brand: rentalDoc.brand || "",
      model: rentalDoc.model || "",
      status: rentalDoc.status,
      days: rentalDoc.days ?? rentalDoc.period ?? 0,
      amount,
      createdAt: rentalDoc.createdAt ?? null,
      outAt: rentalDoc.outAt ?? null,
      dueAt: rentalDoc.dueAt ?? null,
      returnedAt: rentalDoc.returnedAt ?? null,
      depositRefundedAt: rentalDoc.depositRefundedAt ?? null,
      stringingApplicationId,
      withStringService: withStringService || linkedStatus !== null,
      stringingApplicationStatus: linkedStatus,
      stringingReceptionLabel: appSummary?.receptionLabel ?? null,
      stringingRacketCount: appSummary?.racketCount ?? null,
      stringingTensionSummary: appSummary?.tensionSummary ?? null,
      stringingNames: appSummary?.stringNames?.length
        ? appSummary.stringNames
        : getRentalStringNames(rentalDoc),
      stringingReservationLabel: appSummary?.reservationLabel ?? null,
      paymentStatusLabel: paymentMeta.label,
      paymentStatusSource: paymentMeta.source,
      servicePickupMethod,
      pickupMethodLabel: getPickupMethodLabel(servicePickupMethod),
      shipping: {
        outbound: normalizeShippingSide(out),
        return: normalizeShippingSide(ret),
      },
      cancelRequest: rentalDoc.cancelRequest
        ? {
            status:
              rentalDoc.cancelRequest.status === "요청" ||
              rentalDoc.cancelRequest.status === "requested"
                ? "requested"
                : rentalDoc.cancelRequest.status === "승인" ||
                    rentalDoc.cancelRequest.status === "approved"
                  ? "approved"
                  : "rejected",
            refundAccountReady: hasRefundAccount(
              (rentalDoc as any)?.cancelRequest?.refundAccount ?? null,
            ),
            refundBankLabel: resolveRefundBankLabel(
              (rentalDoc as any)?.cancelRequest?.refundAccount ?? null,
            ),
          }
        : null,
      customer: { name: cust?.name || "", email: cust?.email || "" },
    };
  });

  const response: AdminRentalsListResponseDto = {
    page: parsed.page,
    pageSize: parsed.pageSize,
    total,
    items,
  };
  return NextResponse.json(response);
}
