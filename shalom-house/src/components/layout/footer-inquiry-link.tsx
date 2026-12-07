"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef, type ReactNode } from "react";

type FooterInquiryLinkProps = {
  href: string;
  className: string;
  children: ReactNode;
};

type BrowserNavigation = EventTarget & { readonly currentEntry: NavigationHistoryEntry | null };
type InquiryVisit = {
  source: NavigationHistoryEntry;
  targetUrl: string;
  targetKey?: string;
  returning?: boolean;
};

function getBrowserNavigation() {
  return (window as Window & { navigation?: BrowserNavigation }).navigation;
}

export function FooterInquiryLink({ href, className, children }: FooterInquiryLinkProps) {
  const pathname = usePathname();
  const pendingFocus = useRef<AbortController | null>(null);

  const linkRef = useRef<HTMLAnchorElement>(null);
  const inquiryVisit = useRef<InquiryVisit | null>(null);

  useLayoutEffect(() => {
    const navigation = getBrowserNavigation();
    if (!navigation) return;

    const controller = new AbortController();
    const { signal } = controller;
    const clearVisit = () => { inquiryVisit.current = null; };
    const cancelUncommittedVisit = () => {
      if (!inquiryVisit.current?.targetKey) clearVisit();
    };

    navigation.addEventListener("currententrychange", (event) => {
      const visit = inquiryVisit.current;
      const current = navigation.currentEntry;
      if (!visit || !current) return;

      const { from, navigationType } = event as Event & {
        readonly from: NavigationHistoryEntry;
        readonly navigationType: NavigationType | null;
      };
      if (from.key === current.key && from.url === current.url) return;

      visit.returning = false;
      if (navigationType === "push" && !visit.targetKey && from.key === visit.source.key && current.url === visit.targetUrl) {
        visit.targetKey = current.key;
        return;
      }

      if (navigationType === "traverse") {
        visit.returning = from.key === visit.targetKey && current.key === visit.source.key;
        const goingForward = from.key === visit.source.key && current.key === visit.targetKey;
        if (visit.returning || goingForward) return;
      }

      clearVisit();
    }, { signal });

    // Link의 기록 추가는 currententrychange로 확인하고, 뒤로 가기의 해시 변경 후에만 포커스를 복원한다.
    window.addEventListener("hashchange", (event) => {
      const visit = inquiryVisit.current;
      if (!visit?.returning) return;
      visit.returning = false;
      if (navigation.currentEntry?.key !== visit.source.key || event.oldURL !== visit.targetUrl || event.newURL !== visit.source.url) return;

      const link = linkRef.current;
      const inquiry = document.getElementById(new URL(visit.targetUrl).hash.slice(1));
      if (link?.isConnected && inquiry?.contains(document.activeElement)) {
        link.focus({ preventScroll: true });
      }
    }, { signal });

    document.addEventListener("click", cancelUncommittedVisit, { capture: true, signal });
    document.addEventListener("keydown", cancelUncommittedVisit, { capture: true, signal });
    window.addEventListener("pagehide", clearVisit, { signal });
    return () => {
      clearVisit();
      controller.abort();
    };
  }, [href]);

  useLayoutEffect(() => () => pendingFocus.current?.abort(), []);

  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || pending.signal.aborted) return;

    pending.abort();
    const target = new URL(href, window.location.href);
    if (pathname === target.pathname && window.location.href === target.href) {
      document.getElementById(target.hash.slice(1))?.focus({ preventScroll: true });
    }
  }, [href, pathname]);

  function handleNavigate() {
    pendingFocus.current?.abort();
    const current = new URL(window.location.href);
    const target = new URL(href, current);
    if (current.pathname === target.pathname) {
      const inquiry = document.getElementById(target.hash.slice(1));
      if (current.href === target.href) {
        inquiry?.scrollIntoView();
      } else {
        const source = getBrowserNavigation()?.currentEntry;
        inquiryVisit.current = current.search === target.search && source?.url === current.href
          ? { source, targetUrl: target.href }
          : null;
      }
      inquiry?.focus({ preventScroll: true });
      return;
    }

    inquiryVisit.current = null;
    const pending = new AbortController();
    pendingFocus.current = pending;
    const { signal } = pending;
    const cancel = () => pending.abort();

    document.addEventListener("pointerdown", cancel, { capture: true, signal });
    document.addEventListener("keydown", cancel, { capture: true, signal });
    document.addEventListener("click", cancel, { capture: true, signal });
    document.addEventListener("focusin", (event) => {
      if (event.target !== document.body) cancel();
    }, { signal });
    window.addEventListener("popstate", cancel, { signal });
    window.addEventListener("pagehide", cancel, { signal });
  }

  return <Link ref={linkRef} href={href} className={className} onNavigate={handleNavigate}>{children}</Link>;
}
