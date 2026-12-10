import Link from "next/link";
import type { ReactNode } from "react";

export function AdminStickyFormActions({
  cancelHref,
  children,
  className = "",
}: {
  cancelHref: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`admin-sticky-form-actions items-center ${className}`}>
      <Link
        href={cancelHref}
        className="institution-link inline-flex min-h-12 items-center px-3"
      >
        취소
      </Link>
      <div className="admin-sticky-form-actions-group ms-auto flex flex-wrap items-center justify-end gap-3">{children}</div>
    </div>
  );
}
