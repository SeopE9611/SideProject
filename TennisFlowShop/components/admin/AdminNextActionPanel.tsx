import type { ReactNode } from "react";
import { AdminSemanticBadge as Badge } from "@/components/admin/AdminSemanticBadge";
import { Card, CardContent } from "@/components/ui/card";
import { adminTypography } from "@/components/admin/admin-typography";
import { cn } from "@/lib/utils";

export type AdminNextActionPanelTone = "urgent" | "warning" | "info" | "success";

type AdminNextActionPanelProps = {
  tone?: AdminNextActionPanelTone;
  badgeLabel?: string;
  stageLabel?: string;
  stage: ReactNode;
  nextActionTitle: ReactNode;
  nextActionDescription?: ReactNode;
  primaryAction?: ReactNode;
  secondaryActions?: ReactNode;
  footer?: ReactNode;
  note?: ReactNode;
  className?: string;
};

const toneClass: Record<AdminNextActionPanelTone, string> = {
  urgent: "border-destructive/30 bg-destructive/[0.025]",
  warning: "border-warning/35 bg-warning/[0.035]",
  info: "border-primary/20 bg-primary/[0.025]",
  success: "border-success/25 bg-success/[0.025]",
};

export default function AdminNextActionPanel({
  tone = "info",
  badgeLabel = "다음 작업",
  stageLabel = "현재 단계",
  stage,
  nextActionTitle,
  nextActionDescription,
  primaryAction,
  secondaryActions,
  footer,
  note,
  className,
}: AdminNextActionPanelProps) {
  return (
    <Card className={cn("border shadow-none", toneClass[tone], className)}>
      <CardContent className="p-4">
        <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1 basis-80 space-y-2 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-2">
              {nextActionTitle !== "다음 작업" && (
                <p className={adminTypography.panelTitle}>다음 작업</p>
              )}
              {badgeLabel && badgeLabel !== "다음 작업" && badgeLabel !== nextActionTitle && (
                <Badge variant="outline">{badgeLabel}</Badge>
              )}
            </div>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className={adminTypography.caption}>{stageLabel}</span>
              <div className={adminTypography.bodyStrong}>{stage}</div>
            </div>
            <div>
              <div className="text-ui-body font-semibold text-foreground">{nextActionTitle}</div>
              {nextActionDescription ? (
                <div className={cn(adminTypography.body, "mt-0.5 text-foreground/85")}>
                  {nextActionDescription}
                </div>
              ) : null}
            </div>
            {note ? <div className={adminTypography.meta}>{note}</div> : null}
          </div>
          {(primaryAction || secondaryActions) && (
            <div className="ml-auto flex min-w-0 max-w-full flex-wrap justify-end gap-2 sm:max-w-[22.5rem]">
              <div className="flex min-w-0 flex-wrap justify-end gap-2 empty:hidden">
                {primaryAction}
              </div>
              <div className="flex min-w-0 flex-wrap justify-end gap-2 empty:hidden">
                {secondaryActions}
              </div>
            </div>
          )}
        </div>
        {footer ? (
          <div className={cn("mt-4 border-t border-border/50 pt-3", adminTypography.meta)}>
            {footer}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
