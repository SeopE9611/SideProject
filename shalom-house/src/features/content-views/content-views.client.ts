import { isValidContentViewCount, type ContentViewTarget } from "./content-views.contract";

const VISITOR_LOCK = "shalom-content-view-visitor";

export function isVisibleContentView(document: Pick<Document, "visibilityState"> & { prerendering?: boolean }) {
  return document.visibilityState === "visible" && document.prerendering !== true;
}

type BrowserViewContext = {
  locks: LockManager;
  isVisible: () => boolean;
  fetch: typeof fetch;
};

export async function requestVisibleContentView(
  target: ContentViewTarget,
  signal: AbortSignal,
  browser: BrowserViewContext,
): Promise<number | null | "deferred"> {
  if (signal.aborted) return null;
  if (!browser.isVisible()) return "deferred";

  const visitorReady = await browser.locks.request(VISITOR_LOCK, { signal }, async () => {
    if (signal.aborted) return false;
    if (!browser.isVisible()) return "deferred";
    // Keep the lock until the response can set the cookie, even if the page unmounts.
    const response = await browser.fetch("/api/content-views/visitor", { method: "POST", credentials: "same-origin" });
    return response.ok && (await response.json())?.result === "visitor_ready";
  });
  if (signal.aborted) return null;
  if (visitorReady === "deferred") return "deferred";
  if (!visitorReady) return null;
  if (!browser.isVisible()) return "deferred";

  const response = await browser.fetch("/api/content-views", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(target),
    signal,
  });
  if (!response.ok || signal.aborted) return null;
  const payload = await response.json();
  return (payload?.result === "counted" || payload?.result === "duplicate") && isValidContentViewCount(payload.viewCount)
    ? payload.viewCount
    : null;
}
