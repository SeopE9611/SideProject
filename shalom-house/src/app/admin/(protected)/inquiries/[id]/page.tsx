import { AdminInquiryDetail } from "@/components/admin/admin-inquiry-detail";
import { notFound, redirect } from "next/navigation";
import { authorizeCurrentAdmin } from "@/features/admin-auth/admin-authorization";
import { getAdminInquiry } from "@/features/inquiries/inquiry.admin-repository";
import { normalizeAdminListPage } from "@/lib/admin-list-page";
import { getAdminListReturnHref } from "@/lib/admin-list-return";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function InquiryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const auth = await authorizeCurrentAdmin("inquiries.manage");
  if (!auth.ok) redirect("/admin?forbidden=1");
  const inquiry = await getAdminInquiry((await params).id);
  if (!inquiry) notFound();
  const backHref = getAdminListReturnHref("/admin/inquiries", (await searchParams).returnTo, normalizeAdminListPage);

  return <AdminInquiryDetail inquiry={inquiry} inquiryId={inquiry.id} backHref={backHref} />;
}
