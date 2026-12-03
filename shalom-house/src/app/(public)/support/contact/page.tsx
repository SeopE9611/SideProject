import Link from "next/link";
import { LineIcon } from "@/components/ui/line-icon";

import { PublicAdminEditLink } from "@/components/admin/public-admin-edit-link";
import { SectionPageHeader } from "@/components/layout/section-page-header";
import { PublicInquiryForm } from "@/components/support/public-inquiry-form";
import { buttonClassName } from "@/components/ui/button";
import { inquiryKinds, type InquiryKind } from "@/features/inquiries/inquiry.types";
import { createPublicPageMetadata } from "@/features/seo/metadata";
import { getPublicContactInformation } from "@/features/site-content/site-content.repository";
import { createTelephoneHref } from "@/features/site-content/site-content.types";

export const metadata = createPublicPageMetadata("/support/contact");
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ContactPage({ searchParams }: { searchParams: Promise<{ kind?: string }> }) {
  const [contact, params] = await Promise.all([getPublicContactInformation(), searchParams]);
  const initialKind: InquiryKind = inquiryKinds.includes(params.kind as InquiryKind)
    ? (params.kind as InquiryKind)
    : "general";
  return (
    <div className="section-layout contact-page">
      <SectionPageHeader
        compact
        sectionHref="/support"
        eyebrow="함께하기"
        title="문의하기"
        description={contact.contactPageDescription}
        breadcrumbs={[{ label: "홈", href: "/" }, { label: "후원·봉사", href: "/support" }, { label: "문의하기" }]}
        adminAction={<PublicAdminEditLink href="/admin/site-content/contact-information" label="연락처 정보 수정" />}
      />
      <div className="grid gap-6 sm:gap-8">
        <div className="@container">
          <div className="grid items-start gap-3 @2xl:grid-cols-2">
            <section aria-labelledby="contact-online-heading" className="min-w-0 rounded-panel bg-primary-soft p-4 sm:p-5">
              <h2 id="contact-online-heading" className="text-lg font-bold text-primary">
                온라인 문의
              </h2>
              <p className="text-safe-wrap mt-2 text-small leading-6 text-muted-foreground">
                문의 종류를 선택하고 답변을 받을 전화번호나 이메일과 함께 문의 내용을 남겨 주세요.
              </p>
              <a className={buttonClassName({ className: "mt-3 min-h-11 text-small" })} href="#inquiry-form">
                온라인 문의 양식으로 이동 <LineIcon name="arrow-right" size={16} className="shrink-0" />
              </a>
            </section>
            <section aria-labelledby="contact-paths-heading" className="min-w-0 rounded-panel bg-paper p-4 sm:p-5">
              <h2 id="contact-paths-heading" className="text-lg font-bold text-primary">
                전화·방문 안내
              </h2>
              <p className="text-safe-wrap mt-2 text-small leading-6 text-muted-foreground">
                {contact.contactIntroduction}
              </p>
              <dl className="mt-1 text-small">
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <dt className="text-muted-foreground">대표 전화</dt>
                  <dd className="min-w-0">
                    <a className="institution-link text-safe-wrap text-base" href={createTelephoneHref(contact.phone)}>
                      {contact.phone}
                    </a>
                  </dd>
                </div>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <dt className="text-muted-foreground">주소</dt>
                  <dd className="min-w-0 text-safe-wrap leading-6">{contact.address}</dd>
                </div>
              </dl>
              <div className="mt-1 flex flex-wrap gap-x-4 text-small">
                <Link className="institution-link" href="/about/directions">
                  찾아오시는 길 <LineIcon name="arrow-right" size={16} className="shrink-0" />
                </Link>
                {contact.showInstagram && contact.instagramUrl ? (
                  <a className="institution-link" href={contact.instagramUrl} target="_blank" rel="noreferrer">
                    <span className="text-safe-wrap min-w-0">공식 인스타그램 <span className="text-xs">(새 창)</span></span> <LineIcon name="external-link" size={16} className="shrink-0" />
                  </a>
                ) : null}
              </div>
            </section>
          </div>
        </div>
        <section id="inquiry-form" tabIndex={-1} aria-labelledby="inquiry-heading" className="min-w-0 scroll-mt-6 border-t border-border pt-5 sm:pt-6">
          <h2 id="inquiry-heading" className="text-[1.75rem] font-bold tracking-[-0.025em]">
            문의 내용을 남겨 주세요
          </h2>
          <PublicInquiryForm key={initialKind} initialKind={initialKind} phoneFallback={contact.phone} />
        </section>
      </div>
    </div>
  );
}
