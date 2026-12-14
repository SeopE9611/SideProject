import Link from "next/link";
import { ContentViewCount } from "@/components/layout/content-view-count";
import type { ContentViewTarget } from "@/features/content-views/content-views.contract";
import { buttonClassName } from "@/components/ui/button";
import { LineIcon } from "@/components/ui/line-icon";

type ContentDetailHeaderProps = {
  title: string;
  summary?: string;
  category: string;
  backHref: string;
  backLabel: string;
  metadata: readonly { label: string; value: string; dateTime?: string }[];
  isDemo?: boolean;
  views?: { initialCount: number; target: ContentViewTarget | null };
};

export function ContentDetailHeader({
  title,
  summary,
  category,
  backHref,
  backLabel,
  metadata,
  isDemo,
  views,
}: ContentDetailHeaderProps) {
  return (
    <header>
      <div className="border-b border-border pb-5 sm:pb-6">
        <Link className={buttonClassName({ variant: "outline", className: "px-4" })} href={backHref}>
          <LineIcon name="arrow-right" size={16} className="shrink-0 rotate-180" />
          {backLabel}
        </Link>
        <p className="text-safe-wrap mt-5 text-small font-bold text-accent">{category}</p>
        <h1 className="text-safe-wrap mt-2 text-title font-bold tracking-tight sm:text-[2.5rem] sm:leading-tight">
          {title}
        </h1>
        <dl className="mt-4 flex min-w-0 flex-wrap gap-x-5 gap-y-2 text-small text-muted-foreground">
          {metadata.map((item) => (
            <div key={item.label} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <dt className="font-semibold">{item.label}</dt>
              <dd className="text-safe-wrap min-w-0">{item.dateTime ? <time dateTime={item.dateTime}>{item.value}</time> : item.value}</dd>
            </div>
          ))}
          {!isDemo && views ? (
            <ContentViewCount
              key={views.target ? `${views.target.contentType}:${views.target.contentId}:${views.target.slug}` : "read-only"}
              initialCount={views.initialCount}
              target={views.target}
            />
          ) : null}
        </dl>
      </div>
      {summary?.trim() && summary.trim() !== title.trim() ? (
        <p className="text-safe-wrap mt-6 text-body text-muted-foreground sm:mt-8">{summary}</p>
      ) : null}
      {isDemo ? <p className="mt-4 text-small text-muted-foreground">개발용 예시 콘텐츠이며 공식 시설 소식이 아닙니다.</p> : null}
    </header>
  );
}
