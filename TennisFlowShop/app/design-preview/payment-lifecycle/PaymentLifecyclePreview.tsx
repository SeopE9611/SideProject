"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ArrowRight, Check, Clock3, CreditCard, Hourglass, ShieldAlert, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PriceSummary } from "@/components/public/PriceSummary";

type Status = "waiting" | "paid" | "interrupted" | "failed" | "checking" | "expired" | "abandoned" | "transfer";
type Reservation = { time: string; hold: boolean };
type Offer = { type: string; name: string; amount: number; facts: [string, string][]; reservation?: Reservation };
type Transaction = Offer & { id: string; method: "card" | "bank"; status: Status; minutes: number };
type Screen = "resume" | "result" | "list" | "detail" | "adminList" | "adminDetail" | "new";
type Modal = "payment" | "cancel" | "start";
type Filter = "work" | "temporary" | "review" | "transfer" | "ended";

const states = {
  waiting: { label: "결제 대기", heading: "카드 결제를 이어갈 수 있어요", copy: "저장된 신청 정보를 확인하고 남은 시간 안에 결제를 이어가세요.", tone: "brand", icon: CreditCard },
  paid: { label: "결제 완료", heading: "결제가 완료됐어요", copy: "주문 내역에서 접수 정보와 진행 상황을 확인할 수 있어요.", tone: "success", icon: Check },
  interrupted: { label: "결제 중단", heading: "결제 화면이 닫혔어요", copy: "신청 정보는 저장되어 있어요. 남은 시간 동안 결제를 이어갈 수 있어요.", tone: "neutral", icon: CreditCard },
  failed: { label: "결제 실패", heading: "결제가 승인되지 않았어요", copy: "미승인이 확인됐어요. 결제 정보를 확인한 뒤 다시 시도할 수 있어요.", tone: "danger", icon: X },
  checking: { label: "결제 결과 확인 중", heading: "결제 결과를 확인하고 있어요", copy: "승인 여부를 확인하고 있어요. 결과가 확인될 때까지 재결제, 신청 취소, 새 신청을 진행하지 마세요.", tone: "warning", icon: ShieldAlert },
  expired: { label: "결제 만료", heading: "결제 가능 시간이 지났어요", copy: "미승인이 확인돼 결제 대기 목록에서 제외됐어요. 필요하면 새로 신청할 수 있어요.", tone: "neutral", icon: Hourglass },
  abandoned: { label: "신청 취소", heading: "미결제 신청을 종료했어요", copy: "이 신청의 결제는 종료됐어요. 필요하면 새로 신청할 수 있어요.", tone: "neutral", icon: X },
  transfer: { label: "입금 대기", heading: "입금을 기다리고 있어요", copy: "입금 기한과 계좌는 기존 주문 안내에서 확인해 주세요.", tone: "brand", icon: Clock3 },
} as const;

const offers: Offer[] = [
  { type: "단독 교체서비스", name: "라켓 스트링 교체", amount: 28000, facts: [["작업", "폴리 스트링 · 48 lbs"], ["접수 방식", "매장 방문"]], reservation: { time: "12월 12일 (토) 오후 2:30", hold: true } },
  { type: "스트링 단품 구매", name: "폴리 스트링 1.24mm", amount: 24000, facts: [["상품", "스트링 1개 · 블랙"], ["수령 방식", "택배 배송"]] },
  { type: "스트링 구매 및 교체서비스", name: "스트링 구매 및 장착", amount: 42000, facts: [["상품", "스트링 1개"], ["작업", "교체서비스 1건 · 매장 방문"]], reservation: { time: "12월 12일 (토) 오후 3:00", hold: false } },
  { type: "라켓 구매 및 스트링 교체서비스", name: "테니스 라켓 구매 및 장착", amount: 218000, facts: [["상품", "라켓 1자루 · 스트링 1개"], ["작업", "장착 후 택배 배송"]] },
  { type: "라켓 대여", name: "테니스 라켓 7일 대여", amount: 48000, facts: [["대여", "라켓 1자루 · 7일"], ["수령 방식", "매장 수령"]], reservation: { time: "12월 12일 (토) 오후 4:00", hold: false } },
  { type: "패키지 구매", name: "스트링 교체 5회권", amount: 115000, facts: [["이용 횟수", "스트링 교체 5회"], ["이용 방법", "마이페이지에서 이용권 확인"]] },
  { type: "개인결제", name: "맞춤 작업 결제", amount: 35000, facts: [["결제 항목", "맞춤 작업 1건"], ["작업 일정", "결제 후 별도 안내"]] },
];

const screens = [
  ["resume", "신청·주문"], ["result", "결제 결과"], ["list", "마이페이지 목록"],
  ["detail", "마이페이지 상세"], ["adminList", "관리자 목록"], ["adminDetail", "관리자 상세"],
] as const;

const filters: [Filter, string][] = [
  ["work", "정상 업무"], ["temporary", "진행 가능한 임시 신청"], ["review", "승인 확인 필요"],
  ["transfer", "입금 대기"], ["ended", "종료된 신청"],
];

const fixtureId = "PAY-1048";
const initial: Transaction[] = [
  { ...offers[0], id: fixtureId, method: "card", status: "interrupted", minutes: 18 },
  { ...offers[5], id: "PAY-1047", method: "card", status: "paid", minutes: 0 },
  { ...offers[4], id: "PAY-1046", method: "card", status: "checking", minutes: 8 },
  { ...offers[1], id: "PAY-1045", method: "bank", status: "transfer", minutes: 0 },
  { ...offers[2], id: "PAY-1044", method: "card", status: "expired", minutes: 0 },
];
const money = (amount: number) => `${amount.toLocaleString("ko-KR")}원`;
const surface = "rounded-2xl border border-border bg-card";
const detailGrid = "grid gap-5 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start";
const actionRow = "flex flex-col gap-2 bp-sm:flex-row bp-sm:flex-wrap bp-sm:justify-end [&_button]:min-h-11";
const selectStyle = "min-h-10 w-full rounded-lg border border-border bg-background px-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const methodLabel = (row: Transaction) => row.method === "bank" ? "무통장입금" : "카드 / 간편결제";
const scenarioStatuses = (row: Transaction): Status[] => row.method === "bank"
  ? ["transfer", "paid"]
  : (Object.keys(states) as Status[]).filter((status) => status !== "transfer");
const canPay = (row: Transaction) => row.method === "card" && row.minutes > 0 && ["waiting", "interrupted", "failed"].includes(row.status);
const category = (row: Transaction): Filter => {
  if (row.status === "paid") return "work";
  if (row.status === "transfer") return "transfer";
  if (row.status === "expired" || row.status === "abandoned") return "ended";
  return canPay(row) ? "temporary" : "review";
};
const amountLabel = (row: Transaction) => row.status === "paid" ? "결제 금액" : "결제 예정 금액";

function StateBadge({ status }: { status: Status }) {
  return <Badge variant={states[status].tone}>{states[status].label}</Badge>;
}

function Facts({ items }: { items: [string, string][] }) {
  return (
    <dl className="divide-y divide-border text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="grid grid-cols-[minmax(4rem,0.38fr)_minmax(0,1fr)] gap-3 py-3">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="break-words font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TransactionFacts({ row }: { row: Transaction }) {
  const reservationLabel = row.status === "paid" ? "예약 일시" : "예약 예정 일시";
  const reservationState = row.status === "paid"
    ? "예약 확정"
    : category(row) === "ended"
      ? "종료된 신청 · 예약 미확정"
      : row.reservation?.hold
        ? "슬롯 임시 확보 · 예약 미확정"
        : "예약 미확정";
  return <Facts items={[
    ...row.facts,
    ...(row.reservation ? [[reservationLabel, row.reservation.time], ["예약 상태", reservationState]] as [string, string][] : []),
    ["결제수단", methodLabel(row)],
  ]} />;
}

function Clock({ row }: { row: Transaction }) {
  if (!canPay(row)) return null;
  return (
    <div className="rounded-xl bg-muted px-4 py-3 text-sm">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2"><Clock3 aria-hidden="true" className="size-4" /> 남은 결제 시간</span>
        <strong className="tabular-nums">{row.minutes}분</strong>
      </div>
      <progress aria-label="남은 결제 시간" className="mt-2 h-1.5 w-full accent-primary" max={30} value={row.minutes} />
    </div>
  );
}

function adminMessage(row: Transaction) {
  switch (category(row)) {
    case "work": return "주문 유형에 따라 예약·작업·배송·매출을 처리합니다.";
    case "temporary": return "예약 확정·작업·배송·매출 반영을 보류합니다.";
    case "review": return "PG 거래 내역에서 승인 여부를 대사하세요. 확인 전까지 작업·배송·매출을 보류합니다.";
    case "transfer": return "기존 입금 기한과 입금 확인 절차를 적용합니다.";
    case "ended": return "종료된 신청입니다. 예약·작업·배송·매출 대상에서 제외합니다.";
  }
}

function focusWhenVisible(
  resolve: () => HTMLElement | null,
  onFocused: () => void,
  immediate = false,
) {
  let frame = 0;
  let attempts = 0;
  const activeAtClose = immediate ? document.activeElement : null;

  function tryFocus() {
    if (attempts > 0 && immediate && document.activeElement !== document.body &&
        document.activeElement !== activeAtClose) return;
    const target = resolve();
    if (target?.isConnected && target.getClientRects().length && !target.closest("[hidden], [inert]")) {
      target.focus();
      if (document.activeElement === target) {
        onFocused();
        return;
      }
    }
    if (++attempts < 4) frame = requestAnimationFrame(tryFocus);
  }

  if (immediate) tryFocus();
  else frame = requestAnimationFrame(tryFocus);
  return () => cancelAnimationFrame(frame);
}

export default function PaymentLifecyclePreview() {
  const [rows, setRows] = useState(initial);
  const [screen, setScreen] = useState<Screen>("resume");
  const [selected, setSelected] = useState(fixtureId);
  const [scenario, setScenario] = useState(fixtureId);
  const [modal, setModal] = useState<Modal | null>(null);
  const [filter, setFilter] = useState<Filter | "all">("all");
  const [showEnded, setShowEnded] = useState(false);
  const [readError, setReadError] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftOffer, setDraftOffer] = useState(0);
  const [draftReservation, setDraftReservation] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnTarget = useRef("");
  const focusTarget = useRef("");
  const cancelDialogFocus = useRef<(() => void) | null>(null);
  const nextId = useRef(1049);
  const selectedRow = rows.find((row) => row.id === selected) ?? rows[0];
  const scenarioRow = rows.find((row) => row.id === scenario) ?? rows[0];
  const bankPaid = selectedRow.method === "bank" && selectedRow.status === "paid";
  const info = bankPaid ? {
    ...states.paid,
    heading: "입금이 확인됐어요",
    copy: "무통장입금이 확인됐어요. 주문 내역에서 접수 정보와 진행 상황을 확인할 수 있어요.",
  } : states[selectedRow.status];

  useEffect(() => {
    if (!focusTarget.current) return;
    return focusWhenVisible(() => document.getElementById(focusTarget.current) ?? heading.current, () => {
      focusTarget.current = "";
    });
  }, [screen, selected]);

  function navigate(next: Screen, id = selected, target = "preview-screen-heading") {
    cancelDialogFocus.current?.();
    focusTarget.current = target || "preview-screen-heading";
    if (next === screen && id === selected) {
      focusWhenVisible(() => document.getElementById(focusTarget.current) ?? heading.current, () => {
        focusTarget.current = "";
      });
      return;
    }
    setSelected(id);
    setScreen(next);
  }

  function update(id: string, patch: Partial<Omit<Transaction, "id">>) {
    setRows((previous) => previous.map((row) => row.id === id ? { ...row, ...patch } : row));
  }

  function chooseScenario(status: Status) {
    if (!scenarioStatuses(scenarioRow).includes(status)) return;
    const active = ["waiting", "interrupted", "failed"].includes(status);
    update(scenarioRow.id, {
      status,
      minutes: active ? scenarioRow.minutes || 18 : status === "checking" ? scenarioRow.minutes : 0,
    });
  }

  function changeTime(minutes: number) {
    if (!canPay(scenarioRow) && scenarioRow.status !== "checking") return;
    const status = minutes === 0 && scenarioRow.status !== "checking"
      ? scenarioRow.status === "failed" ? "expired" : "checking"
      : scenarioRow.status;
    update(scenarioRow.id, { status, minutes });
  }

  function showDetails(row: Transaction, admin: boolean, source: string) {
    returnTarget.current = source;
    navigate(admin ? "adminDetail" : "detail", row.id);
  }

  function openModal(next: Modal, button: HTMLButtonElement) {
    cancelDialogFocus.current?.();
    trigger.current = button;
    setModal(next);
  }

  function closeModal(nextScreen?: "result" | "new", commit?: () => void) {
    cancelDialogFocus.current?.();
    focusTarget.current = "";
    const previousTrigger = trigger.current;

    // Commit the portal removal and new heading in the closing input event.
    flushSync(() => {
      commit?.();
      if (nextScreen) setScreen(nextScreen);
      setModal(null);
    });

    cancelDialogFocus.current = focusWhenVisible(
      () => !nextScreen && previousTrigger?.isConnected ? previousTrigger : heading.current,
      () => {},
      true,
    );
  }

  function result(next: Status) {
    if (modal !== "payment" || !canPay(selectedRow)) return;
    closeModal("result", () => {
      update(selected, { status: next, minutes: next === "paid" ? 0 : selectedRow.minutes });
    });
  }

  function submitNew() {
    const offer = offers[draftOffer];
    if (!draftName.trim() || (offer.reservation && !draftReservation)) return;
    const id = `PAY-${nextId.current++}`;
    setRows((previous) => [...previous, {
      ...offer, name: draftName.trim(), id, method: "card", status: "waiting", minutes: 30,
      reservation: offer.reservation ? { time: draftReservation.replace("T", " "), hold: false } : undefined,
    }]);
    setScenario(id);
    navigate("resume", id);
  }

  function headingFor(text: string) {
    return <h2 ref={heading} id="preview-screen-heading" tabIndex={-1} className="break-words text-2xl font-semibold tracking-tight bp-sm:text-3xl">{text}</h2>;
  }

  const actions = (
    <div className={actionRow}>
      {canPay(selectedRow) && <>
        <Button variant="outline" className="text-destructive hover:border-destructive/70 hover:bg-card dark:border-destructive/70 dark:text-foreground dark:hover:bg-destructive/10" onClick={(event) => openModal("cancel", event.currentTarget)}>신청 취소</Button>
        {screen === "resume" && <Button variant="outline" onClick={(event) => openModal("start", event.currentTarget)}>새로 신청하기</Button>}
        <Button variant="highlight" onClick={(event) => openModal("payment", event.currentTarget)}>카드 결제 이어가기 <ArrowRight /></Button>
      </>}
      {category(selectedRow) === "ended" && <Button variant="highlight" onClick={(event) => openModal("start", event.currentTarget)}>새로 신청하기 <ArrowRight /></Button>}
      {screen === "result" && !canPay(selectedRow) && category(selectedRow) !== "ended" &&
        <Button onClick={() => showDetails(selectedRow, false, "")}>내역 확인 <ArrowRight /></Button>}
    </div>
  );

  function rowList(members: Transaction[], admin = false) {
    return <ul className="divide-y divide-border">
      {members.map((row) => {
        const id = `preview-${admin ? "admin" : "customer"}-${row.id}`;
        return (
          <li key={row.id} className="grid gap-3 py-3 bp-md:grid-cols-[minmax(0,1fr)_minmax(9rem,auto)_auto] bp-md:items-center">
            <div className="min-w-0"><p className="break-words font-medium">{row.name}</p><p className="text-xs text-muted-foreground">{row.id} · {row.type} · {methodLabel(row)} · {amountLabel(row)} {money(row.amount)}</p></div>
            <div className="space-y-1">
              <StateBadge status={row.status} />
              {admin && <p className="max-w-xs text-xs text-muted-foreground">{adminMessage(row)}</p>}
              {!admin && canPay(row) && <p className="text-xs text-muted-foreground">남은 결제 시간 {row.minutes}분</p>}
            </div>
            <div className="flex flex-wrap gap-2 bp-md:justify-end">
              <Button id={id} variant="outline" aria-label={`${row.name} ${row.id} 상세`} onClick={() => showDetails(row, admin, id)}>상세</Button>
              {!admin && canPay(row) && <Button variant="highlight" onClick={(event) => { setSelected(row.id); openModal("payment", event.currentTarget); }}>결제 이어가기</Button>}
            </div>
          </li>
        );
      })}
    </ul>;
  }

  function readFailure() {
    return <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted p-4">
      <p className="text-sm">내역을 불러오지 못했어요. 다시 시도해 주세요.</p>
      <Button variant="outline" onClick={() => setReadError(false)}>다시 시도</Button>
    </div>;
  }

  function renderScreen(): ReactNode {
    switch (screen) {
      case "resume":
      case "detail":
      case "adminDetail": {
        const admin = screen === "adminDetail";
        return (
          <div className={detailGrid}>
            <Card className="space-y-4 p-5 bp-sm:p-7">
              <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{selectedRow.type}</Badge><StateBadge status={selectedRow.status} /></div>
              {headingFor(screen === "resume" ? info.heading : selectedRow.name)}
              <p className="text-sm text-muted-foreground">{selectedRow.id}</p>
              {screen === "resume" && <p className="text-sm leading-relaxed text-muted-foreground">{info.copy}</p>}
              <TransactionFacts row={selectedRow} />
              {admin && <div className="space-y-2 border-t border-border pt-4">
                <h3 className="font-semibold">확인 근거와 다음 조치</h3>
                <p className="text-sm leading-relaxed">{adminMessage(selectedRow)}</p>
                <p className="text-sm text-muted-foreground">{selectedRow.method === "bank" ? bankPaid ? "입금 및 내부 반영 확인 완료" : "입금 확인 대기" : selectedRow.status === "checking" ? "승인 응답 미확정 · 거래번호와 결제 예정 금액으로 대사" : selectedRow.status === "paid" ? "승인 및 내부 반영 확인 완료" : "확인된 카드 승인 없음"}</p>
              </div>}
            </Card>
            <aside className={`${surface} grid gap-4 p-5`} aria-label="결제 정보">
              <PriceSummary rows={[{ label: amountLabel(selectedRow), value: money(selectedRow.amount), emphasis: true }]} />
              {screen !== "resume" && !admin && <p className="text-sm leading-relaxed text-muted-foreground">{info.copy}</p>}
              <Clock row={selectedRow} />
              {admin ? <div className={actionRow}>
                <Button variant="outline" onClick={() => navigate("adminList", selected, returnTarget.current)}>목록으로</Button>
                <Button disabled={selectedRow.status !== "paid"} onClick={() => { setFilter("work"); navigate("adminList"); }}>정상 업무 목록 보기</Button>
              </div> : actions}
              {screen === "detail" && <Button variant="ghost" onClick={() => navigate("list", selected, returnTarget.current)}>목록으로</Button>}
            </aside>
          </div>
        );
      }
      case "result": {
        const Icon = info.icon;
        return (
          <section className={`${surface} mx-auto max-w-3xl space-y-4 p-5 bp-sm:p-7`}>
            <div className="flex items-start gap-3">
              <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-muted"><Icon aria-hidden="true" className="size-5" /></span>
              <div className="min-w-0">{headingFor(info.heading)}<p className="mt-2 text-sm leading-relaxed text-muted-foreground">{info.copy}</p></div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted px-4 py-3 text-sm">
              <span className="break-words">{selectedRow.name}</span><strong>{amountLabel(selectedRow)} {money(selectedRow.amount)}</strong>
            </div>
            <Clock row={selectedRow} />
            {actions}
          </section>
        );
      }
      case "list": {
        const work = rows.filter((row) => category(row) === "work");
        const pending = rows.filter(canPay);
        const review = rows.filter((row) => category(row) === "review");
        const transfers = rows.filter((row) => category(row) === "transfer");
        const ended = rows.filter((row) => category(row) === "ended");
        return (
          <section className={`${surface} space-y-5 p-5 bp-sm:p-7`}>
            {headingFor("주문 및 신청 내역")}
            {readError ? readFailure() : <>
              <section><h3 className="font-semibold">정상 주문</h3>{work.length ? rowList(work) : <p className="mt-2 text-sm text-muted-foreground">접수된 주문이 없어요.</p>}</section>
              {pending.length > 0 && <section><h3 className="font-semibold">결제 대기 <Badge variant="secondary">{pending.length}건</Badge></h3>{rowList(pending)}</section>}
              {review.length > 0 && <section><h3 className="font-semibold">확인할 결제</h3>{rowList(review)}</section>}
              {transfers.length > 0 && <section><h3 className="font-semibold">입금 대기</h3>{rowList(transfers)}</section>}
              <div>
                <Button variant="outline" aria-expanded={showEnded} aria-controls="preview-ended" onClick={() => setShowEnded(!showEnded)}>{showEnded ? "종료된 신청 숨기기" : "종료된 신청 보기"}</Button>
                <div id="preview-ended" hidden={!showEnded}>{ended.length ? rowList(ended) : <p className="mt-3 text-sm text-muted-foreground">종료된 신청이 없어요.</p>}</div>
              </div>
            </>}
          </section>
        );
      }
      case "adminList": {
        const visible = rows.filter((row) => filter === "all" || category(row) === filter);
        return (
          <section className={`${surface} space-y-4 p-5 bp-sm:p-7`}>
            {headingFor("주문 및 신청 관리")}
            {readError ? readFailure() : <>
              <div className="flex flex-wrap gap-2" aria-label="주문 상태 필터">
                {([["all", "전체"], ...filters] as const).map(([id, label]) => (
                  <Button key={id} variant={filter === id ? "default" : "outline"} aria-pressed={filter === id} onClick={() => setFilter(id)}>
                    {label} {id === "all" ? rows.length : rows.filter((row) => category(row) === id).length}
                  </Button>
                ))}
              </div>
              {visible.length ? rowList(visible, true) : <p className="py-3 text-sm text-muted-foreground">이 상태에 해당하는 거래가 없습니다.</p>}
            </>}
          </section>
        );
      }
      case "new":
        return (
          <section className={`${surface} mx-auto max-w-3xl space-y-4 p-5 bp-sm:p-7`}>
            {headingFor("새 신청 정보 입력")}
            <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); submitNew(); }}>
              <label className="grid gap-1.5 text-sm font-medium">주문 유형
                <select className={selectStyle} value={draftOffer} onChange={(event) => setDraftOffer(Number(event.target.value))}>
                  {offers.map((offer, index) => <option key={offer.type} value={index}>{offer.type}</option>)}
                </select>
              </label>
              <label className="grid gap-1.5 text-sm font-medium">신청 이름
                <input className={selectStyle} required value={draftName} onChange={(event) => setDraftName(event.target.value)} />
              </label>
              {offers[draftOffer].reservation && <label className="grid gap-1.5 text-sm font-medium">예약 예정 일시
                <input className={selectStyle} type="datetime-local" required value={draftReservation} onChange={(event) => setDraftReservation(event.target.value)} />
              </label>}
              <div className={actionRow}><Button type="button" variant="outline" onClick={() => navigate("list")}>목록으로</Button><Button type="submit" variant="highlight" disabled={!draftName.trim()}>신청 정보 저장</Button></div>
            </form>
          </section>
        );
    }
  }

  return (
    <section aria-labelledby="preview-title" className="bg-muted/35 text-foreground">
      <div className="mx-auto max-w-7xl px-4 py-5 bp-sm:px-8 bp-sm:py-7">
        <h1 id="preview-title" className="text-2xl font-semibold tracking-tight">주문·결제 디자인 시안</h1>
        <details className={`${surface} my-4 px-4 py-2`} open>
          <summary className="cursor-pointer rounded text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">가상 거래 설정</summary>
          <div className="mt-2 grid gap-2 bp-sm:grid-cols-2 lg:grid-cols-5">
            <label className="grid gap-1 text-xs font-medium">시나리오 거래
              <select className={selectStyle} value={scenario} onChange={(event) => { setScenario(event.target.value); setSelected(event.target.value); }}>
                {rows.map((row) => <option key={row.id} value={row.id}>{row.id} · {row.type}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-xs font-medium">선택 거래 유형
              <select className={selectStyle} value={scenarioRow.type} onChange={(event) => {
                const offer = offers.find((item) => item.type === event.target.value);
                if (offer) update(scenarioRow.id, { ...offer, reservation: offer.reservation });
                setSelected(scenarioRow.id);
              }}>
                {offers.map((offer) => <option key={offer.type}>{offer.type}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-xs font-medium">선택 거래 상태 재현
              <select className={selectStyle} value={scenarioRow.status} onChange={(event) => { chooseScenario(event.target.value as Status); setSelected(scenarioRow.id); }}>
                {scenarioStatuses(scenarioRow).map((status) => <option key={status} value={status}>{states[status].label}{status === "expired" ? " · 미승인 확인" : ""}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-xs font-medium">가상 시간 · {scenarioRow.minutes}분 / 30분
              <input type="range" className="min-h-10 w-full accent-primary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-45" min={0} max={30} value={scenarioRow.minutes} disabled={!canPay(scenarioRow) && scenarioRow.status !== "checking"} onChange={(event) => changeTime(Number(event.target.value))} />
            </label>
            <label className="flex items-center gap-2 self-end pb-2 text-xs font-medium"><input type="checkbox" className="accent-primary focus-visible:ring-2 focus-visible:ring-ring" checked={readError} onChange={(event) => setReadError(event.target.checked)} /> 목록 조회 오류 재현</label>
          </div>
        </details>
        <Tabs value={screen} onValueChange={(value) => { cancelDialogFocus.current?.(); returnTarget.current = ""; focusTarget.current = ""; setScreen(value as Screen); }}>
          <TabsList aria-label="비교할 화면" className="grid h-auto w-full grid-cols-2 gap-1 bp-sm:grid-cols-3 lg:grid-cols-6">
            {screens.map(([value, label]) => <TabsTrigger className="min-h-10 whitespace-normal" key={value} value={value}>{label}</TabsTrigger>)}
          </TabsList>
          {screens.map(([value]) => (
            <TabsContent key={value} value={value} forceMount className="data-[state=inactive]:hidden">{screen === value && renderScreen()}</TabsContent>
          ))}
        </Tabs>
        {screen === "new" && <div className="mt-2">{renderScreen()}</div>}
      </div>
      {modal !== null && (
        <div onClickCapture={(event) => {
          if (event.button !== 0 || event.ctrlKey ||
              !(event.target instanceof Element) || !event.target.matches('[data-slot="dialog-overlay"]')) return;
          event.preventDefault();
          event.stopPropagation();
          closeModal();
        }}>
          <Dialog open onOpenChange={(open) => { if (!open) closeModal(); }}>
            <DialogContent
              onCloseAutoFocus={(event) => event.preventDefault()}
              onPointerDownOutside={(event) => {
                // Keep the overlay mounted until click so the input cannot reach the page beneath it.
                event.preventDefault();
                const pointer = event.detail.originalEvent;
                if (pointer.pointerType !== "touch" && pointer.button === 0 && !pointer.ctrlKey &&
                    pointer.target instanceof Element && pointer.target.matches('[data-slot="dialog-overlay"]')) {
                  pointer.preventDefault();
                }
              }}
            >
              <DialogHeader>
                <DialogTitle>{modal === "payment" ? "가상 카드 결제" : modal === "start" ? "새로 신청할까요?" : "이 신청을 취소할까요?"}</DialogTitle>
                <DialogDescription>
                  {modal === "payment" ? `${selectedRow.type} · ${selectedRow.name} · 결제 예정 금액 ${money(selectedRow.amount)} · 남은 결제 시간 ${selectedRow.minutes}분`
                    : modal === "start" ? "새 신청에서는 상품과 예약 가능 시간을 다시 확인합니다. 기존 미결제 신청은 종료합니다."
                      : "신청을 취소하면 이 신청의 결제를 이어갈 수 없어요."}
                </DialogDescription>
              </DialogHeader>
              {modal === "payment" ? <div className="grid grid-cols-1 gap-2 bp-sm:grid-cols-2">
                <Button variant="outline" onClick={() => result("interrupted")}>결제 중단</Button>
                <Button variant="outline" onClick={() => result("failed")}>미승인 확인</Button>
                <Button variant="outline" onClick={() => result("checking")}>승인 결과 미확정</Button>
                <Button variant="highlight" onClick={() => result("paid")}>결제 성공</Button>
              </div> : <DialogFooter>
                <Button variant="outline" onClick={() => closeModal()}>돌아가기</Button>
                <Button variant={modal === "cancel" ? "destructive" : "default"}
                  className={modal === "cancel" ? "hover:bg-destructive hover:shadow-md dark:border dark:border-destructive/70 dark:bg-destructive/20 dark:text-foreground dark:hover:bg-destructive/30 dark:hover:shadow-sm" : undefined}
                  onClick={() => {
                  if (modal === "start" && (canPay(selectedRow) || category(selectedRow) === "ended")) {
                    closeModal("new", () => {
                      if (canPay(selectedRow)) update(selected, { status: "abandoned", minutes: 0 });
                      setDraftName("");
                      setDraftReservation("");
                      setDraftOffer(Math.max(0, offers.findIndex((offer) => offer.type === selectedRow.type)));
                    });
                  } else if (modal === "cancel" && canPay(selectedRow)) {
                    closeModal("result", () => update(selected, { status: "abandoned", minutes: 0 }));
                  } else {
                    closeModal();
                  }
                }}>{modal === "start" ? "새 입력 시작" : "신청 취소"}</Button>
              </DialogFooter>}
            </DialogContent>
          </Dialog>
        </div>
      )}
    </section>
  );
}
