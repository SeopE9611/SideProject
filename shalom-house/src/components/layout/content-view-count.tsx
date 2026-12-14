"use client";

import { useEffect, useState } from "react";

import { isVisibleContentView, requestVisibleContentView } from "@/features/content-views/content-views.client";
import type { ContentViewTarget } from "@/features/content-views/content-views.contract";

const numberFormat = new Intl.NumberFormat("ko-KR");

export function ContentViewCount({ initialCount, target }: { initialCount: number; target: ContentViewTarget | null }) {
  const [serverCount, setServerCount] = useState<number | null>(null);
  const { contentType, slug, contentId } = target ?? {};

  useEffect(() => {
    const locks = navigator.locks;
    if (!contentType || !slug || !contentId || typeof locks?.request !== "function") return;
    const controller = new AbortController();
    const { signal } = controller;
    const isVisible = () => isVisibleContentView(document);
    let pending = false;

    function stopWaiting() {
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("prerenderingchange", onVisible);
    }

    async function onVisible() {
      if (pending || signal.aborted || !isVisible() || !contentType || !slug || !contentId) return;
      pending = true;
      try {
        const result = await requestVisibleContentView(
          { contentType, slug, contentId }, signal, { locks, isVisible, fetch: window.fetch.bind(window) },
        );
        if (signal.aborted) return;
        if (result === "deferred") {
          pending = false;
          if (isVisible()) queueMicrotask(onVisible);
          return;
        }
        if (result !== null) setServerCount(result);
      } catch {
        // The last valid count remains visible when counting is unavailable.
      }
      stopWaiting();
    }

    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("prerenderingchange", onVisible);
    queueMicrotask(onVisible);
    return () => {
      controller.abort();
      stopWaiting();
    };
  }, [contentType, slug, contentId]);

  return (
    <div className="flex shrink-0 items-baseline gap-x-2 sm:ms-auto">
      <dt>조회수</dt>
      <dd className="tabular-nums">{numberFormat.format(serverCount ?? initialCount)}</dd>
    </div>
  );
}
