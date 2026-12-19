import type { Metadata } from "next";
import { notFound } from "next/navigation";
import PaymentLifecyclePreview from "./PaymentLifecyclePreview";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "주문·결제 디자인 시안",
  robots: { index: false, follow: false },
};

export default function Page() {
  const environment = process.env.VERCEL_ENV;
  if (environment !== "preview" && !(environment === undefined && process.env.NODE_ENV === "development")) {
    notFound();
  }

  return <PaymentLifecyclePreview />;
}
