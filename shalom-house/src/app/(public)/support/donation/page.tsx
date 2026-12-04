import Link from "next/link";
import { LineIcon } from "@/components/ui/line-icon";
import { buttonClassName } from "@/components/ui/button";

import { PublicAdminEditLink } from "@/components/admin/public-admin-edit-link";
import { SectionPageHeader } from "@/components/layout/section-page-header";
import { createPublicPageMetadata } from "@/features/seo/metadata";
import {
  getPublicContactInformation,
  getPublicDonationGuidance,
} from "@/features/site-content/site-content.repository";
import { createTelephoneHref } from "@/features/site-content/site-content.types";

export const metadata = createPublicPageMetadata("/support/donation");
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function DonationPage() {
  const [contact, guidance] = await Promise.all([getPublicContactInformation(), getPublicDonationGuidance()]);
  return (
    <div className="section-layout">
      <SectionPageHeader
        compact
        sectionHref="/support"
        eyebrow="함께하기"
        title="후원 안내"
        description={guidance.pageDescription}
        breadcrumbs={[{ label: "홈", href: "/" }, { label: "후원·봉사", href: "/support" }, { label: "후원 안내" }]}
        adminAction={<PublicAdminEditLink href="/admin/site-content/donation-guidance" label="후원 안내 수정" />}
      />
      <div className="grid gap-5">
        <section
          aria-labelledby="donation-contact-heading"
          className="@container min-w-0 max-w-[60rem] rounded-panel bg-paper p-4 sm:p-5"
        >
          <p className="text-small font-bold text-accent">후원 문의</p>
          <h2 id="donation-contact-heading" className="text-safe-wrap mt-1 text-heading font-bold text-primary">
            {guidance.contactTitle}
          </h2>
          <p className="text-safe-wrap mt-2 max-w-[68ch] text-small leading-7 text-muted-foreground">
            {guidance.contactDescription}
          </p>
          <div className="mt-4 grid gap-4 @lg:grid-cols-2 @lg:items-center">
            <Link
              className={buttonClassName({ className: "max-w-full justify-self-start px-5 break-keep wrap-break-word" })}
              href="/support/contact?kind=donation#inquiry-form"
            >
              <span className="min-w-0">{guidance.donationInquiryLabel}</span>
            </Link>
            <dl className="min-w-0 border-t border-border pt-3 @lg:border-l @lg:border-t-0 @lg:pt-0 @lg:pl-4">
              <dt className="text-small text-muted-foreground">대표 전화</dt>
              <dd>
                <a className="institution-link text-safe-wrap text-heading" href={createTelephoneHref(contact.phone)}>
                  {contact.phone}
                </a>
              </dd>
            </dl>
          </div>
        </section>
        <section aria-labelledby="donation-method-heading" className="min-w-0 max-w-[60rem]">
          <h2 id="donation-method-heading" className="text-lg font-bold">
            후원 방법
          </h2>
          <p className="text-safe-wrap mt-3 border-l-4 border-accent bg-surface-subtle px-4 py-3 text-small leading-7">
            {guidance.notice}
          </p>
        </section>
        <section aria-labelledby="donation-resources-heading" className="min-w-0 max-w-[60rem] border-t border-border pt-4">
          <h2 id="donation-resources-heading" className="text-lg font-bold">
            영수증 및 운영 자료
          </h2>
          <ul className="mt-1 flex flex-wrap gap-x-6 text-small">
            <li className="min-w-0">
              <Link className="institution-link" href="/support/contact?kind=donation_receipt#inquiry-form">
                <span className="text-safe-wrap min-w-0">{guidance.receiptInquiryLabel}</span>
                <LineIcon name="arrow-right" size={16} className="shrink-0" />
              </Link>
            </li>
            <li className="min-w-0">
              <Link className="institution-link" href="/transparency">
                <span className="text-safe-wrap min-w-0">{guidance.transparencyLinkLabel}</span>
                <LineIcon name="arrow-right" size={16} className="shrink-0" />
              </Link>
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
