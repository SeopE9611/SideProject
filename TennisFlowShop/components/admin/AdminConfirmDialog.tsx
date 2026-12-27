"use client";

import { AlertTriangle } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type ConfirmSeverity = "default" | "danger";

type ConfirmEventType = "open" | "cancel" | "confirm";

interface AdminConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  severity?: ConfirmSeverity;
  confirmText?: string;
  cancelText?: string;
  confirmDisabled?: boolean;
  statusChange?: [string, string];
  restoreFocus?: () => void;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  onCancel?: () => void;
  eventKey?: string;
  eventMeta?: Record<string, unknown>;
}

const logConfirmEvent = (
  event: ConfirmEventType,
  eventKey: string,
  eventMeta?: Record<string, unknown>,
) => {
  console.info("[admin-confirm-dialog]", {
    event,
    eventKey,
    eventMeta,
    at: new Date().toISOString(),
  });
};

export default function AdminConfirmDialog({
  open,
  title,
  description,
  severity = "default",
  confirmText = "확인",
  cancelText = "취소",
  confirmDisabled = false,
  statusChange,
  restoreFocus,
  onOpenChange,
  onConfirm,
  onCancel,
  eventKey = "admin-confirm",
  eventMeta,
}: AdminConfirmDialogProps) {
  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      logConfirmEvent("open", eventKey, eventMeta);
      onOpenChange(true);
      return;
    }

    if (open) {
      logConfirmEvent("cancel", eventKey, eventMeta);
      onCancel?.();
    }
    onOpenChange(false);
  };

  const handleConfirm = () => {
    logConfirmEvent("confirm", eventKey, eventMeta);
    onConfirm();
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent
        className={statusChange || restoreFocus ? "w-[calc(100%-2rem)] rounded-xl motion-reduce:animate-none" : undefined}
        onCloseAutoFocus={restoreFocus ? (event) => {
          event.preventDefault();
          restoreFocus();
        } : undefined}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            {severity === "danger" && <AlertTriangle className="h-4 w-4 text-destructive" />}
            {title}
          </AlertDialogTitle>
          <AlertDialogDescription className="whitespace-pre-line">
            {description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {statusChange && (
          <dl className="grid grid-cols-2 gap-3 rounded-lg bg-muted p-3 text-sm">
            <div><dt className="text-muted-foreground">현재</dt><dd className="font-semibold">{statusChange[0]}</dd></div>
            <div><dt className="text-muted-foreground">처리 후</dt><dd className="font-semibold">{statusChange[1]}</dd></div>
          </dl>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{cancelText}</AlertDialogCancel>
          <AlertDialogAction
            disabled={confirmDisabled}
            className={
              severity === "danger"
                ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                : undefined
            }
            onClick={handleConfirm}
          >
            {confirmText}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
