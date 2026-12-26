// 관리자 공용 타이포 토큰
// 관리자 공통 화면의 제목, 본문, 목록 밀도를 정의합니다.

export const adminTypography = {
  pageTitle: "break-keep [overflow-wrap:anywhere] text-2xl leading-tight admin-sm:text-[29px] font-semibold tracking-tight text-foreground",
  sectionTitle: "break-keep [overflow-wrap:anywhere] text-[17px] leading-snug font-semibold tracking-tight text-foreground",
  panelTitle: "text-[15px] font-semibold tracking-normal text-foreground",
  panelTitleCompact: "text-[13px] font-semibold tracking-normal text-foreground/85",
  body: "text-[15px] leading-relaxed [overflow-wrap:anywhere] text-foreground",
  bodyStrong: "text-[15px] font-medium tracking-normal text-foreground",
  meta: "text-[13px] leading-relaxed text-muted-foreground",
  metaMuted: "text-[13px] leading-relaxed text-muted-foreground",
  caption: "text-[13px] leading-snug text-muted-foreground",
  tableHeader: "text-[13px] font-semibold leading-snug text-foreground",
  tablePrimary: "text-[15px] font-medium leading-relaxed text-foreground",
  tableSecondary: "text-[13px] leading-relaxed text-muted-foreground",
  numeric: "text-[15px] font-medium tabular-nums text-foreground",
  money: "text-[15px] font-semibold tabular-nums text-foreground",
  date: "text-[13px] tabular-nums text-foreground/80",
  kpiValue: "text-[27px] leading-tight admin-sm:text-[29px] admin-lg:text-[34px] font-bold tabular-nums tracking-tight text-foreground",
  kpiValueCompact: "text-[30px] leading-tight font-bold tabular-nums tracking-tight text-foreground",
  actionLabel: "text-[15px] font-semibold",
  caution: "text-[13px] font-medium text-primary",
  warning: "text-[13px] font-medium text-warning",

  // 공용 컴포넌트 전용 토큰 (badge / row / panel / sidebar)
  badgeLabel: "gap-1 text-xs leading-snug",
  rowMeta: "text-[13px] text-foreground/80",
  panelMeta: "text-[13px] text-foreground/80",
  sidebarSection: "text-[13px] font-semibold uppercase tracking-widest text-foreground/80",
  sidebarCount: "text-[13px] font-medium",
  sidebarFooter: "text-[13px] text-foreground/80",
} as const;

export const adminSurface = {
  card: "rounded-xl border border-border bg-card",
  cardMuted: "rounded-xl border border-border bg-muted/20",
  filterCard: "rounded-xl border border-border/70 bg-card p-4",
  tableCard: "overflow-hidden rounded-xl border border-border bg-card",
  tableHeader: "bg-muted/40",
  detailCard: "rounded-xl border border-border bg-card",
  detailHeader: "border-b border-border/70 px-[19px] py-[17px]",
  detailContent: "space-y-4 px-[19px] py-[18px]",
  fieldPanel: "rounded-lg bg-muted/45 p-3",
  fieldPanelMuted: "rounded-lg bg-muted/60 p-3",
  highlightPanel: "rounded-lg border border-primary/20 bg-primary/[0.03] p-3",
  tableRow:
    "group border-b border-border transition-colors hover:bg-muted/25 data-[state=selected]:bg-muted/50",
  tableCell: "px-4 py-3 align-middle text-[15px]",
  tablePrimaryText: "text-[15px] font-medium leading-relaxed text-foreground",
  tableSecondaryText: "text-[13px] leading-relaxed text-muted-foreground",
  nextAction: "rounded-xl border border-primary/20 bg-primary/[0.03]",
  statusGrid: "grid grid-cols-4 gap-2",
  stickyToolbar:
    "rounded-xl border border-border bg-card/95 supports-[backdrop-filter]:bg-card/95",
  kpiCard:
    "rounded-xl border border-border bg-card p-4 transition-colors hover:border-foreground/30",
} as const;
