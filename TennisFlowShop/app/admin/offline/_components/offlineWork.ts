import type { OfflineKind, OfflineStatus, OfflinePaymentStatus } from "@/types/admin/offline";
import { parseKstYmdBoundary } from "@/lib/date/kst";

export const kinds = { stringing: "스트링 작업", package_sale: "패키지 판매", etc: "기타" };
export const statuses = {
  received: "접수", in_progress: "작업 중", completed: "완료", picked_up: "수령 완료", canceled: "취소",
};
export const payments = { pending: "미결제", paid: "결제 완료", refunded: "환불" };
export const methods = { cash: "현금", card: "카드", bank_transfer: "계좌이체", etc: "기타" };
export const tasks = { received: "접수", in_progress: "작업 중", waiting: "수령 대기", unpaid: "미결제" };
export const views = { all: "전체", today: "오늘 기록", picked_up: "수령 완료", package_sale: "패키지 판매", paid: "결제 완료" };
export type View = keyof typeof views | keyof typeof tasks;
const publicEnums = { kind: kinds, status: statuses, paymentStatus: payments, paymentMethod: methods };

export function readOfflineQuery(params: Pick<URLSearchParams, "get">) {
  const choice = params.get("view") ?? "";
  const view = Object.hasOwn(views, choice) || Object.hasOwn(tasks, choice) ? choice as View : "all";
  const page = Number(params.get("page"));
  const filters = { from: "", to: "", kind: "", status: "", paymentStatus: "", paymentMethod: "", name: "", phone: "" };
  for (const key of ["from", "to"] as const) {
    const value = params.get(key);
    if (value && parseKstYmdBoundary(value, key)) filters[key] = value;
  }
  for (const key of Object.keys(publicEnums) as (keyof typeof publicEnums)[]) {
    const value = params.get(key);
    if (value && Object.hasOwn(publicEnums[key], value)) filters[key] = value;
  }
  return { view, page: Number.isSafeInteger(page) && page > 0 ? page : 1, filters };
}

export function offlineQuery(view: View, page: number, filters: ReturnType<typeof readOfflineQuery>["filters"]) {
  const params = new URLSearchParams();
  if (view !== "all") params.set("view", view);
  if (page > 1) params.set("page", String(page));
  for (const key of ["from", "to", "kind", "status", "paymentStatus", "paymentMethod"] as const) {
    if (filters[key]) params.set(key, filters[key]);
  }
  return params.toString();
}

type Work = {
  kind: OfflineKind;
  status: OfflineStatus;
  payment?: { status: OfflinePaymentStatus };
  paymentAccounting?: unknown;
  paymentExcluded?: boolean;
  privatePaymentSync?: { paymentStatus?: string };
  packageUsage?: { passId?: string; consumptionId?: string; reverted?: boolean };
};

export function nextWork(record: Work): { label: string; status?: OfflineStatus; issue?: string; payment?: boolean } {
  const usage = record.packageUsage;
  const paid = record.payment?.status;
  if (usage?.passId && !usage.consumptionId && !usage.reverted) {
    return { label: "보정 확인", issue: "패키지 차감 연결 확인 필요" };
  }
  if (record.privatePaymentSync?.paymentStatus === "결제취소") {
    return { label: "기록 보기", issue: "개인결제 취소됨" };
  }
  if (record.status === "canceled" || paid === "refunded") return { label: "기록 보기" };
  if (record.kind === "stringing") {
    if (record.status === "received") return { label: "작업 시작", status: "in_progress" };
    if (record.status === "in_progress") return { label: "완료 처리", status: "completed" };
  }
  if (paid === "pending" && !record.paymentExcluded && !record.paymentAccounting) {
    return { label: record.status === "picked_up" ? "결제 기록 확인" : "결제 기록", payment: true };
  }
  if (record.kind === "stringing" && record.status === "completed" && paid === "paid") {
    return { label: "수령 확인", status: "picked_up" };
  }
  return { label: "기록 보기" };
}
