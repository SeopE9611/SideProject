"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

type ValidationNotice = { count: number; firstFieldLabel: string };

function shortLabel(text?: string | null) {
  const name = text?.replace(/\s+/g, " ").trim().replace(/\s*\*$/, "");
  return name && name.length <= 32 && !/@|\d{3}|[:：]/.test(name) ? name : null;
}

function labelText(label?: HTMLElement | null) {
  if (!label || label.matches("input, select, textarea, [contenteditable], [role=alert], [role=option]")) return null;
  // 라벨 자체의 짧은 이름만 읽고 옵션, 오류, 파일명 등 하위 콘텐츠는 제외한다.
  const text = Array.from(label.childNodes).find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
  if (text) return shortLabel(text.textContent);
  const span = label.firstElementChild;
  return span?.matches("span:not([role]):not([id])") && !span.childElementCount ? shortLabel(span.textContent) : null;
}

function getFieldLabel(control: HTMLElement) {
  const labelledBy = control.getAttribute("aria-labelledby")?.trim().split(/\s+/)[0];
  const explicit = control.id ? document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(control.id)}"]`) : null;
  return (labelledBy && labelText(document.getElementById(labelledBy))) ||
    shortLabel(control.getAttribute("aria-label")) || labelText(explicit) || labelText(control.closest("label")) || "입력 항목";
}

function getInvalidControls(form: HTMLFormElement) {
  const controls = form.querySelectorAll<HTMLElement>(
    'input:not([type="hidden"]), select, textarea, [contenteditable="true"], [aria-invalid="true"][tabindex], button[aria-invalid="true"]',
  );
  return Array.from(controls).filter((control) => {
    if (control.matches(':disabled, [type="hidden"], [contenteditable="false"]') || control.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]')) return false;
    const native = control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement;
    if (control.getAttribute("aria-invalid") !== "true" && !(native && control.willValidate && !control.validity.valid)) return false;
    return control.getClientRects().length > 0 && getComputedStyle(control).visibility === "visible";
  });
}

function focusError(control: HTMLElement) {
  control.focus({ preventScroll: true });
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  control.scrollIntoView({ behavior: reduced ? "instant" : "smooth", block: "center" });
}

export function AdminFormFeedback() {
  const pathname = usePathname();
  const [notice, setNotice] = useState<ValidationNotice | null>(null);
  const activeForm = useRef<HTMLFormElement | null>(null);

  function dismiss() {
    activeForm.current = null;
    setNotice(null);
  }

  useEffect(() => {
    const root = document.querySelector<HTMLElement>(".workbench-main");
    if (!root) return;
    let frame = 0;
    let focusPending = false;

    function schedule() {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const form = activeForm.current;
        if (!form) return;
        if (!root?.contains(form)) return dismiss();
        if (form.getAttribute("aria-busy") === "true") return;
        const errors = getInvalidControls(form);
        if (!errors.length) return dismiss();
        const count = errors.length;
        const firstFieldLabel = getFieldLabel(errors[0]);
        setNotice((prev) => prev?.count === count && prev.firstFieldLabel === firstFieldLabel
          ? prev : { count, firstFieldLabel });
        if (focusPending) focusError(errors[0]);
        focusPending = false;
      });
    }

    function attempt(event: Event) {
      const form = event.target instanceof HTMLElement ? event.target.closest("form") : null;
      if (!form) return;
      activeForm.current = form;
      form.dataset.validationAttempted = "true";
      focusPending = true;
      schedule();
    }

    function edit(event: Event) {
      if (!(event.target instanceof Node) || !activeForm.current?.contains(event.target)) return;
      focusPending = false;
      schedule();
    }

    const observer = new MutationObserver((records) => {
      const form = activeForm.current;
      if (form && (!root.contains(form) || records.some(({ target }) => form.contains(target)))) schedule();
    });
    observer.observe(root, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ["aria-invalid", "aria-busy", "disabled", "hidden", "aria-disabled", "aria-hidden", "inert", "contenteditable"],
    });
    root.addEventListener("invalid", attempt, true);
    root.addEventListener("submit", attempt, true);
    root.addEventListener("input", edit, true);
    root.addEventListener("change", edit, true);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      root.removeEventListener("invalid", attempt, true);
      root.removeEventListener("submit", attempt, true);
      root.removeEventListener("input", edit, true);
      root.removeEventListener("change", edit, true);
      dismiss();
    };
  }, [pathname]);

  function focusFirstInvalidField() {
    const form = activeForm.current;
    const first = form?.isConnected && getInvalidControls(form)[0];
    if (first) focusError(first);
    else dismiss();
  }

  if (!notice) return null;

  return (
    <div
      role="alert"
      className="admin-form-feedback fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-2xl flex-col gap-3 border border-danger/35 bg-danger-soft px-5 py-4 text-danger shadow-elevated sm:flex-row sm:items-center sm:justify-between"
    >
      <p className="text-small font-semibold">
        확인할 입력 항목이 {notice.count}개 있습니다. 첫 항목은 ‘{notice.firstFieldLabel}’입니다.
      </p>
      <div className="flex shrink-0 gap-2">
        <button
          type="button"
          onClick={focusFirstInvalidField}
          className="min-h-10 border border-danger/40 bg-surface px-3 text-sm font-bold text-danger"
        >
          첫 오류로 이동
        </button>
        <button
          type="button"
          onClick={dismiss}
          className="min-h-10 px-3 text-sm font-bold underline underline-offset-4"
        >
          닫기
        </button>
      </div>
    </div>
  );
}
