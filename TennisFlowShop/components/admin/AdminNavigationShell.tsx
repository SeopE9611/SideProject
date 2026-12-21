"use client";

import { Menu } from "lucide-react";
import { usePathname } from "next/navigation";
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
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const currentSection = SIDEBAR_SECTIONS.find(({ items }) =>
    items.some(({ href }) => isAdminNavActive(pathname ?? "", href)),
  );
  const currentItem = currentSection?.items.find(({ href }) => isAdminNavActive(pathname ?? "", href));

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const desktop = window.matchMedia("(min-width: 1280px)");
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
    <div data-admin-layout className="min-h-dvh min-w-[1280px] bg-muted/30 xl:min-w-0">
      <div className="mx-auto flex w-full max-w-[1920px]">
        <AdminSidebar initialCollapsed={initialSidebarCollapsed} badgeCounts={badgeCounts} />
        {/* 공통 좌우 여백 48px을 제외한 기존 최소 작업 폭 1176px을 확보한다. */}
        <div className="min-w-0 flex-1 xl:min-w-[1224px]">
          <div className="sticky left-0 w-screen max-w-full xl:static xl:w-auto">
            <header className="flex min-h-16 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border bg-card px-3 py-2 sm:px-5 xl:px-6">
              <div className="flex min-w-0 items-center gap-2">
                <Dialog open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
                  <DialogTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-11 shrink-0 xl:hidden"
                      aria-label="관리자 메뉴 열기"
                    >
                      <Menu className="size-5" aria-hidden="true" />
                    </Button>
                  </DialogTrigger>
                  <DialogContent
                    className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 p-0 sm:max-w-sm"
                    aria-describedby={undefined}
                  >
                    <DialogTitle className="border-b border-border py-5 pl-5 pr-16">
                      관리자 메뉴
                    </DialogTitle>
                    <AdminSidebarMenu badgeCounts={badgeCounts} onNavigate={() => setMobileMenuOpen(false)} />
                  </DialogContent>
                </Dialog>
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
                  {currentSection && currentSection.label !== currentItem?.title && (
                    <>
                      <span className="text-muted-foreground">{currentSection.label}</span>
                      <span className="text-muted-foreground" aria-hidden="true">/</span>
                    </>
                  )}
                  <span className="font-semibold text-foreground">{currentItem?.title ?? "운영 관리"}</span>
                </div>
              </div>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1 text-sm sm:ml-auto">
                <span className="max-w-40 truncate px-2 text-muted-foreground" title={accountName ?? undefined}>
                  {accountName ? `${accountName} · ${accountLabel}` : accountLabel}
                </span>
                <ThemeToggle />
                {storeAction}
              </div>
            </header>
            <p className="border-b border-border bg-card px-3 py-2 text-sm text-muted-foreground sm:px-5 xl:hidden">
              업무 화면은 데스크톱 너비로 표시됩니다. 오른쪽 내용은 가로로 스크롤해 확인할 수 있습니다.
            </p>
          </div>
          <div className="mx-auto w-full max-w-[1680px] px-3 pb-8 pt-4 sm:px-5 sm:pt-5 xl:px-6 xl:pt-6">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
