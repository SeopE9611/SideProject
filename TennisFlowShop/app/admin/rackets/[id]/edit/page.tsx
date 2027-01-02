import { isPortfolioDemoReadOnly } from "@/lib/admin/portfolio-demo-readonly.server";
import AdminRacketEditClient from "@/app/admin/rackets/[id]/edit/_components/AdminRacketEditClient";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "중고 라켓 수정",
};

export const dynamic = "force-dynamic";
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AdminRacketEditClient id={id} readOnly={isPortfolioDemoReadOnly()} />;
}
