import { ProductUnavailable, saveNicePreparation } from "@/lib/payments/nice/product-prepare";
import type { Document } from "mongodb";
import { hasGuestOrderRecoveryCookieAccess } from "@/lib/auth/guest-resource-access.server";
import { readCartSnapshot } from "@/lib/products/cart-snapshot";
import { checkoutStockIssue, expectedQuoteSchema, lineKey, matchesCheckoutQuote, requestSchema } from "@/lib/checkout-preview";
import { canReviewNiceQuote, NICE_PURCHASE_CHECK_MESSAGE, nicePurchaseReceiptCookie } from "@/lib/payments/nice/purchase-intent";
import { verifyAccessToken } from "@/lib/auth.utils";
import clientPromise from "@/lib/mongodb";
import { buildNiceOrderName, createNiceOrderId } from "@/lib/payments/nice/server";
import { isNicePaymentsEnabled } from "@/lib/payments/provider-flags";
import { calculateCheckoutPayableAmount } from "@/lib/payments/toss/checkout-quote";
import { ensureTossPaymentSessionIndexes } from "@/lib/payments/toss/session";
import { getBaseUrl } from "@/lib/getBaseUrl";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const preferredRegion = ["icn1", "hnd1"];

function resolveClientId() {
  return String(process.env.NICEPAY_CLIENT_KEY ?? process.env.NICEPAY_CLIENT_ID ?? "").trim();
}

function resolveAppUrl() {
  return String(getBaseUrl()).trim().replace(/\/+$/, "");
}

export async function POST(req: Request) {
  try {
    if (!isNicePaymentsEnabled()) {
      return NextResponse.json(
        {
          success: false,
          code: "PAYMENT_PROVIDER_DISABLED",
          message: "현재 해당 결제수단은 사용할 수 없습니다.",
        },
        { status: 503 },
      );
    }

    const { expectedQuote, ...body } = (await req.json().catch(() => null)) ?? {};
    const items = Array.isArray(body?.items) ? body.items : [];
    const shippingInfo = body?.shippingInfo;

    if (!Array.isArray(items) || items.length === 0 || !shippingInfo) {
      return NextResponse.json(
        { success: false, error: "요청 데이터가 올바르지 않습니다." },
        { status: 400 },
      );
    }

    if (items.some((item: unknown) => !item || typeof item !== "object" ||
      !("productId" in item) || typeof item.productId !== "string" || !/^[a-f0-9]{24}$/i.test(item.productId))) {
      return NextResponse.json({ success: false, error: "상품 정보를 다시 확인해 주세요." }, { status: 400 });
    }

    const clientId = resolveClientId();
    if (!clientId) {
      return NextResponse.json(
        {
          success: false,
          code: "NICE_CONFIG_MISSING",
          error: "카드/간편결제 설정이 누락되었습니다.",
        },
        { status: 500 },
      );
    }

    const cookieStore = await cookies();
    const token = cookieStore.get("accessToken")?.value;
    const payload = token ? verifyAccessToken(token) : null;
    const userId = payload?.sub ?? null;
    const gomRaw = (process.env.GUEST_ORDER_MODE ?? "on").trim();
    const guestOrderMode =
      gomRaw === "off" || gomRaw === "legacy" || gomRaw === "on" ? gomRaw : "on";
    if (!userId && guestOrderMode !== "on") {
      return NextResponse.json(
        {
          success: false,
          code: "GUEST_ORDER_DISABLED",
          error: "비회원 주문은 현재 중단되었습니다. 로그인 후 주문해주세요.",
        },
        { status: 401 },
      );
    }

    const expected = expectedQuoteSchema.safeParse(expectedQuote);
    const rows = requestSchema.shape.items.safeParse(items.map((item: Document) => ({
      id: item.productId.toLowerCase(), kind: item.kind ?? "product", quantity: item.quantity,
      selectedGauge: item.selectedGauge === "" ? undefined : item.selectedGauge,
      selectedColor: item.selectedColor === "" ? undefined : item.selectedColor,
    })));
    if (!expected.success || !rows.success || expected.data.payable === 0 ||
        new Set(rows.data.map(lineKey)).size !== items.length ||
        new Set(expected.data.lines.map(lineKey)).size !== expected.data.lines.length ||
        !requestSchema.shape.pointsToUse.safeParse(body.pointsToUse === undefined ? 0 : body.pointsToUse).success) {
      return NextResponse.json({ success: false, code: "INVALID_CHECKOUT_QUOTE",
        error: "주문서를 새로고침하고 최신 결제 금액을 확인해주세요." }, { status: 400 });
    }
    if (expected.data.member !== !!userId) return NextResponse.json({
      success: false, code: "AUTH_CHANGED", error: "로그인 상태를 확인한 후 주문서를 새로고침해주세요.",
    }, { status: 401 });

    const client = await clientPromise;
    const db = client.db();
    const quoted: Document[] = [];

    const catalog = await readCartSnapshot(db, rows.data.map(({ id, kind, selectedGauge, selectedColor }) => ({
      id, kind: kind === "racket" ? kind : undefined, selectedGauge, selectedColor,
    })), "prepare");
    const issue = checkoutStockIssue(catalog, rows.data);
    if (issue && issue !== "INVALID_PRICE") throw new ProductUnavailable();
    if (issue || catalog.items.some(row => !Number.isSafeInteger(row.pricing?.regularPrice) ||
        !Number.isSafeInteger(row.pricing?.price) || !(Number(row.pricing?.price) > 0))) {
      return NextResponse.json({ success: false, code: "INVALID_AMOUNT",
        error: "상품 가격 정보를 확인할 수 없습니다." }, { status: 400 });
    }
    const quote = await calculateCheckoutPayableAmount({
      db,
      userId,
      items: rows.data.map(({ id, kind, quantity }) => ({ productId: id, kind, quantity })),
      onProduct: (product) => quoted.push(product),
      shippingInfo,
      pointsToUse: body?.pointsToUse,
      stringingApplicationInput: body?.stringingApplicationInput,
    }, { catalog, limits() {} });

    const attempt = {
      flow: "checkout_order" as const, userId,
      guestProof: req.headers.get("Nice-Purchase-Proof"),
      previousRevision: req.headers.get("Nice-Purchase-Revision"),
      previousScope: req.headers.get("Nice-Purchase-Scope"),
    };
    if (![quote.subtotal, quote.shippingFee, quote.serviceFeeBeforePackage, quote.serviceFee,
      quote.pointsUsed, quote.originalTotalPrice, quote.payableTotalPrice].every(n => Number.isSafeInteger(n) && n >= 0) ||
      quote.originalTotalPrice <= 0 || quote.originalTotalPrice - quote.pointsUsed !== quote.payableTotalPrice) {
      return NextResponse.json(
        {
          success: false,
          code: "INVALID_AMOUNT",
          error: "최종 결제금액이 올바르지 않습니다.",
        },
        { status: 400 },
      );
    }

    if (!matchesCheckoutQuote(expected.data, rows.data, catalog, quote)) {
      if (!await canReviewNiceQuote(db, attempt)) return NextResponse.json({
        success: false, code: "PAYMENT_PROCESSING_FAILED", error: NICE_PURCHASE_CHECK_MESSAGE,
      }, { status: 409 });
      return NextResponse.json({ success: false, code: "CHECKOUT_QUOTE_CHANGED",
        error: "결제를 준비하는 동안 주문 금액이 변경되었습니다. 변경된 내용을 확인해주세요.",
      }, { status: 409 });
    }

    const orderId = createNiceOrderId();
    const amount = Math.floor(quote.payableTotalPrice);
    const goodsName = buildNiceOrderName(
      quote.itemsWithSnapshot.map((it) => ({
        name: it.name,
        quantity: it.quantity,
      })),
    );
    const returnUrl = `${resolveAppUrl()}/api/payments/nice/return`;

    const buyerName = String(shippingInfo?.name ?? body?.guestInfo?.name ?? "").trim();
    const buyerTel = String(shippingInfo?.phone ?? body?.guestInfo?.phone ?? "").replace(/\D/g, "");
    const buyerEmail = String(body?.guestInfo?.email ?? body?.email ?? "")
      .trim()
      .toLowerCase();

    await ensureTossPaymentSessionIndexes(db);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 1000 * 60 * 30);

    const nicePurchaseIntent = await saveNicePreparation(db, {
      ...attempt, amount, payload: body,
      completionReceipt: cookieStore.get(nicePurchaseReceiptCookie("checkout_order"))?.value,
      startNew: req.headers.get("Nice-Purchase-Start") === "1",
      hasGuestOrderAccess: (orderId) => hasGuestOrderRecoveryCookieAccess(cookieStore, orderId),
    }, {
      provider: "nicepay",
      niceOrderId: orderId,
      amount,
      status: "ready",
      flowType: "checkout_order",
      checkoutPayload: body,
      userId,
      guestInfo: body?.guestInfo ?? null,
      nicePrepared: {
        clientId,
        orderId,
        returnUrl,
        goodsName,
      },
      createdAt: now,
      updatedAt: now,
      expiresAt,
    }, quoted);
    if (!nicePurchaseIntent) return NextResponse.json({
      success: false, code: "PAYMENT_PROCESSING_FAILED", error: NICE_PURCHASE_CHECK_MESSAGE,
    }, { status: 409 });

    return NextResponse.json({
      success: true,
      purchaseRevision: nicePurchaseIntent.revision,
      purchaseScope: nicePurchaseIntent.scope,
      nice: {
        clientId,
        orderId,
        amount,
        goodsName,
        returnUrl,
        buyerName,
        buyerTel,
        buyerEmail,
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "AUTH_CHANGED") return NextResponse.json({
      success: false, code: "AUTH_CHANGED", error: "로그인 상태를 확인해주세요.",
    }, { status: 401 });
    if (error instanceof Error && ["INVALID_COMPOSITION", "BUNDLE_QTY_MISMATCH"].includes(error.message))
      return NextResponse.json({ success: false, code: error.message,
        error: "라켓과 교체서비스 구성을 확인해주세요." }, { status: 409 });
    if (error instanceof ProductUnavailable || (error instanceof Error && error.message === "PRODUCT_NOT_AVAILABLE")) {
      return NextResponse.json({ success: false, code: "PRODUCT_NOT_AVAILABLE",
        error: "상품 정보를 다시 확인해 주세요. 선택한 상품의 판매 정보가 변경되었거나 현재 구매할 수 없습니다.",
      }, { status: 409 });
    }
    return NextResponse.json({
      success: false, code: "PAYMENT_PROCESSING_FAILED", error: NICE_PURCHASE_CHECK_MESSAGE,
    }, { status: 500 });
  }
}
