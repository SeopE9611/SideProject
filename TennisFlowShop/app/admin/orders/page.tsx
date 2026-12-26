import OrdersClient from "@/app/features/orders/components/OrdersClient";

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
  return <OrdersClient key={firstPreset === "stringing" ? "stringing" : "orders"} />;
}
