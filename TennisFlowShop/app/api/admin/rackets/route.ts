import { racketList } from "./list";
import { revalidateTag } from "next/cache";
import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import {
  RACKET_BRANDS,
  normalizeAndValidateGripSize,
  normalizeAndValidateStringPattern,
} from "@/lib/constants";
import { normalizeItemShippingFee } from "@/lib/shipping-fee";
import { requireAdmin } from "@/lib/admin.guard";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { appendAdminAudit } from "@/lib/admin/appendAdminAudit";
import { HOME_RACKETS_CACHE_TAG } from "@/lib/home/home-preview";

export const dynamic = "force-dynamic";
function normalizeRacketMarketing(value: any) {
  return {
    isFeatured: value?.isFeatured === true,
    isNew: value?.isNew === true,
    isSale: value?.isSale === true,
    salePrice: Math.max(0, Number(value?.salePrice ?? 0) || 0),
  };
}

export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;
  try {
    const db = (await clientPromise).db();
    const { pipeline, page, pageSize } = racketList(new URL(req.url).searchParams);
    const [result] = await db.collection("used_rackets").aggregate(pipeline).toArray();
    const items = result.items.map(({ _id, ...row }: import("mongodb").Document) => ({
      ...row, id: String(_id), marketing: normalizeRacketMarketing(row.marketing),
    }));
    const counts = result.counts[0] ?? { all: 0, sellable: 0, active: 0, sold: 0, hidden: 0 };
    return NextResponse.json({ items, total: result.total[0]?.value ?? 0, page, pageSize, counts },
      { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ message: "라켓과 대여 현황을 확인하지 못했습니다." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;
  const csrf = verifyAdminCsrf(req);
  if (!csrf.ok) return csrf.res;
  const db = (await clientPromise).db();
  let body: any;
  try {
    body = await req.json();
  } catch (e) {
    console.error("[POST /api/admin/rackets] invalid json", e);
    return NextResponse.json({ message: "INVALID_JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ message: "INVALID_BODY" }, { status: 400 });
  }

  // 검증
  const doc = {
    brand: String(body.brand ?? "")
      .trim()
      .toLowerCase(),
    model: String(body.model ?? "").trim(),
    year: Number(body.year ?? 0) || null,
    // 검색 키워드
    searchKeywords: Array.isArray(body.searchKeywords)
      ? body.searchKeywords.map((k: any) => String(k).trim()).filter((k: string) => k.length > 0)
      : [],
    spec: {
      weight:
        body.spec?.weight != null && body.spec?.weight !== "" ? Number(body.spec.weight) : null,
      balance:
        body.spec?.balance != null && body.spec?.balance !== "" ? Number(body.spec.balance) : null,
      headSize:
        body.spec?.headSize != null && body.spec?.headSize !== ""
          ? Number(body.spec.headSize)
          : null,
      lengthIn:
        body.spec?.lengthIn != null && body.spec?.lengthIn !== ""
          ? Number(body.spec.lengthIn)
          : null,
      swingWeight:
        body.spec?.swingWeight != null && body.spec?.swingWeight !== ""
          ? Number(body.spec.swingWeight)
          : null,
      stiffnessRa:
        body.spec?.stiffnessRa != null && body.spec?.stiffnessRa !== ""
          ? Number(body.spec.stiffnessRa)
          : null,
      // 서버에서도 value 검증/정규화 수행(클라이언트 우회 요청 방어)
      pattern: normalizeAndValidateStringPattern(body.spec?.pattern ?? ""),
      gripSize: normalizeAndValidateGripSize(body.spec?.gripSize ?? ""),
    },
    condition: body.condition ?? "B", // A/B/C
    price: Number(body.price ?? 0),
    shippingFee: normalizeItemShippingFee(body.shippingFee),
    images: Array.isArray(body.images) ? body.images : [],
    status: body.status ?? "available", // available | rented | sold | inactive
    isVisible: body.isVisible === false ? false : true,
    rental: {
      enabled: !!body?.rental?.enabled,
      deposit: Number(body?.rental?.deposit ?? 0),
      fee: {
        d7: Number(body?.rental?.fee?.d7 ?? 0),
        d15: Number(body?.rental?.fee?.d15 ?? 0),
        d30: Number(body?.rental?.fee?.d30 ?? 0),
      },
      disabledReason: String(body?.rental?.disabledReason ?? "").trim(),
    },
    quantity: Math.max(1, Number(body.quantity ?? 1)),
    marketing: normalizeRacketMarketing(body.marketing),
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  if (
    doc.marketing.isSale &&
    (doc.marketing.salePrice < 1 || doc.marketing.salePrice >= doc.price)
  ) {
    return NextResponse.json(
      { message: "할인가는 1원 이상이며 정가보다 낮아야 합니다." },
      { status: 400 },
    );
  }

  if (doc.rental.enabled === false && !doc.rental.disabledReason) {
    return NextResponse.json({ message: "대여 불가 시 사유 입력이 필요합니다." }, { status: 400 });
  }

  if (!doc.spec.pattern) {
    return NextResponse.json({ message: "스트링 패턴 값이 유효하지 않습니다." }, { status: 400 });
  }
  if (!doc.spec.gripSize) {
    return NextResponse.json({ message: "그립 사이즈 값이 유효하지 않습니다." }, { status: 400 });
  }

  const brandOk = RACKET_BRANDS.some((b) => b.value === doc.brand);
  if (!brandOk)
    return NextResponse.json({ message: "브랜드 값이 유효하지 않습니다." }, { status: 400 });

  // spec 숫자 필드 유효성(숫자/빈값/null만 허용)
  for (const k of [
    "weight",
    "balance",
    "headSize",
    "lengthIn",
    "swingWeight",
    "stiffnessRa",
  ] as const) {
    const v = (doc as any).spec?.[k];
    if (v !== null && v !== undefined && !Number.isFinite(v)) {
      return NextResponse.json({ message: `spec.${k} 값이 유효하지 않습니다.` }, { status: 400 });
    }
  }

  const res = await db.collection("used_rackets").insertOne(doc as any);
  await appendAdminAudit(
    db,
    {
      type: "racket.create",
      actorId: guard.admin._id,
      targetId: res.insertedId,
      message: "관리자 라켓 등록",
      diff: {
        targetType: "racket",
        after: {
          brand: doc.brand,
          model: doc.model,
          name: doc.model,
          status: doc.status,
          condition: doc.condition,
          price: doc.price,
          rentalAvailable: doc.rental?.enabled ?? false,
          quantity: doc.quantity,
        },
        metadata: {
          createdKeys: Object.keys(doc),
          actor: {
            id: String(guard.admin._id),
            email: guard.admin.email ?? null,
            name: guard.admin.name ?? null,
            role: guard.admin.role ?? "admin",
          },
          imageCount: Array.isArray(doc.images) ? doc.images.length : 0,
        },
      },
    },
    req,
  );
  revalidateTag(HOME_RACKETS_CACHE_TAG);
  return NextResponse.json({ ok: true, id: res.insertedId.toString() });
}
