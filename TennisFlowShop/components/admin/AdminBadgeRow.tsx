import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { adminTypography } from "@/components/admin/admin-typography";
import {
  AdminSemanticBadge as Badge,
  type AdminSemanticBadgeProps,
} from "@/components/admin/AdminSemanticBadge";
import { cn } from "@/lib/utils";

/**
 * 테이블에서 “뱃지 과다 노출”로 난잡해지는 문제를 막기 위한 공용 렌더러.
 * - 핵심 뱃지만 inline 노출하고, 나머지는 외 N으로 접어서 관리자 인지부하를 줄인다.
 * - 비즈니스 로직(상태/flow 계산)은 각 페이지가 그대로 유지하고, “표시”만 이 컴포넌트가 담당한다.
 */
export type BadgeItem = {
  label: string; // 뱃지에 표시할 텍스트
  tone?: AdminSemanticBadgeProps["tone"]; // 권장: 공통 semantic 상태 톤
  variant?: AdminSemanticBadgeProps["variant"]; // shadcn Badge variant 기반 톤
  className?: string; // 색상/톤 클래스
  title?: string; // hover 시 의미를 보충(접힌 뱃지 목록에도 같이 사용)
  icon?: ReactNode; // 접근성 보강: 색상 외 아이콘으로 의미 전달
};

type Props = {
  items: BadgeItem[]; // 렌더링할 뱃지 목록
  maxVisible?: number; // 테이블에서 기본으로 보여줄 뱃지 개수
  className?: string; // wrapper 추가 클래스
};

export function AdminBadgeRow({ items, maxVisible = 3, className }: Props) {
  // 안전장치: 목록이 비어있으면 렌더링하지 않음(테이블 깨짐 방지)
  if (!items || items.length === 0) return null;

  // 앞쪽 maxVisible개는 그대로 노출
  const visible = items.slice(0, maxVisible);
  // 나머지는 +N으로 접어서 노출(난잡도 감소)
  const hidden = items.slice(maxVisible);

  const hiddenTitle = hidden.map((b) => (b.title ? `${b.label} — ${b.title}` : b.label)).join("\n");

  return (
    <div className={cn("flex flex-wrap gap-1", className)}>
      {visible.map((b, idx) => (
        <Badge
          key={`${b.label}-${idx}`}
          tone={b.tone}
          variant={b.variant}
          title={b.title} // 각 뱃지의 의미를 hover로 보충
          className={cn(
            adminTypography.badgeLabel,
            "whitespace-nowrap",
            b.className,
          )}
        >
          {b.icon}
          <span>{b.label}</span>
        </Badge>
      ))}

      {hidden.length > 0 && (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              title={hiddenTitle}
              aria-label={`추가 상태 ${hidden.length}개 보기`}
              className={cn("h-auto min-h-7 px-2 py-0.5 shadow-none", adminTypography.badgeLabel)}
            >
              외 {hidden.length}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            aria-label="추가 상태"
            align="start"
            className="max-h-[var(--radix-popover-content-available-height)] max-w-[var(--radix-popover-content-available-width)] overflow-auto p-3"
          >
            <ul className="space-y-2">
              {hidden.map((badge, index) => (
                <li key={`${badge.label}-${index}`} className="[overflow-wrap:anywhere]">
                  <Badge tone={badge.tone} variant={badge.variant} className={badge.className} wrap="normal">
                    {badge.icon}
                    <span>{badge.label}</span>
                  </Badge>
                  {badge.title && (
                    <p className={cn("mt-0.5", adminTypography.caption)}>{badge.title}</p>
                  )}
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
