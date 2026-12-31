// 서버에서 검증한 목록 경로를 상세·편집 이동 시 쿼리로만 전달한다.
export function withListReturn(href: string, returnTo?: string) {
  if (!returnTo?.includes("?")) return href;
  const [path, hash] = href.split("#", 2);
  return path + (path.includes("?") ? "&" : "?") + new URLSearchParams({ returnTo }) + (hash ? "#" + hash : "");
}
