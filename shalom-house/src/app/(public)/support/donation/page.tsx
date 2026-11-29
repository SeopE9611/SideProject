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
      <div className="mx-auto grid max-w-site items-start gap-9 px-page py-9 sm:px-page-wide sm:py-12 lg:grid-cols-12 lg:gap-12">
        <section aria-labelledby="donation-method-heading" className="min-w-0 lg:col-span-8">
          <h2 id="donation-method-heading" className="mt-2 text-[1.75rem] font-bold tracking-[-0.025em]">
            후원 방법
          </h2>
          <p className="text-safe-wrap mt-5 border-l-4 border-accent bg-surface-subtle px-5 py-4 text-small leading-7">
            {guidance.notice}
          </p>
          <Link className="institution-link mt-5" href="/transparency">
            {guidance.transparencyLinkLabel} <LineIcon name="arrow-right" size={16} className="shrink-0" />
          </Link>
        </section>
        <aside
          aria-labelledby="donation-contact-heading"
          className="min-w-0 rounded-panel bg-paper p-6 sm:p-8 lg:col-span-4"
        >
          <p className="text-small font-bold text-accent">후원 문의</p>
          <h2 id="donation-contact-heading" className="text-safe-wrap mt-2 text-heading font-bold">
            {guidance.contactTitle}
          </h2>
          <p className="text-safe-wrap mt-3 text-small leading-7 text-muted-foreground">
            {guidance.contactDescription}
          </p>
          <Link
            className={buttonClassName({ className: "mt-5 px-5 break-keep wrap-break-word" })}
            href="/support/contact?kind=donation#inquiry-form"
          >
            {guidance.donationInquiryLabel}
          </Link>
          <dl className="mt-6 border-t border-border pt-4">
            <dt className="text-small text-muted-foreground">대표 전화</dt>
            <dd>
              <a className="institution-link text-heading" href={createTelephoneHref(contact.phone)}>
                {contact.phone}
              </a>
            </dd>
          </dl>
          <Link
            className="institution-link text-safe-wrap mt-4"
            href="/support/contact?kind=donation_receipt#inquiry-form"
          >
            {guidance.receiptInquiryLabel} <LineIcon name="arrow-right" size={16} className="shrink-0" />
          </Link>
        </aside>
      </div>
    </div>
  );
}
