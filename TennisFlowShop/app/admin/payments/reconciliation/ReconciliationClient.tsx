"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ClipboardList, RefreshCw } from "lucide-react";
import AdminFilterBar from "@/components/admin/AdminFilterBar";
import AdminInlineEmpty from "@/components/admin/AdminInlineEmpty";
import {
  AdminListBody, AdminListCell, AdminListColumnHeader, AdminListPrimary, AdminListRow,
  AdminListTable, AdminMoneyBlock, AdminRowActions,
} from "@/components/admin/AdminListTable";
import AdminPageHeader from "@/components/admin/AdminPageHeader";
import AdminPageShell from "@/components/admin/AdminPageShell";
import { AdminSemanticBadge } from "@/components/admin/AdminSemanticBadge";
import { adminTypography } from "@/components/admin/admin-typography";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { getAdminErrorMessage } from "@/lib/admin/adminFetcher";
import { showSuccessToast } from "@/lib/toast";
import ReconciliationDetails, { type ComparisonState } from "./ReconciliationDetails";
import {
  candidateReasonLabels, compareSelection, createRequestGate, emptyFilters, emptyPageMessage, executeRecovery, fetchCandidates,
  fetchComparison, flowLabels, moneyLabel, reasonLabel, recordLabels, timeLabel, type Candidate, type CandidatePage, type Filters,
} from "./reconciliation-view";

type PreviousPage = { cursor: string | null; found: boolean; limited: boolean };
type ListPosition = { filters: Filters; cursor: string | null; earlier: PreviousPage[] };
const firstPage: ListPosition = { filters: emptyFilters, cursor: null, earlier: [] };
const columns = "grid-cols-2 sm:grid-cols-3 xl:grid-cols-[minmax(0,1.4fr)_minmax(5.5rem,0.65fr)_minmax(0,1.4fr)_minmax(0,0.8fr)_minmax(0,1.1fr)_6.75rem]";
const selectClass = "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-ui-body-sm shadow-xs focus-visible:border-ring focus-visible:outline-ring";
const headings = ["결제 유형·거래", "승인 원금", "대사 사유", "내부 업무 기록", "기록 일시", "관리"];

function RowCell({ label, children, align }: { label: string; children: ReactNode; align?: "end" }) {
  return (
    <AdminListCell align={align}>
      <span className={`mb-1 block xl:hidden ${adminTypography.caption}`}>{label}</span>
      {children}
    </AdminListCell>
  );
}

export default function ReconciliationClient({ demoReadOnly, recoveryEnabled }: { demoReadOnly: boolean; recoveryEnabled: boolean }) {
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [list, setList] = useState<{ position: ListPosition; data?: CandidatePage; error?: string }>({ position: firstPage });
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [comparison, setComparison] = useState<ComparisonState>({ status: "idle" });
  const [recovery, setRecovery] = useState<{ pending: boolean; error?: string }>({ pending: false });
  const recoveryPending = useRef(false);
  const listGate = useRef(createRequestGate()).current;
  const compareGate = useRef(createRequestGate()).current;
  const trigger = useRef<HTMLButtonElement | null>(null);
  const filterSubmit = useRef<HTMLButtonElement | null>(null);

  const closeDetails = useCallback(() => {
    compareGate.cancel();
    setCandidate(null);
    setRecovery({ pending: false });
    setComparison({ status: "idle" });
  }, [compareGate]);

  const load = useCallback(async (position: ListPosition) => {
    const request = listGate.begin(true);
    if (!request) return;
    closeDetails();
    setList({ position });
    try {
      const data = await fetchCandidates(position.filters, position.cursor, request.signal);
      listGate.finish(request, () => setList({ position, data }));
    } catch (error) {
      listGate.finish(request, () => setList({ position, error: getAdminErrorMessage(error) }));
    }
  }, [closeDetails, listGate]);

  useEffect(() => {
    void load(firstPage);
    return () => {
      listGate.cancel();
      compareGate.cancel();
    };
  }, [compareGate, listGate, load]);

  const resetList = (selectedFilters: Filters) => {
    void load({ filters: selectedFilters, cursor: null, earlier: [] });
  };
  const applyFilters = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    resetList(filters);
  };

  const compare = async () => {
    if (!candidate || demoReadOnly) return;
    if (recoveryPending.current) return;
    setRecovery({ pending: false });
    const selection = compareSelection(candidate);
    if (!selection) return;
    const request = compareGate.begin();
    if (!request) return;
    setComparison({ status: "loading" });
    try {
      const result = await fetchComparison(selection, request.signal);
      compareGate.finish(request, () => setComparison({ status: "ready", result, checkedAt: new Date().toISOString() }));
    } catch (error) {
      compareGate.finish(request, () => setComparison({ status: "error", message: getAdminErrorMessage(error) }));
    }
  };

  const recover = async () => {
    if (!recoveryEnabled || demoReadOnly || recoveryPending.current || !candidate || comparison.status !== "ready") return;
    const selection = compareSelection(candidate);
    const offer = "recovery" in comparison.result && comparison.result.recovery;
    if (!selection?.sessionId || !offer) return;
    recoveryPending.current = true;
    setRecovery({ pending: true });
    try {
      await executeRecovery(selection, offer);
      showSuccessToast("결제 대사 복구를 확인했습니다.");
      void load(list.position);
    } catch (error) {
      setComparison({ status: "idle" });
      setRecovery({ pending: false, error: getAdminErrorMessage(error) });
    } finally {
      recoveryPending.current = false;
    }
  };

  const { position, data, error } = list;
  const loading = !data && !error;
  const previous = position.earlier.at(-1);

  return (
    <AdminPageShell variant="wide" className="space-y-4">
      <AdminPageHeader
        title="결제 대사"
        description="결제 승인·취소 상태와 내부 업무 기록의 불일치 가능성을 확인합니다."
        icon={ClipboardList}
        actions={(
          <Button type="button" variant="outline" disabled={loading} onClick={() => resetList(position.filters)}>
            <RefreshCw aria-hidden="true" /> 새로고침
          </Button>
        )}
      />
      <form onSubmit={applyFilters}>
        <AdminFilterBar actions={(
          <>
            <Button type="button" variant="outline" onClick={() => { setFilters(emptyFilters); resetList(emptyFilters); }}>초기화</Button>
            <Button ref={filterSubmit} type="submit">조회</Button>
          </>
        )}>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <label className={`min-w-0 space-y-1 ${adminTypography.meta}`}>
              <span className="block">결제 유형</span>
              <select className={selectClass} value={filters.flow} onChange={(event) => setFilters({ ...filters, flow: event.target.value as Filters["flow"] })}>
                <option value="">전체 유형</option>
                {Object.entries(flowLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className={`min-w-0 space-y-1 ${adminTypography.meta}`}>
              <span className="block">대사 후보 사유</span>
              <select className={selectClass} value={filters.reason} onChange={(event) => setFilters({ ...filters, reason: event.target.value as Filters["reason"] })}>
                <option value="">전체 사유</option>
                {Object.entries(candidateReasonLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className={`min-w-0 space-y-1 ${adminTypography.meta}`}>
              <span className="block">시작일</span>
              <Input type="date" aria-describedby="reconciliation-period-help" max={filters.to || undefined} value={filters.from}
                onChange={(event) => setFilters({ ...filters, from: event.target.value })} />
            </label>
            <label className={`min-w-0 space-y-1 ${adminTypography.meta}`}>
              <span className="block">종료일</span>
              <Input type="date" aria-describedby="reconciliation-period-help" min={filters.from || undefined} value={filters.to}
                onChange={(event) => setFilters({ ...filters, to: event.target.value })} />
            </label>
          </div>
          <p id="reconciliation-period-help" className={`mt-2 ${adminTypography.caption}`}>기간 필터는 UTC 날짜, 목록 일시는 한국시간 기준입니다.</p>
        </AdminFilterBar>
      </form>

      <AdminListTable title="대사 후보" viewLabel="현재 검사 범위" columnsClassName={columns}
        resultLabel={data ? `후보 ${data.items.length}건 · 검사 문서 ${data.coverage.scanned}건` : loading ? "검사 중" : "조회 오류"}>
        <AdminListColumnHeader columnsClassName={columns} className="hidden xl:grid">
          {headings.map((label, index) => (
            <div key={label} role="columnheader" className={`min-w-0 px-4 py-2 ${index === 1 || index === 5 ? "text-right" : ""}`}>{label}</div>
          ))}
        </AdminListColumnHeader>
        <AdminListBody>
          {loading ? (
            <div role="row" aria-busy="true">
              <div role="cell" className="space-y-2 p-4">
                <p role="status" className={adminTypography.meta}>대사 후보를 불러오는 중입니다.</p>
                <Skeleton className="h-10 w-full" aria-hidden="true" />
              </div>
            </div>
          ) : null}
          {error ? (
            <div role="row">
              <div role="cell" className="space-y-3 p-4">
                <p role="alert" className={adminTypography.warning}>{error}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => void load(position)}>다시 조회</Button>
              </div>
            </div>
          ) : null}
          {data?.items.length === 0 ? (
            <div role="row">
              <div role="cell" className="p-4">
                <AdminInlineEmpty>
                  {emptyPageMessage(data, position.earlier.some((page) => page.found), position.earlier.some((page) => page.limited))}
                </AdminInlineEmpty>
              </div>
            </div>
          ) : null}
          {data?.items.map((item) => (
            <AdminListRow key={item.id} columnsClassName={columns} className="items-start py-1">
              <RowCell label="결제 유형·거래">
                <AdminListPrimary title={item.flow ? flowLabels[item.flow] : "유형 미확인"}
                  meta={<span className="block break-all">{item.pgOrderId ?? item.workId ?? item.sessionId ?? "식별자 미확인"}</span>} />
              </RowCell>
              <RowCell label="승인 원금" align="end"><AdminMoneyBlock amount={moneyLabel(item.amount)} /></RowCell>
              <RowCell label="대사 사유">
                <ul className="flex flex-wrap gap-1">
                  {item.reasons.map((reason) => <li key={reason}><AdminSemanticBadge tone="warning">{reasonLabel(reason)}</AdminSemanticBadge></li>)}
                </ul>
              </RowCell>
              <RowCell label="내부 업무 기록"><span className={adminTypography.body}>{recordLabels[item.work]}</span></RowCell>
              <RowCell label="기록 일시">
                <p className={adminTypography.date}>생성 {timeLabel(item.createdAt)}</p>
                <p className={adminTypography.date}>변경 {timeLabel(item.updatedAt)}</p>
              </RowCell>
              <RowCell label="관리" align="end">
                <AdminRowActions>
                  <Button type="button" size="sm" variant="outline" aria-haspopup="dialog"
                    aria-label={`${item.pgOrderId ?? item.workId ?? item.sessionId ?? "이 거래"} 상세 확인`}
                    onClick={(event) => {
                      compareGate.cancel();
                      trigger.current = event.currentTarget;
                      setComparison({ status: "idle" });
                      setCandidate(item);
                    }}>
                    상세 확인
                  </Button>
                </AdminRowActions>
              </RowCell>
            </AdminListRow>
          ))}
        </AdminListBody>
      </AdminListTable>

      {data ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div role="status" className={adminTypography.meta}>
            <p>{data.coverage.hasMoreToScan ? "추가 검사 범위가 있습니다." : "추가 검사 범위가 없습니다."}</p>
            {data.coverage.lookupLimited ? <p className={adminTypography.warning}>이번 범위의 일부 연결 조회가 시간 제한에 도달했습니다.</p> : null}
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={!previous} onClick={() => {
              if (previous) void load({ ...position, cursor: previous.cursor, earlier: position.earlier.slice(0, -1) });
            }}>이전 범위</Button>
            <Button type="button" variant="outline" disabled={!data.nextCursor} onClick={() => {
              if (data.nextCursor) void load({
                ...position, cursor: data.nextCursor,
                earlier: [...position.earlier, { cursor: position.cursor, found: data.items.length > 0, limited: data.coverage.lookupLimited }],
              });
            }}>다음 검사 범위</Button>
          </div>
        </div>
      ) : null}

      <ReconciliationDetails candidate={candidate} comparison={comparison} demoReadOnly={demoReadOnly}
        recoveryEnabled={recoveryEnabled} recovery={recovery} onRecover={() => void recover()}
        onClose={closeDetails} onCompare={() => void compare()} restoreFocus={() => {
          if (trigger.current?.isConnected) trigger.current.focus();
          else filterSubmit.current?.focus();
        }} />
    </AdminPageShell>
  );
}
