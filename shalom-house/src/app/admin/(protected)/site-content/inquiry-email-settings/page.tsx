import { redirect } from "next/navigation";
import { AdminInquiryEmailSettingsEditor } from "@/components/admin/admin-inquiry-email-settings-editor";
import { authorizeCurrentAdmin } from "@/features/admin-auth/admin-authorization";
import {
  getAdminInquiryEmailSettings,
  listAdminInquiryEmailSettingsAudit,
} from "@/features/inquiries/inquiry-email-settings.admin-repository";

export const dynamic = "force-dynamic";

export default async function InquiryEmailSettingsPage() {
  const authorization = await authorizeCurrentAdmin("site_content.manage");
  if (!authorization.ok) redirect("/admin?forbidden=1");
  const [detail, audit] = await Promise.all([
    getAdminInquiryEmailSettings(),
    listAdminInquiryEmailSettingsAudit(),
  ]);
  return (
    <AdminInquiryEmailSettingsEditor
      {...detail}
      audit={audit}
      backHref="/admin/site-content"
    />
  );
}
