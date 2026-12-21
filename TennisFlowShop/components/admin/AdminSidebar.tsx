"use client";

import { SIDEBAR_SECTIONS, type SidebarBadgeKey } from "@/components/admin/sidebar-navigation";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ADMIN_SIDEBAR_PREFERENCE, isAdminNavActive } from "@/lib/admin-nav";
import { cn } from "@/lib/utils";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLayoutEffect, useState } from "react";

export type BadgeCounts = Partial<Record<SidebarBadgeKey, number>>;

type MenuProps = {
  badgeCounts: BadgeCounts;
  collapsed?: boolean;
  onNavigate?: () => void;
};

export function AdminSidebarMenu({ badgeCounts, collapsed = false, onNavigate }: MenuProps) {
  const pathname = usePathname();

  return (
    <TooltipProvider delayDuration={150}>
      <nav
        aria-label="관리자 메뉴"
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3 pb-4"
      >
        {SIDEBAR_SECTIONS.map((section, index) => (
          <div key={section.label} className={cn(index > 0 && "mt-3 border-t border-border pt-3")}>
            <p
              className={cn(
                "mb-1 px-2 text-xs font-semibold text-muted-foreground",
                collapsed && "sr-only",
              )}
            >
              {section.label}
            </p>
            <ul className="space-y-0.5">
              {section.items.map((item) => {
                const Icon = item.icon;
                const active = isAdminNavActive(pathname ?? "", item.href);
                const count = (item.key && badgeCounts[item.key]) || 0;
                const countDescription = count
                  ? `${item.badgeLabel ?? "확인"} 필요 ${count.toLocaleString("ko-KR")}건`
                  : undefined;

                const link = (
                  <Link
                    href={item.href}
                    onNavigate={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex min-h-10 items-center gap-2.5 rounded-md border px-2 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      active
                        ? "border-primary/20 bg-primary/10 font-semibold text-primary"
                        : "border-transparent text-foreground/85 hover:bg-muted hover:text-foreground",
                      collapsed && "justify-center",
                    )}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className={cn("min-w-0 flex-1 break-keep", collapsed && "sr-only")}>
                      {item.title}
                    </span>
                    {countDescription && (
                      <span
                        className={cn(
                          "shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs font-medium tabular-nums text-foreground",
                          collapsed && "sr-only",
                        )}
                        title={countDescription}
                      >
                        <span className="sr-only">{countDescription}</span>
                        <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
                      </span>
                    )}
                  </Link>
                );

                return (
                  <li key={item.href}>
                    {collapsed ? (
                      <Tooltip>
                        <TooltipTrigger asChild>{link}</TooltipTrigger>
                        <TooltipContent side="right">
                          {item.title}{countDescription ? ` · ${countDescription}` : ""}
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      link
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </TooltipProvider>
  );
}

type Props = { initialCollapsed: boolean | null; badgeCounts?: BadgeCounts };

function saveSidebarPreference(collapsed: boolean) {
  const value = collapsed ? "1" : "0";
  document.cookie = `${ADMIN_SIDEBAR_PREFERENCE}=${value}; Path=/admin; Max-Age=31536000; SameSite=Lax`;
  localStorage.setItem(ADMIN_SIDEBAR_PREFERENCE, value);
}

export default function AdminSidebar({ initialCollapsed, badgeCounts = {} }: Props) {
  const [collapsed, setCollapsed] = useState(initialCollapsed ?? false);

  useLayoutEffect(() => {
    if (initialCollapsed !== null) return;

    const saved = localStorage.getItem(ADMIN_SIDEBAR_PREFERENCE);
    if (saved === "1" || saved === "0") {
      const savedCollapsed = saved === "1";
      setCollapsed(savedCollapsed);
      saveSidebarPreference(savedCollapsed);
    }
  }, [initialCollapsed]);

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    saveSidebarPreference(next);
  }

  return (
    <aside
      className={cn(
        "sticky top-0 hidden h-dvh shrink-0 flex-col self-start border-x border-border bg-card xl:flex",
        collapsed ? "w-16" : "w-60",
      )}
    >
      <div
        className={cn(
          "mb-3 flex min-h-16 shrink-0 items-center gap-2 border-b border-border px-3",
          collapsed && "justify-center",
        )}
      >
        {!collapsed && (
          <Link
            href="/admin/dashboard"
            className="mr-auto rounded-md text-sm font-semibold text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            도깨비테니스
          </Link>
        )}
        <button
          type="button"
          onClick={toggleCollapsed}
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={collapsed ? "사이드바 펼치기" : "사이드바 접기"}
          aria-expanded={!collapsed}
        >
          {collapsed ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
        </button>
      </div>
      <AdminSidebarMenu badgeCounts={badgeCounts} collapsed={collapsed} />
    </aside>
  );
}
