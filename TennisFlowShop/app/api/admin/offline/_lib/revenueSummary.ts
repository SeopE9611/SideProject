import type { Db, Document, Filter } from "mongodb";
import { OFFLINE_PACKAGE_ORDER_FILTER, isOfflinePackageOrder } from "./packageOrderOffline";
import {
  isPaidPaymentStatus,
  orderPaidAmount,
  toNumber,
} from "@/app/api/settlements/_lib/settlementPolicy";
import type {
  OfflinePaymentMethod,
  OfflineRevenueSummary,
  OfflineRevenueBucket,
  OfflineRevenueKindBucket,
} from "@/types/admin/offline";
import { parseKstYmdBoundary, toKstYmd } from "@/lib/date/kst";
import { mongoPaymentEventDate, parsePaymentEventDate } from "@/lib/date/payment-event-date";
import { effectiveOfflinePayment, isExcludedOfflinePayment } from "@/lib/offline/payment-accounting";
import type { OfflinePaymentAccounting } from "@/types/admin/offline";

const PAYMENT_METHODS: OfflinePaymentMethod[] = ["cash", "card", "bank_transfer", "etc"];
const KIND_KEYS = ["stringing", "package_sale", "etc"] as const;

type DateRange = { from: Date | null; to: Date | null };

type SummaryOptions = DateRange & {
  includePackageSales?: boolean;
  groupBy?: "day" | "month" | null;
};

function emptyMethodMap(): Record<OfflinePaymentMethod, number> {
  return { cash: 0, card: 0, bank_transfer: 0, etc: 0 };
}

function emptyKindMap(): OfflineRevenueKindBucket {
  return { stringing: 0, package_sale: 0, etc: 0 };
}

function emptyBucket(): OfflineRevenueBucket {
  return {
    paidAmount: 0,
    refundedAmount: 0,
    pendingAmount: 0,
    netAmount: 0,
    paidCount: 0,
    refundedCount: 0,
    pendingCount: 0,
    totalCount: 0,
    byMethod: emptyMethodMap(),
  };
}

function normalizePaymentMethod(value: unknown): OfflinePaymentMethod {
  const raw = String(value ?? "").trim();
  if (PAYMENT_METHODS.includes(raw as OfflinePaymentMethod)) return raw as OfflinePaymentMethod;
  if (raw.includes("현금") || raw.toLowerCase() === "cash") return "cash";
  if (raw.includes("카드") || raw.toLowerCase() === "card") return "card";
  if (raw.includes("계좌") || raw.includes("이체") || raw.toLowerCase().includes("bank"))
    return "bank_transfer";
  return "etc";
}

function normalizePaymentStatus(value: unknown): "paid" | "refunded" | "pending" {
  const raw = String(value ?? "").trim();
  const lower = raw.toLowerCase();
  if (isPaidPaymentStatus(raw)) return "paid";
  if (lower.includes("refund") || raw.includes("환불") || raw === "결제취소") return "refunded";
  return "pending";
}

const recordDates = [
  "occurredAt", "createdAt", "payment.paidAt",
  "paymentAccounting.paid.occurredAt", "paymentAccounting.refund.occurredAt",
  "paymentAccounting.corrected.paid.occurredAt", "paymentAccounting.corrected.refund.occurredAt",
];
const packageDates = [
  "createdAt", "paymentInfo.approvedAt", "meta.paidAt", "refundedAt", "meta.offlineRefundedAt",
];

function candidateDates(fields: string[], range: DateRange): Filter<Document> {
  if (!range.from && !range.to) return {};
  const bounds = {
    ...(range.from ? { $gte: range.from } : {}),
    ...(range.to ? { $lte: range.to } : {}),
  };
  return {
    $or: [
      ...fields.map((field) => ({ [field]: bounds })),
      { $expr: { $or: fields.map((field) => ({
        $cond: [
          { $eq: [{ $type: `$${field}` }, "string"] },
          { $let: { vars: { at: mongoPaymentEventDate(`$${field}`) }, in: { $and: [
            { $ne: ["$$at", null] },
            ...Object.entries(bounds).map(([operator, bound]) => ({ [operator]: ["$$at", bound] })),
          ] } } },
          false,
        ],
      })) } },
    ],
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function hasSlots(value: unknown): value is Record<string, unknown> {
  return isObject(value) && ["paid", "refund"].every((field) =>
    Object.hasOwn(value, field) && (value[field] === null || isObject(value[field])),
  );
}

function recordEvents(value: unknown) {
  if (!hasSlots(value) || value.version !== 1 ||
      typeof value.revision !== "number" || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      (Object.hasOwn(value, "corrected") && !hasSlots(value.corrected))) return null;
  const { paid, refund } = effectiveOfflinePayment(value as OfflinePaymentAccounting<Date | string>);
  const legacy = paid?.dateBasis === "legacy_record_date";
  if (paid && (
    typeof paid.key !== "string" || !paid.key.trim() || !PAYMENT_METHODS.includes(paid.method) ||
    (!legacy && paid.dateBasis !== "confirmed") ||
    !Number.isSafeInteger(paid.amount) || paid.amount < 0 || (!legacy && paid.amount === 0)
  )) return null;

  const paidAt = parsePaymentEventDate(paid?.occurredAt);
  if (paid && !paidAt && (!legacy || paid.occurredAt !== null)) return null;
  const payment = paid && paidAt ? { amount: paid.amount, at: paidAt } : null;
  const refundAt = parsePaymentEventDate(refund?.occurredAt);
  if (refund && (
    !refundAt || typeof refund.key !== "string" || !refund.key.trim() || !paid ||
    refund.paidKey !== paid.key || refund.amount <= 0 || refund.amount !== paid.amount ||
    (paid.dateBasis === "confirmed" && paidAt && toKstYmd(refundAt) < toKstYmd(paidAt))
  )) return null;
  const refundEvent = refund && refundAt ? { amount: refund.amount, at: refundAt } : null;
  return { payment, refund: refundEvent, method: paid?.method };
}

function inRange(date: Date | null, range: DateRange): date is Date {
  if (!date) return false;
  if (range.from && date < range.from) return false;
  if (range.to && date > range.to) return false;
  return true;
}

function groupKey(date: Date, groupBy: "day" | "month"): string {
  const ymd = toKstYmd(date);
  return groupBy === "month" ? ymd.slice(0, 7) : ymd;
}

function addStatusAmount(
  bucket: OfflineRevenueBucket,
  status: "paid" | "refunded" | "pending",
  amount: number,
  method: OfflinePaymentMethod,
) {
  if (status === "paid") {
    bucket.paidAmount += amount;
    bucket.paidCount += 1;
    bucket.byMethod[method] += amount;
  } else if (status === "refunded") {
    bucket.refundedAmount += amount;
    bucket.refundedCount += 1;
  } else {
    bucket.pendingAmount += amount;
    bucket.pendingCount += 1;
  }
  bucket.netAmount = bucket.paidAmount - bucket.refundedAmount;
}

function packageEvents(doc: Document) {
  const status = normalizePaymentStatus(doc.paymentStatus);
  const refunded = status === "refunded" || doc.meta?.offlineRefund === true;
  const approvedAt = doc.paymentInfo?.approvedAt ?? doc.meta?.paidAt;
  const amount = doc.totalPrice ?? doc.packageInfo?.price;
  // 판매 삽입 시에도 approvedAt이 들어간다. 환불 후에는 결제완료 이력이 원결제의 근거다.
  const confirmed = status === "paid" || (refunded && Array.isArray(doc.history) &&
    doc.history.some((entry: unknown) => isObject(entry) && entry.status === "결제완료"));
  // 패키지 판매는 일반 작업과 달리 무료 및 유한한 소수 금액을 허용한다.
  const at = parsePaymentEventDate(approvedAt);
  const payment = confirmed && at && typeof amount === "number" && Number.isFinite(amount) && amount >= 0
    ? { amount, at }
    : null;
  const refundAt = parsePaymentEventDate(doc.refundedAt ?? doc.meta?.offlineRefundedAt);
  const refundAmount = doc.refundAmount ?? doc.meta?.offlineRefundAmount;
  const refund = refunded && refundAt && typeof refundAmount === "number" && Number.isFinite(refundAmount) && refundAmount > 0
    ? { amount: refundAmount, at: refundAt }
    : null;
  const consistentRefund = refund && (!payment ||
    (refund.amount === payment.amount && toKstYmd(refund.at) >= toKstYmd(payment.at)));
  return { confirmed, refunded, payment, refund: consistentRefund ? refund : null };
}

function packageExpectedAmount(doc: Document) {
  return Math.max(0, orderPaidAmount(doc) || toNumber(doc.packageInfo?.price));
}

function getPackageOrderMethod(doc: Document): OfflinePaymentMethod {
  const meta = doc.meta as Record<string, unknown> | undefined;
  const paymentInfo = doc.paymentInfo as Record<string, unknown> | undefined;
  return normalizePaymentMethod(
    meta?.paymentMethod ?? paymentInfo?.method ?? paymentInfo?.provider,
  );
}

export function parseOfflineSummaryDateBoundary(
  value: string | null,
  boundary: "from" | "to",
): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
  const date = dateOnly
    ? parseKstYmdBoundary(trimmed, boundary)
    : new Date(trimmed);
  return !date || Number.isNaN(date.getTime()) ? null : date;
}

export async function buildOfflineRevenueSummary(
  db: Db,
  options: SummaryOptions,
): Promise<OfflineRevenueSummary> {
  const includePackageSales = options.includePackageSales !== false;
  const range = { from: options.from, to: options.to };
  const records = emptyBucket() as OfflineRevenueBucket & {
    byKind: OfflineRevenueKindBucket;
  };
  records.byKind = emptyKindMap();
  const packageSales = emptyBucket() as OfflineRevenueBucket & {
    issueFailedCount: number;
    issueFailedAmount: number;
  };
  packageSales.issueFailedCount = 0;
  packageSales.issueFailedAmount = 0;

  const dailyMap = new Map<
    string,
    {
      date: string;
      recordsPaidAmount: number;
      packageSalesPaidAmount: number;
      totalPaidAmount: number;
    }
  >();
  const ensureDaily = (date: Date) => {
    const key = groupKey(date, options.groupBy === "month" ? "month" : "day");
    let entry = dailyMap.get(key);
    if (!entry) {
      entry = {
        date: key,
        recordsPaidAmount: 0,
        packageSalesPaidAmount: 0,
        totalPaidAmount: 0,
      };
      dailyMap.set(key, entry);
    }
    return entry;
  };

  const recordDocs = await db
    .collection("offline_service_records")
    .find({
      ...candidateDates(recordDates, range),
      source: { $ne: "private_payment" },
      revenueExcluded: { $ne: true },
      privatePaymentId: { $exists: false },
    }, {
      projection: {
        occurredAt: 1, createdAt: 1, kind: 1, payment: 1, paymentAccounting: 1,
        source: 1, revenueExcluded: 1, privatePaymentId: 1, privatePaymentSync: 1,
      },
    })
    .toArray();

  for (const doc of recordDocs) {
    if (isExcludedOfflinePayment(doc)) continue;
    const status = normalizePaymentStatus(doc.payment?.status);
    const method = normalizePaymentMethod(doc.payment?.method);
    const amount = Math.max(0, toNumber(doc.payment?.amount));
    const workDate = parsePaymentEventDate(doc.occurredAt ?? doc.createdAt);
    let events: ReturnType<typeof recordEvents>;
    if (Object.hasOwn(doc, "paymentAccounting")) {
      events = recordEvents(doc.paymentAccounting);
    } else if (status === "paid") {
      const at = doc.payment?.paidAt == null ? workDate : parsePaymentEventDate(doc.payment.paidAt);
      events = { payment: at ? { at, amount } : null, refund: null, method };
    } else {
      if (status === "pending" && inRange(workDate, range)) {
        addStatusAmount(records, "pending", amount, method);
        records.totalCount += 1;
      }
      continue;
    }
    if (!events) continue;
    const paid = events.payment && inRange(events.payment.at, range) ? events.payment : null;
    const refund = events.refund && inRange(events.refund.at, range) ? events.refund : null;
    if (paid || refund) records.totalCount += 1;
    if (refund) addStatusAmount(records, "refunded", refund.amount, "etc");
    if (paid) {
      addStatusAmount(records, "paid", paid.amount, events.method ?? "etc");
      const kind = KIND_KEYS.includes(doc.kind) ? doc.kind as keyof OfflineRevenueKindBucket : "etc";
      records.byKind[kind] += paid.amount;
      if (options.groupBy) {
        const daily = ensureDaily(paid.at);
        daily.recordsPaidAmount += paid.amount;
        daily.totalPaidAmount += paid.amount;
      }
    }
  }

  if (includePackageSales) {
    const packageDocs = await db
      .collection("packageOrders")
      .find({ $and: [OFFLINE_PACKAGE_ORDER_FILTER, candidateDates(packageDates, range)] }, {
        projection: {
          createdAt: 1, paymentStatus: 1, paymentInfo: 1, paidAmount: 1, totalPrice: 1,
          refundedAt: 1, refundAmount: 1, packageInfo: 1, meta: 1, "history.status": 1,
        },
      })
      .toArray();
    for (const doc of packageDocs) {
      if (!isOfflinePackageOrder(doc)) continue;
      const events = packageEvents(doc);
      const paid = events.payment && inRange(events.payment.at, range) ? events.payment : null;
      const refund = events.refund && inRange(events.refund.at, range) ? events.refund : null;
      const referenceDate = parsePaymentEventDate(doc.paymentInfo?.approvedAt ?? doc.meta?.paidAt ?? doc.createdAt);
      const method = getPackageOrderMethod(doc);
      const inReferenceRange = inRange(referenceDate, range);
      const pending = !events.confirmed && !events.refunded && inReferenceRange;
      const expectedAmount = packageExpectedAmount(doc);
      if (inReferenceRange && doc.meta?.requiresOfflineIssueReconcile === true) {
        packageSales.issueFailedCount += 1;
        packageSales.issueFailedAmount += events.refund?.amount ?? expectedAmount;
      }
      if (paid || refund || pending) packageSales.totalCount += 1;
      if (pending) addStatusAmount(packageSales, "pending", expectedAmount, method);
      if (refund) addStatusAmount(packageSales, "refunded", refund.amount, method);
      if (paid) {
        addStatusAmount(packageSales, "paid", paid.amount, method);
        if (options.groupBy) {
          const daily = ensureDaily(paid.at);
          daily.packageSalesPaidAmount += paid.amount;
          daily.totalPaidAmount += paid.amount;
        }
      }
    }
  }

  const total = emptyBucket();
  total.paidAmount = records.paidAmount + packageSales.paidAmount;
  total.refundedAmount = records.refundedAmount + packageSales.refundedAmount;
  total.pendingAmount = records.pendingAmount + packageSales.pendingAmount;
  total.netAmount = total.paidAmount - total.refundedAmount;
  total.paidCount = records.paidCount + packageSales.paidCount;
  total.refundedCount = records.refundedCount + packageSales.refundedCount;
  total.pendingCount = records.pendingCount + packageSales.pendingCount;
  total.totalCount = records.totalCount + packageSales.totalCount;
  total.byMethod = emptyMethodMap();
  for (const method of PAYMENT_METHODS)
    total.byMethod[method] = records.byMethod[method] + packageSales.byMethod[method];

  return {
    range: {
      from: options.from ? options.from.toISOString() : null,
      to: options.to ? options.to.toISOString() : null,
    },
    records,
    packageSales,
    total,
    ...(options.groupBy
      ? {
          daily: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
        }
      : {}),
  };
}
