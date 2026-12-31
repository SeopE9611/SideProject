import { productDeleteBlock } from "@/lib/admin/product-delete-guard.server";
import { productRevision, validRevision } from "../revision";
import { updateProductStockWithAudit } from "@/lib/product-stock-audit";
import { requireAdmin } from "@/lib/admin.guard";
import { verifyAdminCsrf } from "@/lib/admin/verifyAdminCsrf";
import { getHangulInitials } from "@/lib/hangul-utils";
import { getDb } from "@/lib/mongodb";
import { normalizeItemShippingFee } from "@/lib/shipping-fee";
import { appendAdminAudit } from "@/lib/admin/appendAdminAudit";
import type {
  AdminProductMutationResponseDto,
  ProductColorInventory,
  ProductGaugeInventory,
  ProductVariantInventory,
  AdminProductUpdateRequestDto,
} from "@/types/admin/products";
import { ObjectId } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { HOME_PRODUCTS_CACHE_TAG } from "@/lib/home/home-preview";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
function normalizeVariantInventories(value: unknown): ProductVariantInventory[] {
  if (!Array.isArray(value)) return [];
  return value
    .map<ProductVariantInventory | null>((item) => {
      const row = asRecord(item);
      if (!row) return null;
      const colorValue = asString(row.colorValue).trim();
      const gaugeValue = asString(row.gaugeValue).trim();
      if (!colorValue || !gaugeValue) return null;
      const stockNumber = Number(row.stock);
      return {
        colorValue,
        ...(typeof row.colorLabel === "string" && row.colorLabel.trim()
          ? { colorLabel: row.colorLabel.trim() }
          : {}),
        ...(typeof row.colorHex === "string" && row.colorHex.trim()
          ? { colorHex: row.colorHex.trim() }
          : {}),
        ...(typeof row.colorImage === "string" && row.colorImage.trim()
          ? { colorImage: row.colorImage.trim() }
          : {}),
        gaugeValue,
        ...(typeof row.gaugeLabel === "string" && row.gaugeLabel.trim()
          ? { gaugeLabel: row.gaugeLabel.trim() }
          : {}),
        stock: Number.isFinite(stockNumber) && stockNumber >= 0 ? stockNumber : 0,
        isSoldOut: asBoolean(row.isSoldOut),
        showWhenSoldOut: row.showWhenSoldOut === false ? false : true,
      };
    })
    .filter((row): row is ProductVariantInventory => row !== null);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function asBoolean(value: unknown): boolean {
  return typeof value === "boolean" ? value : false;
}

function normalizeGaugeInventories(value: unknown): ProductGaugeInventory[] {
  if (!Array.isArray(value)) return [];
  const normalized = value
    .map<ProductGaugeInventory | null>((item) => {
      const row = asRecord(item);
      if (!row) return null;
      const gaugeValue = asString(row.value).trim();
      if (!gaugeValue) return null;
      const stockNumber = Number(row.stock);

      const normalizedRow: ProductGaugeInventory = {
        value: gaugeValue,
        ...(typeof row.label === "string" && row.label.trim() ? { label: row.label.trim() } : {}),
        stock: Number.isFinite(stockNumber) && stockNumber > 0 ? stockNumber : 0,
        isSoldOut: asBoolean(row.isSoldOut),
      };

      return normalizedRow;
    })
    .filter((row): row is ProductGaugeInventory => row !== null);
  const seen = new Set<string>();
  return normalized.filter((row) => {
    if (seen.has(row.value)) return false;
    seen.add(row.value);
    return true;
  });
}
function normalizeColorInventories(value: unknown): ProductColorInventory[] {
  if (!Array.isArray(value)) return [];
  const normalized = value
    .map<ProductColorInventory | null>((item) => {
      const row = asRecord(item);
      if (!row) return null;
      const colorValue = asString(row.value).trim();
      if (!colorValue) return null;
      const stockNumber = Number(row.stock);
      const normalizedRow: ProductColorInventory = {
        value: colorValue,
        ...(typeof row.label === "string" && row.label.trim() ? { label: row.label.trim() } : {}),
        ...(typeof row.colorHex === "string" && row.colorHex.trim()
          ? { colorHex: row.colorHex.trim() }
          : {}),
        ...(typeof row.image === "string" && row.image.trim() ? { image: row.image.trim() } : {}),
        stock: Number.isFinite(stockNumber) && stockNumber > 0 ? stockNumber : 0,
        isSoldOut: asBoolean(row.isSoldOut),
      };
      return normalizedRow;
    })
    .filter((row): row is ProductColorInventory => row !== null);
  const seen = new Set<string>();
  return normalized.filter((row) => {
    if (seen.has(row.value)) return false;
    seen.add(row.value);
    return true;
  });
}

function toProductAuditSnapshot(doc: Record<string, unknown> | null) {
  const safe = doc ?? {};
  const inventory = asRecord(safe.inventory);
  return {
    name: asString(safe.name),
    brand: asString(safe.brand),
    price: typeof safe.price === "number" ? safe.price : null,
    stock: typeof inventory?.stock === "number" ? inventory.stock : null,
    status: asString(safe.status) || undefined,
    isActive: typeof safe.isActive === "boolean" ? (safe.isActive as boolean) : undefined,
    isPublished: typeof safe.isPublished === "boolean" ? (safe.isPublished as boolean) : undefined,
    imageCount: Array.isArray(safe.images) ? safe.images.length : 0,
    isVisible: safe.isVisible !== false,
  };
}

function parseUpdateRequest(raw: unknown): AdminProductUpdateRequestDto | null {
  const body = asRecord(raw);
  if (!body) return null;
  const gaugeInventories = normalizeGaugeInventories(body.gaugeInventories);
  const legacyGaugeOptions = asStringArray(body.gaugeOptions)
    .map((g) => g.trim())
    .filter((g) => g.length > 0);
  const gaugeOptions =
    gaugeInventories.length > 0 ? gaugeInventories.map((row) => row.value) : legacyGaugeOptions;
  const normalizedGauge = gaugeOptions[0] ?? asString(body.gauge);
  const colorInventories = normalizeColorInventories(body.colorInventories);
  const variantInventories = normalizeVariantInventories(body.variantInventories);
  const legacyColorOptions = asStringArray(body.colorOptions)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  const colorOptions =
    colorInventories.length > 0 ? colorInventories.map((row) => row.value) : legacyColorOptions;
  const normalizedColor = colorOptions[0] ?? asString(body.color);

  return {
    name: asString(body.name),
    sku: asString(body.sku),
    shortDescription: asString(body.shortDescription),
    description: asString(body.description),
    brand: asString(body.brand),
    material: asString(body.material),
    gauge: normalizedGauge,
    gaugeOptions,
    gaugeInventories: gaugeInventories.length > 0 ? gaugeInventories : undefined,
    color: normalizedColor,
    colorOptions,
    colorInventories: colorInventories.length > 0 ? colorInventories : undefined,
    variantInventories: variantInventories.length > 0 ? variantInventories : undefined,
    length: asString(body.length),
    mountingFee: asNumber(body.mountingFee),
    price: asNumber(body.price),
    shippingFee: normalizeItemShippingFee(body.shippingFee),
    features: asRecord(body.features) ?? {},
    tags: asRecord(body.tags) ?? {},
    specifications: asRecord(body.specifications) ?? {},
    additionalFeatures: asString(body.additionalFeatures),
    images: asStringArray(body.images),
    inventory: asRecord(body.inventory) ?? {},
    searchKeywords: asStringArray(body.searchKeywords),
    isVisible: body.isVisible === false ? false : true,
  };
}

function invalidIdResponse() {
  return NextResponse.json({ message: "유효하지 않은 상품 ID입니다." }, { status: 400 });
}

/**
 * 단일 상품 조회 (관리자)
 * - 스트링 수정 페이지(/admin/products/[id]/edit)에서 GET /api/admin/products/:id 로 호출.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;

  const { id } = await params;
  if (!ObjectId.isValid(id)) return invalidIdResponse();

  try {
    const db = await getDb();
    const prod = await db
      .collection("products")
      .findOne(
        { _id: new ObjectId(id), isDeleted: { $ne: true } },
        { projection: { paymentGuardRevision: 0, isDeleted: 0 } },
      );

    if (!prod) {
      return NextResponse.json({ message: "상품을 찾을 수 없습니다." }, { status: 404 });
    }

    return NextResponse.json({
      product: {
        ...prod,
        productRevision: productRevision(prod),
        shippingFee: normalizeItemShippingFee((prod as Record<string, unknown>).shippingFee),
        _id: prod._id.toString(),
      },
    });
  } catch (err) {
    console.error("[admin/products/[id]] get error", err);
    return NextResponse.json({ message: "서버 오류" }, { status: 500 });
  }
}

function mutationFilter(id: ObjectId, expected: number) {
  return {
    _id: id,
    isDeleted: { $ne: true },
    ...(expected === 0
      ? { $or: [{ productRevision: { $exists: false } }, { productRevision: 0 }] }
      : { productRevision: expected }),
  };
}

function staleScreen() {
  return NextResponse.json({
    message: "상품 정보가 변경되었거나 화면이 오래되었습니다. 새로고침 후 다시 시도해 주세요.",
  }, { status: 400 });
}

function mutationConflict(doc: Record<string, unknown> | null, deleting: boolean) {
  if (!doc) return NextResponse.json({ message: "상품을 찾을 수 없습니다." }, { status: 404 });
  const message = doc.isDeleted === true
    ? "이미 삭제된 상품입니다. 상품 목록을 확인해 주세요."
    : deleting
      ? "삭제를 확인하는 동안 상품 정보가 변경되었습니다. 최신 정보를 확인한 후 다시 선택해 주세요."
      : "다른 작업으로 상품 정보 또는 재고가 변경되었습니다. 최신 정보를 확인한 후 다시 저장해 주세요.";
  return NextResponse.json({ message }, { status: 409 });
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;
  const csrf = verifyAdminCsrf(req);
  if (!csrf.ok) return csrf.res;

  try {
    const rawBody = asRecord(await req.json().catch(() => null));
    const expected = rawBody?.expectedRevision;
    if (!validRevision(expected)) return staleScreen();
    const requestDto = parseUpdateRequest(rawBody);
    if (!requestDto) {
      return NextResponse.json({ message: "요청 바디 형식이 잘못되었습니다." }, { status: 400 });
    }

    const { id } = await params;
    if (!ObjectId.isValid(id)) return invalidIdResponse();

    const inventory = requestDto.inventory;
    if ("isSale" in inventory && typeof inventory.isSale !== "boolean") {
      const { isTruthySaleFlag } = await import("@/lib/product-pricing");
      inventory.isSale = isTruthySaleFlag(inventory.isSale);
    }

    const updateData = {
      ...requestDto,
      searchInitials: getHangulInitials(requestDto.name),
      brandInitials: getHangulInitials(requestDto.brand),
    };

    const db = await getDb();
    const products = db.collection("products");
    const _id = new ObjectId(id);
    const beforeDoc = await products.findOne({ _id });
    if (!beforeDoc || beforeDoc.isDeleted === true || productRevision(beforeDoc) !== expected) {
      return mutationConflict(beforeDoc, false);
    }
    const filter = mutationFilter(_id, expected);
    const result = await updateProductStockWithAudit(db, {
      operationId: new ObjectId().toHexString(), reason: "admin_product_updated",
      mode: "admin", actorId: String(guard.admin._id),
    }, filter, { $set: updateData });
    if (!result.matchedCount) return mutationConflict(await products.findOne({ _id }), false);
    revalidateTag(HOME_PRODUCTS_CACHE_TAG);

    const before = toProductAuditSnapshot(beforeDoc);
    const after = toProductAuditSnapshot({ ...beforeDoc, ...updateData });
    await appendAdminAudit(
      db,
      {
        type: "product.update",
        actorId: guard.admin._id,
        targetId: id,
        message: "관리자 상품 수정",
        diff: {
          targetType: "product",
          before: {
            name: before.name,
            brand: before.brand,
            price: before.price,
            stock: before.stock,
            status: before.status,
            isActive: before.isActive,
            isPublished: before.isPublished,
            isVisible: before.isVisible,
          },
          after: {
            name: after.name,
            brand: after.brand,
            price: after.price,
            stock: after.stock,
            status: after.status,
            isActive: after.isActive,
            isPublished: after.isPublished,
            isVisible: after.isVisible,
          },
          metadata: {
            changedKeys: Object.keys(updateData),
            actor: {
              id: String(guard.admin._id),
              email: guard.admin.email ?? null,
              name: guard.admin.name ?? null,
              role: guard.admin.role ?? "admin",
            },
            imageCountBefore: before.imageCount,
            imageCountAfter: after.imageCount,
          },
        },
      },
      req,
    );

    const responseDto: AdminProductMutationResponseDto = {
      message: "상품이 성공적으로 업데이트되었습니다.",
    };
    return NextResponse.json(responseDto);
  } catch (err) {
    console.error("[admin/products/[id]] update error", err);
    return NextResponse.json({ message: "서버 오류" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.res;
  const csrf = verifyAdminCsrf(req);
  if (!csrf.ok) return csrf.res;

  const { id } = await params;
  if (!ObjectId.isValid(id)) return invalidIdResponse();

  try {
    const expected = asRecord(await req.json().catch(() => null))?.expectedRevision;
    if (!validRevision(expected)) return staleScreen();
    const db = await getDb();
    const products = db.collection("products");
    const _id = new ObjectId(id);
    const session = db.client.startSession();
    let beforeDoc;
    try {
      beforeDoc = await session.withTransaction(async () => {
        const doc = await products.findOne({ _id }, { session });
        if (!doc || doc.isDeleted === true || productRevision(doc) !== expected) {
          throw mutationConflict(doc, true);
        }
        // 삭제 쓰기 자체가 Prepare와 경합한다. 거래 검사에서 거부하면 함께 롤백한다.
        const result = await products.updateOne(mutationFilter(_id, expected), {
          $set: { isDeleted: true, deletedAt: new Date() },
          $inc: { productRevision: 1 },
        }, { session });
        if (!result.matchedCount) throw mutationConflict(doc, true);
        const block = await productDeleteBlock(db, _id, new Date(), session);
        if (block) throw NextResponse.json(block, { status: 409 });
        return doc;
      }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    } catch (error) {
      if (error instanceof Response) return error;
      return NextResponse.json({
        code: "PRODUCT_DELETE_GUARD_UNAVAILABLE",
        title: "삭제 가능 여부를 확인하지 못했습니다.",
        message: "상품 목록을 새로고침하여 삭제 결과를 확인해 주세요.",
      }, { status: 503 });
    } finally {
      await session.endSession();
    }
    revalidateTag(HOME_PRODUCTS_CACHE_TAG);
    const before = toProductAuditSnapshot(beforeDoc);
    await appendAdminAudit(
      db,
      {
        type: "product.delete",
        actorId: guard.admin._id,
        targetId: id,
        message: "관리자 상품 삭제",
        diff: {
          targetType: "product",
          before: {
            name: before.name,
            brand: before.brand,
            price: before.price,
            stock: before.stock,
            status: before.status,
            isActive: before.isActive,
            isPublished: before.isPublished,
            isVisible: before.isVisible,
          },
          after: { deleted: true },
          metadata: {
            softDelete: true,
            actor: {
              id: String(guard.admin._id),
              email: guard.admin.email ?? null,
              name: guard.admin.name ?? null,
              role: guard.admin.role ?? "admin",
            },
          },
        },
      },
      req,
    );
    return NextResponse.json({ message: "상품이 삭제되었습니다." }, { status: 200 });
  } catch (err) {
    console.error("[admin/products/[id]] delete error", err);
    return NextResponse.json({ message: "서버 오류" }, { status: 500 });
  }
}
