import Link from "next/link";
import { PublicAdminEditLink } from "@/components/admin/public-admin-edit-link";
import { SectionPageHeader } from "@/components/layout/section-page-header";
import { buttonClassName } from "@/components/ui/button";
import { LineIcon } from "@/components/ui/line-icon";
import { createPublicPageMetadata } from "@/features/seo/metadata";
import { getPublicContactInformation } from "@/features/site-content/site-content.repository";
import { createTelephoneHref } from "@/features/site-content/site-content.types";

export const metadata = createPublicPageMetadata("/about/directions");
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function DirectionsPage() {
  const contact = await getPublicContactInformation();
  const mapLinks = [
    { label: "네이버 지도", href: "https://map.naver.com/p/search/" + encodeURIComponent(contact.address) },
    { label: "카카오맵", href: "https://map.kakao.com/?q=" + encodeURIComponent(contact.address) },
  ];
  return (
    <div className="section-layout">
      <SectionPageHeader
        compact
        sectionHref="/about"
        eyebrow="시설소개"
        title="찾아오시는 길"
        description={contact.directionsPageDescription}
        breadcrumbs={[{ label: "홈", href: "/" }, { label: "기관소개", href: "/about" }, { label: "찾아오시는 길" }]}
        adminAction={<PublicAdminEditLink href="/admin/site-content/contact-information" label="찾아오시는 길 수정" />}
      />
      <div className="grid gap-5">
        <section
          aria-labelledby="directions-address-heading"
          className="@container min-w-0 max-w-[60rem] rounded-panel bg-primary p-4 text-primary-foreground sm:p-6"
        >
          <h2 id="directions-address-heading" className="flex items-center gap-2 text-small font-bold text-sun-soft">
            <LineIcon name="map-pin" size={22} className="shrink-0" />
            방문 주소
          </h2>
          <address className="text-safe-wrap mt-2 max-w-2xl text-[clamp(1.5rem,3vw,2rem)] leading-snug font-bold tracking-[-0.025em] not-italic">
            {contact.address}
          </address>
          <p className="text-safe-wrap mt-4 text-small text-primary-foreground/72">
            선택한 지도 서비스가 새 창에서 열립니다.
          </p>
          <ul className="mt-2 grid max-w-sm gap-2 @2xs:grid-cols-2">
            {mapLinks.map((link) => (
              <li key={link.href} className="min-w-0">
                <a
                  className={buttonClassName({
                    variant: "secondary",
                    className: "group min-h-12 w-full justify-between gap-2 px-3 text-(length:--text-small) leading-(--text-small--line-height) focus-visible:outline-offset-3 focus-visible:outline-surface",
                  })}
                  href={link.href}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span className="text-safe-wrap min-w-0">{link.label}</span>
                  <LineIcon
                    className="shrink-0 transition-transform motion-safe:group-hover:translate-x-1 motion-safe:group-hover:-translate-y-1"
                    name="external-link"
                    size={18}
                  />
                </a>
              </li>
            ))}
          </ul>
        </section>
        <section
          aria-labelledby="directions-contact-heading"
          className="@container min-w-0 max-w-[60rem] rounded-panel bg-paper p-4 sm:p-6"
        >
          <p className="flex items-center gap-2 text-small font-bold text-accent">
            <LineIcon name="phone" size={22} className="shrink-0" />
            방문 전 확인
          </p>
          <h2 id="directions-contact-heading" className="text-safe-wrap mt-1 text-heading font-bold tracking-tight">
            {contact.visitInquiryTitle}
          </h2>
          <p className="text-safe-wrap mt-2 max-w-[68ch] text-small leading-7 text-muted-foreground">
            {contact.visitInquiryDescription}
          </p>
          <div className="mt-3 grid items-center gap-3 @2xl:grid-cols-[minmax(0,1fr)_auto] @2xl:gap-6">
            <dl className="min-w-0">
              <dt className="text-small text-muted-foreground">대표 전화</dt>
              <dd className="text-safe-wrap mt-1 text-[clamp(1.25rem,3vw,1.75rem)] font-bold tracking-tight text-primary">
                {contact.phone}
              </dd>
            </dl>
            <div className="grid min-w-0 max-w-sm gap-2 @sm:grid-cols-2">
              <a
                className={buttonClassName({ className: "min-h-12 px-4" })}
                href={createTelephoneHref(contact.phone)}
              >
                <LineIcon name="phone" size={19} className="shrink-0" />
                <span className="text-safe-wrap min-w-0">전화로 문의하기</span>
              </a>
              <Link
                className={buttonClassName({ variant: "outline", className: "min-h-12 px-4" })}
                href="/support/contact"
              >
                <span className="text-safe-wrap min-w-0">온라인 문의</span>
                <LineIcon name="arrow-right" size={19} className="shrink-0" />
              </Link>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
