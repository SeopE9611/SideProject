import { appendAudit } from "@/lib/audit";
import { isSuperAdminRole } from "@/lib/admin/roles";
import { isExcludedOfflinePayment, newOfflinePayment, OfflinePaymentConflict } from "@/lib/offline/payment-accounting";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { requireAdmin } from "@/lib/admin.guard";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { appendAdminAudit } from "@/lib/admin/appendAdminAudit";
import { offlineRecordCreateSchema } from "@/lib/offline/validators";
import { maskPhone, normalizePhone } from "@/lib/offline/normalizers";
import { getKstTodayRange, parseKstYmdBoundary } from "@/lib/date/kst";

const KIND_VALUES = ["stringing", "package_sale", "etc"] as const;
const STATUS_VALUES = ["received", "in_progress", "completed", "picked_up", "canceled"] as const;
const PAYMENT_STATUS_VALUES = ["pending", "paid", "refunded"] as const;
const PAYMENT_METHOD_VALUES = ["cash", "card", "bank_transfer", "etc"] as const;

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parsePositiveInt(value: string | null, fallback: number, max?: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  const normalized = Math.floor(parsed);
  return max ? Math.min(normalized, max) : normalized;
}

function parseDateBoundary(value: string | null, boundary: "from" | "to") {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
  const date = dateOnly
    ? parseKstYmdBoundary(trimmed, boundary)
    : new Date(trimmed);
  return !date || Number.isNaN(date.getTime()) ? null : date;
}

function enumFilter<T extends readonly string[]>(value: string | null, allowed: T, field: string) {
  if (!value) return { ok: true as const, filter: null };
  if (!allowed.includes(value)) return { ok: false as const, message: `invalid ${field}` };
  return { ok: true as const, filter: value };
}

function formatLineSummary(
  lines?: Array<{
    racketName?: string;
    stringName?: string;
    tensionMain?: string;
    tensionCross?: string;
  }>,
): string {
  if (!Array.isArray(lines) || lines.length === 0) return "작업 내용 미입력";
  const summary = lines
    .map((line) => {
      const main = String(line.tensionMain ?? "").trim();
      const cross = String(line.tensionCross ?? "").trim();
      const tension = main || cross ? `${main || "-"}/${cross || "-"}` : "";
      return [String(line.racketName ?? "").trim(), String(line.stringName ?? "").trim(), tension]
        .filter(Boolean)
        .join(" · ");
    })
    .filter(Boolean)
    .join(", ");
  return summary || "작업 내용 미입력";
}

function serializeRecord(d: Record<string, any>) {
  return {
    id: String(d._id),
    workRevision: d.workRevision === undefined ? 0 : d.workRevision,
    offlineCustomerId: d.offlineCustomerId ? String(d.offlineCustomerId) : null,
    occurredAt:
      d.occurredAt instanceof Date
        ? d.occurredAt.toISOString()
        : (d.occurredAt ?? d.createdAt ?? null),
    customerName: d.customerSnapshot?.name || "",
    customerPhoneMasked: maskPhone(d.customerSnapshot?.phone || ""),
    maskedPhone: maskPhone(d.customerSnapshot?.phone || ""),
    kind: d.kind,
    lineSummary: formatLineSummary(d.lines),
    lines: d.lines || [],
    memo: d.memo || "",
    source: d.source || null,
    privatePaymentId: d.privatePaymentId ? String(d.privatePaymentId) : null,
    revenueExcluded: d.revenueExcluded === true,
    privatePaymentSync: d.privatePaymentSync
      ? {
          paymentStatus: d.privatePaymentSync.paymentStatus,
          canceledAt:
            d.privatePaymentSync.canceledAt instanceof Date
              ? d.privatePaymentSync.canceledAt.toISOString()
              : (d.privatePaymentSync.canceledAt ?? null),
          syncedAt:
            d.privatePaymentSync.syncedAt instanceof Date
              ? d.privatePaymentSync.syncedAt.toISOString()
              : (d.privatePaymentSync.syncedAt ?? null),
          cancelReason:
            typeof d.privatePaymentSync.cancelReason === "string"
              ? d.privatePaymentSync.cancelReason
              : null,
        }
      : undefined,
    payment: d.payment,
    paymentAccounting: d.paymentAccounting,
    paymentExcluded: isExcludedOfflinePayment(d),
    points: {
      earn: typeof d.points?.earn === "number" ? d.points.earn : null,
      use: typeof d.points?.use === "number" ? d.points.use : null,
      grantTxId: d.points?.grantTxId ? String(d.points.grantTxId) : null,
      deductTxId: d.points?.deductTxId ? String(d.points.deductTxId) : null,
      grantRevertTxId: d.points?.grantRevertTxId ? String(d.points.grantRevertTxId) : null,
      grantRevertedAt:
        d.points?.grantRevertedAt instanceof Date
          ? d.points.grantRevertedAt.toISOString()
          : (d.points?.grantRevertedAt ?? null),
      grantRevertedBy: d.points?.grantRevertedBy ? String(d.points.grantRevertedBy) : null,
      grantRevertReason:
        typeof d.points?.grantRevertReason === "string" ? d.points.grantRevertReason : null,
      deductRevertTxId: d.points?.deductRevertTxId ? String(d.points.deductRevertTxId) : null,
      deductRevertedAt:
        d.points?.deductRevertedAt instanceof Date
          ? d.points.deductRevertedAt.toISOString()
          : (d.points?.deductRevertedAt ?? null),
      deductRevertedBy: d.points?.deductRevertedBy ? String(d.points.deductRevertedBy) : null,
      deductRevertReason:
        typeof d.points?.deductRevertReason === "string" ? d.points.deductRevertReason : null,
    },
    packageUsage: {
      reverted: Boolean(d.packageUsage?.revertedAt),
      passId: d.packageUsage?.passId ? String(d.packageUsage.passId) : null,
      usedCount: typeof d.packageUsage?.usedCount === "number" ? d.packageUsage.usedCount : null,
      consumptionId: d.packageUsage?.consumptionId ? String(d.packageUsage.consumptionId) : null,
    },
    status: d.status,
    createdAt: d.createdAt instanceof Date ? d.createdAt.toISOString() : (d.createdAt ?? null),
    updatedAt: d.updatedAt instanceof Date ? d.updatedAt.toISOString() : (d.updatedAt ?? null),
  };
}

export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;

  const url = new URL(req.url);
  const page = parsePositiveInt(url.searchParams.get("page"), 1);
  const limit = parsePositiveInt(url.searchParams.get("limit"), 20, 100);
  const from = parseDateBoundary(url.searchParams.get("from"), "from");
  const to = parseDateBoundary(url.searchParams.get("to"), "to");
  if ((url.searchParams.get("from") && !from) || (url.searchParams.get("to") && !to)) {
    return NextResponse.json({ message: "invalid date filter" }, { status: 400 });
  }

  const kind = enumFilter(url.searchParams.get("kind"), KIND_VALUES, "kind");
  const status = enumFilter(url.searchParams.get("status"), STATUS_VALUES, "status");
  const paymentStatus = enumFilter(
    url.searchParams.get("paymentStatus"),
    PAYMENT_STATUS_VALUES,
    "paymentStatus",
  );
  const paymentMethod = enumFilter(
    url.searchParams.get("paymentMethod"),
    PAYMENT_METHOD_VALUES,
    "paymentMethod",
  );
  for (const result of [kind, status, paymentStatus, paymentMethod]) {
    if (!result.ok) return NextResponse.json({ message: result.message }, { status: 400 });
  }

  const and: Record<string, unknown>[] = [];
  if (from || to) {
    const range: Record<string, Date> = {};
    if (from) range.$gte = from;
    if (to) range.$lte = to;
    and.push({
      $or: [
        { occurredAt: range },
        { occurredAt: { $exists: false }, createdAt: range },
        { occurredAt: null, createdAt: range },
      ],
    });
  }
  const name = (url.searchParams.get("name") || "").trim();
  if (name) and.push({ "customerSnapshot.name": new RegExp(escapeRegex(name), "i") });
  const phone = (url.searchParams.get("phone") || "").trim();
  if (phone) {
    const normalizedPhone = normalizePhone(phone);
    const phoneOr: Record<string, unknown>[] = [
      { "customerSnapshot.phone": new RegExp(escapeRegex(phone), "i") },
    ];
    if (normalizedPhone) {
      const loosePhonePattern = normalizedPhone.split("").map(escapeRegex).join("\\D*");
      phoneOr.push({ "customerSnapshot.phone": new RegExp(loosePhonePattern) });
    }
    and.push({ $or: phoneOr });
  }
  if (kind.filter) and.push({ kind: kind.filter });
  if (status.filter) and.push({ status: status.filter });
  if (paymentStatus.filter) and.push({ "payment.status": paymentStatus.filter });
  if (paymentMethod.filter) and.push({ "payment.method": paymentMethod.filter });

  // 상세 필터는 공통 모수에 적용하고 선택한 업무 조건은 목록에만 더한다.
  const active = { "payment.status": { $ne: "refunded" }, "privatePaymentSync.paymentStatus": { $ne: "결제취소" } };
  const tasks = {
    received: { ...active, status: "received" },
    in_progress: { ...active, status: "in_progress" },
    waiting: { ...active, status: "completed", kind: "stringing" },
    unpaid: {
      status: { $ne: "canceled" }, "payment.status": "pending",
      source: { $ne: "private_payment" }, revenueExcluded: { $ne: true },
      privatePaymentId: { $exists: false }, privatePaymentSync: null, paymentAccounting: null,
    },
  };
  const task = url.searchParams.get("task");
  if (task && !Object.hasOwn(tasks, task)) {
    return NextResponse.json({ message: "invalid task" }, { status: 400 });
  }
  const collection = guard.db.collection("offline_service_records");
  const withTask = (key: keyof typeof tasks) => ({ $and: [...and, tasks[key]] });
  const taskCounts = url.searchParams.get("includeTasks") === "1"
    ? Object.fromEntries(await Promise.all((Object.keys(tasks) as (keyof typeof tasks)[]).map(
        async key => [key, await collection.countDocuments(withTask(key))] as const,
      )))
    : undefined;
  if (task) and.push(tasks[task as keyof typeof tasks]);
  switch (url.searchParams.get("quick")) {
    case "picked_up": and.push({ status: "picked_up" }); break;
    case "paid": and.push({ "payment.status": "paid" }); break;
    case "package_sale": and.push({ kind: "package_sale" }); break;
    case "today": {
      const today = getKstTodayRange();
      const range = { $gte: parseDateBoundary(today.from, "from"), $lte: parseDateBoundary(today.to, "to") };
      and.push({ $or: [{ occurredAt: range }, { occurredAt: null, createdAt: range }] });
      break;
    }
  }
  const filter = and.length ? { $and: and } : {};
  const projection = {
    offlineCustomerId: 1,
    customerSnapshot: 1,
    kind: 1,
    occurredAt: 1,
    createdAt: 1,
    updatedAt: 1,
    workRevision: 1,
    status: 1,
    payment: 1,
    paymentAccounting: 1,
    points: 1,
    packageUsage: 1,
    lines: 1,
    memo: 1,
    source: 1,
    privatePaymentId: 1,
    revenueExcluded: 1,
    privatePaymentSync: 1,
  };
  const total = task && taskCounts && !url.searchParams.get("quick")
    ? taskCounts[task] : await collection.countDocuments(filter);
  const items = await guard.db
    .collection("offline_service_records")
    .find(filter, { projection })
    .sort({ occurredAt: -1, createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .toArray();

  return NextResponse.json({
    items: items.map(serializeRecord),
    taskCounts,
    canCorrectPayment: isSuperAdminRole(guard.admin.role),
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit),
  });
}

export async function POST(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;
  const csrf = verifyAdminCsrf(req);
  if (!csrf.ok) return csrf.res;
  const idempotencyKey = req.headers.get("Idempotency-Key")?.trim();
  if (!idempotencyKey || idempotencyKey.length > 200) {
    return NextResponse.json({ message: "invalid Idempotency-Key" }, { status: 400 });
  }
  const body = await req.json().catch(() => null);
  const parsed = offlineRecordCreateSchema.safeParse(body);
  if (!parsed.success)
    return NextResponse.json(
      { message: "invalid body", issues: parsed.error.flatten() },
      { status: 400 },
    );
  const inputPayment = parsed.data.payment;
  if (inputPayment.status === "refunded") {
    return NextResponse.json({ message: "새 기록을 환불 상태로 등록할 수 없습니다." }, { status: 400 });
  }
  let paid: ReturnType<typeof newOfflinePayment> | undefined;
  if (inputPayment.status === "paid") {
    if (!Number.isSafeInteger(inputPayment.amount) || inputPayment.amount <= 0 || !inputPayment.paidAt) {
      return NextResponse.json({ message: "결제금액과 실제 결제일을 입력해 주세요." }, { status: 400 });
    }
    try {
      paid = newOfflinePayment(idempotencyKey, { ...inputPayment, paidAt: inputPayment.paidAt }, String(guard.admin._id), new Date());
    } catch (error) {
      if (error instanceof OfflinePaymentConflict) return NextResponse.json({ message: error.message }, { status: 400 });
      throw error;
    }
  }
  if (!ObjectId.isValid(parsed.data.offlineCustomerId))
    return NextResponse.json({ message: "invalid customer" }, { status: 400 });
  const records = guard.db.collection("offline_service_records");
  const customerId = new ObjectId(parsed.data.offlineCustomerId);
  const session = guard.db.client.startSession();
  let recordId: ObjectId | null = null;
  let created = false;

  try {
    await session.withTransaction(async () => {
      created = false;
      const existing = await records.findOne({ idempotencyKey }, { projection: { _id: 1 }, session });
      if (existing) {
        recordId = existing._id;
        return;
      }

      const customer = await guard.db.collection("offline_customers").findOne(
        { _id: customerId },
        { projection: { name: 1, phone: 1, email: 1, linkedUserId: 1 }, session },
      );
      if (!customer) return;

      const now = new Date();
      const doc: Record<string, any> = {
        ...parsed.data,
        offlineCustomerId: customerId,
        userId:
          customer.linkedUserId ??
          (parsed.data.userId && ObjectId.isValid(parsed.data.userId)
            ? new ObjectId(parsed.data.userId)
            : null),
        customerSnapshot: {
          name: customer.name || "",
          phone: customer.phone || "",
          email: customer.email || null,
        },
        source: "offline_admin",
        workRevision: 0,
        idempotencyKey,
        occurredAt: parsed.data.occurredAt ? new Date(parsed.data.occurredAt) : now,
        payment: {
          ...parsed.data.payment,
          paidAt: paid?.occurredAt ?? undefined,
        },
        ...(paid ? { paymentAccounting: { version: 1, revision: 1, paid, refund: null } } : {}),
        createdAt: now,
        updatedAt: now,
        createdBy: guard.admin._id,
      };
      const result = await records.insertOne(doc, { session });
      const paidAmount = doc.payment?.status === "paid" ? Number(doc.payment?.amount || 0) : 0;
      await guard.db.collection("offline_customers").updateOne(
        { _id: customerId },
        {
          $inc: {
            "stats.visitCount": 1,
            "stats.totalPaid": paidAmount,
            "stats.totalServiceCount": 1,
          },
          $set: {
            "stats.lastVisitedAt": doc.occurredAt,
            updatedAt: now,
            updatedBy: guard.admin._id,
          },
        },
        { session },
      );
      if (paid) {
        await appendAudit(guard.db, {
          type: "offline_record_create",
          actorId: guard.admin._id,
          targetId: result.insertedId,
          requestId: idempotencyKey,
          message: "오프라인 결제완료 기록 등록",
          diff: { paid },
        }, req, session);
      }
      recordId = result.insertedId;
      created = true;
    });
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    const existing = await records.findOne({ idempotencyKey }, { projection: { _id: 1 } });
    if (!existing) throw error;
    recordId = existing._id;
    created = false;
  } finally {
    await session.endSession();
  }

  if (!recordId) {
    return NextResponse.json({ message: "offline customer not found" }, { status: 404 });
  }
  if (created && !paid) {
    await appendAdminAudit(
      guard.db,
      {
        type: "offline_record_create",
        actorId: guard.admin._id,
        targetId: recordId,
        message: "오프라인 작업/매출 등록",
      },
      req,
    );
  }
  return NextResponse.json({ id: String(recordId) }, { status: 201 });
}
