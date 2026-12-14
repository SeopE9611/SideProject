import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";

import { toContentViewDetails } from "@/features/content-views/content-views.contract";
import { ContentDetailHeader } from "@/components/layout/content-detail-header";
import { buttonClassName } from "@/components/ui/button";
import { LineIcon } from "@/components/ui/line-icon";
import { JsonLd } from "@/features/seo/json-ld";
import { createDynamicPublicMetadata } from "@/features/seo/metadata";
import { createAbsolutePublicUrl } from "@/features/seo/site-url";
import { formatTransparencyFileSize, getTransparencyFilters, getTransparencyQuery, type TransparencySearchParams } from "@/features/transparency/transparency.public";
import { findPublicTransparencyDocumentBySlug } from "@/features/transparency/transparency.repository";
import { transparencyCategoryLabels } from "@/features/transparency/transparency.types";
import { formatPublicDate } from "@/lib/format-public-date";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type TransparencyDetailProps = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<TransparencySearchParams>;
};

const getPublishedDocument = cache(findPublicTransparencyDocumentBySlug);
const listPath = "/transparency";
const backLabel = "자료 목록으로";

export async function generateMetadata({ params }: Pick<TransparencyDetailProps, "params">): Promise<Metadata> {
  const { slug } = await params;
  const document = await getPublishedDocument(slug);
  if (!document) notFound();

  return createDynamicPublicMetadata({
    path: `${listPath}/${encodeURIComponent(document.slug)}`,
    title: document.title,
    description: document.summary,
    type: "article",
    publishedTime: document.publishedAt,
    section: transparencyCategoryLabels[document.category],
  });
}

export default async function TransparencyDetailPage({ params, searchParams }: TransparencyDetailProps) {
  const [{ slug }, raw] = await Promise.all([params, searchParams]);
  const document = await getPublishedDocument(slug);
  if (!document) notFound();

  const { category, period } = getTransparencyFilters(raw);
  const backHref = listPath + getTransparencyQuery({
    category: document.category === category ? category : "",
    period: document.periodLabel === period ? period : "",
  });
  const encodedSlug = encodeURIComponent(document.slug);
  const path = `${listPath}/${encodedSlug}`;
  const pdfHref = `/api/transparency/${encodedSlug}/document`;
  const categoryLabel = transparencyCategoryLabels[document.category];

  return (
    <>
      <JsonLd
        id="transparency-document-json-ld"
        data={{
          "@context": "https://schema.org",
          "@type": "DigitalDocument",
          name: document.title,
          description: document.summary,
          url: createAbsolutePublicUrl(path),
          datePublished: document.publishedAt,
          genre: categoryLabel,
          encoding: {
            "@type": "MediaObject",
            encodingFormat: "application/pdf",
            contentUrl: createAbsolutePublicUrl(pdfHref),
          },
        }}
      />
      <JsonLd
        id="transparency-breadcrumb-json-ld"
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { name: "홈", path: "/" },
            { name: "자료공개", path: listPath },
            { name: document.title, path },
          ].map(({ name, path }, index) => ({
            "@type": "ListItem",
            position: index + 1,
            name,
            item: createAbsolutePublicUrl(path),
          })),
        }}
      />
      <article className="reading-layout">
        <ContentDetailHeader
          views={toContentViewDetails("transparency", document)}
          title={document.title}
          summary={document.summary}
          category={categoryLabel}
          backHref={backHref}
          backLabel={backLabel}
          metadata={[
            { label: "게시일", value: formatPublicDate(document.publishedAt), dateTime: document.publishedAt },
            { label: "문서일", value: formatPublicDate(document.documentDate), dateTime: document.documentDate },
            { label: "기준 기간", value: document.periodLabel },
          ]}
        />
        <section aria-labelledby="transparency-file-heading" className="mt-6 rounded-panel border border-border bg-paper p-4 sm:mt-8 sm:p-5">
          <h2 id="transparency-file-heading" className="text-heading font-bold">문서 파일</h2>
          <p className="mt-2 text-small text-muted-foreground">
            {document.fileType} · {formatTransparencyFileSize(document.byteSize)}
          </p>
          <a
            className={buttonClassName({ variant: "outline", className: "mt-3 min-h-11 max-w-full px-4" })}
            href={pdfHref}
            target="_blank"
            rel="noreferrer"
          >
            <span className="text-safe-wrap min-w-0">PDF 열기 <span className="text-xs">(새 창)</span></span>
            <LineIcon name="external-link" size={16} className="shrink-0" />
          </a>
        </section>
        <div className="mt-7 border-t border-border pt-5">
          <Link className={buttonClassName({ variant: "outline", className: "px-4" })} href={backHref}>
            <LineIcon name="arrow-right" size={16} className="shrink-0 rotate-180" />
            {backLabel}
          </Link>
        </div>
      </article>
    </>
  );
}
