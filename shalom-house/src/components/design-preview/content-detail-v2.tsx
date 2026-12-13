import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ContentAttachment } from "@/components/layout/content-attachment";
import { ContentNeighborNavigation } from "@/components/layout/content-neighbor-navigation";
import { buttonClassName } from "@/components/ui/button";
import { LineIcon } from "@/components/ui/line-icon";
import landscape from "@/content/fixtures/assets/landscape.webp";
import portrait from "@/content/fixtures/assets/portrait.webp";
import type { ContentNeighbors } from "@/features/content/public-content-neighbors";
import { formatPublicDate } from "@/lib/format-public-date";

const base = "/design-preview/content-detail-v2";
const listHref = base + "#preview-content-types";
const listLabel = "시안 목록으로";
const pdfHref = base + "/sample-pdf";
const samplePdf = {
  label: "화면 검토용 첨부 문서",
  originalFileName: "2026년_가을_공개_시설_안내_및_방문_전_확인_사항_전체_자료_디자인_검토용.pdf",
  byteSize: 37743,
  href: pdfHref,
};

type MetadataItem = { label: string; value: string; dateTime?: string };
type DetailSample = {
  kind: "notice" | "activity" | "program" | "gallery" | "document";
  category: string;
  title: string;
  publishedAt: string;
  updatedAt?: string;
  summary?: string;
  views: number;
  metadata?: readonly MetadataItem[];
};

function dateItem(label: string, dateTime: string): MetadataItem {
  return { label, value: formatPublicDate(dateTime), dateTime };
}

const samples: Record<string, DetailSample> = {
  notice: {
    kind: "notice",
    category: "공지사항",
    title: "가을 시설 안내와 방문 전 확인 사항을 함께 살펴보는 공개 안내문 및 첨부자료",
    publishedAt: "2026-09-28",
    updatedAt: "2026-09-30",
    summary: "긴 제목과 첨부파일이 있는 공지사항 예시입니다.",
    views: 12345,
  },
  "notice-previous": {
    kind: "notice",
    category: "공지사항",
    title: "방문 안내 예고",
    publishedAt: "2026-09-25",
    views: 0,
  },
  activity: {
    kind: "activity",
    category: "활동소식",
    title: "가을을 맞아 색과 모양을 살펴본 오후",
    publishedAt: "2026-09-27",
    summary: "계절을 주제로 이야기하고 여러 가지 재료를 살펴보는 활동의 예시입니다.",
    views: 128,
  },
  program: {
    kind: "program",
    category: "프로그램 · 여가 활동",
    title: "나에게 맞는 재료로 만드는 계절 카드",
    publishedAt: "2026-09-24",
    updatedAt: "2026-09-26",
    summary: "원하는 재료를 골라 자신의 방식으로 카드를 꾸미는 프로그램 예시입니다.",
    views: 128,
    metadata: [{ label: "운영 상태", value: "운영 중 · 참여 일정은 개별 상담 후 안내" }],
  },
  gallery: {
    kind: "gallery",
    category: "활동사진 · 일상",
    title: "가로와 세로로 바라본 계절 풍경",
    publishedAt: "2026-09-27",
    views: 128,
    metadata: [dateItem("활동일", "2026-09-23")],
  },
  document: {
    kind: "document",
    category: "운영 자료공개 · 운영 현황",
    title: "2026년 상반기 운영 현황 자료",
    publishedAt: "2026-09-18",
    summary: "상반기 운영 현황을 소개하는 문서 유형의 예시입니다.",
    views: 0,
    metadata: [{ label: "대상 기간", value: "2026년 상반기" }, dateItem("문서일", "2026-09-15")],
  },
};

const types = [
  { slug: "notice", label: "공지사항" },
  { slug: "activity", label: "활동소식" },
  { slug: "program", label: "프로그램" },
  { slug: "gallery", label: "활동사진" },
  { slug: "document", label: "운영 자료공개" },
];

function neighbor(slug: "notice" | "notice-previous"): ContentNeighbors["next"] {
  const { title, publishedAt } = samples[slug];
  return { status: "found", item: { slug, title, publishedAt } };
}

function PreviewPhoto({ portraitPhoto = false, showOriginal = false }: { portraitPhoto?: boolean; showOriginal?: boolean }) {
  const image = portraitPhoto ? portrait : landscape;
  const description = portraitPhoto ? "세로형 검토 이미지" : "가로형 검토 이미지";
  return (
    <figure>
      <Image
        src={image}
        alt={description}
        sizes={portraitPhoto ? "(max-width: 448px) 100vw, 448px" : "(max-width: 896px) 100vw, 896px"}
        className={`h-auto w-full rounded-panel ${portraitPhoto ? "max-w-md" : ""}`}
      />
      <figcaption className="mt-2 text-small text-muted-foreground">{description} · 실제 기관 사진 아님</figcaption>
      {showOriginal ? (
        <a className="institution-link" href={image.src} target="_blank" rel="noreferrer">
          {description} 원본 보기 (새 창) <LineIcon name="external-link" size={16} className="shrink-0" />
        </a>
      ) : null}
    </figure>
  );
}

function SampleBody({ kind, alternate }: { kind: DetailSample["kind"]; alternate: boolean }) {
  switch (kind) {
    case "notice":
      return (
        <div className="grid gap-6">
          {alternate ? null : <PreviewPhoto />}
          <section className="grid gap-3">
            <h2 className="text-heading font-bold">방문 전 확인 사항</h2>
            <p>
              {alternate
                ? "방문 안내가 게시되기 전의 간단한 공지 예시입니다."
                : "방문 전에 일정을 확인할 수 있도록 안내 문구와 문서가 자연스럽게 이어지는 배치를 살펴봅니다."}
            </p>
          </section>
          <ContentAttachment headingId="sample-notice-attachment" attachment={alternate ? null : samplePdf} />
        </div>
      );
    case "activity":
      return (
        <div className="grid gap-6">
          <PreviewPhoto />
          <section className="grid gap-3">
            <h2 className="text-heading font-bold">재료를 준비하고 고르는 시간</h2>
            <p>테이블 위에 여러 재료를 놓고 색과 촉감을 살펴보는 장면을 예로 들었습니다. 익숙한 재료를 충분히 살펴볼 시간을 마련하고, 관심을 보이는 재료부터 하나씩 골라 볼 수 있도록 구성했습니다.</p>
            <p>활동의 속도는 참여자마다 다를 수 있습니다. 작업을 잠시 멈췄다가 이어가거나 완성한 모양을 서로 소개하는 등, 같은 자리에서도 각자 다른 방식으로 시간을 보낼 수 있습니다.</p>
            <ul className="list-disc space-y-1 ps-6">
              <li>마음에 드는 색과 모양을 골라 보기</li>
              <li>재료를 놓아 보고 모양을 바꾸기</li>
              <li>함께 만든 결과를 돌아보기</li>
            </ul>
            <p className="text-safe-wrap">
              사진 배치는{" "}
              <Link className="rounded-control text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-focus-ring" href={base + "/gallery"}>
                가로형 사진과 세로형 사진의 크기 및 원본 보기 링크를 함께 비교할 수 있는 활동사진 시안
              </Link>
              에서 살펴볼 수 있습니다.
            </p>
          </section>
          <PreviewPhoto portraitPhoto />
        </div>
      );
    case "program":
      return (
        <div className="grid gap-6">
          <section className="grid gap-2 rounded-panel bg-paper p-4 sm:p-5">
            <h2 className="text-heading font-bold">목적</h2>
            <p>색과 재료를 스스로 선택하고, 자신이 고른 것을 다른 사람과 나누는 경험을 살펴봅니다.</p>
          </section>
          <PreviewPhoto />
          <section className="grid gap-2">
            <h2 className="text-heading font-bold">활동 내용</h2>
            <p>카드의 바탕색, 장식 재료와 배치를 고른 뒤 하고 싶은 말을 적거나 그림을 올립니다.</p>
          </section>
          <ContentAttachment headingId="sample-program-attachment" attachment={samplePdf} />
        </div>
      );
    case "gallery":
      return (
        <section className="grid gap-5">
          <h2 className="text-heading font-bold">사진과 설명</h2>
          <p>서로 다른 비율의 사진을 원래 비율로 배치한 예시입니다.</p>
          <PreviewPhoto showOriginal />
          <PreviewPhoto portraitPhoto showOriginal />
        </section>
      );
    case "document":
      return (
        <section className="grid gap-3 rounded-panel border border-border bg-paper p-4 sm:p-5">
          <h2 className="text-heading font-bold">문서 파일</h2>
          <p className="text-small text-muted-foreground">검토용 예시 문서 · PDF · {Math.ceil(samplePdf.byteSize / 1024)} KB</p>
          <a className={buttonClassName({ variant: "outline", className: "justify-self-start" })} href={pdfHref} target="_blank" rel="noreferrer">
            PDF 열기 (새 창) <LineIcon name="external-link" size={16} className="shrink-0" />
          </a>
        </section>
      );
  }
}

export function ContentDetailV2({ screen }: { screen: string[] }) {
  const slug = screen[0] ?? "notice";
  if (screen.length > 1 || !Object.hasOwn(samples, slug)) notFound();
  const sample = samples[slug];
  const meta = [dateItem("게시일", sample.publishedAt)];
  if (sample.updatedAt && sample.updatedAt !== sample.publishedAt) {
    meta.push(dateItem("수정일", sample.updatedAt));
  }
  meta.push(...(sample.metadata ?? []));

  const neighbors: ContentNeighbors | null =
    sample.kind === "notice" || sample.kind === "activity" || sample.kind === "program"
      ? {
          next: slug === "notice-previous" ? neighbor("notice") : { status: "missing" },
          previous: slug === "notice" ? neighbor("notice-previous") : { status: "missing" },
        }
      : null;
  const backClass = buttonClassName({ variant: "outline", className: "px-4" });

  return (
    <main className="public-shell bg-surface px-page py-6 sm:px-page-wide sm:py-10">
      <div className={`mx-auto min-w-0 ${sample.kind === "gallery" ? "max-w-[54rem]" : "max-w-content"}`}>
        <aside className="mb-6 rounded-panel bg-paper p-4 sm:mb-8">
          <p className="text-small font-bold text-primary">상세 레이아웃 V2 디자인 검토</p>
          <p className="mt-1 text-small text-muted-foreground">제목, 문서, 사진과 조회수는 화면 검토용 예시입니다. 실제 기관 자료가 아닙니다.</p>
          <nav id="preview-content-types" tabIndex={-1} aria-label="콘텐츠 유형별 시안 목록" className="mt-3 scroll-mt-4">
            <ul className="flex flex-wrap gap-2">
              {types.map(({ slug, label }) => {
                const selected = sample.kind === slug;
                return (
                  <li key={slug}>
                    <Link
                      href={base + "/" + slug}
                      aria-current={selected ? "true" : undefined}
                      className={buttonClassName({ variant: selected ? "primary" : "secondary", className: "min-h-11 px-3 text-small" })}
                    >
                      {label}{selected ? <span className="sr-only"> (현재 유형)</span> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        </aside>

        <article className="min-w-0">
          <header className="border-b border-border pb-5 sm:pb-6">
            <Link className={backClass} href={listHref}>
              <LineIcon name="arrow-right" size={16} className="shrink-0 rotate-180" /> {listLabel}
            </Link>
            <p className="mt-5 text-small font-bold text-accent">{sample.category}</p>
            <h1 className="text-safe-wrap mt-2 text-title font-bold tracking-tight sm:text-[2.5rem] sm:leading-tight">
              {sample.title}
            </h1>
            <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2 text-small text-muted-foreground">
              <dl className="flex min-w-0 flex-wrap gap-x-5 gap-y-2">
                {meta.map(({ label, value, dateTime }) => (
                  <div key={label} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <dt className="font-semibold">{label}</dt>
                    <dd className="text-safe-wrap min-w-0">{dateTime ? <time dateTime={dateTime}>{value}</time> : value}</dd>
                  </div>
                ))}
              </dl>
              <p className="shrink-0 tabular-nums">조회수 {sample.views.toLocaleString("ko-KR")}</p>
            </div>
          </header>
          <div className="mt-6 grid gap-6 text-body sm:mt-8">
            {sample.summary ? <p className="text-safe-wrap text-muted-foreground">{sample.summary}</p> : null}
            <SampleBody kind={sample.kind} alternate={slug === "notice-previous"} />
          </div>
          {neighbors ? (
            <ContentNeighborNavigation neighbors={neighbors} backHref={listHref} backLabel={listLabel} hrefForSlug={(slug) => base + "/" + slug}>
              {sample.kind === "program" ? (
                <p className="self-center text-small text-muted-foreground">프로그램 문의하기 · 실제 문의 연결은 시안에서 제공하지 않습니다.</p>
              ) : null}
            </ContentNeighborNavigation>
          ) : (
            <div className="mt-7 border-t border-border pt-5">
              <Link href={listHref} className={backClass}>
                <LineIcon name="arrow-right" size={16} className="shrink-0 rotate-180" /> {listLabel}
              </Link>
            </div>
          )}
        </article>
      </div>
    </main>
  );
}
