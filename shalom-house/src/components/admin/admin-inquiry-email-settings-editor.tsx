import { AdminAuditHistory } from "@/components/admin/admin-audit-history";
import { AdminFormGuidance } from "@/components/admin/admin-form-guidance";
import { AdminFormPageHeader } from "@/components/admin/admin-form-page-header";
import { AdminInquiryEmailSettingsForm } from "@/components/admin/admin-inquiry-email-settings-form";
import type { AdminAuditHistoryItem } from "@/features/admin-audit/admin-audit.types";
import type { InquiryEmailSettings } from "@/features/inquiries/inquiry-email-settings";

export function AdminInquiryEmailSettingsEditor({
  content, updatedAt, audit, backHref, saved = false, preview = false,
}: {
  content: InquiryEmailSettings;
  updatedAt: string | null;
  audit: readonly AdminAuditHistoryItem[];
  backHref: string;
  saved?: boolean;
  preview?: boolean;
}) {
  return (
    <div className="admin-editor-layout">
      <AdminFormPageHeader
        backHref={backHref}
        backLabel="공식 콘텐츠 관리"
        eyebrow="시설 공식 정보 · 문의"
        title="문의 답변 이메일 설정"
        description="문의 답변에 사용할 발신자 표시 이름, 공식 이메일, 회신 주소를 관리합니다."
      />
      {saved ? <p role="status" className="rounded-control bg-success-soft p-4 text-success">이메일 설정을 저장했습니다.</p> : null}
      <AdminFormGuidance title="발송 서비스 미연동" description="현재 문의 답변 이메일을 발송할 수 없습니다.">
        이메일 답변 사용 설정은 발송 연동과 별개입니다. 공식 이메일 주소를 입력해도 발신 권한이 인증되지는 않습니다.
        {preview ? " 이 화면은 디자인 검토용입니다." : null}
      </AdminFormGuidance>
      <AdminInquiryEmailSettingsForm initialContent={content} expectedUpdatedAt={updatedAt} preview={preview} />
      <AdminAuditHistory heading="변경 감사 이력" items={audit} />
    </div>
  );
}
