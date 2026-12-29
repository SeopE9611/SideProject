"use client";

import OfflineRecordPaymentEditor from "./OfflineRecordPaymentEditor";
import AdminConfirmDialog from "@/components/admin/AdminConfirmDialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useSearchParams } from "next/navigation";
import { nextWork, workConflict } from "@/lib/offline/work";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import {
  changeSelection, selectionChanged, type DeleteTarget,
  kinds as KIND_LABELS, statuses as RECORD_STATUS_LABELS, payments as PAYMENT_STATUS_LABELS,
  methods as PAYMENT_METHOD_LABELS, tasks, views, offlineQuery, readOfflineQuery, type View,
} from "./offlineWork";
import { adminTypography } from "@/components/admin/admin-typography";
import { AdminSemanticBadge as Badge } from "@/components/admin/AdminSemanticBadge";
import AsyncState from "@/components/system/AsyncState";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { FormattedNumberInput } from "@/components/ui/formatted-number-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AdminFetchError, adminMutator } from "@/lib/admin/adminFetcher";
import {
  getKstMonthRange,
  getKstTodayRange,
  parseKstYmdBoundary,
  toKstYmd,
} from "@/lib/date/kst";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import { maskPhone } from "@/lib/offline/normalizers";
import { cn } from "@/lib/utils";
import type {
  OfflineCustomerDto,
  OfflinePaymentMethod,
  OfflineRevenueSummary,
} from "@/types/admin/offline";
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  CreditCard,
  ExternalLink,
  Mail,
  Phone,
  Plus,
  RotateCcw,
  Search,
  Store,
  Trash2,
  User,
  UserPlus,
  Wrench,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";

type SelectedCustomer =
  | {
      source: "offline";
      offlineCustomerId: string;
      userId?: string | null;
      name: string;
      phone: string;
      email?: string | null;
    }
  | {
      source: "online";
      userId: string;
      name: string;
      phone: string;
      email?: string | null;
      offlineCustomerId?: string | null;
    };

type OfflineWorkLineForm = {
  id: string;
  racketName: string;
  mainStringName: string;
  crossStringName: string;
  tensionMain: string;
  tensionCross: string;
  amount: number;
  note: string;
  stringProductId?: string;
  mountingFee?: string | number;
};

const INITIAL_WORK_LINE: OfflineWorkLineForm = {
  id: "line-1",
  racketName: "",
  mainStringName: "",
  crossStringName: "",
  tensionMain: "",
  tensionCross: "",
  amount: 0,
  note: "",
};

function createWorkLine(index: number): OfflineWorkLineForm {
  return {
    id: `line-${Date.now()}-${index}`,
    racketName: "",
    mainStringName: "",
    crossStringName: "",
    tensionMain: "",
    tensionCross: "",
    amount: 0,
    note: "",
  };
}

const RECORDS_LIMIT = 20;
const EMPTY_RECORD_FILTERS = {
  from: "",
  to: "",
  name: "",
  phone: "",
  kind: "",
  status: "",
  paymentStatus: "",
  paymentMethod: "",
};

function toDateInputValue(value: string | Date | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return toKstYmd(date);
}

function formatCurrency(value: number | null | undefined): string {
  return `${Number(value ?? 0).toLocaleString("ko-KR")}원`;
}

function reception(value?: string) {
  if (!value || !toDateInputValue(value)) return "일시 미상";
  const date = new Date(value);
  const time = date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Seoul" });
  return toKstYmd(date) === toKstYmd() ? time : toKstYmd(date) + " " + time;
}

function buildSummaryRangePreset(preset: "today" | "month") {
  return preset === "today" ? getKstTodayRange() : getKstMonthRange();
}

function methodLabel(method: OfflinePaymentMethod): string {
  return PAYMENT_METHOD_LABELS[method] ?? "기타";
}

function formatLineSummary(
  lines?: Array<{
    racketName?: string;
    stringName?: string;
    mainStringName?: string;
    crossStringName?: string;
    tensionMain?: string;
    tensionCross?: string;
  }>,
): string {
  if (!Array.isArray(lines) || lines.length === 0) return "작업 내용 미입력";

  const summary = lines
    .map((line, index) => {
      const main = String(line.tensionMain ?? "").trim();
      const cross = String(line.tensionCross ?? "").trim();
      const tension = main || cross ? `${main || "-"}/${cross || "-"}` : "";

      const mainString = String(line.mainStringName || line.stringName || "").trim();
      const crossString = String(line.crossStringName || "").trim();

      const stringSummary =
        mainString && crossString && mainString !== crossString
          ? `메인 ${mainString} / 크로스 ${crossString}`
          : mainString
            ? `스트링 ${mainString}`
            : "";

      return [
        lines.length > 1 ? `라켓 ${index + 1}` : "",
        String(line.racketName ?? "").trim(),
        stringSummary,
        tension,
      ]
        .filter(Boolean)
        .join(" · ");
    })
    .filter(Boolean)
    .join(", ");

  return summary || "작업 내용 미입력";
}

function sumLineAmounts(lines?: Array<{ amount?: number | string | null }>): number {
  if (!Array.isArray(lines)) return 0;

  return lines.reduce((total, line) => {
    const amount = Number(line.amount ?? 0);

    // 숫자로 변환 불가능한 값은 합계에서 제외합니다.
    if (!Number.isFinite(amount)) return total;

    return total + amount;
  }, 0);
}

// Section Header Component
function SectionHeader({
  icon: Icon,
  title,
  description,
}: {
  icon: React.ElementType;
  title: string;
  description?: string;
}) {
  return (
    <div className="flex items-center gap-3 pb-4 border-b border-border/50">
      <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <Icon className="h-4 w-4" />
      </div>
      <div>
        <h3 className={adminTypography.sectionTitle}>{title}</h3>
        {description && <p className={adminTypography.metaMuted}>{description}</p>}
      </div>
    </div>
  );
}

// Form Field Component
function FormField({
  label,
  htmlFor,
  children,
  hint,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className={adminTypography.bodyStrong}>
        {label}
      </Label>
      {children}
      {hint && <p className={adminTypography.caption}>{hint}</p>}
    </div>
  );
}

// Custom Select Component
function Select({
  id,
  value,
  onChange,
  children,
  className,
}: {
  id?: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <select
      id={id}
      value={value}
      onChange={onChange}
      className={cn(
        "h-10 w-full rounded-lg border border-input bg-background px-3",
        adminTypography.body,
        "transition-colors focus:outline-none focus:ring-2 focus:ring-ring/20 focus:border-ring",
        "hover:border-ring/50",
        className,
      )}
    >
      {children}
    </select>
  );
}

// Status Badge Component
function StatusBadge({ status, type }: { status: string; type: "record" | "payment" }) {
  const tones = {
    record: {
      received: "info",
      in_progress: "warning",
      completed: "success",
      picked_up: "brand",
      canceled: "danger",
    },
    payment: {
      pending: "warning",
      paid: "success",
      refunded: "danger",
    },
  } as const;

  const labels = type === "record" ? RECORD_STATUS_LABELS : PAYMENT_STATUS_LABELS;
  const toneMap = tones[type] as Record<
    string,
    "info" | "warning" | "success" | "brand" | "danger"
  >;
  const tone = toneMap[status] || "neutral";

  return (
    <Badge tone={tone}>
      {labels[status as keyof typeof labels] ?? status}
    </Badge>
  );
}

// Message Component
function Message({
  type,
  children,
}: {
  type: "success" | "error" | "info";
  children: React.ReactNode;
}) {
  const styles = {
    success: "bg-success/10 text-success dark:text-success border-success/20",
    error: "bg-destructive/10 text-destructive border-destructive/20",
    info: "bg-primary/5 text-foreground border-border",
  };
  const icons = {
    success: Check,
    error: AlertCircle,
    info: AlertCircle,
  };
  const Icon = icons[type];

  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-lg border px-3 py-2",
        adminTypography.body,
        styles[type],
      )}
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

const initialForm = {
  kind: "stringing",
  status: "received",

  // 여러 라켓 작업을 담는 배열입니다.
  lines: [INITIAL_WORK_LINE],

  // 전체 작업 메모입니다. 라켓별 메모는 line.note에 따로 저장합니다.
  memo: "",

  // 전체 결제금액입니다. 라켓별 금액 합계와 다를 수도 있으므로 분리 유지합니다.
  amount: 0,
  method: "cash",
  payStatus: "pending",
  paidDate: "",
};

export default function OfflineAdminClient({ readOnly }: { readOnly: boolean }) {
  const [query, setQuery] = useState({ name: "", phone: "", email: "" });
  const [submittedQuery, setSubmittedQuery] = useState<{
    name: string;
    phone: string;
    email: string;
  } | null>(null);
  const [selected, setSelected] = useState<SelectedCustomer | null>(null);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [registerMessage, setRegisterMessage] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveMessageType, setSaveMessageType] = useState<"success" | "error" | null>(null);
  const [moneyBusy, setMoneyBusy] = useState(false);
  const [editingRecord, setEditingRecord] = useState<any | null>(null);
  const canEditPendingPayment = editingRecord?.payment?.status === "pending" &&
    !editingRecord.paymentAccounting && !editingRecord.paymentExcluded;
  const [editForm, setEditForm] = useState({
    kind: "stringing",
    occurredAt: "",

    lines: [INITIAL_WORK_LINE],

    status: "received",
    paymentStatus: "pending",
    paymentMethod: "cash",
    paymentAmount: 0,
    memo: "",
  });
  const [originalEdit, setOriginalEdit] = useState(editForm);
  const [selectedTargets, setSelectedTargets] = useState<DeleteTarget[]>([]);
  const selectedRecordIds = selectedTargets.map(target => target.id);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleting = useRef(false);
  const navigationVersion = useRef(0);
  const [isDeletingRecords, setIsDeletingRecords] = useState(false);
  const [recordsMessage, setRecordsMessage] = useState<string | null>(null);
  const [recordsMessageType, setRecordsMessageType] = useState<"success" | "error" | null>(null);
  const [editMessage, setEditMessage] = useState<string | null>(null);
  const workAttempt = useRef<{ key: string; body: string } | null>(null);
  const [isEditingSubmit, setIsEditingSubmit] = useState(false);

  const [showFilters, setShowFilters] = useState(false);
  const [summaryPreset, setSummaryPreset] = useState<"today" | "month" | "custom">("month");
  const [summaryRange, setSummaryRange] = useState(() => buildSummaryRangePreset("month"));

  const [salesOpen, setSalesOpen] = useState(false);
  const [form, setForm] = useState(initialForm);
  const [newCustomer, setNewCustomer] = useState({
    name: "",
    phone: "",
    email: "",
    memo: "",
  });
  const [isCustomerRegistrationOpen, setIsCustomerRegistrationOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const recordSaveAttemptRef = useRef<{ key: string; serializedPayload: string } | null>(null);
  const params = useSearchParams();
  const [initial] = useState(() => readOfflineQuery(params));
  const [recordFilters, setRecordFilters] = useState(initial.filters);
  const [submittedRecordFilters, setSubmittedRecordFilters] = useState(initial.filters);
  const [recordsPage, setRecordsPage] = useState(initial.page);
  const [view, setView] = useState<View>(initial.view);
  const [term, setTerm] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [customerBusy, setCustomerBusy] = useState(false);
  const [workDate, setWorkDate] = useState("");
  const [correction, setCorrection] = useState(false);
  const [confirming, setConfirming] = useState<"advance" | "edit" | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const dirty = useRef(false);
  const [paymentDraft, setPaymentDraft] = useState(false);
  const paymentPanel = useRef<HTMLDivElement>(null);
  const advanceButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const action = editingRecord ? nextWork(editingRecord) : null;
  const busy = isDeletingRecords || isEditingSubmit || moneyBusy || customerBusy || isSubmitting;

  const key = submittedQuery
    ? `/api/admin/offline/lookup?name=${encodeURIComponent(submittedQuery.name)}&phone=${encodeURIComponent(submittedQuery.phone)}&email=${encodeURIComponent(submittedQuery.email)}`
    : null;

  const recordParams = new URLSearchParams({
    page: String(recordsPage),
    limit: String(RECORDS_LIMIT),
    includeTasks: "1",
    ...(Object.hasOwn(tasks, view) ? { task: view } : { quick: view }),
  });
  Object.entries(submittedRecordFilters).forEach(([filterKey, value]) => {
    if (value.trim()) recordParams.set(filterKey, value.trim());
  });
  const recordsKey = `/api/admin/offline/records?${recordParams.toString()}`;
  const summaryParams = new URLSearchParams({
    from: summaryRange.from,
    to: summaryRange.to,
    groupBy: "day",
    includePackageSales: "true",
  });
  const summaryKey = `/api/admin/offline/summary?${summaryParams.toString()}`;

  const {
    data,
    isLoading: searchLoading,
    error: searchError,
    mutate,
  } = useSWR<{ onlineUsers: any[]; offlineCustomers: any[] }>(key, authenticatedSWRFetcher);
  const {
    data: records,
    isLoading: recordsLoading,
    error: recordsError,
    mutate: mutateRecords,
  } = useSWR<{
    items: any[];
    taskCounts?: Record<keyof typeof tasks, number>;
    canCorrectPayment?: boolean;
    page?: number;
    limit?: number;
    total?: number;
    totalPages?: number;
  }>(recordsKey, authenticatedSWRFetcher);
  const {
    data: summary,
    isLoading: summaryLoading,
    error: summaryError,
    mutate: mutateSummary,
  } = useSWR<OfflineRevenueSummary>(summaryKey, authenticatedSWRFetcher);
  async function selectOfflineCustomer(id: string) {
    setCustomerBusy(true);
    try {
      const res = (await authenticatedSWRFetcher(`/api/admin/offline/customers/${id}`)) as {
        item: OfflineCustomerDto;
      };
      setSelected({
        source: "offline",
        offlineCustomerId: res.item.id,
        userId: res.item.linkedUserId ?? null,
        name: res.item.name,
        phone: res.item.phone,
        email: res.item.email ?? null,
      });
    } catch {
      setSearchMessage("고객 정보를 불러오지 못했습니다. 다시 선택해 주세요.");
    } finally {
      setCustomerBusy(false);
    }
  }
  const onlineItems = data?.onlineUsers ?? [];
  const offlineItems = data?.offlineCustomers ?? [];
  const hasSearchResult = onlineItems.length > 0 || offlineItems.length > 0;
  const recordsTotal = records?.total ?? records?.items?.length ?? 0;
  const recordsTotalPages =
    records?.totalPages ?? (recordsTotal > 0 ? Math.ceil(recordsTotal / RECORDS_LIMIT) : 0);
  const currentRecordsPage = records?.page ?? recordsPage;
  const currentPageRecordIds = (records?.items ?? [])
    .map((record: any) => String(record.id ?? ""))
    .filter(Boolean);

  const staleSelection = selectionChanged(selectedTargets, records?.items ?? []);
  const deleteDisabled = staleSelection || recordsLoading || Boolean(recordsError) || isDeletingRecords;

  const isCurrentPageAllRecordsSelected =
    currentPageRecordIds.length > 0 &&
    currentPageRecordIds.every((id) => selectedRecordIds.includes(id));

  const isCurrentPagePartiallySelected =
    currentPageRecordIds.some((id) => selectedRecordIds.includes(id)) &&
    !isCurrentPageAllRecordsSelected;

  // 최근 작업/매출 기록에 실제 적용된 필터가 있는지 확인합니다.
  // 주의: recordFilters는 입력 중인 값이고,
  // submittedRecordFilters가 실제 API 조회에 사용되는 값입니다.
  const hasSubmittedRecordFilters = Object.values(submittedRecordFilters).some(
    (value) => value.trim().length > 0,
  );

  // 현재 적용된 필터를 운영자가 읽기 쉬운 한글 라벨로 변환합니다.
  const submittedRecordFilterLabels = [
    submittedRecordFilters.from || submittedRecordFilters.to
      ? `기간: ${submittedRecordFilters.from || "시작일 없음"} ~ ${submittedRecordFilters.to || "종료일 없음"}`
      : null,
    submittedRecordFilters.name ? `고객명: ${submittedRecordFilters.name}` : null,
    submittedRecordFilters.phone ? `휴대폰: ${submittedRecordFilters.phone}` : null,
    submittedRecordFilters.kind
      ? `유형: ${KIND_LABELS[submittedRecordFilters.kind as keyof typeof KIND_LABELS] ?? submittedRecordFilters.kind}`
      : null,
    submittedRecordFilters.status
      ? `작업 상태: ${RECORD_STATUS_LABELS[submittedRecordFilters.status as keyof typeof RECORD_STATUS_LABELS] ?? submittedRecordFilters.status}`
      : null,
    submittedRecordFilters.paymentStatus
      ? `결제 상태: ${PAYMENT_STATUS_LABELS[submittedRecordFilters.paymentStatus as keyof typeof PAYMENT_STATUS_LABELS] ?? submittedRecordFilters.paymentStatus}`
      : null,
    submittedRecordFilters.paymentMethod
      ? `결제수단: ${PAYMENT_METHOD_LABELS[submittedRecordFilters.paymentMethod as keyof typeof PAYMENT_METHOD_LABELS] ?? submittedRecordFilters.paymentMethod}`
      : null,
  ].filter((label): label is string => Boolean(label));

  // 신규 등록 폼의 라켓별 금액 합계와 전체 결제금액 차이입니다.
  // 전체 결제금액은 할인, 추가비, 현장 조정액 때문에 라켓별 합계와 다를 수 있습니다.
  const workLineTotalAmount = sumLineAmounts(form.lines);
  const workPaymentAmount = Number(form.amount ?? 0);
  const workPaymentDifference = workPaymentAmount - workLineTotalAmount;

  // 수정 모달의 라켓별 금액 합계와 전체 결제금액 차이입니다.
  const editLineTotalAmount = sumLineAmounts(editForm.lines);
  const editPaymentAmount = Number(editForm.paymentAmount ?? 0);
  const editPaymentDifference = editPaymentAmount - editLineTotalAmount;

  function applyView(next: View, filters = submittedRecordFilters, page = 1, replace = false) {
    const query = offlineQuery(next, page, filters);
    const url = location.pathname + (query ? "?" + query : "");
    if (url !== location.pathname + location.search) {
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
    }
    setView(next);
    setRecordFilters(filters);
    setSubmittedRecordFilters(filters);
    setTerm(filters.name || filters.phone);
    setRecordsPage(page);
    setSelectedTargets([]);
    setSelecting(false);
    setRecordsMessage(null);
  }

  useEffect(() => {
    function restore() {
      navigationVersion.current++;
      const restored = readOfflineQuery(new URLSearchParams(location.search));
      setView(restored.view);
      setRecordFilters(restored.filters);
      setSubmittedRecordFilters(restored.filters);
      setRecordsPage(restored.page);
      setSelectedTargets([]);
      setConfirmDelete(false);
      setSelecting(false);
      setTerm("");
      setRecordsMessage(null);
    }
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  function closePanel() {
    if (busy || confirming) return;
    if ((dirty.current || paymentDraft) && !readOnly && !window.confirm("저장하지 않은 입력을 버리고 닫으시겠습니까?")) return;
    dirty.current = false;
    setCreating(false);
    setPaymentDraft(false);
    setEditingRecord(null);
    setCorrection(false);
    setSelected(null);
    setSubmittedQuery(null);
    setQuery({ name: "", phone: "", email: "" });
    setNewCustomer({ name: "", phone: "", email: "", memo: "" });
    setIsCustomerRegistrationOpen(false);
    setSearchMessage(null);
    setRegisterMessage(null);
    setSaveMessage(null);
    setWorkDate("");
    setForm(initialForm);
  }

  function restoreTrigger(event: Event) {
    event.preventDefault();
    (trigger.current?.isConnected ? trigger.current : document.getElementById("offline-records-heading"))?.focus();
  }

  function refreshConflict(error: AdminFetchError) {
    const conflict = (error.payload as { code?: string } | undefined)?.code === workConflict.code;
    const message = error.status === 404 ? "작업 기록을 찾을 수 없습니다. 목록을 다시 확인해 주세요."
      : conflict ? workConflict.message + " 입력은 유지됩니다. 패널을 닫고 최신 기록을 다시 열어 주세요."
      : error.message;
    setEditMessage(message);
    showErrorToast(message);
    void mutateRecords();
    void mutateSummary();
  }

  async function saveChanges(advance: boolean) {
    if (readOnly || !editingRecord || busy || paymentDraft || (advance && !action?.status)) return;
    setIsEditingSubmit(true);
    setEditMessage(null);
    try {
      // 목록에서 제외된 경우에도 단건 PATCH가 원래 확인한 버전을 원자적으로 검증한다.
      const body = JSON.stringify({
        expectedRevision: editingRecord.workRevision,
        mode: advance ? "advance" : "edit",
        ...(advance ? { status: action?.status } : {
          kind: editForm.kind,
          occurredAt: editForm.occurredAt && editForm.occurredAt !== originalEdit.occurredAt
            ? parseKstYmdBoundary(editForm.occurredAt, "from")?.toISOString()
            : undefined,
          status: editForm.status,
          lines: editForm.lines === originalEdit.lines ? undefined : editForm.lines
            .map((line) => {
              const mainStringName = line.mainStringName.trim();
              const crossStringName = line.crossStringName.trim();

              return {
                stringProductId: line.stringProductId,
                mountingFee: line.mountingFee,
                racketName: line.racketName.trim(),

                // 기존 화면/과거 코드 호환용 대표 스트링명입니다.
                stringName:
                  mainStringName &&
                  crossStringName &&
                  mainStringName !== crossStringName
                    ? `${mainStringName} / ${crossStringName}`
                    : mainStringName || crossStringName,

                mainStringName,
                crossStringName,

                tensionMain: line.tensionMain.trim(),
                tensionCross: line.tensionCross.trim(),

                amount: Number(line.amount) || 0,
                note: line.note.trim(),
              };
            })
            .filter(
              (line) =>
                [
                  line.racketName,
                  line.stringName,
                  line.mainStringName,
                  line.crossStringName,
                  line.tensionMain,
                  line.tensionCross,
                  line.note,
                ].some((value) => String(value ?? "").trim().length > 0) ||
                Number(line.amount) > 0,
            ),
          payment: canEditPendingPayment && (editForm.paymentMethod !== originalEdit.paymentMethod || editForm.paymentAmount !== originalEdit.paymentAmount)
            ? { status: "pending", method: editForm.paymentMethod, amount: Number(editForm.paymentAmount || 0) }
            : undefined,
          memo: editForm.memo,
        }),
      });
      const key = workAttempt.current?.body === body ? workAttempt.current.key : crypto.randomUUID();
      workAttempt.current = { body, key };
      await adminMutator(`/api/admin/offline/records/${editingRecord.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body,
      });
      workAttempt.current = null;
      dirty.current = false;
      setEditingRecord(null);
      setCorrection(false);
      showSuccessToast("작업 기록을 저장했습니다.");
      void mutateRecords();
      void mutateSummary();
    } catch (error) {
      if (error instanceof AdminFetchError && (error.status === 409 || error.status === 404)) {
        refreshConflict(error);
      } else {
        setEditMessage(error instanceof Error ? error.message : "수정 저장에 실패했습니다.");
      }
    } finally {
      setIsEditingSubmit(false);
    }
  }
  async function deleteSelectedOfflineRecords() {
    if (readOnly || !selectedTargets.length || deleteDisabled || deleting.current) return;
    const startedAtView = navigationVersion.current;
    deleting.current = true;
    setIsDeletingRecords(true);
    setRecordsMessage(null);
    try {
      const result = await adminMutator<{ deletedCount: number }>("/api/admin/offline/records/bulk", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targets: selectedTargets }),
      });
      const { deletedCount } = result;
      if (deletedCount !== selectedTargets.length) throw new Error("삭제 건수 불일치");
      const nextTotal = Math.max(0, recordsTotal - deletedCount);
      const nextTotalPages = Math.max(1, Math.ceil(nextTotal / RECORDS_LIMIT));

      if (startedAtView === navigationVersion.current) {
        applyView(view, submittedRecordFilters, Math.min(recordsPage, nextTotalPages), true);
      }
      setRecordsMessage(`선택한 작업 ${deletedCount}건을 삭제했습니다.`);
      setRecordsMessageType("success");
    } catch (error) {
      setRecordsMessage(error instanceof AdminFetchError && error.status >= 400 && error.status < 500
        ? error.message : "삭제 결과를 확인할 수 없습니다. 최신 목록을 확인해 주세요.");
      setRecordsMessageType("error");
    } finally {
      setSelectedTargets([]);
      setConfirmDelete(false);
      setIsDeletingRecords(false);
      deleting.current = false;
      void mutateRecords();
      void mutateSummary();
    }
  }

  function updateWorkLine(lineId: string, updates: Partial<Omit<OfflineWorkLineForm, "id">>) {
    dirty.current = true;
    setForm((prev) => ({
      ...prev,
      lines: prev.lines.map((line) => (line.id === lineId ? { ...line, ...updates } : line)),
    }));
  }

  function addWorkLine() {
    dirty.current = true;
    setForm((prev) => ({
      ...prev,
      lines: [...prev.lines, createWorkLine(prev.lines.length + 1)],
    }));
  }

  function removeWorkLine(lineId: string) {
    dirty.current = true;
    setForm((prev) => {
      if (prev.lines.length <= 1) return prev;

      return {
        ...prev,
        lines: prev.lines.filter((line) => line.id !== lineId),
      };
    });
  }

  function updateEditWorkLine(lineId: string, updates: Partial<Omit<OfflineWorkLineForm, "id">>) {
    dirty.current = true;
    setEditForm((prev) => ({
      ...prev,
      lines: prev.lines.map((line) => (line.id === lineId ? { ...line, ...updates } : line)),
    }));
  }

  function addEditWorkLine() {
    dirty.current = true;
    setEditForm((prev) => ({
      ...prev,
      lines: [...prev.lines, createWorkLine(prev.lines.length + 1)],
    }));
  }

  function removeEditWorkLine(lineId: string) {
    dirty.current = true;
    setEditForm((prev) => {
      if (prev.lines.length <= 1) return prev;

      return {
        ...prev,
        lines: prev.lines.filter((line) => line.id !== lineId),
      };
    });
  }

  const filtered = hasSubmittedRecordFilters || view !== "all";
  const columns = "bp-lg:grid-cols-[1.05fr_1.65fr_.8fr_.85fr_.95fr_1.12fr]";
  const sheetClass = "w-full sm:max-w-2xl overflow-y-auto scroll-pb-24 p-4 bp-sm:p-6 [overflow-wrap:anywhere] data-[state=open]:duration-200 data-[state=closed]:duration-200 motion-reduce:animate-none motion-reduce:transition-none";
  return (
    <div className="min-w-0 space-y-5">
      <header className="flex items-center justify-between gap-2">
        <div>
          <h1 className={adminTypography.pageTitle}>오프라인 관리</h1>
          <p className={adminTypography.meta}>{new Intl.DateTimeFormat("ko-KR", {
            timeZone: "Asia/Seoul", dateStyle: "full",
          }).format(new Date())}</p>
        </div>
        <Button className="shrink-0 motion-safe:transition-transform motion-safe:active:scale-95"
          onClick={event => { trigger.current = event.currentTarget; setCreating(true); }}>
          {readOnly ? <Search /> : <Plus />}{readOnly ? "고객 찾기" : "새 작업 등록"}
        </Button>
      </header>

      <section aria-label="업무별 조회" className="grid grid-cols-2 gap-2 bp-lg:grid-cols-4 bp-lg:gap-3">
        {(Object.keys(tasks) as (keyof typeof tasks)[]).map(key => {
          const Icon = { received: ClipboardList, in_progress: Wrench, waiting: Check, unpaid: CreditCard }[key];
          const count = records?.taskCounts?.[key];
          return (
            <button key={key} aria-pressed={view === key} onClick={() => applyView(view === key ? "all" : key)}
              className="rounded-2xl border border-border bg-card p-3 text-left hover:border-primary hover:bg-primary/5 aria-pressed:border-primary aria-pressed:bg-primary/10 motion-safe:transition-colors motion-safe:duration-200 bp-lg:px-5 bp-lg:py-4">
              <span className={cn("float-right rounded-xl p-2", key === "unpaid" ? "bg-warning/10 text-warning" : "bg-primary/10 text-primary")}><Icon size={18} /></span>
              <span className={adminTypography.bodyStrong}>{tasks[key]}</span>
              <span className="mt-1 block tabular-nums [overflow-wrap:anywhere]">
                {recordsError ? "조회 실패" : recordsLoading ? "조회 중…" : count == null ? "미조회" :
                  <><strong className={adminTypography.kpiValueCompact}>{count.toLocaleString("ko-KR")}</strong> 건</>}
              </span>
            </button>
          );
        })}
      </section>

      <section aria-labelledby="offline-records-heading" className="rounded-2xl border bg-card">
        <div className="flex flex-wrap items-center gap-2 p-3 bp-lg:px-5 bp-lg:py-4">
          <h2 id="offline-records-heading" tabIndex={-1} className={adminTypography.sectionTitle}>
            작업 목록 {records && !recordsError && <span className={adminTypography.meta}>{recordsTotal.toLocaleString()}건</span>}
          </h2>
          <div className="flex flex-wrap gap-1">
            {(Object.keys(views) as (keyof typeof views)[]).map(key => (
              <button key={key} aria-pressed={view === key} onClick={() => applyView(key)}
                className="rounded-lg px-2 py-2 text-sm text-muted-foreground hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:font-semibold aria-pressed:text-primary motion-safe:transition-colors">
                {views[key]}
              </button>
            ))}
          </div>
          <form className="ml-auto flex w-full items-center gap-2 bp-lg:w-auto" onSubmit={event => {
            event.preventDefault();
            const value = term.trim();
            const phone = /^[+()0-9.\s-]+$/.test(value) ? value.replace(/\D/g, "") : "";
            applyView(view, { ...submittedRecordFilters, name: phone ? "" : value, phone });
          }}>
            <div className="relative min-w-0 flex-1">
              <Input type="search" aria-label="고객명 또는 전화번호" placeholder="고객명 · 전화번호" className="pr-10 bp-lg:w-52"
                value={term} onChange={event => setTerm(event.target.value)} />
              <button aria-label="검색" className="absolute inset-y-0 right-0 px-3 text-muted-foreground"><Search size={16} /></button>
            </div>
            <Button type="button" variant="outline" aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>
              상세 필터 {submittedRecordFilterLabels.length || ""}
            </Button>
          </form>
        </div>
        {filtered && <div className="flex flex-wrap items-center gap-3 px-5 pb-3">
          {submittedRecordFilterLabels.map(label => <span className={cn(adminTypography.caption, "break-all")} key={label}>{label}</span>)}
          <Button variant="ghost" size="sm" onClick={() => applyView("all", EMPTY_RECORD_FILTERS)}><RotateCcw size={14} />전체 해제</Button>
        </div>}
        {showFilters && (
            <form
              id="offline-record-filter-form" className="px-4 pb-4 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200"
              onSubmit={(event) => {
                event.preventDefault();
                applyView(view, recordFilters);
              }}
            >
              <div className="grid bp-sm:grid-cols-2 bp-lg:grid-cols-4 gap-3">
                <FormField label="시작일" htmlFor="record-from">
                  <Input id="record-from" type="date" value={recordFilters.from} onChange={(e) => setRecordFilters({ ...recordFilters, from: e.target.value })} className="h-10" />
                </FormField>
                <FormField label="종료일" htmlFor="record-to">
                  <Input id="record-to" type="date" value={recordFilters.to} onChange={(e) => setRecordFilters({ ...recordFilters, to: e.target.value })} className="h-10" />
                </FormField>
                <FormField label="고객명" htmlFor="record-name">
                  <Input id="record-name" placeholder="고객명 검색" value={recordFilters.name} onChange={(e) => setRecordFilters({ ...recordFilters, name: e.target.value })} className="h-10" />
                </FormField>
                <FormField label="휴대폰 번호" htmlFor="record-phone">
                  <Input id="record-phone" placeholder="01012345678" value={recordFilters.phone} onChange={(e) => setRecordFilters({ ...recordFilters, phone: e.target.value })} className="h-10" />
                </FormField>
                <FormField label="작업 유형" htmlFor="record-kind">
                  <Select id="record-kind" value={recordFilters.kind} onChange={(e) => setRecordFilters({ ...recordFilters, kind: e.target.value })}>
                    <option value="">전체</option>
                    {Object.entries(KIND_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </Select>
                </FormField>
                <FormField label="작업 상태" htmlFor="record-status">
                  <Select id="record-status" value={recordFilters.status} onChange={(e) => setRecordFilters({ ...recordFilters, status: e.target.value })}>
                    <option value="">전체</option>
                    {Object.entries(RECORD_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </Select>
                </FormField>
                <FormField label="결제 상태" htmlFor="record-payment-status">
                  <Select id="record-payment-status" value={recordFilters.paymentStatus} onChange={(e) => setRecordFilters({ ...recordFilters, paymentStatus: e.target.value })}>
                    <option value="">전체</option>
                    {Object.entries(PAYMENT_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </Select>
                </FormField>
                <FormField label="결제수단" htmlFor="record-payment-method">
                  <Select id="record-payment-method" value={recordFilters.paymentMethod} onChange={(e) => setRecordFilters({ ...recordFilters, paymentMethod: e.target.value })}>
                    <option value="">전체</option>
                    {Object.entries(PAYMENT_METHOD_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </Select>
                </FormField>
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => applyView("all", EMPTY_RECORD_FILTERS)}>초기화</Button>
                <Button type="submit">조건 적용</Button>
              </div>
            </form>
        )}
        {recordsMessage && <Message type={recordsMessageType || "info"}>{recordsMessage}</Message>}
        {staleSelection && <p role="alert" className="px-4">선택한 작업이 변경되었거나 목록에서 제외됐습니다. 선택을 종료하고 다시 선택해 주세요.</p>}
        <AdminConfirmDialog open={confirmDelete && selectedTargets.length > 0} severity="danger"
          title={`작업 ${selectedTargets.length}건 삭제`}
          description={selectedTargets.slice(0, 3).map(({ id }) => {
            const row = records?.items.find(item => item.id === id);
            return `${String(row?.customerName ?? "").slice(0, 15)} · #${id.slice(-6)}`;
          }).join("\n") + (selectedTargets.length > 3 ? ` 외 ${selectedTargets.length - 3}건` : "") +
            "\n삭제 후 복구할 수 없으며 고객 통계가 다시 계산됩니다. 선택 이후 변경된 작업이나 결제·연결 보호 대상이 있으면 전체 삭제가 중단됩니다." +
            (staleSelection ? "\n목록이 변경되었습니다. 취소 후 다시 선택해 주세요." : "")}
          confirmText={isDeletingRecords ? "삭제 중…" : "삭제"} confirmDisabled={deleteDisabled}
          onOpenChange={open => { if (!deleting.current) setConfirmDelete(open); }}
          onConfirm={deleteSelectedOfflineRecords}
          restoreFocus={() => document.getElementById("offline-records-heading")?.focus()} />
        {selecting && !readOnly && <div className="flex items-center gap-3 border-t p-4">
          <Checkbox aria-label="현재 페이지 전체 선택" disabled={isDeletingRecords}
            checked={isCurrentPageAllRecordsSelected || (isCurrentPagePartiallySelected && "indeterminate")}
            onCheckedChange={checked => setSelectedTargets(prev => changeSelection(prev, records?.items ?? [], checked === true))} />
          현재 페이지 전체 선택
          {selectedRecordIds.length > 0 && <Button variant="destructive" size="sm" disabled={deleteDisabled}
            onClick={() => setConfirmDelete(true)}><Trash2 />선택 삭제 {selectedRecordIds.length}건</Button>}
        </div>}
        <div className={cn("hidden items-center gap-2.5 border-t bg-muted/40 px-5 py-3 bp-lg:grid", columns, adminTypography.caption)}>
          <span>고객 / 접수</span><span>작업 내용</span><span>진행 상태</span><span>결제</span>
          <span className="text-right">금액</span><span className="text-right">다음 작업</span>
        </div>
        {recordsLoading ? <p role="status" className="p-10 text-center">작업을 불러오는 중…</p>
          : recordsError ? <AsyncState kind="error" variant="inline" tone="admin" resourceName="오프라인 기록" onAction={() => void mutateRecords()} />
          : !records ? <p className="p-8">조회 전입니다.</p>
          : !records.items.length ? <p className="p-10 text-center">{filtered ? "조건에 맞는 작업이 없습니다." : "등록된 작업이 없습니다."}</p>
          : records.items.map(r => {
            const first = r.lines?.[0];
            const title = KIND_LABELS[r.kind as keyof typeof KIND_LABELS] ?? r.kind;
            const count = r.lines?.length ?? 0;
            const next = nextWork(r);
            const specs = first && formatLineSummary([{ ...first, racketName: "" }]);
            const open = (event: React.MouseEvent<HTMLButtonElement>) => {
              trigger.current = event.currentTarget;
              dirty.current = false;
              const existingLines = Array.isArray(r.lines) && r.lines.length > 0 ? r.lines : [{}];
              workAttempt.current = null;
              setEditingRecord(r);
              const draft = {
                kind: r.kind ?? "stringing",
                occurredAt: toDateInputValue(r.occurredAt),
                lines: existingLines.map((line: any, index: number) => {
                  const fallbackStringName = String(line.stringName ?? "").trim();
                  return {
                    stringProductId: line.stringProductId,
                    mountingFee: line.mountingFee,
                    id: `edit-line-${r.id}-${index}`,
                    racketName: String(line.racketName ?? ""),
                    mainStringName: String(line.mainStringName ?? fallbackStringName),
                    crossStringName: String(line.crossStringName ?? ""),
                    tensionMain: String(line.tensionMain ?? ""),
                    tensionCross: String(line.tensionCross ?? ""),
                    amount: Number(line.amount ?? 0),
                    note: String(line.note ?? ""),
                  };
                }),
                status: r.status,
                paymentStatus: r.payment?.status ?? "pending",
                paymentMethod: r.payment?.method ?? "cash",
                paymentAmount: Number(r.payment?.amount ?? 0),
                memo: r.memo ?? "",
              };
              setOriginalEdit(draft);
              setEditForm(draft);
              setEditMessage(null);
            };
            return (
              <article key={r.id} className={cn("grid grid-cols-3 items-center gap-2.5 border-t p-4 text-sm [overflow-wrap:anywhere] hover:bg-muted/30 motion-safe:transition-colors bp-lg:px-5", columns)}>
                <div className="col-span-2 flex min-w-0 items-center gap-2 bp-lg:col-span-1">
                  {selecting && !readOnly && <Checkbox checked={selectedRecordIds.includes(r.id)} disabled={isDeletingRecords}
                    onCheckedChange={value => setSelectedTargets(prev => changeSelection(prev, [r], value === true))} aria-label={r.customerName + " 선택"} />}
                  <div className="min-w-0">
                    <button onClick={open} className={cn(adminTypography.tablePrimary, "text-left hover:text-primary hover:underline")}>{r.customerName || "고객명 없음"}</button>
                    <p className={adminTypography.tableSecondary}>{reception(r.occurredAt)} · {r.customerPhoneMasked}</p>
                  </div>
                </div>
                <div className="col-span-2 row-start-2 min-w-0 bp-lg:col-span-1 bp-lg:row-auto">
                  <p className={adminTypography.tablePrimary}>{first?.racketName || title}{count > 1 && " 외 " + (count - 1) + "건"}</p>
                  {first && <p className={adminTypography.tableSecondary}>{[first.racketName && title,
                    specs !== "작업 내용 미입력" && specs].filter(Boolean).join(" · ")}</p>}
                  {r.source === "private_payment" && <p className={adminTypography.caption}>개인결제 연결</p>}
                  {next.issue && <p className={adminTypography.warning}>{next.issue}</p>}
                </div>
                <div className="text-right bp-lg:text-left"><StatusBadge status={r.status} type="record" /></div>
                <div>{r.payment?.status === "paid" ? <span className={adminTypography.meta}>결제 완료</span> :
                  <StatusBadge status={r.payment?.status ?? "확인 필요"} type="payment" />}</div>
                <div className="col-start-3 row-start-2 text-right bp-lg:col-auto bp-lg:row-auto">
                  <span className={adminTypography.money}>{formatCurrency(r.payment?.amount)}</span>
                  {r.revenueExcluded && <p className={adminTypography.caption}>오프라인 매출 제외</p>}
                </div>
                <div className="col-span-2 text-right bp-lg:col-span-1">
                  <Button variant="outline" size="sm" className="h-auto min-h-10 max-w-full whitespace-normal px-2 text-primary bp-lg:min-h-9" onClick={open}>
                    {readOnly ? "상세 보기" : next.label}<ChevronRight size={14} />
                  </Button>
                </div>
              </article>
            );
          })}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t p-3">
          {!readOnly && <Button variant="ghost" size="sm" disabled={isDeletingRecords} onClick={() => {
            setSelecting(!selecting); setSelectedTargets([]);
          }}>{selecting ? "선택 종료" : "기록 선택"}</Button>}
          <div className="ml-auto flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={recordsLoading || currentRecordsPage <= 1}
              onClick={() => applyView(view, submittedRecordFilters, currentRecordsPage - 1)}><ChevronLeft />이전</Button>
            <span className={adminTypography.meta}>{currentRecordsPage} / {Math.max(1, recordsTotalPages)}</span>
            <Button variant="outline" size="sm" disabled={recordsLoading || currentRecordsPage >= recordsTotalPages}
              onClick={() => applyView(view, submittedRecordFilters, currentRecordsPage + 1)}>다음<ChevronRight /></Button>
          </div>
        </footer>
      </section>
      <div className="rounded-2xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button className={cn(adminTypography.sectionTitle, "flex items-center gap-2")} aria-expanded={salesOpen} onClick={() => setSalesOpen(!salesOpen)}>
            <ChevronRight className={cn("motion-safe:transition-transform", salesOpen && "rotate-90")} size={18} />매출 및 보정 현황
          </button>
          {summaryError ? <span role="alert">보정 현황 조회 실패</span> : summary && summary.packageSales.issueFailedCount > 0 &&
            <Link className="text-warning underline" href="/admin/offline/reconciliation">선택 기간 패키지 발급 보정 {summary.packageSales.issueFailedCount}건</Link>}
          <Link className="text-sm text-primary hover:underline" href="/admin/reports/revenue">매출 리포트 ↗</Link>
        </div>
        {salesOpen && (
          <Card className="border-0 shadow-none motion-safe:animate-in motion-safe:fade-in">
            <CardHeader className="pb-0">
              <div className="flex gap-3 flex-wrap items-start justify-between">
                <SectionHeader
                  icon={Store}
                  title="오프라인 매출 요약"
                  description="온라인 주문/정산 총액과 분리된 오프라인 작업·패키지 판매 집계입니다"
                />
                <div className="flex flex-wrap items-end gap-2 w-auto">
                  <Button
                    type="button"
                    size="sm"
                    variant={summaryPreset === "today" ? "default" : "outline"}
                    onClick={() => {
                      setSummaryPreset("today");
                      setSummaryRange(buildSummaryRangePreset("today"));
                    }}
                  >
                    오늘
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={summaryPreset === "month" ? "default" : "outline"}
                    onClick={() => {
                      setSummaryPreset("month");
                      setSummaryRange(buildSummaryRangePreset("month"));
                    }}
                  >
                    이번 달
                  </Button>
                  <Input
                    aria-label="요약 시작일"
                    type="date"
                    value={summaryRange.from}
                    onChange={(e) => {
                      setSummaryPreset("custom");
                      setSummaryRange((prev) => ({
                        ...prev,
                        from: e.target.value,
                      }));
                    }}
                    className="h-9 w-[150px]"
                  />
                  <Input
                    aria-label="요약 종료일"
                    type="date"
                    value={summaryRange.to}
                    onChange={(e) => {
                      setSummaryPreset("custom");
                      setSummaryRange((prev) => ({ ...prev, to: e.target.value }));
                    }}
                    className="h-9 w-[150px]"
                  />
                </div>
              </div>
            </CardHeader>
            <CardContent className="pt-4 space-y-4">
              {summary && (
                <p className={adminTypography.caption}>
                  결제와 환불은 각각 발생일에 반영합니다. 발생일이나 금액 근거가 부족한 이력은 집계에서 제외될 수 있습니다.
                </p>
              )}
              {summaryLoading && (
                <div className="rounded-xl border border-border/60 bg-background/70 p-4 text-sm text-muted-foreground">
                  집계 불러오는 중...
                </div>
              )}
              {summaryError && !summaryLoading && (
                <Message type="error">
                  오프라인 매출 요약을 불러오지 못했습니다. 기존 고객/기록 관리는 계속 사용할 수
                  있습니다.
                </Message>
              )}
              {summary && !summaryError && (
                <>
                  <div className="grid gap-3 grid-cols-2 bp-lg:grid-cols-5">
                    <div className="rounded-xl border border-border/60 bg-primary/5 p-4">
                      <p className="text-xs font-medium text-muted-foreground">오프라인 총 매출</p>
                      <p className="mt-2 text-2xl font-bold tabular-nums">
                        {formatCurrency(summary.total.paidAmount)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        순매출 {formatCurrency(summary.total.netAmount)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-border/60 bg-background/70 p-4">
                      <p className="text-xs font-medium text-muted-foreground">작업/매출 기록</p>
                      <p className="mt-2 text-xl font-semibold tabular-nums">
                        {formatCurrency(summary.records.paidAmount)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {summary.records.paidCount.toLocaleString("ko-KR")}건 결제완료
                      </p>
                    </div>
                    <div className="rounded-xl border border-border/60 bg-background/70 p-4">
                      <p className="text-xs font-medium text-muted-foreground">패키지 판매</p>
                      <p className="mt-2 text-xl font-semibold tabular-nums">
                        {formatCurrency(summary.packageSales.paidAmount)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {summary.packageSales.paidCount.toLocaleString("ko-KR")}건 결제완료
                      </p>
                    </div>
                    <div className="rounded-xl border border-warning/30 bg-warning/10 p-4">
                      <p className="text-xs font-medium text-muted-foreground">미결제</p>
                      <p className="mt-2 text-xl font-semibold tabular-nums">
                        {formatCurrency(summary.total.pendingAmount)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {summary.total.pendingCount.toLocaleString("ko-KR")}건
                      </p>
                    </div>
                    <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4">
                      <p className="text-xs font-medium text-muted-foreground">환불/차감</p>
                      <p className="mt-2 text-xl font-semibold tabular-nums">
                        {formatCurrency(summary.total.refundedAmount)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {summary.total.refundedCount.toLocaleString("ko-KR")}건
                      </p>
                    </div>
                  </div>
                  <div className="grid items-center gap-3 bp-lg:grid-cols-[1fr_auto]">
                    <div className="rounded-xl border border-border/60 p-4">
                      <p className="mb-3 text-sm font-semibold text-foreground">
                        결제수단별 결제완료 매출
                      </p>
                      <div className="grid gap-2 grid-cols-2 bp-sm:grid-cols-4">
                        {(Object.keys(PAYMENT_METHOD_LABELS) as OfflinePaymentMethod[]).map(
                          (method) => (
                            <div key={method} className="rounded-lg bg-muted/30 px-3 py-2">
                              <p className="text-xs text-muted-foreground">{methodLabel(method)}</p>
                              <p className="font-semibold tabular-nums">
                                {formatCurrency(summary.total.byMethod[method])}
                              </p>
                            </div>
                          ),
                        )}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border/60 bg-background/70 px-4 py-3 text-sm text-muted-foreground">
                      <p>패키지 발급 보정 필요</p>
                      <p className="mt-1 text-lg font-semibold text-foreground">
                        {summary.packageSales.issueFailedCount.toLocaleString("ko-KR")}건
                      </p>
                      {summary.packageSales.issueFailedCount > 0 && (
                        <p className="text-xs">
                          금액 {formatCurrency(summary.packageSales.issueFailedAmount)} ·{" "}
                          <Link
                            href="/admin/offline/reconciliation"
                            className="font-medium text-primary underline-offset-4 hover:underline"
                          >
                            보정 관리 화면 열기
                          </Link>
                        </p>
                      )}
                      {summary.packageSales.issueFailedCount === 0 && (
                        <Link
                          href="/admin/offline/reconciliation"
                          className="mt-1 inline-flex text-xs font-medium text-primary underline-offset-4 hover:underline"
                        >
                          보정 필요 항목 전체 보기
                        </Link>
                      )}
                    </div>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        )}
      </div>
      <Sheet open={creating} onOpenChange={open => { if (!open) closePanel(); }}>
        <SheetContent hasOwnTitle className={sheetClass} aria-labelledby="offline-create-title" onCloseAutoFocus={restoreTrigger}>
          <SheetTitle id="offline-create-title" className="pr-12">{readOnly ? "고객 찾기" : "새 작업 등록"}</SheetTitle>
          <SheetDescription>{readOnly ? "조회 전용" : selected ? "2　작업 입력" : "1　고객 선택"}</SheetDescription>
          <fieldset disabled={busy} className="mt-4 min-w-0 space-y-4" onChangeCapture={() => { if (selected || isCustomerRegistrationOpen) dirty.current = true; }}>
          {selected && (
            <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
              <div className="flex gap-4 flex-wrap items-center justify-between">
                <div className="flex min-w-0 items-center gap-4">
                  <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
                    <User className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="mb-1 text-xs font-semibold text-primary">현재 선택 고객</p>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span
                        className="line-clamp-2 break-keep text-lg font-semibold"
                        title={selected.name}
                      >
                        {selected.name}
                      </span>
                      <Badge variant="secondary" className="shrink-0 whitespace-nowrap">
                        {selected.source === "online" ? "온라인 회원" : "오프라인 명부"}
                      </Badge>
                    </div>
                    <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                      <span className="flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums">
                        <Phone className="h-3 w-3" />
                        {maskPhone(selected.phone)}
                      </span>
                      {selected.email && (
                        <span className="flex min-w-0 items-center gap-1">
                          <Mail className="h-3 w-3 shrink-0" />
                          <span className="block max-w-[220px] break-all" title={selected.email}>
                            {selected.email}
                          </span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {selected.offlineCustomerId && (
                    <Button asChild variant="outline" size="sm">
                      <Link href={`/admin/offline/customers/${selected.offlineCustomerId}`}>
                        상세 보기 <ExternalLink className="ml-1.5 h-3 w-3" />
                      </Link>
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                    if (!readOnly && !window.confirm("입력한 작업 내용을 유지한 채 고객을 변경할까요?")) return;
                    setSelected(null);
                  }}
                    aria-label={`${selected.name} 고객 선택 해제`}
                  >
                    고객 변경
                  </Button>
                </div>
              </div>
            </div>
          )}
          {!selected && <>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                setSearchMessage(null);
                if (!query.name.trim() && !query.phone.trim() && !query.email.trim()) {
                  setSearchMessage("검색어를 입력해주세요.");
                  return;
                }
                setSubmittedQuery({ ...query });
              }}
            >
              <div className="space-y-3">
                <FormField label="이름" htmlFor="offline-search-name">
                  <Input
                    id="offline-search-name"
                    placeholder="고객 이름"
                    value={query.name}
                    onChange={(e) => setQuery({ ...query, name: e.target.value })}
                    className="h-10"
                  />
                </FormField>
                <FormField label="휴대폰 번호" htmlFor="offline-search-phone">
                  <Input
                    id="offline-search-phone"
                    placeholder="010-0000-0000"
                    value={query.phone}
                    onChange={(e) => setQuery({ ...query, phone: e.target.value })}
                    className="h-10"
                  />
                </FormField>
                <FormField label="이메일" htmlFor="offline-search-email">
                  <Input
                    id="offline-search-email"
                    placeholder="email@example.com"
                    value={query.email}
                    onChange={(e) => setQuery({ ...query, email: e.target.value })}
                    className="h-10"
                  />
                </FormField>
              </div>
              <Button type="submit" className="w-full h-10">
                <Search className="mr-2 h-4 w-4" />
                검색
              </Button>
            </form>

            {/* Search Results */}
            {searchMessage && <Message type="info">{searchMessage}</Message>}
            {submittedQuery && searchLoading && (
              <div className="flex items-center justify-center py-8">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              </div>
            )}
            {submittedQuery && !searchLoading && !searchError && !hasSearchResult && (
              <Message type="info">
                검색 결과가 없습니다.
              </Message>
            )}

            {submittedQuery && !searchLoading && hasSearchResult && (
              <div className="space-y-4">
                {/* Online Users */}
                {onlineItems.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 text-sm font-medium text-foreground/80">
                      <span>온라인 회원</span>
                      <Badge variant="secondary">
                        {onlineItems.length}
                      </Badge>
                    </div>
                    <div className="space-y-2">
                      {onlineItems.map((u: any) => (
                        <div
                          key={u.id}
                          className="group flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border/60 p-3 transition-colors hover:border-primary/40 hover:bg-primary/5"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
                              <User className="h-4 w-4" />
                            </div>
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium">
                                {u.name || "이름 없음"}
                              </p>
                              <p
                                className="truncate text-xs text-muted-foreground"
                                title={u.phone ? maskPhone(u.phone) : u.email || "정보 없음"}
                              >
                                {u.phone ? maskPhone(u.phone) : u.email || "정보 없음"}
                              </p>
                            </div>
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="shrink-0"
                            onClick={() =>
                              setSelected({
                                source: "online",
                                name: u.name,
                                phone: u.phone,
                                email: u.email,
                                userId: u.id,
                                offlineCustomerId: u.offlineCustomerId ?? null,
                              })
                            }
                          >
                            선택 <ChevronRight className="ml-1 h-3 w-3" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Offline Customers */}
                {offlineItems.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 text-sm font-medium text-foreground/80">
                      <span>오프라인 명부</span>
                      <Badge variant="secondary">
                        {offlineItems.length}
                      </Badge>
                    </div>
                    <div className="space-y-2">
                      {offlineItems.map((c: any) => (
                        <div
                          key={c.id}
                          className="group flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border/60 p-3 transition-colors hover:border-primary/40 hover:bg-primary/5"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 text-primary">
                              <User className="h-4 w-4" />
                            </div>
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium">
                                {c.name || "이름 없음"}
                              </p>
                              <p className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                                {c.phoneMasked}
                              </p>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1 transition-opacity opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                            <Button
                              asChild
                              size="sm"
                              variant="ghost"
                              className="shrink-0"
                            >
                              <Link
                                href={`/admin/offline/customers/${c.id}`}
                                aria-label={`${c.name || "오프라인 고객"} 고객 상세 보기`}
                              >
                                <ExternalLink className="h-3 w-3" />
                              </Link>
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="shrink-0"
                              onClick={() => selectOfflineCustomer(c.id)}
                            >
                              선택 <ChevronRight className="ml-1 h-3 w-3" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            {searchError && <Message type="error">고객 검색에 실패했습니다.</Message>}
          {!readOnly && <>
          <Button
            type="button"
            variant="outline"
            className="w-full justify-between"
            aria-expanded={isCustomerRegistrationOpen}
            aria-controls="offline-customer-registration-panel"
            onClick={() => setIsCustomerRegistrationOpen((open) => !open)}
          >
            <span className="flex items-center gap-2">
              <UserPlus className="h-4 w-4" />
              {isCustomerRegistrationOpen ? "신규 고객 등록 닫기" : "신규 오프라인 고객 등록"}
            </span>
            <ChevronRight
              className={cn(
                "h-4 w-4 transition-transform",
                isCustomerRegistrationOpen && "rotate-90",
              )}
            />
          </Button>

          {/* New Customer Registration Card */}
          {isCustomerRegistrationOpen && (
            <Card
              id="offline-customer-registration-panel"
              className="overflow-hidden border-border/60"
            >
              <CardHeader className="pb-0">
                <SectionHeader
                  icon={UserPlus}
                  title="오프라인 고객 등록"
                  description="온라인 계정이 없거나 현장 접수 고객일 때 등록합니다"
                />
              </CardHeader>
              <CardContent className="pt-4 space-y-4">
              <div className="space-y-3">
                <div className="grid gap-3 grid-cols-2">
                  <FormField label="고객명" htmlFor="offline-new-name">
                    <Input
                      id="offline-new-name"
                      placeholder="홍길동"
                      value={newCustomer.name}
                      onChange={(e) => setNewCustomer({ ...newCustomer, name: e.target.value })}
                      className="h-10"
                    />
                  </FormField>
                  <FormField label="휴대폰 번호" htmlFor="offline-new-phone">
                    <Input
                      id="offline-new-phone"
                      placeholder="01012345678"
                      value={newCustomer.phone}
                      onChange={(e) =>
                        setNewCustomer({
                          ...newCustomer,
                          phone: e.target.value,
                        })
                      }
                      className="h-10"
                    />
                  </FormField>
                </div>
                <FormField label="이메일 (선택)" htmlFor="offline-new-email">
                  <Input
                    id="offline-new-email"
                    placeholder="email@example.com"
                    value={newCustomer.email}
                    onChange={(e) => setNewCustomer({ ...newCustomer, email: e.target.value })}
                    className="h-10"
                  />
                </FormField>
                <FormField label="고객 메모 (선택)" htmlFor="offline-new-memo">
                  <Input
                    id="offline-new-memo"
                    placeholder="특이사항 입력"
                    value={newCustomer.memo}
                    onChange={(e) => setNewCustomer({ ...newCustomer, memo: e.target.value })}
                    className="h-10"
                  />
                </FormField>
              </div>
              {registerMessage && (
                <Message type={registerMessage.includes("완료") ? "success" : "error"}>
                  {registerMessage}
                </Message>
              )}
              <Button
                variant="secondary"
                className="w-full h-10"
                onClick={async () => {
                  if (readOnly || customerBusy) return;
                  setCustomerBusy(true);
                  setRegisterMessage(null);
                  try {
                    const res = (await adminMutator("/api/admin/offline/customers", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        name: newCustomer.name,
                        phone: newCustomer.phone,
                        email: newCustomer.email || null,
                        memo: newCustomer.memo || "",
                      }),
                    })) as { item: OfflineCustomerDto };
                    const item: OfflineCustomerDto = res.item;
                    setSelected({
                      source: "offline",
                      offlineCustomerId: item.id,
                      userId: item.linkedUserId ?? null,
                      name: item.name,
                      phone: item.phone,
                      email: item.email ?? null,
                    });
                    setNewCustomer({
                      name: "",
                      phone: "",
                      email: "",
                      memo: "",
                    });
                    showSuccessToast("고객 등록이 완료되었습니다.");
                    setIsCustomerRegistrationOpen(false);
                    if (submittedQuery) mutate();
                  } catch (e: any) {
                    const message = String(e?.message || "");
                    if (message.includes("duplicate") || message.includes("409"))
                      setRegisterMessage("중복 고객입니다. 기존 고객을 선택해 주세요.");
                    else setRegisterMessage("고객 등록에 실패했습니다.");
                  } finally {
                    setCustomerBusy(false);
                  }
                }}
              >
                <UserPlus className="mr-2 h-4 w-4" />
                고객 등록
              </Button>
              </CardContent>
            </Card>
          )}
          </>}
          </>}
          {selected && !readOnly && (
                <div className="space-y-6">
                  {/* Work Info Section */}
                  <div className="rounded-xl border border-border/60 bg-background/70 p-5 space-y-4">
                    <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <Wrench className="h-4 w-4 text-primary" />
                      작업 정보
                    </div>
                    <div className="grid gap-4 bp-sm:grid-cols-2">
                      <FormField label="작업 유형" htmlFor="kind">
                        <Select
                          id="kind"
                          value={form.kind}
                          onChange={(e) => setForm({ ...form, kind: e.target.value })}
                        >
                          {Object.entries(KIND_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </Select>
                      </FormField>

                      <FormField label="작업 상태" htmlFor="status">
                        <Select
                          id="status"
                          value={form.status}
                          onChange={(e) => setForm({ ...form, status: e.target.value })}
                        >
                          {Object.entries(RECORD_STATUS_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </Select>
                      </FormField>
                      <FormField label="작업 발생일 (미입력 시 현재 시각)" htmlFor="work-date">
                        <Input type="date" id="work-date" value={workDate} onChange={event => setWorkDate(event.target.value)} />
                      </FormField>
                    </div>

                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-foreground">라켓별 작업 정보</p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            한 고객이 여러 자루를 맡긴 경우 라켓을 추가해서 각각 기록합니다.
                          </p>
                        </div>

                        <Button type="button" variant="outline" size="sm" onClick={addWorkLine}>
                          <Plus className="mr-1.5 h-3.5 w-3.5" />
                          라켓 추가
                        </Button>
                      </div>

                      {form.lines.map((line, index) => (
                        <div
                          key={line.id}
                          className="rounded-xl border border-border/60 bg-background p-4"
                        >
                          <div className="mb-3 flex items-center justify-between gap-2">
                            <p className="text-sm font-semibold text-foreground">
                              라켓 {index + 1}
                            </p>

                            {form.lines.length > 1 ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="text-destructive hover:text-destructive"
                                onClick={() => removeWorkLine(line.id)}
                              >
                                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                                삭제
                              </Button>
                            ) : null}
                          </div>

                          <div className="grid gap-4 bp-sm:grid-cols-2">
                            <FormField label="라켓명" htmlFor={`racketName-${line.id}`}>
                              <Input
                                id={`racketName-${line.id}`}
                                placeholder="바볼랏 퓨어에어로"
                                value={line.racketName}
                                onChange={(e) =>
                                  updateWorkLine(line.id, {
                                    racketName: e.target.value,
                                  })
                                }
                                className="h-10"
                              />
                            </FormField>

                            <FormField label="작업 금액 (선택)" htmlFor={`lineAmount-${line.id}`}>
                              <FormattedNumberInput
                                id={`lineAmount-${line.id}`}
                                min={0}
                                placeholder="20,000"
                                value={line.amount}
                                onValueChange={(amount) =>
                                  updateWorkLine(line.id, {
                                    amount,
                                  })
                                }
                                className="h-10"
                              />
                            </FormField>

                            <FormField label="메인 스트링" htmlFor={`mainStringName-${line.id}`}>
                              <Input
                                id={`mainStringName-${line.id}`}
                                placeholder="포커스 헥스 1.23 블루"
                                value={line.mainStringName}
                                onChange={(e) =>
                                  updateWorkLine(line.id, {
                                    mainStringName: e.target.value,
                                  })
                                }
                                className="h-10"
                              />
                            </FormField>

                            <FormField label="크로스 스트링" htmlFor={`crossStringName-${line.id}`}>
                              <Input
                                id={`crossStringName-${line.id}`}
                                placeholder="아이스 코드 1.25"
                                value={line.crossStringName}
                                onChange={(e) =>
                                  updateWorkLine(line.id, {
                                    crossStringName: e.target.value,
                                  })
                                }
                                className="h-10"
                              />
                            </FormField>

                            <FormField label="메인 텐션" htmlFor={`tensionMain-${line.id}`}>
                              <Input
                                id={`tensionMain-${line.id}`}
                                placeholder="50"
                                value={line.tensionMain}
                                onChange={(e) =>
                                  updateWorkLine(line.id, {
                                    tensionMain: e.target.value,
                                  })
                                }
                                className="h-10"
                              />
                            </FormField>

                            <FormField label="크로스 텐션" htmlFor={`tensionCross-${line.id}`}>
                              <Input
                                id={`tensionCross-${line.id}`}
                                placeholder="48"
                                value={line.tensionCross}
                                onChange={(e) =>
                                  updateWorkLine(line.id, {
                                    tensionCross: e.target.value,
                                  })
                                }
                                className="h-10"
                              />
                            </FormField>
                          </div>

                          <div className="mt-4">
                            <FormField label="라켓별 메모 (선택)" htmlFor={`lineNote-${line.id}`}>
                              <Input
                                id={`lineNote-${line.id}`}
                                placeholder="예: 프레임 흠집 있음, 급한 작업"
                                value={line.note}
                                onChange={(e) =>
                                  updateWorkLine(line.id, {
                                    note: e.target.value,
                                  })
                                }
                                className="h-10"
                              />
                            </FormField>
                          </div>
                        </div>
                      ))}
                    </div>
                    <FormField label="작업 메모" htmlFor="memo">
                      <textarea
                        id="memo"
                        placeholder="작업 관련 특이사항을 입력하세요"
                        value={form.memo}
                        onChange={(e) => setForm({ ...form, memo: e.target.value })}
                        className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-ring/20 focus:border-ring hover:border-ring/50 min-h-[80px] resize-none"
                      />
                    </FormField>
                  </div>

                  {/* Payment Info Section */}
                  <div className="rounded-xl border border-border/60 bg-background/70 p-5 space-y-4">
                    <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <CreditCard className="h-4 w-4 text-primary" />
                      결제 정보
                    </div>

                    <div className="grid gap-4 bp-sm:grid-cols-3">
                      <FormField label="결제 상태" htmlFor="payStatus">
                        <Select
                          id="payStatus"
                          value={form.payStatus}
                          onChange={(e) => setForm({ ...form, payStatus: e.target.value })}
                        >
                          {Object.entries(PAYMENT_STATUS_LABELS).filter(([key]) => key !== "refunded").map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </Select>
                      </FormField>

                      {form.payStatus === "paid" && (
                        <FormField label="실제 결제일" htmlFor="record-paid-date">
                          <Input id="record-paid-date" type="date" value={form.paidDate} onChange={(e) => setForm({ ...form, paidDate: e.target.value })} />
                        </FormField>
                      )}
                      <FormField label="결제수단" htmlFor="method">
                        <Select
                          id="method"
                          value={form.method}
                          onChange={(e) => setForm({ ...form, method: e.target.value })}
                        >
                          {Object.entries(PAYMENT_METHOD_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </Select>
                      </FormField>

                      <FormField label="결제 금액" htmlFor="amount" hint="원 단위로 입력">
                        <FormattedNumberInput
                          id="amount"
                          min={0}
                          placeholder="15,000"
                          value={form.amount}
                          onValueChange={(amount) =>
                            setForm({
                              ...form,
                              amount,
                            })
                          }
                          className="h-10"
                        />
                      </FormField>
                    </div>

                    <div className="rounded-xl border border-border/60 bg-background px-4 py-3">
                      <div className="grid gap-3 bp-sm:grid-cols-3">
                        <div>
                          <p className="text-xs font-medium text-muted-foreground">
                            라켓별 금액 합계
                          </p>
                          <p className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                            {formatCurrency(workLineTotalAmount)}
                          </p>
                        </div>

                        <div>
                          <p className="text-xs font-medium text-muted-foreground">전체 결제금액</p>
                          <p className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                            {formatCurrency(workPaymentAmount)}
                          </p>
                        </div>

                        <div>
                          <p className="text-xs font-medium text-muted-foreground">차액</p>
                          <p
                            className={cn(
                              "mt-1 text-sm font-semibold tabular-nums",
                              workPaymentDifference === 0
                                ? "text-muted-foreground"
                                : "text-warning",
                            )}
                          >
                            {formatCurrency(workPaymentDifference)}
                          </p>
                        </div>
                      </div>

                      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                        전체 결제금액은 라켓별 합계와 다를 수 있습니다. 할인, 추가비, 현장 조정
                        금액이 있으면 차액으로 확인하세요.
                      </p>
                    </div>
                  </div>

                  {saveMessage && <Message type={saveMessageType || "info"}>{saveMessage}</Message>}

                  <div className="sticky bottom-0 z-10 flex justify-end border-t bg-card py-3">
                    <Button
                      size="lg"
                      disabled={busy || !selected}
                      className="min-w-[140px]"
                      onClick={async () => {
                        if (readOnly || !selected || isSubmitting) return;
                        try {
                          setIsSubmitting(true);
                          setSaveMessage(null);
                          setSaveMessageType(null);
                          let offlineCustomerId =
                            selected.source === "offline"
                              ? selected.offlineCustomerId
                              : selected.offlineCustomerId;
                          if (selected.source === "online" && !offlineCustomerId) {
                            const ensured = (await adminMutator(
                              "/api/admin/offline/customers/ensure",
                              {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  userId: selected.userId,
                                }),
                              },
                            )) as {
                              item: OfflineCustomerDto;
                            };
                            offlineCustomerId = ensured.item.id;
                            setSelected({ ...selected, offlineCustomerId });
                          }
                          if (!offlineCustomerId) {
                            setSaveMessage("오프라인 고객 연결에 실패했습니다.");
                            setSaveMessageType("error");
                            return;
                          }
                          const serializedPayload = JSON.stringify({
                            offlineCustomerId,
                            userId:
                              selected.source === "online"
                                ? selected.userId
                                : selected.userId || null,
                            kind: form.kind,
                            occurredAt: workDate ? parseKstYmdBoundary(workDate, "from")?.toISOString() : undefined,
                            status: form.status,
                            lines: form.lines
                              .map((line) => {
                                const mainStringName = line.mainStringName.trim();
                                const crossStringName = line.crossStringName.trim();

                                return {
                                  racketName: line.racketName.trim(),

                                  // 기존 화면/과거 코드 호환용 대표 스트링명입니다.
                                  stringName:
                                    mainStringName &&
                                    crossStringName &&
                                    mainStringName !== crossStringName
                                      ? `${mainStringName} / ${crossStringName}`
                                      : mainStringName || crossStringName,

                                  // 신규 분리 저장 필드입니다.
                                  mainStringName,
                                  crossStringName,

                                  tensionMain: line.tensionMain.trim(),
                                  tensionCross: line.tensionCross.trim(),

                                  // 라켓별 금액입니다. 전체 결제금액은 payment.amount에 따로 저장됩니다.
                                  amount: Number(line.amount) || 0,

                                  note: line.note.trim(),
                                };
                              })
                              .filter(
                                (line) =>
                                  [
                                    line.racketName,
                                    line.stringName,
                                    line.mainStringName,
                                    line.crossStringName,
                                    line.tensionMain,
                                    line.tensionCross,
                                    line.note,
                                  ].some((value) => String(value ?? "").trim().length > 0) ||
                                  Number(line.amount) > 0,
                              ),
                            payment: {
                              status: form.payStatus,
                              method: form.method,
                              amount: form.amount,
                              paidAt: form.payStatus === "paid" ? parseKstYmdBoundary(form.paidDate, "from")?.toISOString() : undefined,
                            },
                            memo: form.memo,
                          });
                          if (
                            !recordSaveAttemptRef.current ||
                            recordSaveAttemptRef.current.serializedPayload !== serializedPayload
                          ) {
                            recordSaveAttemptRef.current = {
                              key: crypto.randomUUID(),
                              serializedPayload,
                            };
                          }
                          await adminMutator("/api/admin/offline/records", {
                            method: "POST",
                            headers: {
                              "Content-Type": "application/json",
                              "Idempotency-Key": recordSaveAttemptRef.current.key,
                            },
                            body: serializedPayload,
                          });
                          recordSaveAttemptRef.current = null;
                          setForm(initialForm);
                          dirty.current = false;
                          setCreating(false);
                          setSelected(null);
                          setIsCustomerRegistrationOpen(false);
                          setNewCustomer({ name: "", phone: "", email: "", memo: "" });
                          setRegisterMessage(null);
                          setSearchMessage(null);
                          setSubmittedQuery(null);
                          setQuery({ name: "", phone: "", email: "" });
                          setWorkDate("");
                          setSaveMessage(null);
                          showSuccessToast(filtered || recordsPage !== 1
                            ? "저장했습니다. 현재 조회 조건과 페이지에 따라 목록에 보이지 않을 수 있습니다."
                            : "작업 기록을 저장했습니다.");
                          void mutateRecords();
                          void mutateSummary();
                        } catch (e: any) {
                          const message = String(e?.message || "");
                          if (message.includes("휴대폰 번호"))
                            setSaveMessage(
                              "온라인 회원에 휴대폰 번호가 없어 오프라인 명부 연결이 필요합니다.",
                            );
                          else setSaveMessage(message || "오프라인 작업 저장에 실패했습니다.");
                          setSaveMessageType("error");
                        } finally {
                          setIsSubmitting(false);
                        }
                      }}
                    >
                      {isSubmitting ? (
                        <>
                          <div className="h-4 w-4 mr-2 animate-spin rounded-full border-2 border-primary-foreground border-t-transparent" />
                          저장 중...
                        </>
                      ) : (
                        <>
                          <Check className="mr-2 h-4 w-4" />
                          저장
                        </>
                      )}
                    </Button>
                  </div>
                </div>
          )}
          </fieldset>
        </SheetContent>
      </Sheet>
      <Sheet open={Boolean(editingRecord)} onOpenChange={open => { if (!open) closePanel(); }}>
        <SheetContent hasOwnTitle className={sheetClass} aria-labelledby="offline-detail-title" onCloseAutoFocus={restoreTrigger}>
          <SheetTitle id="offline-detail-title">작업 상세</SheetTitle>
          <SheetDescription>{editingRecord?.customerName} · {editingRecord?.customerPhoneMasked} · {reception(editingRecord?.occurredAt)}</SheetDescription>
          {editingRecord && action && <div className="mt-4 space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={editingRecord.status} type="record" />
              <StatusBadge status={editingRecord.payment?.status ?? "확인 필요"} type="payment" />
              {editingRecord.offlineCustomerId && <Link className="ml-auto text-sm text-primary underline"
                href={`/admin/offline/customers/${editingRecord.offlineCustomerId}`}>고객 상세</Link>}
            </div>
            <section className="space-y-3 rounded-xl bg-muted/50 p-4">
              <h3 className={adminTypography.panelTitle}>지금 할 일 · {action.label}</h3>
              {action.issue && <p className={adminTypography.warning}>{action.issue}</p>}
              {action.label === "보정 확인" && <Link className="underline" href="/admin/offline/reconciliation">보정 현황 보기</Link>}
              {readOnly ? <p>조회 전용입니다.</p> : <div className="flex flex-wrap gap-2">
                {action.status && <Button ref={advanceButton} disabled={busy || correction || paymentDraft} onClick={() => setConfirming("advance")}>{action.label}</Button>}
                {(action.payment || (action.status && editingRecord.payment?.status === "pending" && !editingRecord.paymentExcluded && !editingRecord.paymentAccounting)) &&
                  <Button variant={action.payment ? "default" : "outline"} disabled={busy || correction} onClick={() => {
                    paymentPanel.current?.scrollIntoView({ block: "center" });
                    paymentPanel.current?.querySelector("select")?.focus();
                  }}>결제 기록</Button>}
              </div>}
            </section>
            {editMessage && !correction && <Message type="error">{editMessage}</Message>}
            <section className="space-y-2">
              <h3 className={adminTypography.panelTitle}>{KIND_LABELS[editingRecord.kind as keyof typeof KIND_LABELS]}</h3>
              {originalEdit.lines.map((line, i) => editingRecord.lines?.[i] && (
                <div className="border-b pb-2 text-sm" key={line.id}>
                  {formatLineSummary([line])} · {formatCurrency(line.amount)}
                  {line.note && <p className={adminTypography.meta}>{line.note}</p>}
                </div>
              ))}
            </section>
            <div className="flex justify-between gap-2">
              <span>{editingRecord.payment?.method && methodLabel(editingRecord.payment.method)} {editingRecord.revenueExcluded && "· 매출 제외"}</span>
              <strong className={adminTypography.money}>{formatCurrency(editingRecord.payment?.amount)}</strong>
            </div>
            <div ref={paymentPanel}>
              <OfflineRecordPaymentEditor
                key={editingRecord.id}
                record={editingRecord}
                canCorrect={!readOnly && records?.canCorrectPayment === true}
                disabled={readOnly || isEditingSubmit || correction}
                onBusyChange={setMoneyBusy}
                onDraftChange={setPaymentDraft}
                onConflict={refreshConflict}
                onSaved={(result) => {
                  // 과거 결제 요청 재생 시 중간 작업 변경을 확인한 것으로 간주하지 않는다.
                  if (result.workRevision !== editingRecord.workRevision + 1) {
                    setEditMessage("기존 결제 요청이 처리되어 있습니다. 최신 작업을 다시 열어 주세요.");
                    void mutateRecords();
                    void mutateSummary();
                    return;
                  }
                  setEditMessage(null);
                  setEditingRecord({ ...editingRecord, ...result });
                  setEditForm((value) => ({ ...value, paymentStatus: result.payment.status, paymentMethod: result.payment.method, paymentAmount: result.payment.amount }));
                  dirty.current = false;
                  setOriginalEdit({ ...originalEdit, paymentStatus: result.payment.status,
                    paymentMethod: result.payment.method, paymentAmount: result.payment.amount });
                  void mutateRecords();
                  void mutateSummary();
                }}
              />
            </div>
            <div className="space-y-1 text-sm">
              {editingRecord.packageUsage?.passId && <p>패키지 사용 {editingRecord.packageUsage.usedCount ?? "—"}회 {editingRecord.packageUsage.reverted && "· 복원"}</p>}
              {editingRecord.points?.earn != null && <p>포인트 적립 {editingRecord.points.earn}P</p>}
              {editingRecord.points?.use != null && <p>포인트 사용 {editingRecord.points.use}P</p>}
              {editingRecord.source === "private_payment" && <p>개인결제 연결</p>}
              {editingRecord.paymentExcluded && <p>오프라인 결제 처리 제외 {editingRecord.privatePaymentSync?.paymentStatus}</p>}
              {editingRecord.memo && <p className="whitespace-pre-wrap">내부 메모 · {editingRecord.memo}</p>}
            </div>
            {!readOnly && <Button disabled={busy || paymentDraft} variant="outline" aria-expanded={correction} onClick={() => {
              if (correction) {
                if (dirty.current && !window.confirm("저장하지 않은 수정 내용을 버리시겠습니까?")) return;
                setEditForm(originalEdit);
                dirty.current = false;
              }
              setCorrection(!correction);
            }}>
              기록 수정 · 상태 직접 보정
            </Button>}
            {correction && !readOnly && <fieldset disabled={busy} className="min-w-0 space-y-4" onChangeCapture={() => { dirty.current = true; }}>
              {/* Basic Info */}
              <div className="rounded-xl border border-border/60 bg-background/70 p-4 space-y-3">
                <p className="text-sm font-semibold text-foreground">기본 정보</p>
                <div className="grid gap-3 grid-cols-2">
                  <FormField label="작업 유형" htmlFor="edit-kind">
                    <Select
                      id="edit-kind"
                      value={editForm.kind}
                      onChange={(e) => setEditForm({ ...editForm, kind: e.target.value })}
                    >
                      {Object.entries(KIND_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  <FormField label="작업일" htmlFor="edit-occurredAt">
                    <Input
                      type="date"
                      id="edit-occurredAt"
                      value={editForm.occurredAt}
                      onChange={(e) => setEditForm({ ...editForm, occurredAt: e.target.value })}
                      className="h-10"
                    />
                  </FormField>
                </div>
              </div>

              {/* Work Info */}
              <div className="rounded-xl border border-border/60 bg-background/70 p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-foreground">라켓별 작업 정보</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      저장된 라켓별 메인/크로스 스트링, 텐션, 금액을 수정합니다.
                    </p>
                  </div>

                  <Button type="button" variant="outline" size="sm" onClick={addEditWorkLine}>
                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                    라켓 추가
                  </Button>
                </div>

                {editForm.lines.map((line, index) => (
                  <div
                    key={line.id}
                    className="rounded-xl border border-border/60 bg-background p-4"
                  >
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-foreground">라켓 {index + 1}</p>

                      {editForm.lines.length > 1 ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-destructive hover:text-destructive"
                          onClick={() => removeEditWorkLine(line.id)}
                        >
                          <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                          삭제
                        </Button>
                      ) : null}
                    </div>

                    <div className="grid gap-4 bp-sm:grid-cols-2">
                      <FormField label="라켓명" htmlFor={`edit-racketName-${line.id}`}>
                        <Input
                          id={`edit-racketName-${line.id}`}
                          value={line.racketName}
                          onChange={(e) =>
                            updateEditWorkLine(line.id, {
                              racketName: e.target.value,
                            })
                          }
                          className="h-10"
                        />
                      </FormField>

                      <FormField label="작업 금액 (선택)" htmlFor={`edit-lineAmount-${line.id}`}>
                        <FormattedNumberInput
                          id={`edit-lineAmount-${line.id}`}
                          min={0}
                          value={line.amount}
                          onValueChange={(amount) =>
                            updateEditWorkLine(line.id, {
                              amount,
                            })
                          }
                          className="h-10"
                        />
                      </FormField>

                      <FormField label="메인 스트링" htmlFor={`edit-mainStringName-${line.id}`}>
                        <Input
                          id={`edit-mainStringName-${line.id}`}
                          value={line.mainStringName}
                          onChange={(e) =>
                            updateEditWorkLine(line.id, {
                              mainStringName: e.target.value,
                            })
                          }
                          className="h-10"
                        />
                      </FormField>

                      <FormField label="크로스 스트링" htmlFor={`edit-crossStringName-${line.id}`}>
                        <Input
                          id={`edit-crossStringName-${line.id}`}
                          value={line.crossStringName}
                          onChange={(e) =>
                            updateEditWorkLine(line.id, {
                              crossStringName: e.target.value,
                            })
                          }
                          className="h-10"
                        />
                      </FormField>

                      <FormField label="메인 텐션" htmlFor={`edit-tensionMain-${line.id}`}>
                        <Input
                          id={`edit-tensionMain-${line.id}`}
                          value={line.tensionMain}
                          onChange={(e) =>
                            updateEditWorkLine(line.id, {
                              tensionMain: e.target.value,
                            })
                          }
                          className="h-10"
                        />
                      </FormField>

                      <FormField label="크로스 텐션" htmlFor={`edit-tensionCross-${line.id}`}>
                        <Input
                          id={`edit-tensionCross-${line.id}`}
                          value={line.tensionCross}
                          onChange={(e) =>
                            updateEditWorkLine(line.id, {
                              tensionCross: e.target.value,
                            })
                          }
                          className="h-10"
                        />
                      </FormField>
                    </div>

                    <div className="mt-4">
                      <FormField label="라켓별 메모 (선택)" htmlFor={`edit-lineNote-${line.id}`}>
                        <Input
                          id={`edit-lineNote-${line.id}`}
                          value={line.note}
                          onChange={(e) =>
                            updateEditWorkLine(line.id, {
                              note: e.target.value,
                            })
                          }
                          className="h-10"
                        />
                      </FormField>
                    </div>
                  </div>
                ))}
              </div>

              {/* Status & Payment Info */}
              <div className="rounded-xl border border-border/60 bg-background/70 p-4 space-y-3">
                <p className="text-sm font-semibold text-foreground">상태/결제 정보</p>
                <div className="grid gap-3 grid-cols-2">
                  <FormField label="작업 상태" htmlFor="edit-status">
                    <Select
                      id="edit-status"
                      value={editForm.status}
                      onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}
                    >
                      {Object.entries(RECORD_STATUS_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  {canEditPendingPayment && (
                    <>
                      <FormField label="결제수단" htmlFor="edit-paymentMethod">
                        <Select
                          id="edit-paymentMethod"
                          value={editForm.paymentMethod}
                          onChange={(e) =>
                            setEditForm({
                              ...editForm,
                              paymentMethod: e.target.value,
                            })
                          }
                        >
                          {Object.entries(PAYMENT_METHOD_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </Select>
                      </FormField>
                      <FormField label="결제 금액" htmlFor="edit-paymentAmount">
                        <FormattedNumberInput
                          id="edit-paymentAmount"
                          min={0}
                          value={editForm.paymentAmount}
                          onValueChange={(paymentAmount) =>
                            setEditForm({
                              ...editForm,
                              paymentAmount,
                            })
                          }
                          className="h-10"
                        />
                      </FormField>
                    </>
                  )}
                </div>
              </div>
              <div className="rounded-xl border border-border/60 bg-background px-4 py-3">
                <div className="grid gap-3 bp-sm:grid-cols-3">
                  <div>
                    <p className="text-xs font-medium text-muted-foreground">라켓별 금액 합계</p>
                    <p className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                      {formatCurrency(editLineTotalAmount)}
                    </p>
                  </div>

                  <div>
                    <p className="text-xs font-medium text-muted-foreground">전체 결제금액</p>
                    <p className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                      {formatCurrency(editPaymentAmount)}
                    </p>
                  </div>

                  <div>
                    <p className="text-xs font-medium text-muted-foreground">차액</p>
                    <p
                      className={cn(
                        "mt-1 text-sm font-semibold tabular-nums",
                        editPaymentDifference === 0 ? "text-muted-foreground" : "text-warning",
                      )}
                    >
                      {formatCurrency(editPaymentDifference)}
                    </p>
                  </div>
                </div>

                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  수정 시에도 전체 결제금액은 라켓별 합계와 별도로 저장됩니다. 현장 할인이나
                  추가비가 있으면 차액으로 관리하세요.
                </p>
              </div>
              {/* Memo */}
              <FormField label="작업 메모" htmlFor="edit-memo">
                <textarea
                  id="edit-memo"
                  value={editForm.memo}
                  onChange={(e) => setEditForm({ ...editForm, memo: e.target.value })}
                  className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-ring/20 focus:border-ring hover:border-ring/50 min-h-[80px] resize-none"
                />
              </FormField>

              {editMessage && <Message type="error">{editMessage}</Message>}
              <div className="sticky bottom-0 z-10 flex justify-end gap-2 border-t bg-card py-3">
                <Button variant="outline" onClick={closePanel}>닫기</Button>
                <Button ref={editButton} disabled={busy} onClick={() => setConfirming("edit")}>수정 저장</Button>
              </div>
            </fieldset>}
          </div>}
          {editingRecord && action && <AdminConfirmDialog
            open={Boolean(confirming)} onOpenChange={open => { if (!open && !busy) setConfirming(null); }}
            title={confirming === "advance" ? action.label + " 확인" : "기록 수정 확인"}
            description={editingRecord.customerName + " · " + KIND_LABELS[editingRecord.kind as keyof typeof KIND_LABELS] +
              (confirming === "advance" ? "\n작업 상태만 변경합니다. 결제 기록은 그대로 유지됩니다." :
                "\n입력한 작업 정보와 수정 가능한 미결제 금액·수단을 저장합니다. 결제 확정이나 환불은 실행하지 않습니다.")}
            statusChange={[RECORD_STATUS_LABELS[editingRecord.status as keyof typeof RECORD_STATUS_LABELS],
              RECORD_STATUS_LABELS[(confirming === "advance" ? action.status : editForm.status) as keyof typeof RECORD_STATUS_LABELS]]}
            confirmText={confirming === "advance" ? action.label : "수정 저장"} confirmDisabled={busy}
            restoreFocus={() => (correction ? editButton : advanceButton).current?.focus()}
            onConfirm={() => { const advance = confirming === "advance"; setConfirming(null); void saveChanges(advance); }}
          />}
        </SheetContent>
      </Sheet>
    </div>
  );
}
