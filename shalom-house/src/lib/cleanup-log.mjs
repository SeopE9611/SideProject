// @ts-check
import { createHash } from "node:crypto";

/** @param {unknown} domain */
export function cleanupLogDomain(domain) {
  return domain === "news" || domain === "programs" ? domain : "unknown";
}

// check-storage.mjs의 객체 지문과 대조하기 위한 값이며, 삭제 승인에는 사용하지 않습니다.
/** @param {unknown} domain @param {unknown} bucket @param {unknown} path */
export function cleanupObjectFields(domain, bucket, path) {
  const safeDomain = cleanupLogDomain(domain);
  if (typeof bucket === "string" && bucket.trim() && !bucket.includes("/") &&
      typeof path === "string" && path.trim()) {
    try {
      const fingerprint = createHash("sha256").update(bucket + "/" + path).digest("hex").slice(0, 16);
      return { domain: safeDomain, fingerprint };
    } catch {
      // 지문을 만들 수 없어도 원문이나 예외를 대신 기록하지 않습니다.
    }
  }
  return { domain: safeDomain, reason: "fingerprint_unavailable" };
}

/** @param {() => void} write */
export function writeCleanupLog(write) {
  try {
    write();
  } catch {
    // 로그 구성·출력 오류가 정리 결과나 HTTP 응답을 바꾸지 않도록 합니다.
  }
}
