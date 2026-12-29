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

export type DeleteTarget = { id: string; expectedRevision: number };
type PageRecord = { id: string; workRevision: number };

export function changeSelection(previous: DeleteTarget[], rows: PageRecord[], checked: boolean) {
  const selected = new Map(previous.map(item => [item.id, item]));
  for (const { id, workRevision } of rows) {
    if (!checked) selected.delete(id);
    else if (!selected.has(id)) selected.set(id, { id, expectedRevision: workRevision });
  }
  return [...selected.values()];
}

export function selectionChanged(selected: DeleteTarget[], rows: PageRecord[]) {
  return selected.some(target => !rows.some(row =>
    row.id === target.id && row.workRevision === target.expectedRevision));
}
