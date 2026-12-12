import Link from "next/link";

import { buttonClassName } from "@/components/ui/button";
import { createPublicPageMetadata } from "@/features/seo/metadata";
import { getPublicContactInformation, getPublicFacilityOverview } from "@/features/site-content/site-content.repository";
import { createTelephoneHref } from "@/features/site-content/site-content.types";

export const metadata = createPublicPageMetadata("/admission");
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const consultationTopics = [
  { title: "입소 대상과 가능 여부", description: "시설 이용 대상과 현재 입소 가능 여부를 확인해 주세요." },
  { title: "상담과 진행 절차", description: "상담 일정과 상담 이후 진행 방법을 문의해 주세요." },
  { title: "필요 서류와 준비 사항", description: "상담이나 방문 전에 준비할 사항을 확인해 주세요." },
  { title: "이용 비용과 지원", description: "이용 비용과 받을 수 있는 지원에 대해 문의해 주세요." },
];

const facilityLinks = [
  { label: "시설개요", href: "/about" },
  { label: "생활공간", href: "/about/spaces" },
  { label: "생활·활동", href: "/life" },
  { label: "프로그램", href: "/life/programs" },
];

export default async function AdmissionPage() {
  const [overview, contact] = await Promise.all([
    getPublicFacilityOverview(),
    getPublicContactInformation(),
  ]);

  return (
    <div className="mx-auto grid w-full max-w-5xl gap-6 px-page py-6 sm:gap-8 sm:px-page-wide sm:py-10">
      <header className="grid gap-2">
        <nav aria-label="현재 위치" className="rail-breadcrumb">
          <ol className="items-center">
            <li><Link href="/" className="institution-link">홈</Link></li>
            <li><span aria-current="page">입소·이용</span></li>
          </ol>
        </nav>
        <h1 className="text-safe-wrap text-title font-bold tracking-tight">입소·이용 안내</h1>
        <p className="text-safe-wrap text-muted-foreground">
          샬롬의집의 생활 환경과 입소·이용 상담 방법을 확인할 수 있습니다.
        </p>
      </header>

      <section aria-labelledby="admission-consultation" className="min-w-0 rounded-panel border border-border bg-paper p-4 sm:p-6">
        <h2 id="admission-consultation" className="text-heading font-bold text-accent">입소·이용 상담</h2>
        <p className="mt-2 text-muted-foreground">입소 가능 여부와 이용에 필요한 사항은 시설에 문의해 주세요.</p>
        <dl className="mt-4">
          <dt className="text-small text-muted-foreground">대표 전화</dt>
          <dd className="text-safe-wrap text-heading font-bold text-primary">{contact.phone}</dd>
        </dl>
        <div className="mt-4 flex flex-wrap gap-2">
          <a href={createTelephoneHref(contact.phone)} className={buttonClassName()}>전화 문의</a>
          <Link href="/support/contact?kind=general#inquiry-form" className={buttonClassName({ variant: "secondary" })}>
            온라인 문의
          </Link>
        </div>
      </section>

      <section aria-labelledby="admission-facility" className="grid min-w-0 gap-3">
        <h2 id="admission-facility" className="text-heading font-bold">시설 및 생활 안내</h2>
        <p className="text-safe-wrap">{overview.pageDescription}</p>
        <dl className="grid gap-3 rounded-card border border-border bg-surface p-4 sm:grid-cols-3">
          {overview.facts.map((fact, index) => (
            <div key={index} className="text-safe-wrap min-w-0">
              <dt className="text-small font-bold text-accent">{fact.label}</dt>
              <dd className="mt-1">{fact.value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-safe-wrap text-muted-foreground">{overview.principlesDescription}</p>
        <h3 className="font-bold">생활 알아보기</h3>
        <ul className="flex flex-wrap gap-x-6">
          {facilityLinks.map((link) => (
            <li key={link.href}><Link href={link.href} className="institution-link">{link.label}</Link></li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="admission-topics" className="grid gap-3 border-t border-border pt-5">
        <h2 id="admission-topics" className="text-heading font-bold">상담 전 확인할 사항</h2>
        <dl className="grid gap-4 sm:grid-cols-2">
          {consultationTopics.map((topic) => (
            <div key={topic.title} className="rounded-card border border-border bg-surface p-4">
              <dt className="font-bold">{topic.title}</dt>
              <dd className="mt-1 text-small text-muted-foreground">{topic.description}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="admission-visit" className="min-w-0 rounded-panel border border-border bg-paper p-4 sm:p-6">
        <h2 id="admission-visit" className="text-heading font-bold">시설 방문 안내</h2>
        <h3 className="text-safe-wrap mt-3 font-bold">{contact.visitInquiryTitle}</h3>
        <p className="text-safe-wrap mt-1 text-muted-foreground">{contact.visitInquiryDescription}</p>
        <address className="text-safe-wrap mt-3 not-italic">
          <p>{contact.address}</p>
          <p>대표 전화 {contact.phone}</p>
        </address>
        <Link href="/about/directions" className="institution-link mt-2">찾아오시는 길</Link>
      </section>
    </div>
  );
}
