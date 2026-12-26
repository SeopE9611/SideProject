"use client";

import { ChevronRight, Menu } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import useSWR from "swr";

import AdminSidebar, { AdminSidebarMenu, type BadgeCounts } from "@/components/admin/AdminSidebar";
import { SIDEBAR_SECTIONS } from "@/components/admin/sidebar-navigation";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { isAdminNavActive } from "@/lib/admin-nav";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";

type Props = {
  initialSidebarCollapsed: boolean | null;
  accountLabel: string;
  accountName: string | null;
  storeAction: ReactNode;
  children: ReactNode;
};

type NavigationSummaryResponse = {
  counts?: BadgeCounts;
};

function normalizeCounts(data?: NavigationSummaryResponse): BadgeCounts {
  const counts = data?.counts;
  if (!counts) return {};
  return counts;
}

export default function AdminNavigationShell({
  initialSidebarCollapsed,
  accountLabel,
  accountName,
  storeAction,
  children,
}: Props) {
  const pathname = usePathname();
  const preset = useSearchParams().get("preset");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const currentSection = SIDEBAR_SECTIONS.find(({ items }) =>
    items.some(({ href }) => isAdminNavActive(pathname ?? "", href, preset)),
  );
  const currentItem = currentSection?.items.find(({ href }) => isAdminNavActive(pathname ?? "", href, preset));

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const desktop = window.matchMedia("(min-width: 701px)");
    const closeOnDesktop = () => {
      if (desktop.matches) setMobileMenuOpen(false);
    };

    closeOnDesktop();
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [mobileMenuOpen]);

  const { data } = useSWR<NavigationSummaryResponse>(
    "/api/admin/navigation-summary",
    authenticatedSWRFetcher,
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      shouldRetryOnError: false,
      dedupingInterval: 60_000,
    },
  );
  const badgeCounts = normalizeCounts(data);

  return (
    <div data-admin-layout className="flex min-h-dvh w-full bg-background text-foreground">
      <AdminSidebar
        initialCollapsed={initialSidebarCollapsed}
        badgeCounts={badgeCounts}
        currentHref={currentItem?.href}
      />
      <div className="min-w-0 flex-1">
        <header className="flex min-h-[60px] flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border bg-card px-3 py-2 admin-sm:sticky admin-sm:top-0 admin-sm:z-30 admin-sm:px-[18px] admin-md:min-h-[65px] admin-md:px-[22px] admin-lg:px-7">
          <div className="flex min-w-0 items-center gap-2">
            <Dialog open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
              <DialogTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-11 shrink-0 admin-sm:hidden"
                  aria-label="관리자 메뉴 열기"
                >
                  <Menu className="size-5" aria-hidden="true" />
                </Button>
              </DialogTrigger>
              <DialogContent
                className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 border-0 bg-[var(--admin-nav)] p-0 text-[var(--admin-nav-text)] sm:max-w-sm [&>button]:focus:ring-[var(--admin-brand)]"
                aria-describedby={undefined}
              >
                <DialogTitle className="py-5 pl-5 pr-16 text-[var(--admin-nav-heading)]">
                  도깨비테니스<span className="sr-only"> 관리자 메뉴</span>
                </DialogTitle>
                <AdminSidebarMenu
                  badgeCounts={badgeCounts}
                  currentHref={currentItem?.href}
                  onNavigate={() => setMobileMenuOpen(false)}
                />
              </DialogContent>
            </Dialog>
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              {currentSection && (
                <>
                  <span className="text-muted-foreground">{currentSection.label}</span>
                  <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
                </>
              )}
              <span className="font-semibold">{currentItem?.title ?? "운영 관리"}</span>
            </div>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-[13px] admin-md:gap-3.5">
            <ThemeToggle />
            <div className="flex min-w-0 items-center gap-2" title={accountLabel}>
              <span className="grid size-[31px] shrink-0 place-items-center rounded-full bg-[var(--admin-account)] font-extrabold text-[var(--admin-account-ink)]" aria-hidden="true">
                {Array.from(accountName || accountLabel)[0]}
              </span>
              <span className="sr-only text-muted-foreground admin-sm:not-sr-only admin-sm:max-w-32 admin-sm:truncate">
                {accountName || accountLabel}
              </span>
            </div>
            {storeAction}
          </div>
        </header>
        <div className="mx-auto w-full min-w-0 max-w-[1600px] px-3 pb-9 pt-[17px] admin-sm:px-[18px] admin-sm:pt-5 admin-md:px-[22px] admin-md:pt-[22px] admin-lg:px-7 admin-lg:pb-10 admin-lg:pt-[26px]">
          {children}
        </div>
      </div>
    </div>
  );
}
