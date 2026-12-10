import { SemanticStatusBadge, type SemanticStatusTone } from "@/components/ui/semantic-status-badge";
import type { InquiryStatus } from "@/features/inquiries/inquiry.types";
import { AdminDetailHeader } from "@/components/admin/admin-detail-header";
import { AdminInquiryContactManagement, AdminInquiryCopyContact } from "@/components/admin/admin-inquiry-contact-management";
import { AdminStatusSummary } from "@/components/admin/admin-status-summary";
import type { getAdminInquiry } from "@/features/inquiries/inquiry.admin-repository";
import { inquiryAuditActionLabels, inquiryAuditFieldLabels } from "@/features/inquiries/inquiry.audit";
import { inquiryKindLabels, inquiryStatusLabels } from "@/features/inquiries/inquiry.types";
import { createTelephoneHref } from "@/features/site-content/site-content.types";
import { isPublicInquiryEmail, isPublicInquiryPhone } from "@/features/inquiries/inquiry.validation";
import { formatAdminDate } from "@/lib/format-admin-date";

const statusTone = {
  received: "info",
  in_review: "warning",
  contacted: "info",
  completed: "success",
  archived: "neutral",
} satisfies Record<InquiryStatus, SemanticStatusTone>;

function formatInquiryPhone(phone: string): string {
  return phone
    .replace(/^(010|070)([0-9]{4})([0-9]{4})$/, "$1-$2-$3")
    .replace(/^(02)([0-9]{3,4})([0-9]{4})$/, "$1-$2-$3")
    .replace(/^(03[1-3]|04[1-4]|05[1-5]|06[1-4])([0-9]{3,4})([0-9]{4})$/, "$1-$2-$3")
    .replace(/^(050[0-9])([0-9]{3,4})([0-9]{4})$/, "$1-$2-$3")
    .replace(/^(1[4568][0-9]{2})([0-9]{4})$/, "$1-$2");
}

function DateValue({ value }: { value: string | null }) {
  return value ? <time dateTime={value}>{formatAdminDate(value)}</time> : "—";
}

type InquiryDetail = Omit<NonNullable<Awaited<ReturnType<typeof getAdminInquiry>>>, "_id" | "id">;

function UnavailableContact({ value }: { value: string }) {
  if (!value.trim()) return "미입력";
  return (
    <>
      <span className="whitespace-pre-wrap">{value}</span>
      <span className="block text-small font-semibold text-warning">연락처 확인 필요</span>
    </>
  );
}

export function AdminInquiryDetail({ inquiry, inquiryId, backHref }: {
  inquiry: InquiryDetail;
  inquiryId?: string;
  backHref: string;
}) {
  const email = inquiry.email.trim();
  const hasPhone = isPublicInquiryPhone(inquiry.phone);
  const hasEmail = isPublicInquiryEmail(email);
  return (
    <div className="admin-detail-layout">
      <AdminDetailHeader
        backHref={backHref}
        backLabel="문의 관리"
        eyebrow={`접수번호 ${inquiry.reference}`}
        title="문의 상세"
      />

      <AdminStatusSummary
        items={[
          { label: "문의 종류", value: inquiryKindLabels[inquiry.kind] },
          { label: "처리 상태", value: <SemanticStatusBadge tone={statusTone[inquiry.status]}>{inquiryStatusLabels[inquiry.status]}</SemanticStatusBadge>, emphasized: true },
          { label: "접수 시각", value: <DateValue value={inquiry.createdAt} /> },
          { label: "최근 수정", value: <DateValue value={inquiry.updatedAt} /> },
        ]}
      />

      <section aria-labelledby="inquiry-content-heading" className="admin-section">
        <h2 id="inquiry-content-heading" className="text-heading font-bold">문의 내용</h2>
        <p className="mt-4 max-w-content whitespace-pre-wrap text-body leading-8 [overflow-wrap:anywhere]">{inquiry.message}</p>
      </section>

      <section aria-labelledby="inquiry-contact-heading" className="admin-section">
        <h2 id="inquiry-contact-heading" className="text-heading font-bold">문의자 정보</h2>
        <dl className="mt-4 grid gap-5 sm:grid-cols-2">
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-small font-semibold text-muted-foreground">이름</dt>
            <dd className="mt-1 [overflow-wrap:anywhere]">{inquiry.name}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-small font-semibold text-muted-foreground">전화번호</dt>
            <dd className="mt-1 [overflow-wrap:anywhere]">
              {hasPhone ? (
                <>
                  <a className="institution-link" href={createTelephoneHref(inquiry.phone)}>
                    {formatInquiryPhone(inquiry.phone)}
                  </a>
                  <AdminInquiryCopyContact value={inquiry.phone} label="전화번호" />
                </>
              ) : <UnavailableContact value={inquiry.phone} />}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-small font-semibold text-muted-foreground">이메일</dt>
            <dd className="mt-1 [overflow-wrap:anywhere]">
              {hasEmail ? (
                <>
                  <a className="institution-link min-w-0 max-w-full" href={`mailto:${encodeURIComponent(email).replace("%40", "@")}`}>
                    <span className="min-w-0">{inquiry.email}</span>
                  </a>
                  <AdminInquiryCopyContact value={email} label="이메일 주소" />
                </>
              ) : <UnavailableContact value={inquiry.email} />}
            </dd>
          </div>
        </dl>
      </section>

      <AdminInquiryContactManagement
        id={inquiryId}
        returnTo={inquiryId && backHref !== "/admin/inquiries" ? backHref : undefined}
        updatedAt={inquiry.updatedAt}
        status={inquiry.status}
        internalNote={inquiry.internalNote}
        hasPhone={hasPhone}
        hasEmail={hasEmail}
        history={inquiry.contactHistory}
        historyInvalid={inquiry.contactHistoryInvalid}
      />

      <details className="min-w-0 border-y border-border bg-surface px-6 py-3">
        <summary className="min-h-11 cursor-pointer py-2 font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">
          개인정보 및 보존 정보
        </summary>
        <dl className="grid gap-5 pb-3 pt-2 sm:grid-cols-2">
          <div>
            <dt className="text-small font-semibold text-muted-foreground">개인정보 동의 버전</dt>
            <dd className="mt-1 break-words">{inquiry.privacyConsentVersion}</dd>
          </div>
          <div>
            <dt className="text-small font-semibold text-muted-foreground">동의 시각</dt>
            <dd className="mt-1">
              <DateValue value={inquiry.privacyConsentedAt} />
            </dd>
          </div>
          <div>
            <dt className="text-small font-semibold text-muted-foreground">처리 완료 시각</dt>
            <dd className="mt-1">
              <DateValue value={inquiry.completedAt} />
            </dd>
          </div>
          <div>
            <dt className="text-small font-semibold text-muted-foreground">보관 시각</dt>
            <dd className="mt-1">
              <DateValue value={inquiry.archivedAt} />
            </dd>
          </div>
          <div>
            <dt className="text-small font-semibold text-muted-foreground">자동 삭제 예정 시각</dt>
            <dd className="mt-1">
              <DateValue value={inquiry.deleteAfter} />
            </dd>
          </div>
        </dl>
      </details>

      <section aria-labelledby="inquiry-audit-heading" className="min-w-0 admin-section">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="inquiry-audit-heading" className="text-heading font-bold">
            감사 이력
          </h2>
          <p className="text-small text-muted-foreground">총 {inquiry.audit.length}건</p>
        </div>
        {inquiry.audit.length ? (
          <ol className="mt-5 space-y-5">
            {inquiry.audit.map((event, i) => (
              <li
                key={`${event.occurredAt}-${i}`}
                className="min-w-0 border-t border-border pt-4 first:border-t-0 first:pt-0"
              >
                <p className="font-bold">{inquiryAuditActionLabels[event.action]}</p>
                <dl className="mt-2 grid gap-3 sm:grid-cols-2">
                  <div>
                    <dt className="text-small font-semibold text-muted-foreground">작업 관리자</dt>
                    <dd className="break-words">{event.displayName}</dd>
                  </div>
                  <div>
                    <dt className="text-small font-semibold text-muted-foreground">변경 시각</dt>
                    <dd>
                      <time dateTime={event.occurredAt}>{formatAdminDate(event.occurredAt)}</time>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-small font-semibold text-muted-foreground">변경 필드</dt>
                    <dd>{event.changedFields.map((field) => inquiryAuditFieldLabels[field]).join(", ")}</dd>
                  </div>
                  <div>
                    <dt className="text-small font-semibold text-muted-foreground">이전 상태 → 변경 상태</dt>
                    <dd className="mt-1 flex flex-wrap items-center gap-2">
                      <SemanticStatusBadge tone={statusTone[event.fromStatus]}>{inquiryStatusLabels[event.fromStatus]}</SemanticStatusBadge>
                      <span aria-hidden="true">→</span>
                      <span className="sr-only">에서</span>
                      <SemanticStatusBadge tone={statusTone[event.toStatus]}>{inquiryStatusLabels[event.toStatus]}</SemanticStatusBadge>
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-4">아직 기록된 수정 이력이 없습니다.</p>
        )}
      </section>
    </div>
  );
}
