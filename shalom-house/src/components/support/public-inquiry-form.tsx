"use client";
import Link from "next/link";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Button, buttonClassName } from "@/components/ui/button";
import { LineIcon } from "@/components/ui/line-icon";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  inquiryEmailMaxLength,
  inquiryMessageMaxLength,
  inquiryMessageMinLength,
  inquiryNameMaxLength,
  inquiryPhoneMaxLength,
  validatePublicInquiryInput,
} from "@/features/inquiries/inquiry.validation";
import {
  inquiryKindLabels,
  inquiryKinds,
  isInquiryKind,
  isInquiryReference,
  type InquiryKind,
} from "@/features/inquiries/inquiry.types";

import { createTelephoneHref } from "@/features/site-content/site-content.types";

const fieldClassName =
  "mt-2 block min-h-12 w-full min-w-0 rounded-control border border-border-strong bg-surface px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring aria-invalid:border-danger";
const placeholderClassName = "placeholder:text-muted-foreground placeholder:opacity-100";
const fieldErrorClassName = "mt-2 flex items-start gap-2 text-small text-danger";

const resultStyles = {
  warning: { icon: "info", className: "border-warning bg-warning-soft text-warning" },
  error: { icon: "circle-alert", className: "border-danger bg-danger-soft text-danger" },
} as const;

type InquiryResult = { status: keyof typeof resultStyles; message: string };

function joinDescriptionIds(...ids: Array<string | false | null | undefined>): string | undefined {
  const value = ids.filter(Boolean).join(" ");
  return value || undefined;
}
export function PublicInquiryForm({ initialKind, phoneFallback }: { initialKind: InquiryKind; phoneFallback: string }) {
  const [kind, setKind] = useState(initialKind);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState(false);
  const submitting = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<InquiryResult | null>(null);
  const lastPhoneValue = useRef("");
  const [phoneInputError, setPhoneInputError] = useState("");
  useLayoutEffect(() => {
    if (!focusHeading.current || !headingRef.current) return;
    focusHeading.current = false;
    headingRef.current.focus({ preventScroll: true });
    headingRef.current.scrollIntoView({ block: "start", behavior: "instant" });
  }, [completed]);

  function startNewInquiry() {
    setKind(initialKind);
    setConsent(false);
    setErrors({});
    setResult(null);
    lastPhoneValue.current = "";
    setPhoneInputError("");
    focusHeading.current = true;
    setCompleted(false);
  }

  function rejectPhoneInput(value: string): boolean {
    if (/[^0-9]/.test(value)) {
      setPhoneInputError("숫자가 아닌 문자는 입력할 수 없습니다.");
      return true;
    }
    if (value.length > inquiryPhoneMaxLength) {
      setPhoneInputError(`전화번호는 최대 ${inquiryPhoneMaxLength}자까지 입력할 수 있습니다.`);
      return true;
    }
    return false;
  }
  function handlePhoneInput(input: HTMLInputElement) {
    if (rejectPhoneInput(input.value)) {
      input.value = lastPhoneValue.current;
    } else if (input.value !== lastPhoneValue.current) {
      lastPhoneValue.current = input.value;
      setPhoneInputError("");
    }
  }
  function clearFieldError(name: string) {
    setErrors((current) => {
      const contactField = name === "phone" || name === "email";
      if (!current[name] && !(contactField && current.contact)) return current;
      const next = { ...current };
      delete next[name];
      if (contactField) delete next.contact;
      return next;
    });
  }
  function reportErrors(form: HTMLFormElement, fieldErrors: Record<string, string>) {
    setErrors(fieldErrors);
    setResult({ status: "error", message: "입력 내용을 확인해 주세요." });
    const first = [
      ["kind", "inquiry-kind"],
      ["name", "inquiry-name"],
      ["phone", "inquiry-phone"],
      ["email", "inquiry-email"],
      ["contact", "inquiry-phone"],
      ["message", "inquiry-message"],
      ["privacyConsent", "inquiry-privacy-consent"],
    ].find(([key]) => fieldErrors[key]);
    if (first) requestAnimationFrame(() => form.querySelector<HTMLElement>(`#${first[1]}`)?.focus());
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || completed) return;
    const form = event.currentTarget;
    const data = { ...Object.fromEntries(new FormData(form)), kind, privacyConsent: consent };
    const validation = validatePublicInquiryInput(data);
    if (!validation.ok) {
      reportErrors(form, validation.fieldErrors);
      return;
    }
    submitting.current = true;
    setBusy(true);
    setErrors({});
    setResult(null);
    try {
      const response = await fetch("/api/inquiries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validation.value),
      });
      const body = await response.json().catch(() => null);
      if (response.ok && body?.ok && isInquiryReference(body.reference)) {
        focusHeading.current = true;
        setCompleted(true);
      } else if (body?.error === "validation") {
        reportErrors(form, body.fieldErrors ?? {});
      } else if (body?.error === "rate_limited") {
        setResult({
          status: "warning",
          message: "문의가 짧은 시간에 여러 번 접수됐습니다. 잠시 후 다시 시도하거나 대표 전화로 문의해 주세요.",
        });
      } else {
        setResult({ status: "error", message: "문의를 접수하지 못했습니다. 잠시 후 다시 시도해 주세요." });
      }
    } catch {
      setResult({ status: "error", message: "네트워크 연결을 확인한 뒤 다시 시도해 주세요." });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  const error = (key: string, id = `${key}-error`) =>
    errors[key] ? (
      <p id={id} role="alert" className={fieldErrorClassName}>
        <LineIcon name="circle-alert" size={18} className="mt-1 shrink-0" />
        <span className="text-safe-wrap min-w-0">{errors[key]}</span>
      </p>
    ) : null;
  const described = (key: string) => (errors[key] ? `${key}-error` : undefined);
  const heading = (
    <h2
      id="inquiry-heading"
      ref={headingRef}
      tabIndex={-1}
      className="text-safe-wrap rounded-control text-[1.75rem] font-bold tracking-[-0.025em] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus-ring"
    >
      {completed ? "문의가 접수되었습니다" : "문의 내용을 남겨 주세요"}
    </h2>
  );

  if (completed) {
    return (
      <div className="min-w-0 space-y-5 rounded-panel border border-success bg-success-soft p-5 sm:p-8">
        <LineIcon name="circle-check" size={32} className="text-success" />
        {heading}
        <p className="text-safe-wrap">
          샬롬의집에 문의해 주셔서 감사합니다. 담당자가 문의 내용을 확인한 후 입력하신 연락처로 안내드리겠습니다.
        </p>
        <ol className="text-safe-wrap list-decimal space-y-1 ps-5">
          <li className="font-semibold">문의 접수 완료</li>
          <li>담당자 확인 예정</li>
          <li>입력한 연락처로 안내 예정</li>
        </ol>
        <p className="text-safe-wrap">
          추가 문의가 필요하시면 대표 전화{" "}
          <a className="institution-link" href={createTelephoneHref(phoneFallback)}>{phoneFallback}</a>
          로 문의해 주세요.
        </p>
        <div className="flex flex-wrap gap-3 sm:justify-end">
          <Button variant="secondary" onClick={startNewInquiry}>새 문의 작성</Button>
          <Link href="/" className={buttonClassName()}>홈으로 이동</Link>
        </div>
      </div>
    );
  }

  const form = (
    <form
      noValidate
      onSubmit={submit}
      onChange={(event) => {
        const field = event.target;
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) clearFieldError(field.name);
      }}
      onBlur={(event) => {
        if (submitting.current) return;
        const field = event.target;
        if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
        const name = field.name;
        if (name !== "name" && name !== "phone" && name !== "email" && name !== "message") return;
        const validation = validatePublicInquiryInput({
          ...Object.fromEntries(new FormData(event.currentTarget)),
          kind,
          privacyConsent: consent,
        });
        const message = validation.ok ? undefined : validation.fieldErrors[name];
        setErrors((current) => {
          if (!message && !current[name]) return current;
          const next = { ...current };
          if (message) next[name] = message;
          else delete next[name];
          return next;
        });
      }}
      aria-busy={busy}
      className="@container mt-3 space-y-6"
    >
      <fieldset className="min-w-0 space-y-6" disabled={busy}>
      <p className="text-safe-wrap text-small text-muted-foreground">
        필수 항목을 입력해 주세요. <span className="font-bold text-foreground">(필수)</span>로 표시된 항목은 반드시
        입력해야 합니다.
      </p>
      <div className="grid grid-cols-1 gap-5 @lg:grid-cols-2">
        <div>
          <label id="inquiry-kind-label" className="font-bold" htmlFor="inquiry-kind">
            문의 종류
          </label>
          <Select<InquiryKind>
            disabled={busy}
            name="kind"
            value={kind}
            items={inquiryKindLabels}
            onValueChange={(value) => {
              if (!submitting.current && isInquiryKind(value)) {
                setKind(value);
                clearFieldError("kind");
              }
            }}
          >
            <SelectTrigger
              id="inquiry-kind"
              aria-labelledby="inquiry-kind-label"
              aria-invalid={errors.kind ? true : undefined}
              aria-describedby={errors.kind ? "inquiry-kind-error" : undefined}
              className="mt-2"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent aria-labelledby="inquiry-kind-label">
              {inquiryKinds.map((value) => (
                <SelectItem key={value} value={value}>
                  {inquiryKindLabels[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {error("kind", "inquiry-kind-error")}
        </div>
        <div>
          <label className="font-bold" htmlFor="inquiry-name">
            이름 (필수)
          </label>
          <input
            id="inquiry-name"
            name="name"
            autoComplete="name"
            placeholder="이름을 입력해 주세요"
            required
            maxLength={inquiryNameMaxLength}
            className={`${fieldClassName} ${placeholderClassName}`}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={joinDescriptionIds("inquiry-name-help", described("name"))}
          />
          <p id="inquiry-name-help" className="text-safe-wrap mt-1 text-small text-muted-foreground">
            1~{inquiryNameMaxLength}자 · 완성된 글자로 입력해 주세요.
          </p>
          {error("name")}
        </div>
      </div>
      <fieldset
        className="min-w-0 border-t border-border pt-5"
        aria-describedby={joinDescriptionIds("inquiry-contact-help", errors.contact && "inquiry-contact-error")}
      >
        <legend className="font-bold">연락처 (필수)</legend>
        <p id="inquiry-contact-help" className="text-safe-wrap mt-2 text-small text-muted-foreground">
          전화번호 또는 이메일 중 하나 이상 입력해 주세요.
        </p>
        <div className="mt-4 grid grid-cols-1 gap-5 @lg:grid-cols-2">
          <div>
            <label htmlFor="inquiry-phone">전화번호</label>
            <input
              id="inquiry-phone"
              name="phone"
              type="tel"
              inputMode="numeric"
              autoComplete="tel"
              placeholder="01012345678"
              className={`${fieldClassName} ${placeholderClassName} data-[input-rejected=true]:border-danger`}
              data-input-rejected={phoneInputError ? true : undefined}
              onInput={(event) => {
                if (!event.nativeEvent.isComposing) handlePhoneInput(event.currentTarget);
              }}
              onCompositionEnd={(event) => handlePhoneInput(event.currentTarget)}
              onBlur={(event) => handlePhoneInput(event.currentTarget)}
              onPaste={(event) => {
                if (rejectPhoneInput(event.clipboardData.getData("text/plain"))) event.preventDefault();
              }}
              onDrop={(event) => {
                if (rejectPhoneInput(event.dataTransfer.getData("text/plain"))) event.preventDefault();
              }}
              aria-invalid={errors.phone || errors.contact ? true : undefined}
              aria-describedby={joinDescriptionIds(
                "inquiry-phone-help",
                "inquiry-phone-input-warning",
                errors.phone && "phone-error",
                errors.contact && "inquiry-contact-error",
              )}
            />
            <p id="inquiry-phone-help" className="text-safe-wrap mt-1 text-small text-muted-foreground">
              국내 전화번호를 하이픈 없이 숫자만 입력해 주세요. 해외 번호 대신 이메일을 입력해 주세요.
            </p>
            <p id="inquiry-phone-input-warning" aria-live="polite" aria-atomic="true">
              {phoneInputError ? (
                <span className={fieldErrorClassName}>
                  <LineIcon name="circle-alert" size={18} className="mt-1 shrink-0" />
                  <span className="text-safe-wrap min-w-0">{phoneInputError}</span>
                </span>
              ) : null}
            </p>
            {error("phone")}
          </div>
          <div>
            <label htmlFor="inquiry-email">이메일</label>
            <input
              id="inquiry-email"
              name="email"
              type="email"
              autoComplete="email"
              maxLength={inquiryEmailMaxLength}
              placeholder="name@example.com"
              className={`${fieldClassName} ${placeholderClassName}`}
              aria-invalid={errors.email || errors.contact ? true : undefined}
              aria-describedby={joinDescriptionIds(
                errors.email && "email-error",
                errors.contact && "inquiry-contact-error",
              )}
            />
            {error("email")}
          </div>
        </div>
        {error("contact", "inquiry-contact-error")}
      </fieldset>
      <div className="border-t border-border pt-5">
        <label className="font-bold" htmlFor="inquiry-message">
          문의 내용 (필수)
        </label>
        <textarea
          id="inquiry-message"
          name="message"
          rows={8}
          placeholder="궁금한 점을 입력해 주세요."
          required
          minLength={inquiryMessageMinLength}
          maxLength={inquiryMessageMaxLength}
          className={`${fieldClassName} ${placeholderClassName}`}
          aria-invalid={errors.message ? true : undefined}
          aria-describedby={joinDescriptionIds("inquiry-message-help", described("message"))}
        />
        <p id="inquiry-message-help" className="text-safe-wrap mt-1 text-small text-muted-foreground">
          {inquiryMessageMinLength}~{inquiryMessageMaxLength.toLocaleString("ko-KR")}자
        </p>
        {error("message")}
      </div>
      <div className="sr-only" aria-hidden="true">
        <label htmlFor="inquiry-website">웹사이트</label>
        <input id="inquiry-website" name="website" tabIndex={-1} autoComplete="off" />
      </div>
      <div className="rounded-control bg-surface-subtle p-5 text-small">
        <h3 className="mb-3 text-base font-bold">개인정보 수집·이용 안내</h3>
        <dl className="text-safe-wrap space-y-2">
          <div>
            <dt className="font-bold">수집 목적</dt>
            <dd>문의 확인, 담당자 연락과 처리 결과 관리</dd>
          </div>
          <div>
            <dt className="font-bold">수집 항목</dt>
            <dd>이름, 전화번호 또는 이메일, 문의 종류, 문의 내용</dd>
          </div>
          <div>
            <dt className="font-bold">보유 기간</dt>
            <dd>문의 처리 완료 후 1년</dd>
          </div>
          <div>
            <dt className="font-bold">동의 거부</dt>
            <dd>
              개인정보 수집·이용에 동의하지 않을 수 있으나 온라인 문의 접수는 이용할 수 없습니다.
              <br />
              대표 전화를 통한 문의는 가능합니다. ({phoneFallback})
            </dd>
          </div>
        </dl>
        <p className="text-safe-wrap mt-4 font-bold">
          주민등록번호, 계좌·카드번호, 건강·장애 정보와 입소자 개인정보는 입력하지 마세요.
          <br />
          후원금 영수증 발급에 추가 정보가 필요한 경우 담당자가 별도로 안내합니다.
        </p>
      </div>
      <div>
        <label className="flex min-h-11 items-start gap-3" htmlFor="inquiry-privacy-consent">
          <input
            id="inquiry-privacy-consent"
            type="checkbox"
            checked={consent}
            onChange={(e) => {
              setConsent(e.target.checked);
              clearFieldError("privacyConsent");
            }}
            required
            aria-invalid={errors.privacyConsent ? true : undefined}
            aria-describedby={errors.privacyConsent ? "inquiry-privacy-consent-error" : undefined}
            className="mt-1 size-5 shrink-0 rounded-sm accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring aria-invalid:ring-2 aria-invalid:ring-danger"
          />
          <span className="text-safe-wrap">위 개인정보 수집·이용 내용을 확인했으며 이에 동의합니다. (필수)</span>
        </label>
        {error("privacyConsent", "inquiry-privacy-consent-error")}
      </div>
      </fieldset>
      <div>
        <div className="flex flex-col gap-2 @lg:flex-row @lg:items-center @lg:justify-end @lg:gap-4">
          {!consent ? (
            <p id="inquiry-submit-consent-help" className="text-safe-wrap text-small text-muted-foreground">
              개인정보 수집·이용 동의가 필요합니다.
            </p>
          ) : null}
          <Button
            type="submit"
            disabled={busy || !consent}
            aria-describedby={!consent ? "inquiry-submit-consent-help" : undefined}
            className={busy
              ? "shrink-0 disabled:cursor-wait disabled:border-transparent disabled:bg-primary disabled:text-primary-foreground"
              : "shrink-0"}
          >
            {busy ? "접수 중…" : "문의 접수"}
          </Button>
        </div>
        <div aria-live="polite" aria-atomic="true">
          {result ? (
            <p className={`mt-4 flex items-start gap-2.5 rounded-control border px-4 py-3 font-semibold ${resultStyles[result.status].className}`}>
              <LineIcon name={resultStyles[result.status].icon} size={20} className="mt-1 shrink-0" />
              <span className="text-safe-wrap min-w-0 whitespace-pre-wrap">{result.message}</span>
            </p>
          ) : null}
        </div>
      </div>
    </form>
  );

  return <>{heading}{form}</>;
}
