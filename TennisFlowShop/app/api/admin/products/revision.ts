// 필드가 없는 기존 상품만 0에서 시작한다. 잘못된 저장값은 쓰기를 허용하지 않는다.
export function validRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
}

export function productRevision(doc: Record<string, unknown>) {
  if (!("productRevision" in doc)) return 0;
  return validRevision(doc.productRevision) ? doc.productRevision : null;
}
