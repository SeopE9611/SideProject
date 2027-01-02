// @ts-check
/** @param {() => void} write */
export function writeCleanupLog(write) {
  try {
    write();
  } catch {
    // 로그 구성·출력 오류가 정리 결과나 HTTP 응답을 바꾸지 않도록 합니다.
  }
}
