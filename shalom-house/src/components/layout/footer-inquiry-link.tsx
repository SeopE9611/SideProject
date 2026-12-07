"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef, type ReactNode } from "react";

type FooterInquiryLinkProps = {
  href: string;
  className: string;
  children: ReactNode;
};

export function FooterInquiryLink({ href, className, children }: FooterInquiryLinkProps) {
  const pathname = usePathname();
  const pendingFocus = useRef<AbortController | null>(null);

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
      if (current.href === target.href) inquiry?.scrollIntoView();
      inquiry?.focus({ preventScroll: true });
      return;
    }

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

  return <Link href={href} className={className} onNavigate={handleNavigate}>{children}</Link>;
}
