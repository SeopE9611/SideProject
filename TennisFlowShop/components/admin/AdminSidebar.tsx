"use client";

import { SIDEBAR_SECTIONS, type SidebarBadgeKey } from "@/components/admin/sidebar-navigation";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ADMIN_SIDEBAR_PREFERENCE } from "@/lib/admin-nav";
import { cn } from "@/lib/utils";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export type BadgeCounts = Partial<Record<SidebarBadgeKey, number>>;

type MenuProps = {
  badgeCounts: BadgeCounts;
  currentHref?: string;
  collapsed?: boolean;
  onNavigate?: () => void;
};

export function AdminSidebarMenu({ badgeCounts, currentHref, collapsed = false, onNavigate }: MenuProps) {
  const menu = useRef<HTMLElement>(null);

  useEffect(() => {
    const group = menu.current?.querySelector('[aria-current="page"]')?.closest("details");
    if (group) group.open = true;
  }, [currentHref, collapsed]);

  return (
    <TooltipProvider delayDuration={150}>
      <nav
        ref={menu}
        aria-label="관리자 메뉴"
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-2.5 pb-4 admin-md:px-3.5"
      >
        {SIDEBAR_SECTIONS.map((section, index) => {
          const links = (
            <ul className="space-y-1">
              {section.items.map((item) => {
                const Icon = item.icon;
                const active = currentHref === item.href;
                const count = (item.key && badgeCounts[item.key]) || 0;
                const countDescription = count
                  ? item.key === "operations"
                    ? `전체 대표 업무 ${count.toLocaleString("ko-KR")}건`
                    : item.key === "orders" || item.key === "rentals"
                      ? `${item.badgeLabel} ${count.toLocaleString("ko-KR")}건`
                      : `${item.badgeLabel ?? "확인"} 필요 ${count.toLocaleString("ko-KR")}건`
                  : undefined;

                const link = (
                  <Link
                    href={item.href}
                    onNavigate={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex min-h-[42px] items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--admin-brand)]",
                      active
                        ? "bg-[var(--admin-nav-active)] font-extrabold text-[var(--admin-nav-active-text)]"
                        : "hover:bg-[var(--admin-nav-hover)] hover:text-[var(--admin-nav-hover-text)]",
                      collapsed && "justify-center",
                    )}
                  >
                    <Icon className="size-[18px] shrink-0" />
                    <span className={cn("min-w-0 flex-1 break-keep", collapsed && "sr-only")}>
                      {item.title}
                    </span>
                    {countDescription && (
                      <span
                        className={cn(
                          "shrink-0 rounded-[5px] px-[7px] py-px text-xs font-medium tabular-nums",
                          active ? "bg-[var(--admin-nav-active-count)]" : "bg-[var(--admin-nav-count)]",
                          collapsed && "sr-only",
                        )}
                        title={countDescription}
                      >
                        <span className="sr-only">{countDescription}</span>
                        <span aria-hidden="true">{item.key === "operations" && "전체 "}{count > 99 ? "99+" : count}</span>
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
          );

          return (
            <div key={section.label} className={cn(index > 0 && "mt-1")}>
              {index === 1 && !collapsed && (
                <p className="mb-2 mt-[18px] px-2.5 text-[11px] font-bold tracking-wide text-[var(--admin-nav-label)]">매장 관리</p>
              )}
              {section.collapsible && !collapsed ? (
                <details className="group">
                  <summary className="flex min-h-[42px] cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-2.5 text-sm font-semibold hover:bg-[var(--admin-nav-hover)] group-open:text-[var(--admin-nav-heading)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--admin-brand)] [&::-webkit-details-marker]:hidden">
                    {section.label}
                    <ChevronDown className="size-4 shrink-0 group-open:rotate-180" aria-hidden="true" />
                  </summary>
                  <div className="pb-1 pl-2">{links}</div>
                </details>
              ) : (
                <>
                  <p className={cn("mb-2 px-2.5 text-[11px] font-bold tracking-wide text-[var(--admin-nav-label)]", collapsed && "sr-only")}>
                    {section.label}
                  </p>
                  {links}
                </>
              )}
            </div>
          );
        })}
      </nav>
    </TooltipProvider>
  );
}

type Props = Pick<MenuProps, "currentHref"> & {
  initialCollapsed: boolean | null;
  badgeCounts?: BadgeCounts;
};

function saveSidebarPreference(collapsed: boolean) {
  const value = collapsed ? "1" : "0";
  document.cookie = `${ADMIN_SIDEBAR_PREFERENCE}=${value}; Path=/admin; Max-Age=31536000; SameSite=Lax`;
  localStorage.setItem(ADMIN_SIDEBAR_PREFERENCE, value);
}

export default function AdminSidebar({ initialCollapsed, badgeCounts = {}, currentHref }: Props) {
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
        "sticky top-0 hidden h-dvh shrink-0 flex-col self-start bg-[var(--admin-nav)] text-[var(--admin-nav-text)] admin-sm:flex",
        collapsed ? "w-16" : "w-[180px] admin-md:w-[196px] admin-lg:w-[228px]",
      )}
    >
      <div
        className={cn(
          "mb-4 flex min-h-16 shrink-0 items-center gap-1 px-2 pt-3 admin-lg:px-4",
          collapsed && "justify-center",
        )}
      >
        {!collapsed && (
          <Link
            href="/admin/dashboard"
            className="mr-auto flex items-center gap-1.5 rounded-lg text-[15px] admin-lg:gap-2.5 font-extrabold tracking-tight admin-lg:text-[17px] text-[var(--admin-nav-heading)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--admin-brand)]"
          >
            {/* <span
              className="grid size-[34px] shrink-0 place-items-center rounded-[10px] bg-[var(--admin-brand)] text-[21px] font-black text-[var(--admin-brand-ink)]"
              aria-hidden="true"
            >
              D
            </span> */}
            도깨비테니스
          </Link>
        )}
        <button
          type="button"
          onClick={toggleCollapsed}
          className="inline-flex size-7 shrink-0 admin-lg:size-8 items-center justify-center rounded-lg hover:bg-[var(--admin-nav-hover)] hover:text-[var(--admin-nav-hover-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--admin-brand)]"
          aria-label={collapsed ? "사이드바 펼치기" : "사이드바 접기"}
          aria-expanded={!collapsed}
        >
          {collapsed ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
        </button>
      </div>
      <AdminSidebarMenu badgeCounts={badgeCounts} collapsed={collapsed} currentHref={currentHref} />
    </aside>
  );
}
