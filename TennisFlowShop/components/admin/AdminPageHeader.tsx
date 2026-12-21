import type { ComponentType, ReactNode } from "react";

import { adminTypography } from "@/components/admin/admin-typography";
import { cn } from "@/lib/utils";

type AdminPageHeaderProps = {
  title: string;
  description: string;
  icon?: ComponentType<{ className?: string }>;
  scope?: string;
  helperText?: string;
  actions?: ReactNode;
  className?: string;
  variant?: "default" | "compact" | "detail" | "form";
};

const headerStyles = {
  default: "mb-4 py-1",
  compact: "mb-3 py-0.5",
  detail: "mb-4 rounded-xl border border-border bg-card p-4",
  form: "mb-4 rounded-xl border border-border bg-card px-4 py-3",
} as const;

export default function AdminPageHeader({
  title,
  description,
  icon: Icon,
  scope,
  helperText,
  actions,
  className,
  variant = "default",
}: AdminPageHeaderProps) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-start justify-between gap-3",
        headerStyles[variant],
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 basis-80 items-start gap-2.5">
        {Icon ? (
          <Icon className="mt-2 size-4 shrink-0 text-muted-foreground" />
        ) : null}

        <div className="min-w-0">
          <h1 className={adminTypography.pageTitle}>{title}</h1>
          {description && (
            <p className={cn(adminTypography.body, "mt-1 text-foreground/85")}>{description}</p>
          )}

          {(scope || helperText) && (
            <div
              className={cn("mt-1.5 flex flex-wrap items-center gap-1.5", adminTypography.caption)}
            >
              {scope ? <span className="font-medium text-foreground/85 [overflow-wrap:anywhere]">{scope}</span> : null}
              {scope && helperText ? <span aria-hidden="true">·</span> : null}
              {helperText ? <span className="[overflow-wrap:anywhere]">{helperText}</span> : null}
            </div>
          )}
        </div>
      </div>

      {actions ? <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">{actions}</div> : null}
    </div>
  );
}
