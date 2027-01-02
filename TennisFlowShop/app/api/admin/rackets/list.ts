import type { Document } from "mongodb";
import { RACKET_BRANDS } from "@/lib/constants";
import { HIDDEN_RACKET_STATUSES } from "@/lib/public-visibility";
import { positive, racketQuery } from "@/app/admin/rackets/racketQuery";

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const number = (input: string) => ({ $convert: { input, to: "double", onError: null, onNull: null } });
const flag = (field: string) => ({ $sum: { $cond: [field, 1, 0] } });

export function racketList(params: URLSearchParams) {
  const query = racketQuery(params);
  const page = Number(query.get("page") ?? 1);
  const pageSize = positive(params.get("pageSize"), 20, 100);
  const match: Document = {};
  // 기존 API의 저장 상태 및 브랜드 조건은 새 빠른 보기와 분리한다.
  const status = params.get("status")?.trim();
  const brand = params.get("brand")?.trim();
  if (status) match.status = status;
  if (brand) match.brand = new RegExp("^" + literal(brand.slice(0, 100)) + "$", "i");
  const search = query.get("q");
  if (search) match.$and = search.split(" ").filter(Boolean).map(token => {
    const pattern = new RegExp(literal(token), "i");
    const aliases = RACKET_BRANDS.filter(b => pattern.test(b.label) || pattern.test(b.value))
      .flatMap(b => [b.label, b.value]);
    return { $or: [{ model: pattern }, { brand: pattern }, { brand: { $in: aliases } }] };
  });
  if (query.has("grade")) match.condition = query.get("grade");
  for (const key of ["view", "rent", "visibility"]) {
    const field = query.get(key);
    if (field === "public") match.hidden = false;
    else if (field) match[field] = true;
  }
  const exposure = query.get("exposure");
  if (exposure) match[exposure === "sale" ? "sale" : exposure === "new" ? "marketing.isNew" : "marketing.isFeatured"] = true;
  const columns = new Map([["model", "model"], ["price", "effectivePrice"], ["stock", "available"]]);
  const column = columns.get(query.get("sort") ?? "");
  const sort = { ...(column ? { [column]: query.has("dir") ? -1 : 1 } : {}), createdAt: -1, _id: -1 };
  const pipeline: Document[] = [
    { $project: { brand: 1, model: 1, condition: 1, price: 1, status: 1, quantity: 1, createdAt: 1,
      isVisible: 1, images: 1, "marketing.isSale": 1, "marketing.salePrice": 1, "marketing.isNew": 1,
      "marketing.isFeatured": 1, "rental.enabled": 1, "rental.deposit": 1, "rental.disabledReason": 1,
      "rental.fee.d7": 1, "rental.fee.d15": 1, "rental.fee.d30": 1 } },
    { $lookup: { from: "rental_orders", let: { id: "$_id" }, pipeline: [
      { $match: { status: { $in: ["paid", "out"] }, $expr: { $eq: ["$racketId", "$$id"] } } },
      { $count: "count" },
    ], as: "rentals" } },
    { $set: {
      rented: { $ifNull: [{ $arrayElemAt: ["$rentals.count", 0] }, 0] },
      hidden: { $or: [{ $eq: ["$isVisible", false] }, { $in: ["$status", [...HIDDEN_RACKET_STATUSES]] }] },
      sold: { $eq: ["$status", "sold"] },
      unsupported: { $ne: ["$rental.enabled", true] },
      regular: number("$price"), discount: number("$marketing.salePrice"),
      // 수량 필드가 없는 기존 단품만 available일 때 한 개로 본다.
      stock: { $cond: [{ $isNumber: "$quantity" }, { $cond: [{ $and: [
        { $gte: ["$quantity", 0] }, { $lte: ["$quantity", Number.MAX_SAFE_INTEGER] },
        { $eq: ["$quantity", { $trunc: "$quantity" }] },
      ] }, "$quantity", null] }, { $cond: [{ $and: [
        { $eq: [{ $type: "$quantity" }, "missing"] }, { $eq: ["$status", "available"] },
      ] }, 1, null] }] },
    } },
    { $set: {
      sale: { $and: [{ $eq: ["$marketing.isSale", true] }, { $gt: ["$discount", 0] },
        { $lt: ["$discount", "$regular"] }, { $lte: ["$regular", Number.MAX_VALUE] }] },
      active: { $gt: ["$rented", 0] },
      available: { $cond: [{ $eq: ["$stock", null] }, null, { $max: [0, { $subtract: ["$stock", "$rented"] }] }] },
    } },
    { $set: {
      effectivePrice: { $cond: ["$sale", "$discount", "$regular"] },
      sellable: { $and: [{ $eq: ["$status", "available"] }, { $eq: ["$hidden", false] }, { $gt: ["$available", 0] }] },
      partial: { $and: ["$active", { $gt: ["$available", 0] }] },
      full: { $and: ["$active", { $eq: ["$rented", "$stock"] }] },
    } },
    { $set: { rentable: { $and: ["$sellable", { $eq: ["$rental.enabled", true] }] } } },
    { $facet: {
      counts: [{ $group: { _id: null, all: { $sum: 1 }, sellable: flag("$sellable"),
        active: flag("$active"), sold: flag("$sold"), hidden: flag("$hidden") } }],
      total: [{ $match: match }, { $count: "value" }],
      items: [{ $match: match }, { $sort: sort }, { $skip: (page - 1) * pageSize }, { $limit: pageSize },
        { $project: { rentals: 0, regular: 0, discount: 0, createdAt: 0 } }],
    } },
  ];
  return { pipeline, page, pageSize };
}
