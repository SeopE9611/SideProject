"use client";

import { Button } from "@/components/ui/button";
import { ArrowRight, CheckCircle } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";

type Props = {
  currentStep: number;
  totalSteps: number;
  onPrev: () => void;
  onNext: () => void;

  /** currentStep이 유효한지 여부(다음 버튼 disabled 판단용) */
  isStepValid: (step: number) => boolean;

  isSubmitting: boolean;
  isOrderSlotBlocked: boolean;

  /** page.tsx의 handleSubmit 그대로 넘겨서 클릭 시 동일 로직 실행 */
  handleSubmit: (e: React.FormEvent) => void;
  finalAction?: (renderActions: (actions: React.ReactNode, notices: React.ReactNode) => React.ReactNode) => React.ReactNode;
  compactSummary?: string;
};

export default function ApplyStepFooter({
  currentStep,
  onPrev,
  onNext,
  isStepValid,
  isSubmitting,
  isOrderSlotBlocked,
  handleSubmit,
  finalAction,
  compactSummary,
}: Props) {
  const footerRef = useRef<HTMLDivElement>(null);
  const [footerHeight, setFooterHeight] = useState<number>();
  const hasCustomFinalAction = currentStep >= 4 && Boolean(finalAction);

  useEffect(() => {
    const footer = footerRef.current;
    if (!hasCustomFinalAction || !footer) return;
    const measure = () => setFooterHeight(footer.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(footer);
    return () => observer.disconnect();
  }, [hasCustomFinalAction]);

  const primaryAction =
    currentStep < 4 ? (
      <Button
        type="button"
        onClick={onNext}
        disabled={!isStepValid(currentStep)}
        variant="highlight"
        className="min-h-11 px-6 py-3 disabled:opacity-50"
      >
        다음
        <ArrowRight className="ml-2 h-4 w-4" />
      </Button>
    ) : (
      <Button
        type="button"
        disabled={isSubmitting || isOrderSlotBlocked}
        onClick={(e) => handleSubmit(e as unknown as React.FormEvent)}
        variant="highlight"
        className="min-h-11 px-6 py-3 disabled:opacity-50"
      >
        {isSubmitting ? (
          <>
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-border mr-2" />
            신청서 제출 중...
          </>
        ) : (
          <>
            신청 완료하기
            <CheckCircle className="ml-2 h-4 w-4" />
          </>
        )}
      </Button>
    );
  const secondaryAction = (
    <Button
      type="button"
      variant="outline"
      onClick={onPrev}
      disabled={currentStep === 1}
      className="min-h-11 px-8 py-3 transition-colors duration-200"
    >
      이전
    </Button>
  );

  return (
    <>
      {hasCustomFinalAction && <div aria-hidden="true" className="h-52 bp-lg:hidden" style={{ height: footerHeight }} />}
      <div ref={footerRef} className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3 shadow-soft bp-sm:px-5 bp-lg:static bp-lg:inset-auto bp-lg:mx-0 bp-lg:mt-8 bp-lg:flex bp-lg:justify-end bp-lg:bg-transparent bp-lg:p-0 bp-lg:pt-5 bp-lg:shadow-none">
        <div className={`mx-auto w-full max-w-[720px] bp-lg:mx-0 bp-lg:max-w-none ${hasCustomFinalAction ? "bp-lg:w-full" : "bp-lg:w-auto"}`}>
          {compactSummary ? (
            <p className="mb-2 line-clamp-2 text-ui-label font-medium leading-snug text-muted-foreground bp-lg:hidden">
              {compactSummary}
            </p>
          ) : null}
          {hasCustomFinalAction && finalAction ? finalAction((actions, notices) => (
            <div className="space-y-2">
              <div className="min-w-0 space-y-1 break-words empty:hidden">{notices}</div>
              <div className="grid grid-cols-1 items-start gap-2 bp-sm:grid-cols-2 bp-lg:flex bp-lg:justify-end">
                <div className="[&_button]:w-full bp-lg:[&_button]:w-auto">{secondaryAction}</div>
                <div className="min-w-0 [&_button]:w-full [&_button]:max-w-full bp-lg:[&_button]:w-auto">{actions}</div>
              </div>
            </div>
          )) : (
            <div
              className={
                currentStep === 1
                  ? "grid grid-cols-1 gap-2 bp-lg:flex bp-lg:justify-end"
                  : "grid grid-cols-1 gap-2 bp-sm:grid-cols-2 bp-lg:flex bp-lg:justify-end"
              }
            >
              {currentStep > 1 ? (
                <div className="[&_button]:min-h-11 [&_button]:w-full bp-lg:[&_button]:w-auto">
                  {secondaryAction}
                </div>
              ) : null}
              <div className="[&_button]:min-h-11 [&_button]:w-full bp-lg:[&_button]:w-auto">
                {primaryAction}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
