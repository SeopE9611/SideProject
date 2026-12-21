import AdminNavigationShell from "@/components/admin/AdminNavigationShell";
import PortfolioDemoCustomerReturnButton from "@/components/admin/PortfolioDemoCustomerReturnButton";
import AccessDenied from "@/components/system/AccessDenied";
import { isPortfolioDemoReadOnly } from "@/lib/admin/portfolio-demo-readonly.server";
import { ADMIN_SIDEBAR_PREFERENCE } from "@/lib/admin-nav";
import { getUserRoleLabel, isAdminRole } from "@/lib/admin/roles";
import { getCurrentUser } from "@/lib/hooks/get-current-user";
import { logInfo } from "@/lib/logger";
import { isPortfolioDemoTourSession } from "@/lib/portfolio-demo/tour.server";
import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "관리자 페이지",
};

function canBypassAdminGuard(requestHeaders: Headers): boolean {
  const providedToken = requestHeaders.get("x-e2e-admin-bypass-token");
  if (!providedToken) {
    return false;
  }

  const isTestRuntime = process.env.NODE_ENV === "test";
  const isProductionEnvironment = process.env.VERCEL_ENV === "production";
  const bypassEnabled = process.env.E2E_ADMIN_BYPASS_ENABLED === "1";

  if (!isTestRuntime || isProductionEnvironment || !bypassEnabled) {
    logInfo({
      msg: "admin_guard_bypass_denied",
      path: "/admin",
      extra: {
        reason: !isTestRuntime
          ? "non_test_runtime"
          : isProductionEnvironment
            ? "production_environment"
            : "feature_disabled",
        nodeEnv: process.env.NODE_ENV ?? null,
        vercelEnv: process.env.VERCEL_ENV ?? null,
      },
    });
    return false;
  }

  const expectedToken = process.env.E2E_ADMIN_BYPASS_TOKEN;
  if (!expectedToken) {
    logInfo({
      msg: "admin_guard_bypass_denied",
      path: "/admin",
      extra: {
        reason: "missing_expected_token",
      },
    });
    return false;
  }

  const bypassAccepted = providedToken === expectedToken;

  logInfo({
    msg: bypassAccepted ? "admin_guard_bypass_approved" : "admin_guard_bypass_denied",
    path: "/admin",
    extra: {
      reason: bypassAccepted ? "token_matched" : "token_mismatch",
    },
  });

  return bypassAccepted;
}

/** 관리자 UI 권한 검사의 단일 진입점. (app/admin/**) */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const requestHeaders = await headers();
  const e2eBypass = canBypassAdminGuard(requestHeaders);
  const isDemoReadOnly = isPortfolioDemoReadOnly();
  const isDemoTour = isDemoReadOnly && (await isPortfolioDemoTourSession());

  let accountLabel = "관리자";
  let accountName: string | null = null;
  if (!e2eBypass) {
    const user = await getCurrentUser();
    if (!user || !isAdminRole(user.role)) {
      return <AccessDenied />;
    }

    accountLabel = getUserRoleLabel(user.role);
    accountName = user.name || user.email;
  }

  const sidebarPreference = (await cookies()).get(ADMIN_SIDEBAR_PREFERENCE)?.value;

  return (
    <AdminNavigationShell
      initialSidebarCollapsed={sidebarPreference === "1" ? true : sidebarPreference === "0" ? false : null}
      accountLabel={accountLabel}
      accountName={accountName}
      storeAction={
        isDemoTour ? (
          <PortfolioDemoCustomerReturnButton />
        ) : (
          <Link
            href="/"
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-10 items-center rounded-md px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            쇼핑몰 홈
          </Link>
        )
      }
    >
      {isDemoReadOnly ? (
        <div className="mb-4 rounded-lg border border-border bg-card px-4 py-3 text-foreground" role="status">
          <p className="font-semibold">포트폴리오 데모 · 조회 전용</p>
          <p className="text-ui-body-sm text-muted-foreground">
            관리자 데이터는 조회만 가능하며 등록·수정·삭제 등 변경 작업은 제한됩니다.
            {isDemoTour
              ? " 고객 화면으로 돌아가 주문·신청 흐름을 계속 체험할 수 있습니다."
              : null}
          </p>
        </div>
      ) : null}
      {children}
    </AdminNavigationShell>
  );
}
