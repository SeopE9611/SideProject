"use client";

import type { ReactNode } from "react";
import { AdminFormFeedback } from "@/components/admin/admin-form-feedback";

export function AdminPreviewForm({ children }: { children: ReactNode }) {
  return (
    <>
      <form className="min-w-0 max-w-4xl space-y-6" onSubmit={(event) => event.preventDefault()}>
        {children}
      </form>
      <AdminFormFeedback />
    </>
  );
}
