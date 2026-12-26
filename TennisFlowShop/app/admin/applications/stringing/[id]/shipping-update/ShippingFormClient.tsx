"use client";

import { adminTypography } from "@/components/admin/admin-typography";
import AdminPageHeader from "@/components/admin/AdminPageHeader";
import AdminPageShell from "@/components/admin/AdminPageShell";
import useSWR from "swr";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import AsyncState from "@/components/system/AsyncState";
import { Store, Truck } from "lucide-react";
import ShippingForm from "@/app/admin/applications/stringing/[id]/shipping-update/shipping-form";
import { authenticatedSWRFetcher } from "@/lib/fetchers/authenticatedSWRFetcher";
import Link from "next/link";
import { orderShippingMethodLabel } from "@/lib/order-shipping";
import { adminShippingConflictMessage, getAdminStringingShipping, isAdminStringingShippingClosed } from "@/app/features/stringing-applications/lib/admin-shipping";

type Application = {
  status?: string;
  userConfirmedAt?: string | null;
  orderId?: string | null;
  rentalId?: string | null;
  primaryLinkedSource?: "order" | "rental" | null;
  linkedOrderSummary?: object | null;
  linkedRentalSummary?: object | null;
  collectionMethod?: string;
  linkedOrderPickupMethod?: string | null;
  shippingInfo?: {
    shippingMethod?: string;
    deliveryMethod?: string;
    collectionMethod?: string;
    estimatedDate?: string;
    invoice?: {
      courier?: string;
      trackingNumber?: string;
    };
  };
};

export interface Props {
  applicationId: string;
  onSuccess?: () => void;
}

export default function ShippingFormClient({ applicationId, onSuccess }: Props) {
  const { data, error, isLoading, mutate } = useSWR<Application>(
    `/api/admin/applications/stringing/${applicationId}`,
    authenticatedSWRFetcher,
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );

  const shippingInfo = data?.shippingInfo ?? {};
  const invoice = shippingInfo.invoice ?? {};

  const { rawMethod, isVisitPickup, hasConflict, actionLabel } = getAdminStringingShipping(data);
  const isLinked = Boolean(data?.orderId || data?.rentalId || data?.primaryLinkedSource ||
    data?.linkedOrderSummary || data?.linkedRentalSummary);
  const readOnlyReason = hasConflict
    ? adminShippingConflictMessage
    : data && isAdminStringingShippingClosed(data)
      ? "종료된 신청의 배송·수령 기록은 상세 화면에서 확인할 수 있습니다."
      : isLinked
        ? "연결된 주문 또는 대여에서 배송·수령 정보를 확인해 주세요."
        : null;
  const pageTitle = readOnlyReason ? "배송·수령 정보 확인" : data ? actionLabel : "배송 정보 관리";
  const pageDesc = readOnlyReason ?? (isVisitPickup
    ? "방문 수령 준비를 위한 예상 수령일을 관리합니다."
    : "배송 방법과 예상 수령일을 관리합니다.");

  const isInitialLoading = isLoading && !data;

  return (
    <AdminPageShell variant="narrow">
        <AdminPageHeader title={pageTitle} description={pageDesc} icon={isVisitPickup ? Store : Truck} />
        {isInitialLoading ? (
          <Card className="w-full max-w-md mx-auto border-border/60">
            <CardContent className="space-y-5 p-6">
              <div className="space-y-2">
                <p className={adminTypography.bodyStrong}>배송 방법</p>
                <Skeleton className="h-10 w-full" />
              </div>
              <div className="space-y-2">
                <p className={adminTypography.bodyStrong}>예상 수령일</p>
                <Skeleton className="h-10 w-full" />
              </div>
              <div className="space-y-2">
                <p className={adminTypography.bodyStrong}>택배사</p>
                <Skeleton className="h-10 w-full" />
              </div>
              <div className="space-y-2">
                <p className={adminTypography.bodyStrong}>운송장 번호</p>
                <Skeleton className="h-10 w-full" />
              </div>
              <div className="pt-2">
                <Skeleton className="h-10 w-full" />
              </div>
            </CardContent>
          </Card>
        ) : error || !data ? (
          <AsyncState
            kind="error"
            tone="admin"
            variant="card"
            resourceName="신청 정보"
            onAction={() => {
              void mutate();
            }}
          />
        ) : readOnlyReason ? (
          <Card>
            <CardContent className="space-y-2 p-6 text-sm">
              {hasConflict && (
                <dl className="grid grid-cols-2 gap-2">
                  <dt>저장된 배송 방식</dt>
                  <dd>{rawMethod ? orderShippingMethodLabel(rawMethod) : "-"}</dd>
                  <dt>예상 수령일</dt>
                  <dd>{shippingInfo.estimatedDate || "-"}</dd>
                  <dt>택배사</dt>
                  <dd>{invoice.courier || "-"}</dd>
                  <dt>운송장 번호</dt>
                  <dd>{invoice.trackingNumber || "-"}</dd>
                </dl>
              )}
              <Link className="underline underline-offset-4" href={`/admin/applications/stringing/${applicationId}`}>
                신청 상세 보기
              </Link>
            </CardContent>
          </Card>
        ) : (
          <ShippingForm
            applicationId={applicationId}
            initialShippingMethod={rawMethod}
            initialEstimatedDelivery={shippingInfo.estimatedDate || ""}
            initialCourier={invoice.courier || ""}
            initialTrackingNumber={invoice.trackingNumber || ""}
            onSuccess={onSuccess}
            isVisitPickup={isVisitPickup}
          />
        )}
    </AdminPageShell>
  );
}
