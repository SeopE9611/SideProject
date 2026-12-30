import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";
import { prepareNicePurchase } from "./purchase-intent";
import { tossPaymentSessions, type TossPaymentSession } from "@/lib/payments/toss/session";

export class ProductUnavailable extends Error {}

export function productKey(value: unknown) {
  if (value instanceof ObjectId) return value.toHexString();
  if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value)) throw new ProductUnavailable();
  return value.toLowerCase();
}

export async function incrementPaymentGuard(db: Db, session: ClientSession, _id: ObjectId, doc: Document) {
  const guard = doc.paymentGuardRevision;
  if ("paymentGuardRevision" in doc &&
      (!Number.isSafeInteger(guard) || guard < 0 || guard >= Number.MAX_SAFE_INTEGER)) {
    throw new ProductUnavailable();
  }
  const result = await db.collection("products").updateOne({ _id, isDeleted: { $ne: true } }, { $inc: { paymentGuardRevision: 1 } }, { session });
  if (!result.acknowledged || result.modifiedCount !== 1) throw new ProductUnavailable();
}

// 견적에 사용된 서버 값만 비교한다. 결제 보호 쓰기는 상품 편집 버전에 포함되지 않는다.
function terms(doc: Document, rental: boolean) {
  return JSON.stringify([doc.productRevision, doc.isVisible, doc.price, doc.mountingFee,
    ...(rental ? [doc.inventory?.stock, doc.gaugeOptions, doc.gaugeInventories,
      doc.colorInventories, doc.variantInventories] :
      [doc.shippingFee, doc.inventory?.salePrice, doc.inventory?.isSale])]);
}

export async function saveNicePreparation(
  db: Db, input: Parameters<typeof prepareNicePurchase>[1], payment: TossPaymentSession,
  quoted: Document[],
) {
  const rental = input.flow === "rental_order";
  const targets = new Map<string, string | null>();
  for (const doc of quoted) {
    const key = productKey(doc._id);
    const snapshot = terms(doc, rental);
    if (targets.has(key) && targets.get(key) !== snapshot) throw new ProductUnavailable();
    targets.set(key, snapshot);
  }
  if (rental) {
    const selection = payment.rentalPayload?.stringing;
    if (selection?.requested && !targets.has(productKey(selection.stringId))) throw new ProductUnavailable();
  } else {
    const checkout = payment.checkoutPayload!;
    for (const item of checkout.items as Document[]) {
      if (item.kind === "racket") continue;
      if ((item.kind ?? "product") !== "product" || !targets.has(productKey(item.productId))) {
        throw new ProductUnavailable();
      }
    }
    const options = checkout.stringingApplicationInput as Document | undefined;
    const types = options?.stringTypes ?? [];
    const lines = options?.lines ?? [];
    if (!Array.isArray(types) || !Array.isArray(lines)) throw new ProductUnavailable();
    for (const ref of [...types, ...lines.map(line => line?.stringProductId ?? "custom")]) {
      if (ref === "custom") continue;
      const key = productKey(ref);
      if (!targets.has(key)) targets.set(key, null);
    }
  }

  const guardedProductIds = [...targets.keys()].sort().map(key => new ObjectId(key));
  const revision = new ObjectId().toHexString();
  const paymentId = new ObjectId();
  const session = db.client.startSession();
  // 드라이버가 일시적 오류를 먼저 재시도하도록 구매 의도 오류도 콜백 밖에서 분류한다.
  let checkingIntent = false;
  try {
    return await session.withTransaction(async () => {
      checkingIntent = false;
      const products = db.collection("products");
      for (const _id of guardedProductIds) {
        const snapshot = targets.get(_id.toHexString());
        const filter = { _id, isDeleted: { $ne: true } };
        const doc = await products.findOne(filter, { session, projection: {
          paymentGuardRevision: 1, productRevision: 1, isVisible: 1, price: 1, mountingFee: 1,
          ...(rental ? { "inventory.stock": 1, gaugeOptions: 1, gaugeInventories: 1,
            colorInventories: 1, variantInventories: 1 } :
            { shippingFee: 1, "inventory.salePrice": 1, "inventory.isSale": 1 }),
        } });
        if (!doc || (snapshot === null ? doc.isVisible === false : terms(doc, rental) !== snapshot)) {
          throw new ProductUnavailable();
        }
        await incrementPaymentGuard(db, session, _id, doc);
      }
      checkingIntent = true;
      const nicePurchaseIntent = await prepareNicePurchase(db, input, session, revision);
      if (!nicePurchaseIntent) throw new Error("NICE_PURCHASE_BLOCKED");
      checkingIntent = false;
      const saved = await tossPaymentSessions(db).insertOne({
        ...payment, _id: paymentId, nicePurchaseIntent, guardedProductIds,
      }, { session });
      if (!saved.acknowledged) throw new Error("NICE_PREPARE_UNCONFIRMED");
      return nicePurchaseIntent;
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
  } catch (error) {
    if (checkingIntent) return null;
    throw error;
  } finally {
    await session.endSession();
  }
}
