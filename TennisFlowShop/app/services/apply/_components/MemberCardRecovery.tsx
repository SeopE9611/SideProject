"use client";

import { useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PublicSurface } from "@/components/public/PublicSurface";
import { isNicePaymentsEnabled } from "@/lib/payments/provider-flags";
import type { StringingNiceCheckoutView } from "@/lib/payments/nice/stringing-checkout-view";
import ApplicationNiceCheckoutButton from "./ApplicationNiceCheckoutButton";
import type { MemberNiceSnapshot } from "./member-nice-intent.client";
import { clearCompletedNiceSubmission, getNiceSubmissionOwner } from "./nice-submission.client";
import { stringingCheckoutLabel } from "./stringing-payment-copy";

type Props = {
  snapshot: Exclude<MemberNiceSnapshot, { mode: "legacy" }>;
  disabled: boolean;
  isCurrent: () => boolean;
  onStart: () => Promise<void>;
  onRefresh: () => void;
  onPaymentFlowStart: () => void;
  onPaymentFlowEnd: () => void;
};

export default function MemberCardRecovery({
  snapshot, isCurrent, disabled, onStart, onRefresh, onPaymentFlowStart, onPaymentFlowEnd,
}: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const currentApplication = snapshot.applications.find((app) => app.id === selectedId);
  const cardPaymentsEnabled = isNicePaymentsEnabled();
  const editing = snapshot.intent?.status === "editing";
  const verifyOwner = async (signal: AbortSignal) =>
    isCurrent() && await getNiceSubmissionOwner(signal) === snapshot.owner && isCurrent() && !signal.aborted;

  const readCheckout = async (id: string, signal: AbortSignal) => {
    if (!await verifyOwner(signal)) throw new Error("APPLICATION_ACCESS_REQUIRED");
    const response = await fetch(`/api/applications/stringing/${encodeURIComponent(id)}`, {
      credentials: "include", cache: "no-store", signal,
    });
    if (!response.ok) {
      throw new Error([401, 403, 404].includes(response.status) ? "APPLICATION_ACCESS_REQUIRED" : "APPLICATION_LOOKUP_FAILED");
    }
    const result: { id?: string; status?: string; niceCheckout?: StringingNiceCheckoutView } = await response.json();
    if (result.id !== id || !result.niceCheckout || !await verifyOwner(signal)) throw new Error("APPLICATION_ACCESS_REQUIRED");
    if (result.niceCheckout.state === "paid" || result.status === "취소") {
      await clearCompletedNiceSubmission(snapshot.owner, id).catch(() => {});
    }
    return { id, niceCheckout: result.niceCheckout };
  };

  return (
    <>
      <PublicSurface className="mb-4 space-y-3" padding="sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-ui-body font-semibold">저장된 카드 신청</h2>
          <Button type="button" variant="outline" disabled={disabled} onClick={onRefresh}>신청 목록 다시 확인</Button>
        </div>
        {snapshot.applications.length === 0 && <p className="text-ui-body-sm text-muted-foreground">확인할 카드 신청이 없습니다.</p>}
        {snapshot.applications.map((app) => (
          <section key={app.id} className="min-w-0 space-y-3 rounded-control border border-border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-semibold">신청 #{app.id.slice(-6).toUpperCase()}</h3>
              {currentApplication?.id !== app.id && (
                <Badge variant={app.state === "checking" || app.state === "check_required" ? "warning" : "info"}>
                  {stringingCheckoutLabel(app.state)}
                </Badge>
              )}
              <span className="text-ui-label text-muted-foreground">{app.intentId ? "서버 카드 신청" : "기존 카드 신청"}</span>
            </div>
            <dl className="grid gap-2 text-ui-body-sm bp-sm:grid-cols-2">
              {app.createdAt && <div><dt className="text-muted-foreground">신청일</dt><dd>{new Date(app.createdAt).toLocaleDateString("ko-KR")}</dd></div>}
              <div><dt className="text-muted-foreground">저장된 금액</dt><dd>{app.amount === null ? "확인 필요" : `${app.amount.toLocaleString("ko-KR")}원`}</dd></div>
              {app.preferredDate && app.preferredTime && (
                <div><dt className="text-muted-foreground">방문 희망</dt><dd>{app.preferredDate} {app.preferredTime}</dd></div>
              )}
            </dl>
            {app.state === "checking" || app.state === "check_required" ? (
              <p className="text-ui-body-sm">결제 결과가 확인될 때까지 이 신청을 다시 결제하지 마세요.</p>
            ) : null}
            {currentApplication?.id === app.id ? (
              <ApplicationNiceCheckoutButton key={JSON.stringify([snapshot.owner, app.intentId, app.id, app.state])}
                disabled={disabled}
                resolveCheckout={(signal) => readCheckout(app.id, signal)}
                isCheckoutCurrent={isCurrent} verifyCheckoutOwner={verifyOwner}
                onPaymentFlowStart={onPaymentFlowStart} onPaymentFlowEnd={onPaymentFlowEnd} />
            ) : (
              <div className="flex flex-wrap gap-2 bp-lg:justify-end [&>*]:w-full bp-sm:[&>*]:w-auto">
                <Button type="button" variant="outline" disabled={disabled} onClick={() => setSelectedId(app.id)}>신청 상태 확인</Button>
                <Button asChild variant="outline"><Link href={`/services/success?applicationId=${encodeURIComponent(app.id)}`}>저장된 신청서 보기</Link></Button>
                {app.state === "check_required" && <Button asChild variant="outline"><Link href="/support">고객센터 문의</Link></Button>}
              </div>
            )}
          </section>
        ))}
        <Link className="inline-block text-ui-body-sm underline underline-offset-4" href="/mypage?tab=orders">
          {snapshot.hasMore ? "마이페이지에서 나머지 신청 보기" : "마이페이지에서 전체 신청 보기"}
        </Link>
      </PublicSurface>
      <PublicSurface className="mb-4 space-y-2" padding="sm">
        <h2 className="text-ui-body font-semibold">별개의 카드 신청</h2>
        <p className="text-ui-body-sm text-muted-foreground">
          {!cardPaymentsEnabled ? "현재 카드/간편결제를 사용할 수 없습니다."
            : snapshot.mode === "paused" ? "새 카드 신청을 잠시 중지했습니다. 저장된 신청은 위에서 확인할 수 있습니다."
            : editing ? "진행 중인 카드 신청을 사용할 수 있습니다. 다른 기기의 입력 내용은 동기화되지 않습니다."
              : "이전에 저장한 신청과 별개로 접수합니다. 기존 결제 상태는 그대로 유지됩니다."}
        </p>
        {cardPaymentsEnabled && snapshot.mode === "enabled" && !editing && (
          <div className="flex bp-lg:justify-end">
            <Button type="button" variant="highlight" disabled={disabled} onClick={() => void onStart()}
              className="min-h-11 w-full whitespace-normal bp-sm:w-auto">새 카드 신청 시작</Button>
          </div>
        )}
      </PublicSurface>
    </>
  );
}
