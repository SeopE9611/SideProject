import { ContentNeighborNavigation } from "@/components/layout/content-neighbor-navigation";
import { unavailableContentNeighbors } from "@/features/content/public-content-neighbors";
import { NewsRichBody } from "@/components/news/news-rich-body";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import Image from "next/image";
import { toContentViewDetails } from "@/features/content-views/content-views.contract";
import { ContentDetailHeader } from "@/components/layout/content-detail-header";
import { ContentAttachment } from "@/components/layout/content-attachment";
import { getProgramRepository } from "@/features/programs/program.repository";
import { JsonLd } from "@/features/seo/json-ld";
import { createDynamicPublicMetadata } from "@/features/seo/metadata";
import { createAbsolutePublicUrl, getSiteOrigin } from "@/features/seo/site-url";
import { formatPublicDate } from "@/lib/format-public-date";
const getProgram = cache((slug: string) => getProgramRepository().findPublishedBySlug(slug));
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const program = await getProgram(slug);
  if (!program) notFound();
  return createDynamicPublicMetadata({
    path: `/life/programs/${slug}`,
    title: program.title,
    description: program.summary,
    type: "article",
    publishedTime: program.publishedAt,
    modifiedTime: program.updatedAt,
    section: program.category,
    image: program.coverImage
      ? {
          url: program.coverImage.src,
          alt: program.coverImage.altText,
          width: program.coverImage.width,
          height: program.coverImage.height,
        }
      : null,
  });
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ProgramDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const program = await getProgram(slug);
  if (!program) notFound();
  const neighbors = await getProgramRepository().findPublishedNeighbors(program).catch(() => {
    console.error("프로그램 인접 게시물 조회 실패");
    return unavailableContentNeighbors;
  });
  const metadata = [
    ...(program.operationStatusLabel ? [{ label: "운영 상태", value: program.operationStatusLabel }] : []),
    { label: "게시일", value: formatPublicDate(program.publishedAt), dateTime: program.publishedAt },
    ...(program.updatedAt !== program.publishedAt
      ? [{ label: "수정일", value: formatPublicDate(program.updatedAt), dateTime: program.updatedAt }]
      : []),
  ];
  return (
    <div className="bg-surface">
      <JsonLd
        id="program-article-json-ld"
        data={{
          "@context": "https://schema.org",
          "@type": "Article",
          headline: program.title,
          description: program.summary,
          url: createAbsolutePublicUrl(`/life/programs/${slug}`),
          mainEntityOfPage: createAbsolutePublicUrl(`/life/programs/${slug}`),
          datePublished: program.publishedAt,
          dateModified: program.updatedAt,
          inLanguage: "ko-KR",
          articleSection: program.category,
          publisher: { "@id": `${getSiteOrigin()}/#organization` },
          ...(program.coverImage ? { image: createAbsolutePublicUrl(program.coverImage.src) } : {}),
        }}
      />
      <JsonLd
        id="program-breadcrumb-json-ld"
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            ["홈", "/"],
            ["생활·활동", "/life"],
            ["프로그램", "/life/programs"],
            [program.title, `/life/programs/${slug}`],
          ].map(([name, path], index) => ({
            "@type": "ListItem",
            position: index + 1,
            name,
            item: createAbsolutePublicUrl(path),
          })),
        }}
      />
      <article className="reading-layout">
        <ContentDetailHeader
          views={toContentViewDetails("program", program)}
          title={program.title}
          summary={program.summary}
          category={program.category}
          backHref="/life/programs"
          backLabel="프로그램 목록으로"
          metadata={metadata}
        />
        <div className="max-w-content">
          <section className="mt-6 rounded-panel bg-paper p-4 sm:p-5" aria-labelledby="program-purpose">
            <h2 id="program-purpose" className="text-heading font-bold">
              목적
            </h2>
            <p className="text-safe-wrap mt-2 whitespace-pre-wrap text-body leading-8">{program.purpose}</p>
          </section>
          {program.coverImage ? (
            <Image
              src={program.coverImage.src}
              alt={program.coverImage.altText}
              width={program.coverImage.width}
              height={program.coverImage.height}
              className="mt-6 h-auto w-full rounded-control"
              unoptimized
            />
          ) : null}
          <section className="my-7" aria-labelledby="program-body">
            <h2 id="program-body" className="text-heading font-bold">
              활동 내용
            </h2>
            <div className="mt-4 space-y-5">
              {program.bodyDocument ? <NewsRichBody bodyDocument={program.bodyDocument} images={{ domain: "programs", owner: program.slug, sizes: program.bodyImageSizes, admin: false }} /> : program.body.map((paragraph, index) => (
                <p className="text-safe-wrap whitespace-pre-wrap text-body leading-8" key={index}>
                  {paragraph}
                </p>
              ))}
            </div>
          </section>
          <ContentAttachment headingId="program-attachment" attachment={program.attachment} />
          <ContentNeighborNavigation neighbors={neighbors} backHref="/life/programs" backLabel="프로그램 목록으로"
            hrefForSlug={(targetSlug) => `/life/programs/${encodeURIComponent(targetSlug)}`}>
            <Link className="institution-link inline-flex min-h-11 items-center text-small" href="/support/contact">
              프로그램 문의하기
            </Link>
          </ContentNeighborNavigation>
        </div>
      </article>
    </div>
  );
}
