import { cookies } from "next/headers";
import { verifyAccessToken } from "@/lib/auth.utils";
import clientPromise from "@/lib/mongodb";
import { readCartSnapshot } from "@/lib/products/cart-snapshot";
import { calculateCheckoutPayableAmount } from "@/lib/payments/toss/checkout-quote";
import { requestSchema, parseQuote, lineKey } from "@/lib/checkout-preview";
import { ENABLE_RACKET_STANDALONE_ORDER } from "@/lib/orders/racket-standalone-policy";
import { ENABLE_STRING_STANDALONE_ORDER } from "@/lib/orders/string-standalone-policy";

function reply(status: number, data: object) {
  return Response.json({ ok: status === 200, ...data }, {
    status, headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(req: Request) {
  const parsed = requestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply(400, { code: "INVALID_INPUT" });
  const input = parsed.data;
  const { items, withStringService, deliveryMethod, serviceIds, packageOptOut } = input;
  if (!withStringService && serviceIds.length) return reply(400, { code: "INVALID_INPUT" });
  if (new Set(items.map(lineKey)).size !== items.length) return reply(400, { code: "DUPLICATE" });
  try {
    const token = (await cookies()).get("accessToken")?.value;
    const userId = token ? verifyAccessToken(token)?.sub ?? null : null;
    if (input.member !== Boolean(userId) ||
        (!userId && ["off", "legacy"].includes(process.env.GUEST_ORDER_MODE?.trim() ?? "")))
      return reply(401, { code: "AUTH_CHANGED" });

    const db = (await clientPromise).db();
    const catalog = await readCartSnapshot(db, items.map(({ id, kind, selectedColor, selectedGauge }) => ({
      id, kind: kind === "racket" ? kind : undefined, selectedColor, selectedGauge,
    })), true);
    const used = new Map<string, number>();
    const requested = new Map(items.map((it) => [lineKey(it), it]));
    for (const row of catalog.items) {
      if (row.status !== "available") return reply(409, { code: row.status });
      if (!row.pricing) return reply(422, { code: "INVALID_PRICE" });
      const item = requested.get(lineKey(row));
      if (!item) return reply(409, { code: "INVALID_COMPOSITION" });
      const product = catalog.productById.get(row.id);
      const key = item.kind + row.id;
      const constraints: [string, unknown][] = [[key, product?.inventory?.stock ?? row.stock]];
      for (const [option, rows, value] of [
        ["g", product?.gaugeInventories, item.selectedGauge],
        ["c", product?.colorInventories, item.selectedColor],
      ] as const) {
        const options = rows as { value: string; stock: number }[] | undefined;
        if (!value && options?.length) return reply(409, { code: "OPTION_REQUIRED" });
        if (value && options?.length)
          constraints.push([key + option + value, options.find((v) => v.value === value)?.stock]);
      }
      if (row.stock < item.quantity) return reply(409, { code: "INSUFFICIENT_STOCK" });
      for (const [bucket, stock] of constraints) {
        const count = (used.get(bucket) ?? 0) + item.quantity;
        if (!(Number(stock) >= count)) return reply(409, { code: "INSUFFICIENT_STOCK" });
        used.set(bucket, count);
      }
    }

    let available = 0;
    let debt = 0;
    let remaining = 0;
    const result = await calculateCheckoutPayableAmount({
      db, userId, shippingInfo: { withStringService, deliveryMethod },
      pointsToUse: input.pointsToUse,
      items: items.map(({ id, kind, quantity }) => ({ productId: id, kind, quantity })),
      stringingApplicationInput: { packageOptOut, stringTypes: serviceIds, lines: serviceIds.map((stringProductId) => ({ stringProductId })) },
    }, { catalog, limits(points, passes, owed) { debt = owed; available = points; remaining = passes; } });

    const lines = result.itemsWithSnapshot.map((snapshot, index) => {
      const item = items[index];
      const regularPrice = Number((item.kind === "racket" ? catalog.racketById : catalog.productById).get(item.id)?.price);
      return {
        ...item, regularPrice, price: snapshot.price, total: snapshot.price * item.quantity,
        mountingFee: snapshot.mountingFee ?? 0, mountable: snapshot.isMountableString === true,
      };
    });
    const targets = lines.filter((line) => line.mountable);
    if ((!withStringService && ((!ENABLE_RACKET_STANDALONE_ORDER && lines.some((l) => l.kind === "racket")) ||
        (!ENABLE_STRING_STANDALONE_ORDER && targets.length === lines.length))) ||
        (withStringService && (new Set(targets.map((t) => t.id)).size !== 1 ||
          serviceIds.some((id) => id !== targets[0].id) ||
          serviceIds.length !== targets.reduce((sum, t) => sum + t.quantity, 0))))
      return reply(409, { code: "INVALID_COMPOSITION" });
    const regularSubtotal = lines.reduce((sum, line) => sum + line.regularPrice * line.quantity, 0);
    const quote = parseQuote(input, {
      lines, regularSubtotal, subtotal: result.subtotal, discount: regularSubtotal - result.subtotal,
      shippingFee: result.shippingFee, baseServiceFee: result.serviceFeeBeforePackage,
      serviceFee: result.serviceFee, packageApplied: result.packageApplied,
      remaining, debt, required: result.requiredPassCount, available, points: result.pointsUsed,
      total: result.originalTotalPrice, payable: result.payableTotalPrice,
    });
    return quote ? reply(200, { quote }) : reply(422, { code: "INVALID_AMOUNT" });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "AUTH_CHANGED") return reply(401, { code });
    if (["INVALID_COMPOSITION", "BUNDLE_QTY_MISMATCH"].includes(code)) return reply(409, { code });
    return reply(500, { code: "QUOTE_FAILED" });
  }
}
