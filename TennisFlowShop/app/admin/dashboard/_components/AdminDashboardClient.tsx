"use client";

import AdminDashboardClientView from "./AdminDashboardClient_view";

/** Responsibility: 관리자 대시보드 화면 진입점(뷰 조합 및 경계 고정). */
export default function AdminDashboardClient({ today }: { today: string }) {
  return <AdminDashboardClientView today={today} />;
}
