import "server-only";

// 숫자 문자열은 변환하되 불리언·날짜·잘못된 값은 가격으로 사용하지 않는다.
function listAmount(field: string) {
  const input = {
    $cond: [
      { $eq: [{ $type: field }, "string"] },
      { $trim: { input: field } },
      { $cond: [{ $isNumber: field }, field, null] },
    ],
  };
  return {
    $let: {
      vars: { n: { $convert: { input, to: "double", onError: 0, onNull: 0 } } },
      in: { $cond: [{ $and: [{ $gt: ["$$n", 0] }, { $lte: ["$$n", Number.MAX_VALUE] }] }, "$$n", 0] },
    },
  };
}

const amounts = { regular: listAmount("$price"), sale: listAmount("$inventory.salePrice") };
const validSale = {
  $and: [
    { $in: ["$inventory.isSale", [true, "true", 1]] },
    { $gt: ["$$sale", 0] },
    { $lt: ["$$sale", "$$regular"] },
  ],
};
export const validProductSale = { $let: { vars: amounts, in: validSale } };
export const effectivePrice = {
  $let: { vars: amounts, in: { $cond: [validSale, "$$sale", "$$regular"] } },
};
