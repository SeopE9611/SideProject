"use client";

import { useEffect, useRef, type ReactNode } from "react";

type BrowserNavigation = EventTarget & {
  readonly currentEntry: NavigationHistoryEntry | null;
};

type BrowserNavigateEvent = Event & {
  readonly destination: Pick<NavigationHistoryEntry, "key" | "url" | "sameDocument">;
  readonly hashChange: boolean;
  readonly navigationType: NavigationType;
  readonly sourceElement: Element | null;
};

type InquiryVisit = {
  sourceKey: string;
  sourceUrl: string;
  targetKey?: string;
};

type FooterInquiryLinkProps = {
  href: string;
  className: string;
  children: ReactNode;
};

export function FooterInquiryLink({ href, className, children }: FooterInquiryLinkProps) {
  const linkRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    const link = linkRef.current;
    const { navigation } = window as Window & { navigation?: BrowserNavigation };
    if (!link || !navigation) return;

    const target = new URL(link.href);
    const controller = new AbortController();
    const { signal } = controller;
    let visit: InquiryVisit | null = null;
    let returning = false;

    function clearVisit() {
      visit = null;
      returning = false;
    }

    function handleNavigate(event: Event) {
      const { destination, hashChange, navigationType, sourceElement } = event as BrowserNavigateEvent;
      const current = navigation?.currentEntry;
      if (!current?.url) return;

      // 같은 URL을 다시 열거나 현재 기록만 갱신해도 기존 방문 위치는 유지한다.
      if (navigationType === "replace" && destination.sameDocument && destination.url === current.url) return;

      returning = false;
      if (sourceElement === link && navigationType === "push" && hashChange && destination.sameDocument && destination.url === target.href) {
        visit = { sourceKey: current.key, sourceUrl: current.url };
        return;
      }

      if (visit?.targetKey && navigationType === "traverse" && destination.sameDocument) {
        returning = current.key === visit.targetKey && destination.key === visit.sourceKey;
        const goingForward = current.key === visit.sourceKey && destination.key === visit.targetKey;
        if (returning || goingForward) return;
      }

      clearVisit();
    }

    function handleHashChange(event: HashChangeEvent) {
      if (!visit) return;
      const current = navigation?.currentEntry;

      if (!visit.targetKey && event.oldURL === visit.sourceUrl && event.newURL === target.href && current?.url === target.href) {
        visit.targetKey = current.key;
        return;
      }

      if (!returning) return;
      returning = false;
      if (current?.key !== visit.sourceKey || event.oldURL !== target.href || event.newURL !== visit.sourceUrl) return;

      // 브라우저의 스크롤 복원 이후 양식에 남아 있는 포커스만 되돌린다.
      const inquiry = document.getElementById(target.hash.slice(1));
      if (link?.isConnected && inquiry?.contains(document.activeElement)) {
        link.focus({ preventScroll: true });
      }
    }

    navigation.addEventListener("navigate", handleNavigate, { signal });
    window.addEventListener("hashchange", handleHashChange, { signal });
    window.addEventListener("pagehide", clearVisit, { signal });

    return () => controller.abort();
  }, [href]);

  return <a ref={linkRef} href={href} className={className}>{children}</a>;
}
