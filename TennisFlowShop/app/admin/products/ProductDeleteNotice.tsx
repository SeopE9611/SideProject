"use client";

import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { AdminFetchError } from "@/lib/admin/adminFetcher";

const destinations = {
  order: ["/admin/orders/", "관련 주문 확인"],
  rental: ["/admin/rentals/", "관련 대여 확인"],
  application: ["/admin/applications/stringing/", "교체 작업 확인"],
} as const;

export function deleteNotice(error: unknown) {
  if (!(error instanceof AdminFetchError) || ![409, 503].includes(error.status)) return null;
  const payload = error.payload as Record<string, unknown> | null;
  if (typeof payload?.code !== "string" || !payload.code.startsWith("PRODUCT_DELETE_") ||
      typeof payload.title !== "string" || typeof payload.message !== "string") return null;
  const { reason, relatedId, title, message } = payload;
  if (reason === "review") return { title, message, href: "/admin/payments/reconciliation", label: "결제 대사 확인" };
  if ((reason === "order" || reason === "rental" || reason === "application") &&
      typeof relatedId === "string" && /^[a-f0-9]{24}$/i.test(relatedId)) {
    const [base, label] = destinations[reason];
    return { title, message, href: base + relatedId, label };
  }
  return { title, message };
}

export type DeleteNotice = ReturnType<typeof deleteNotice>;

export function ProductDeleteNotice({ notice, close, restoreFocus }: {
  notice: DeleteNotice;
  close: () => void;
  restoreFocus: () => void;
}) {
  return (
    <AlertDialog open={!!notice} onOpenChange={(open) => { if (!open) close(); }}>
      <AlertDialogContent onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{notice?.title}</AlertDialogTitle>
          <AlertDialogDescription>{notice?.message}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>닫기</AlertDialogCancel>
          {notice?.href && (
            <Button asChild>
              <a href={notice.href} target="_blank" rel="noopener noreferrer">{notice.label} (새 창)</a>
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
