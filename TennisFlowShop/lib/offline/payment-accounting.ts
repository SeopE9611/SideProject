import type { Document } from "mongodb";
import { toKstYmd } from "@/lib/date/kst";
import type { OfflinePaymentAccounting, OfflinePaymentMethod, OfflinePaymentFact } from "@/types/admin/offline";
import type { OfflineMoneyAction } from "./validators";

type Accounting = OfflinePaymentAccounting<Date>;
const methods = new Set(["cash", "card", "bank_transfer", "etc"]);

export class OfflinePaymentConflict extends Error {}

export function isExcludedOfflinePayment(record: Document) {
  return record.source === "private_payment" || record.revenueExcluded === true || Object.hasOwn(record, "privatePaymentId") || !!record.privatePaymentSync;
}

export function protectsOfflinePayment(record: Document) {
  return isExcludedOfflinePayment(record) || !!record.paymentAccounting ||
    ["paid", "refunded"].includes(record.payment?.status);
}

function storedDate(value: unknown) {
  if (!(value instanceof Date) && typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function legacyOfflinePayment(record: Document): Accounting | undefined {
  if (record.payment?.status !== "paid") return undefined;
  const { amount, method, paidAt } = record.payment;
  if (!Number.isSafeInteger(amount) || amount < 0 || !methods.has(method)) return undefined;
  const actualDate = storedDate(paidAt);
  return {
    version: 1,
    revision: 0,
    paid: {
      key: `legacy:${String(record._id)}`,
      amount,
      method: method as OfflinePaymentMethod,
      occurredAt: actualDate ?? storedDate(record.occurredAt ?? record.createdAt),
      dateBasis: actualDate ? "confirmed" : "legacy_record_date",
      recordedAt: null,
      recordedBy: null,
    },
    refund: null,
  };
}

export function newOfflinePayment(
  key: string,
  input: { amount: number; method: OfflinePaymentMethod; paidAt: string },
  actor: string,
  now: Date,
): OfflinePaymentFact<Date> {
  const occurredAt = new Date(input.paidAt);
  if (toKstYmd(occurredAt) > toKstYmd(now)) throw new OfflinePaymentConflict("결제일은 미래일 수 없습니다.");
  return { key, amount: input.amount, method: input.method, occurredAt, dateBasis: "confirmed", recordedAt: now, recordedBy: actor };
}

export function effectiveOfflinePayment<T>(accounting?: OfflinePaymentAccounting<T> | null) {
  return {
    paid: accounting?.corrected ? accounting.corrected.paid : accounting?.paid ?? null,
    refund: accounting?.corrected ? accounting.corrected.refund : accounting?.refund ?? null,
  };
}

export function changeOfflinePayment(record: Document, action: OfflineMoneyAction, key: string, actor: string, now: Date) {
  if (isExcludedOfflinePayment(record)) throw new OfflinePaymentConflict("개인결제 연결 또는 매출 제외 기록입니다.");
  const current = (record.paymentAccounting as Accounting | undefined) ?? legacyOfflinePayment(record);
  const state = record.payment?.status;
  if ((current?.revision ?? 0) !== action.revision) throw new OfflinePaymentConflict("결제 정보가 변경됐습니다. 목록을 새로고침해 주세요.");
  const before = effectiveOfflinePayment(current);
  const revision = action.revision + 1;
  let next: Accounting;

  if (action.action === "confirm") {
    if (state !== "pending" || current) throw new OfflinePaymentConflict("새 미결제 기록에서만 결제를 확정할 수 있습니다.");
    next = { version: 1, revision, paid: newOfflinePayment(key, action, actor, now), refund: null };
  } else {
    if (!current || !before.paid) throw new OfflinePaymentConflict("확인할 수 있는 원결제가 없습니다.");
    if (action.action === "refund") {
      if (state !== "paid" || before.refund) throw new OfflinePaymentConflict("유효한 결제완료 기록만 환불할 수 있습니다.");
      if (action.amount <= 0 || action.amount !== before.paid.amount) throw new OfflinePaymentConflict("환불액은 유효 결제액과 같아야 합니다.");
      const occurredAt = new Date(action.refundedAt);
      if (toKstYmd(occurredAt) > toKstYmd(now) ||
          (before.paid.dateBasis === "confirmed" && before.paid.occurredAt && toKstYmd(occurredAt) < toKstYmd(before.paid.occurredAt))) {
        throw new OfflinePaymentConflict("환불일이 확인된 결제일보다 앞서거나 미래입니다.");
      }
      const refund = { key, paidKey: before.paid.key, amount: action.amount, occurredAt, reason: action.reason, recordedAt: now, recordedBy: actor };
      next = current.corrected
        ? { ...current, revision, refund: current.refund ?? refund, corrected: { ...current.corrected, refund } }
        : { ...current, revision, refund };
    } else {
      const corrected = { ...before, reason: action.reason, recordedAt: now, recordedBy: actor };
      if (action.correction === "void_payment") {
        if (before.refund) throw new OfflinePaymentConflict("유효한 환불이 남아 있습니다. 환불 오입력을 먼저 정정해 주세요.");
        corrected.paid = null;
      } else if (action.correction === "void_refund") {
        if (!before.refund) throw new OfflinePaymentConflict("유효한 환불이 없습니다.");
        corrected.refund = null;
      } else if (action.correction === "refund_date") {
        if (!before.refund) throw new OfflinePaymentConflict("유효한 환불이 없습니다.");
        const occurredAt = new Date(action.refundedAt);
        if (toKstYmd(occurredAt) > toKstYmd(now) ||
            (before.paid.dateBasis === "confirmed" && before.paid.occurredAt && toKstYmd(occurredAt) < toKstYmd(before.paid.occurredAt))) {
          throw new OfflinePaymentConflict("환불일이 확인된 결제일보다 앞서거나 미래입니다.");
        }
        corrected.refund = { ...before.refund, occurredAt };
      } else if (action.correction === "payment") {
        const paid = newOfflinePayment(before.paid.key, action, actor, now);
        if (before.refund && (paid.amount !== before.refund.amount ||
            toKstYmd(paid.occurredAt!) > toKstYmd(before.refund.occurredAt))) {
          throw new OfflinePaymentConflict("정정값이 기존 환불과 일치하지 않습니다.");
        }
        corrected.paid = paid;
      }
      next = { ...current, revision, corrected };
    }
  }

  const { paid, refund } = effectiveOfflinePayment(next);
  const payment = paid ? {
    status: refund ? "refunded" : "paid",
    amount: paid.amount,
    method: paid.method,
    ...(paid.dateBasis === "confirmed" ? { paidAt: paid.occurredAt } : {}),
  } : { status: "pending", amount: 0, method: before.paid?.method ?? "etc" };
  return { accounting: next, payment, before };
}
