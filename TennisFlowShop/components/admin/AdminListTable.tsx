import type { ReactNode } from "react";

import { adminDataTable } from "@/components/admin/AdminDataTable";
import { adminSurface, adminTypography } from "@/components/admin/admin-typography";
import { cn } from "@/lib/utils";

type AdminListTableProps = {
  title: string;
  viewLabel: string;
  resultLabel: string;
  description?: string;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  columnsClassName?: string;
  ariaLabel?: string;
  headerActions?: ReactNode;
};

/** 관리자 목록의 결과 메타와 CSS Grid list-table 표면을 한 규격으로 묶습니다. */
export function AdminListTable({
  title,
  viewLabel,
  resultLabel,
  description,
  children,
  className,
  contentClassName,
  columnsClassName,
  ariaLabel = title,
  headerActions,
}: AdminListTableProps) {
  return (
    <section
      aria-label={ariaLabel}
      className={cn("min-w-0 overflow-hidden rounded-xl border border-border bg-card", className)}
    >
      <header className="border-b border-border bg-card px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[17px] font-semibold text-foreground [overflow-wrap:anywhere]">{title}</h2>
              <span className="text-ui-label text-muted-foreground">{viewLabel}</span>
            </div>
            {description ? (
              <p className="mt-1 text-ui-label text-muted-foreground">{description}</p>
            ) : null}
          </div>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            <p className="text-ui-label font-semibold tabular-nums text-foreground/85">
              {resultLabel}
            </p>
            {headerActions}
          </div>
        </div>
      </header>
      <div
        role="table"
        aria-label={ariaLabel}
        data-columns-class={columnsClassName}
        className={cn("min-w-0 overflow-x-auto", contentClassName)}
      >
        {children}
      </div>
    </section>
  );
}

export function AdminListColumnHeader({
  children,
  className,
  columnsClassName,
}: {
  children: ReactNode;
  className?: string;
  columnsClassName: string;
}) {
  return (
    <div
      role="row"
      className={cn(
        "grid min-h-10 min-w-min items-center border-b border-border",
        adminSurface.tableHeader,
        adminTypography.tableHeader,
        columnsClassName,
        className,
      )}
    >
      {children}
    </div>
  );
}

export function AdminListBody({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div role="rowgroup" className={className}>
      {children}
    </div>
  );
}

export function AdminListRow({
  children,
  className,
  columnsClassName,
  ariaLabel,
}: {
  children: ReactNode;
  className?: string;
  columnsClassName: string;
  ariaLabel?: string;
}) {
  return (
    <div
      role="row"
      aria-label={ariaLabel}
      className={cn(
        "grid min-h-[4.5rem] min-w-min items-center border-b border-border transition-[background-color] last:border-b-0 hover:bg-muted/20",
        columnsClassName,
        className,
      )}
    >
      {children}
    </div>
  );
}

export function AdminListCell({
  children,
  className,
  align = "start",
}: {
  children: ReactNode;
  className?: string;
  align?: "start" | "center" | "end";
}) {
  return (
    <div
      role="cell"
      className={cn(
        "min-w-0 px-3 py-2",
        align === "start" && "text-left",
        align === "center" && "text-center [&>*]:mx-auto",
        align === "end" && "text-right [&>*]:ml-auto",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function AdminListPrimary({
  title,
  meta,
  supporting,
  className,
}: {
  title: ReactNode;
  meta?: ReactNode;
  supporting?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <div className={cn("line-clamp-2 break-keep [overflow-wrap:anywhere]", adminTypography.tablePrimary)}>{title}</div>
      {meta ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-label text-muted-foreground [overflow-wrap:anywhere]">
          {meta}
        </div>
      ) : null}
      {supporting ? (
        <div className="line-clamp-2 text-ui-label leading-relaxed text-foreground/80 [overflow-wrap:anywhere]">
          {supporting}
        </div>
      ) : null}
    </div>
  );
}

export function AdminStatusGroup({
  primary,
  secondary,
  alert,
  alertTone = "attention",
  className,
}: {
  primary: ReactNode;
  secondary?: ReactNode;
  alert?: ReactNode;
  alertTone?: "attention" | "danger";
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col items-start gap-1", className)}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">{primary}</div>
      {secondary ? (
        <div className={cn("line-clamp-2 [overflow-wrap:anywhere]", adminDataTable.secondaryText)}>{secondary}</div>
      ) : null}
      {alert ? (
        <div
          className={
            alertTone === "danger" ? adminDataTable.dangerText : adminDataTable.attentionText
          }
        >
          {alert}
        </div>
      ) : null}
    </div>
  );
}

export function AdminMoneyBlock({
  amount,
  meta,
  detailAction,
  className,
}: {
  amount: ReactNode;
  meta?: ReactNode;
  detailAction?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col items-end gap-1 text-right", className)}>
      <div className={adminTypography.money}>{amount}</div>
      {meta ? <div className="text-ui-label text-muted-foreground">{meta}</div> : null}
      {detailAction ? <div className="text-ui-label">{detailAction}</div> : null}
    </div>
  );
}

export function AdminRowActions({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">{children}</div>;
}
