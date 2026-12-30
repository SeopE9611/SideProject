import { ProductUnavailable, saveNicePreparation } from "@/lib/payments/nice/product-prepare";
import type { Document } from "mongodb";
import { hasGuestOrderRecoveryCookieAccess } from "@/lib/auth/guest-resource-access.server";
import { NICE_PURCHASE_CHECK_MESSAGE, nicePurchaseReceiptCookie } from "@/lib/payments/nice/purchase-intent";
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

    const body = await req.json();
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

    const client = await clientPromise;
    const db = client.db();
    const quoted: Document[] = [];

    const quote = await calculateCheckoutPayableAmount({
      db,
      userId,
      items,
      onProduct: (product) => quoted.push(product),
      shippingInfo,
      pointsToUse: body?.pointsToUse,
      stringingApplicationInput: body?.stringingApplicationInput,
    });

    if (!Number.isFinite(quote.payableTotalPrice) || quote.payableTotalPrice <= 0) {
      return NextResponse.json(
        {
          success: false,
          code: "INVALID_AMOUNT",
          error: "최종 결제금액이 올바르지 않습니다.",
        },
        { status: 400 },
      );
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
      flow: "checkout_order", userId, amount, payload: body,
      guestProof: req.headers.get("Nice-Purchase-Proof"),
      completionReceipt: cookieStore.get(nicePurchaseReceiptCookie("checkout_order"))?.value,
      previousRevision: req.headers.get("Nice-Purchase-Revision"),
      previousScope: req.headers.get("Nice-Purchase-Scope"),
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
