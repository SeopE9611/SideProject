import type { ComponentProps } from "react";

import { adminTypography } from "@/components/admin/admin-typography";
import { SemanticBadge } from "@/components/badges/SemanticBadge";
import { badgeToneVariant } from "@/lib/badge-style";
import { cn } from "@/lib/utils";

export type AdminSemanticBadgeProps = ComponentProps<typeof SemanticBadge>;

/**
 * 관리자 상태 표시의 공통 진입점입니다.
 * success(정상/완료), warning(주의/확인), danger(오류/취소), brand(주요 진행),
 * neutral(비활성/보조)을 기본 의미로 사용하고 도메인별 label·tone 결정은 화면에 둡니다.
 */
const softSurface = {
  success: "border-success/25 bg-success/5 text-foreground dark:border-success/35 dark:bg-success/10 dark:text-foreground",
  warning: "border-warning/30 bg-warning/5 text-foreground dark:border-warning/40 dark:bg-warning/10 dark:text-foreground",
  danger: "border-destructive/30 bg-destructive/5 text-foreground dark:border-destructive/40 dark:bg-destructive/10 dark:text-foreground",
  info: "border-info/25 bg-info/5 text-foreground dark:border-info/35 dark:bg-info/10 dark:text-foreground",
  brand: "border-primary/25 bg-primary/5 text-foreground dark:border-primary/35 dark:bg-primary/10 dark:text-foreground",
} as const;

export function AdminSemanticBadge({
  className,
  tone,
  variant,
  emphasis = "soft",
  ...props
}: AdminSemanticBadgeProps) {
  const softVariant = tone ? badgeToneVariant(tone) : variant;
  const surface = emphasis === "soft" && softVariant && Object.prototype.hasOwnProperty.call(softSurface, softVariant)
    ? softSurface[softVariant as keyof typeof softSurface]
    : undefined;

  return (
    <SemanticBadge
      tone={tone}
      variant={variant}
      emphasis={emphasis}
      className={cn(surface, className, adminTypography.badgeLabel)}
      {...props}
    />
  );
}
