import type { ReactNode } from "react";

type AdminFilterPanelProps = {
  headingId: string;
  title: string;
  totalItems: number;
  page: number;
  totalPages: number;
  appliedConditions?: readonly (string | false | undefined)[];
  children: ReactNode;
};

export function AdminFilterPanel(props: AdminFilterPanelProps) {
  const appliedConditions = props.appliedConditions?.filter((condition): condition is string => typeof condition === "string" && condition.length > 0) ?? [];

  return (
    <section aria-labelledby={props.headingId} className="admin-filter">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 id={props.headingId} className="text-heading font-bold">
          {props.title}
        </h2>
        <p className="text-small text-muted-foreground">
          전체 {props.totalItems}건 · 현재 {props.page} / {props.totalPages} 페이지
        </p>
      </div>
      {appliedConditions.length > 0 ? (
        <div className="admin-filter-applied">
          <p className="font-semibold">적용 중인 조건</p>
          <ul>
            {appliedConditions.map((condition) => (
              <li key={condition}>{condition}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {props.children}
    </section>
  );
}
