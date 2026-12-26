import OrdersClient from "@/app/features/orders/components/OrdersClient";
import { isPortfolioDemoReadOnly } from "@/lib/admin/portfolio-demo-readonly.server";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "주문 관리",
};

export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ preset?: string | string[] }>;
}) {
  const { preset } = await searchParams;
  const firstPreset = Array.isArray(preset) ? preset[0] : preset;
  const activePreset = firstPreset === "stringing" || firstPreset === "payment-completed" ||
    firstPreset === "delivery-completed" || firstPreset === "cancelRequests" ? firstPreset : null;
  return <OrdersClient key={activePreset ?? "orders"} preset={activePreset} readOnly={isPortfolioDemoReadOnly()} />;
}
