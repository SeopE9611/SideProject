"use client";

import { useRef, useState, type ReactNode } from "react";
import { useTheme } from "next-themes";
import {
  ArrowRight, CalendarDays, Check, Clock3, CreditCard, FileText,
  Hourglass, LayoutList, LockKeyhole, Moon, RotateCcw, ShieldAlert, Sun, X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PriceSummary } from "@/components/public/PriceSummary";
import { ResultState } from "@/components/public/ResultState";

type Status = "waiting" | "paid" | "interrupted" | "failed" | "checking" | "expired" | "abandoned" | "transfer";
const statusInfo = {
  waiting: { label: "결제 대기", title: "카드 결제를 이어갈 수 있어요", copy: "입력한 정보가 저장되어 있어요. 남은 결제 시간 안에 이어가세요.", tone: "brand", result: "info", icon: CreditCard },
  paid: { label: "결제 완료", title: "결제가 완료됐어요", copy: "주문이 접수됐어요. 내역에서 접수 정보와 진행 상황을 확인할 수 있어요.", tone: "success", result: "success", icon: Check },
  interrupted: { label: "결제 중단", title: "결제 화면이 닫혔어요", copy: "입력한 정보는 저장되어 있어요. 결제할 수 있는 시간이 남아 있다면 이어갈 수 있어요.", tone: "neutral", result: "info", icon: CreditCard },
  failed: { label: "결제 실패", title: "결제가 승인되지 않았어요", copy: "승인되지 않은 것으로 확인됐어요. 결제 정보를 확인한 뒤 다시 시도할 수 있어요.", tone: "danger", result: "error", icon: X },
  checking: { label: "결제 결과 확인 중", title: "결제 결과를 확인하고 있어요", copy: "중복 결제를 막기 위해 결제를 다시 시도하지 마세요. 결과가 확인되면 주문 내역에 표시돼요.", tone: "warning", result: "warning", icon: ShieldAlert },
  expired: { label: "결제 만료", title: "결제 가능 시간이 지났어요", copy: "미승인이 확인되어 결제 대기 목록에서 제외됐어요. 새로 신청할 때 상품과 예약 가능 시간을 다시 확인해 주세요.", tone: "neutral", result: "info", icon: Hourglass },
  abandoned: { label: "신청 취소", title: "미결제 신청을 취소했어요", copy: "이 신청의 결제를 이어갈 수 없어요. 필요하면 새로 신청할 수 있어요.", tone: "neutral", result: "info", icon: X },
  transfer: { label: "입금 대기", title: "입금을 기다리고 있어요", copy: "입금 기한과 계좌 정보는 기존 주문 안내를 확인해 주세요.", tone: "brand", result: "info", icon: Clock3 },
} as const;

const offers = [
  { type: "단독 교체서비스", title: "라켓 스트링 교체", price: 28000, schedule: "12월 12일 (토) 오후 2:30 · 매장 방문", detail: "폴리 스트링 · 48 lbs" },
  { type: "상품 + 교체서비스", title: "스트링 구매 및 장착", price: 42000, schedule: "12월 12일 (토) 오후 3:00 · 매장 방문", detail: "스트링 1개 · 교체서비스 1건" },
  { type: "라켓 대여", title: "테니스 라켓 7일 대여", price: 48000, schedule: "12월 12일 (토) 오후 4:00 · 매장 수령", detail: "라켓 1자루 · 대여 7일" },
  { type: "패키지 구매", title: "스트링 교체 5회권", price: 115000, schedule: "결제 후 이용", detail: "교체서비스 5회" },
  { type: "개인결제", title: "맞춤 작업 결제", price: 35000, schedule: "결제 후 작업 일정 안내", detail: "맞춤 작업 1건" },
] as const;

const screens = [
  ["resume", "신청·주문"], ["result", "결제 결과"], ["list", "마이페이지 목록"],
  ["detail", "마이페이지 상세"], ["adminList", "관리자 목록"], ["adminDetail", "관리자 상세"],
] as const;
type Screen = (typeof screens)[number][0];

const statusKeys = Object.keys(statusInfo) as Status[];
const money = (amount: number) => `${amount.toLocaleString("ko-KR")}원`;
const panel = "rounded-2xl border border-border bg-card";
const title = "text-2xl font-semibold tracking-tight bp-sm:text-3xl";
const actionRow = "flex flex-col gap-2 bp-sm:flex-row bp-sm:justify-end [&_button]:min-h-11";

function StateBadge({ status }: { status: Status }) {
  return <Badge variant={statusInfo[status].tone}>{statusInfo[status].label}</Badge>;
}

function Facts({ items }: { items: [string, string][] }) {
  return (
    <dl className="divide-y divide-border text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="grid grid-cols-[5rem_minmax(0,1fr)] gap-3 py-3 bp-sm:grid-cols-[8rem_minmax(0,1fr)]">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="break-words font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function PaymentLifecyclePreview() {
  const [screen, setScreen] = useState<Screen>("resume");
  const [offerIndex, setOfferIndex] = useState(0);
  const [status, setStatus] = useState<Status>("interrupted");
  const [minutes, setMinutes] = useState(18);
  const [dialog, setDialog] = useState<"cancel" | "start" | null>(null);
  const [filter, setFilter] = useState("all");
  const dialogTrigger = useRef<HTMLButtonElement | null>(null);
  const previewHeading = useRef<HTMLHeadingElement | null>(null);
  const { setTheme } = useTheme();
  const offer = offers[offerIndex];
  const info = statusInfo[status];
  const StatusIcon = info.icon;
  const canContinue = status === "waiting" || status === "interrupted" || status === "failed";
  const canRestart = status === "expired" || status === "abandoned";
  const checking = status === "checking";
  const paid = status === "paid";
  const transfer = status === "transfer";
  const waitingCount = canContinue ? 1 : 0;

  function chooseStatus(next: Status) {
    setStatus(next);
    if (next === "expired" || next === "abandoned") setMinutes(0);
    else if (minutes === 0) setMinutes(18);
  }

  function openDetail() {
    setScreen("detail");
  }

  function nextPayment() {
    chooseStatus("checking");
    setScreen("result");
  }

  function openDialog(kind: "cancel" | "start", trigger: HTMLButtonElement) {
    dialogTrigger.current = trigger;
    setDialog(kind);
  }

  const actions = (
    <>
      {canContinue && <Button onClick={nextPayment} variant="highlight">카드 결제 이어가기 <ArrowRight /></Button>}
      {canRestart && <Button onClick={(event) => openDialog("start", event.currentTarget)} variant="highlight">새로 신청하기 <ArrowRight /></Button>}
      {(paid || checking || transfer) && screen !== "detail" && <Button onClick={openDetail}>내역 확인 <ArrowRight /></Button>}
      {canContinue && screen === "resume" && <Button variant="outline" onClick={(event) => openDialog("start", event.currentTarget)}>새로 신청하기</Button>}
      {canContinue && <Button variant="outline" onClick={(event) => openDialog("cancel", event.currentTarget)}>신청 취소</Button>}
    </>
  );

  const clock = canContinue && (
    <div className="rounded-xl bg-muted px-4 py-3">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="flex items-center gap-2"><Clock3 aria-hidden="true" className="size-4" /> 남은 결제 시간</span>
        <strong className="tabular-nums">{minutes}분</strong>
      </div>
      <progress aria-label="남은 결제 시간" className="mt-2 h-1.5 w-full accent-primary" max={30} value={minutes} />
    </div>
  );

  const notice = checking && (
    <div className="flex items-start gap-3 rounded-xl border border-warning/35 bg-warning/10 p-4">
      <LockKeyhole aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      <p className="text-sm leading-relaxed">승인 여부를 확인하는 동안 결제 다시 시도와 신청 취소가 제한돼요.</p>
    </div>
  );

  const record = (
    <Facts items={[
      ["신청 내용", offer.detail],
      ["예약·이용", offer.schedule],
      ["결제수단", transfer ? "무통장입금" : "카드 / 간편결제"],
      ["결제 상태", info.label],
    ]} />
  );

  const adminRestriction = checking
    ? "승인 여부 확인 전에는 작업 시작, 예약 확정, 배송 및 매출 반영을 보류합니다."
    : paid
      ? "정식 주문으로 전환됐습니다. 주문 유형에 따라 예약·작업·배송을 진행합니다."
      : transfer
        ? "기존 무통장입금 확인 절차에 따라 처리합니다."
        : "미결제 신청입니다. 예약 확정, 작업, 배송 및 매출 반영은 보류합니다.";

  const adminRows = [
    { id: "PAY-1048", type: offer.type, name: offer.title, status, price: offer.price },
    { id: "PAY-1047", type: "패키지 구매", name: "스트링 교체 5회권", status: "paid" as const, price: 115000 },
    { id: "PAY-1046", type: "라켓 대여", name: "테니스 라켓 7일 대여", status: "checking" as const, price: 48000 },
  ].filter((row) => filter === "all" ||
    (filter === "temporary" && row.status !== "paid" && row.status !== "checking" && row.status !== "transfer") ||
    (filter === "work" && row.status === "paid") || (filter === "review" && row.status === "checking"));

  function showAdminRecord(row: (typeof adminRows)[number]) {
    const entry = offers.findIndex((item) => item.type === row.type);
    if (entry >= 0) setOfferIndex(entry);
    chooseStatus(row.status);
    setScreen("adminDetail");
  }

  function renderScreen(): ReactNode {
    switch (screen) {
      case "resume":
        return (
          <div className="grid gap-5 min-[1024px]:grid-cols-[minmax(0,1fr)_19rem]">
            <Card className="flex flex-col gap-5 p-5 bp-sm:p-7">
              <StateBadge status={status} />
              <div><h2 className={title}>{info.title}</h2><p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">{info.copy}</p></div>
              {clock}
              {notice}
              <div className={actionRow}>{actions}</div>
            </Card>
            <aside className={`${panel} p-5`}>
              <h2 className="font-semibold">저장된 신청 정보</h2>
              {record}
              <PriceSummary rows={[{ label: "결제 금액", value: money(offer.price), emphasis: true }]} />
            </aside>
          </div>
        );
      case "result":
        return (
          <div className={panel}>
            <ResultState status={info.result} icon={<StatusIcon className="size-6" />} title={info.title} description={info.copy} actions={actions} className="px-5 py-8 bp-sm:py-10">
              <div className="grid gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted px-4 py-3 text-sm">
                  <span>{offer.title}</span><strong className="tabular-nums">{money(offer.price)}</strong>
                </div>
                {clock}{notice}
              </div>
            </ResultState>
          </div>
        );
      case "list":
        return (
          <div className="grid gap-5">
            <section className={`${panel} p-5 bp-sm:p-7`}>
              <div className="flex items-center justify-between gap-2"><h2 className="text-lg font-semibold">결제 대기</h2><Badge variant="secondary">{waitingCount}건</Badge></div>
              {canContinue ? (
                <div className="mt-4 grid items-center gap-4 border-t border-border pt-4 bp-md:grid-cols-[minmax(0,1fr)_minmax(10rem,1fr)_auto]">
                  <div><p className="font-medium">{offer.title}</p><p className="text-sm text-muted-foreground">{money(offer.price)} · {offer.type}</p></div>
                  {clock}
                  <Button variant="highlight" onClick={nextPayment}>결제 이어가기</Button>
                  <Button className="bp-md:justify-self-start" variant="ghost" onClick={openDetail}>신청 상세</Button>
                </div>
              ) : <p className="mt-3 text-sm text-muted-foreground">이어갈 수 있는 카드 결제가 없어요.</p>}
            </section>
            {(checking || transfer || canRestart) && (
              <section className={`${panel} p-5 bp-sm:p-7`}>
                <h2 className="text-lg font-semibold">{checking ? "확인할 결제" : transfer ? "입금 대기" : "종료된 신청"}</h2>
                <div className="mt-3 flex flex-wrap items-center gap-3"><StateBadge status={status} /><span className="text-sm">{offer.title}</span><Button variant="outline" onClick={openDetail}>상세 보기</Button></div>
              </section>
            )}
            <section className={`${panel} p-5 bp-sm:p-7`}>
              <h2 className="text-lg font-semibold">정상 주문</h2>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                <div><p className="font-medium">{paid ? offer.title : "스트링 교체 5회권"}</p><p className="text-sm text-muted-foreground">12월 10일 · {money(paid ? offer.price : 115000)}</p></div>
                <StateBadge status="paid" />
                <Button variant="outline" onClick={() => { if (!paid) setOfferIndex(3); chooseStatus("paid"); openDetail(); }}>주문 상세</Button>
              </div>
            </section>
          </div>
        );
      case "detail":
      case "adminDetail": {
        const admin = screen === "adminDetail";
        return (
          <div className="grid gap-5 min-[1024px]:grid-cols-[minmax(0,1fr)_19rem]">
            <section className={`${panel} p-5 bp-sm:p-7`}>
              <div className="flex flex-wrap items-center gap-3"><Badge variant="outline">{offer.type}</Badge><StateBadge status={status} /></div>
              <h2 className={`mt-3 ${title}`}>{offer.title}</h2>
              <div className="mt-5 flex items-center gap-2 text-sm font-semibold"><CalendarDays aria-hidden="true" className="size-4" /> 신청 및 예약 정보</div>
              {record}
              {admin && <>
                <h3 className="mt-4 font-semibold">업무 처리 기준</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{adminRestriction}</p>
                <Facts items={[["승인 근거", paid ? "승인 확인 완료" : checking ? "승인 미확정 · 확인 필요" : "확인된 카드 승인 없음"], ["다음 처리", paid ? "정상 업무 대상" : "결제 상태 확인 후 처리"]]} />
              </>}
            </section>
            <aside className={`${panel} grid content-start gap-4 p-5`}>
              <h2 className="font-semibold">결제 정보</h2>
              <PriceSummary rows={[{ label: "총 결제 금액", value: money(offer.price), emphasis: true }]} />
              <p className="text-sm leading-relaxed text-muted-foreground">{info.copy}</p>
              {clock}{notice}
              {admin ? (
                <div className="grid gap-2">
                  <Button variant="outline" onClick={() => setScreen("adminList")}>관리자 목록으로</Button>
                  <Button disabled={!paid} onClick={() => setScreen("adminList")} variant={paid ? "default" : "secondary"}>정상 업무 목록 보기</Button>
                </div>
              ) : <div className="grid gap-2 [&_button]:min-h-11">{actions}</div>}
            </aside>
          </div>
        );
      }
      case "adminList":
        return (
          <section className={`${panel} p-5 bp-sm:p-7`}>
            <h2 className={title}>주문 및 신청 관리</h2>
            <p className="mt-2 text-sm text-muted-foreground">결제 상태별로 처리할 주문과 확인할 거래를 구분합니다.</p>
            <div className="mt-5 flex flex-wrap gap-2" aria-label="관리 목록 필터">
              {[["all", "전체"], ["temporary", "임시 신청"], ["work", "정상 업무"], ["review", "승인 확인 필요"]].map(([value, label]) => (
                <Button key={value} variant={filter === value ? "default" : "outline"} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</Button>
              ))}
            </div>
            <div className="mt-5">
              <div aria-hidden="true" className="hidden grid-cols-[minmax(0,1.4fr)_1fr_1fr_auto] gap-3 bg-muted px-4 py-2 text-xs font-semibold text-muted-foreground bp-md:grid">
                <span>주문·신청</span><span>결제 상태</span><span>업무 대상</span><span>상세</span>
              </div>
              <ul className="divide-y divide-border">
                {adminRows.map((row) => (
                  <li key={row.id} className="grid gap-2 px-1 py-4 bp-md:grid-cols-[minmax(0,1.4fr)_1fr_1fr_auto] bp-md:items-center bp-md:gap-3 bp-md:px-4">
                    <div><p className="font-medium">{row.name}</p><p className="text-xs text-muted-foreground">{row.id} · {money(row.price)}</p></div>
                    <StateBadge status={row.status} />
                    <p className="text-sm text-muted-foreground">{row.status === "paid" ? "유형별 예약·작업·배송 / 매출" : row.status === "checking" ? "대사 전 업무·매출 보류" : row.status === "transfer" ? "기존 입금 확인 절차" : "예약·작업·배송·매출 제외"}</p>
                    <Button variant="outline" aria-label={`${row.name} ${row.id} 상세`} onClick={() => showAdminRecord(row)}>상세</Button>
                  </li>
                ))}
              </ul>
              {!adminRows.length && <p className="px-4 py-5 text-sm text-muted-foreground">이 필터에 해당하는 신청이 없습니다.</p>}
            </div>
          </section>
        );
    }
  }

  return (
    <main className="min-h-screen bg-muted/35 text-foreground">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-5 bp-sm:px-8">
          <div className="flex items-center gap-3">
            <span className="grid size-10 place-items-center rounded-xl bg-brand-highlight text-brand-highlight-foreground"><CreditCard aria-hidden="true" className="size-5" /></span>
            <div><p className="text-xs font-medium text-muted-foreground">도깨비테니스 디자인 검토</p><p className="mt-0.5 font-semibold">주문·결제 생명주기</p></div>
          </div>
          <div className="flex gap-1">
            <Button variant="outline" size="icon" aria-label="라이트 모드" onClick={() => setTheme("light")}><Sun /></Button>
            <Button variant="outline" size="icon" aria-label="다크 모드" onClick={() => setTheme("dark")}><Moon /></Button>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-7xl px-4 py-6 bp-sm:px-8 bp-sm:py-9">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div><h1 ref={previewHeading} tabIndex={-1} className="text-3xl font-semibold tracking-tight">결제 흐름 미리보기</h1><p className="mt-2 text-sm text-muted-foreground">유형과 상태를 선택해 화면을 비교하세요. 결제와 신청 조작은 가상 데이터에만 적용됩니다.</p></div>
          <Button variant="outline" onClick={() => { setOfferIndex(0); setStatus("interrupted"); setMinutes(18); setFilter("all"); setScreen("resume"); }}><RotateCcw /> 처음 상태</Button>
        </div>
        <section aria-label="시안 설정" className={`${panel} mb-5 p-4`}>
          <div className="grid gap-3 bp-sm:grid-cols-2 bp-lg:grid-cols-[1fr_1fr_1.1fr]">
            <label className="grid gap-1.5 text-sm font-medium">주문 유형
              <select className="min-h-11 rounded-lg border border-border bg-background px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={offerIndex} onChange={(e) => setOfferIndex(Number(e.target.value))}>
                {offers.map((item, index) => <option key={item.type} value={index}>{item.type}</option>)}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm font-medium">결제 상태
              <select className="min-h-11 rounded-lg border border-border bg-background px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={status} onChange={(e) => chooseStatus(e.target.value as Status)}>
                {statusKeys.map((key) => <option key={key} value={key}>{statusInfo[key].label}</option>)}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm font-medium">가상 타이머 · {minutes}분 / 30분
              <input className="min-h-11 w-full accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40" type="range" min={0} max={30} value={minutes} disabled={!canContinue} onChange={(e) => { const value = Number(e.target.value); setMinutes(value); if (value === 0) chooseStatus("expired"); }} />
            </label>
          </div>
        </section>
        <Tabs value={screen} onValueChange={(value) => setScreen(value as Screen)}>
          <TabsList aria-label="비교할 화면" className="mb-3 grid h-auto w-full grid-cols-2 gap-1 bp-sm:grid-cols-3 bp-lg:grid-cols-6">
            {screens.map(([value, label]) => <TabsTrigger className="min-h-11" key={value} value={value}>{value.startsWith("admin") ? <LayoutList aria-hidden="true" className="mr-1.5 size-4" /> : <FileText aria-hidden="true" className="mr-1.5 size-4" />}{label}</TabsTrigger>)}
          </TabsList>
          {screens.map(([value]) => <TabsContent key={value} value={value}>{screen === value && renderScreen()}</TabsContent>)}
        </Tabs>
      </div>
      <Dialog open={dialog !== null} onOpenChange={(open) => { if (!open) setDialog(null); }}>
        <DialogContent onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (dialogTrigger.current?.isConnected) dialogTrigger.current.focus();
          else previewHeading.current?.focus();
        }}>
          <DialogHeader>
            <DialogTitle>{dialog === "start" ? "새로 신청할까요?" : "이 신청을 취소할까요?"}</DialogTitle>
            <DialogDescription>{dialog === "start" ? canContinue ? "기존 미결제 신청을 종료한 뒤 상품과 예약 가능 시간을 다시 확인합니다." : "새 신청에서는 상품과 예약 가능 시간을 다시 확인합니다." : "신청을 취소하면 이 신청의 결제를 이어갈 수 없어요."}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>돌아가기</Button>
            <Button variant={dialog === "cancel" ? "destructive" : "default"} onClick={() => {
              if (dialog === "start") { chooseStatus("waiting"); setMinutes(30); setScreen("resume"); }
              if (dialog === "cancel" && canContinue) { chooseStatus("abandoned"); setScreen("result"); }
              setDialog(null);
            }}>{dialog === "start" ? "새로 신청하기" : "신청 취소"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}
