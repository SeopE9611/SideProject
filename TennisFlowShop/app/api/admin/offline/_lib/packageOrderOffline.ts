import type { Document, Filter } from "mongodb";

export const OFFLINE_PACKAGE_ORDER_FILTER: Filter<Document> = {
  $or: [{ "meta.source": "offline_admin" }, { "meta.channel": "offline" }],
};

export const EXCLUDE_OFFLINE_PACKAGE_ORDERS_FILTER: Filter<Document> = {
  $and: [{ "meta.source": { $ne: "offline_admin" } }, { "meta.channel": { $ne: "offline" } }],
};

export function isOfflinePackageOrder(order: unknown): boolean {
  const meta = (order as { meta?: Record<string, unknown> | null } | null | undefined)?.meta;
  return meta?.source === "offline_admin" || meta?.channel === "offline";
}

export function offlinePackagePaidBasis(order: {
  paymentStatus?: unknown;
  totalPrice?: unknown;
  packageInfo?: { price?: unknown } | null;
  paymentInfo?: { approvedAt?: unknown } | null;
  meta?: { paidAt?: unknown } | null;
}) {
  if (order.paymentStatus !== "결제완료") return null;
  const amount = order.totalPrice ?? order.packageInfo?.price;
  const value = order.paymentInfo?.approvedAt ?? order.meta?.paidAt;
  const paidAt = value instanceof Date || typeof value === "string" ? new Date(value) : null;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0 ||
      !paidAt || !Number.isFinite(paidAt.getTime())) return null;
  return { amount, paidAt };
}
