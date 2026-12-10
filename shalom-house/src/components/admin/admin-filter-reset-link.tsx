"use client";

import Link from "next/link";
import { useRef, type ReactNode } from "react";

export function AdminFilterResetLink({ href, children }: { href: string; children: ReactNode }) {
  const linkRef = useRef<HTMLAnchorElement>(null);

  return (
    <Link
      ref={linkRef}
      href={href}
      scroll={false}
      onNavigate={() => linkRef.current?.closest("form")?.reset()}
    >
      {children}
    </Link>
  );
}
