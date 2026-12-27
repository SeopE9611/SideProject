"use client";

import AdminPageSection from "@/components/admin/AdminPageSection";
import { adminTypography } from "@/components/admin/admin-typography";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AdminFetchError, adminMutator, getAdminErrorMessage } from "@/lib/admin/adminFetcher";
import { useUnsavedChangesGuard } from "@/lib/hooks/useUnsavedChangesGuard";
import {
  hasAnyRegisteredFulfillmentField,
  normalizeOrderShippingMethod,
} from "@/lib/order-shipping";
import { getSelectableCourierCatalog, normalizeCourierCode } from "@/lib/shipping/courier-map";
import { normalizeTrackingNumber } from "@/lib/shipping/tracking-number";
import { showErrorToast, showSuccessToast } from "@/lib/toast";
import { Loader2, Truck } from "lucide-react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type React from "react";
import { useEffect, useMemo, useState } from "react";

interface ShippingFormProps {
  initialShippingMethod?: string;
  initialRegisteredShippingMethod?: string;
  initialEstimatedDelivery?: string;
  initialCourier?: string;
  initialTrackingNumber?: string;
  initialOrderStatus?: string;
  fulfillmentRevision?: string;
  orderId?: string;
  onSuccess?: () => void;
  isVisitPickupOrder?: boolean;
}

const isCourierShippingMethod = (method: string) =>
  normalizeOrderShippingMethod(method) === "courier";

export default function ShippingForm({
  initialShippingMethod,
  initialRegisteredShippingMethod,
  initialEstimatedDelivery,
  initialCourier,
  initialTrackingNumber,
  initialOrderStatus = "",
  fulfillmentRevision,
  orderId,
  onSuccess,
  isVisitPickupOrder = false,
}: ShippingFormProps) {
  // 빈 문자열로 초기화해서 Controlled 컴포넌트로 통일
  const normalizedInitialShippingMethod =
    normalizeOrderShippingMethod(initialShippingMethod) ??
    String(initialShippingMethod ?? "").trim();
  const fixedVisitMethod = "visit";

  const [shippingMethod, setShippingMethod] = useState<string>(
    isVisitPickupOrder ? fixedVisitMethod : normalizedInitialShippingMethod || "",
  );
  // prop 변경에 반응하도록
  useEffect(() => {
    const normalized =
      normalizeOrderShippingMethod(initialShippingMethod) ??
      String(initialShippingMethod ?? "").trim();
    setShippingMethod(isVisitPickupOrder ? fixedVisitMethod : normalized || "");
  }, [initialShippingMethod, isVisitPickupOrder]);

  const [estimatedDelivery, setEstimatedDelivery] = useState<string>(
    initialEstimatedDelivery ? new Date(initialEstimatedDelivery).toISOString().split("T")[0] : "",
  );
  const [courier, setCourier] = useState("");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [hasConflict, setHasConflict] = useState(false);
  const router = useRouter();

  // courier / trackingNumber 초기값 세팅
  // prop 변경 시 동기화
  useEffect(() => {
    setCourier(normalizeCourierCode(initialCourier) || "");
  }, [initialCourier]);
  useEffect(() => {
    setTrackingNumber(normalizeTrackingNumber(initialTrackingNumber));
  }, [initialTrackingNumber]);

  // 배송 수단이 바뀔 때, 택배 정보 초기화
  useEffect(() => {
    if (!isCourierShippingMethod(shippingMethod)) {
      setCourier("");
      setTrackingNumber("");
    }
  }, [shippingMethod]);

  // console.log('initialShippingMethod:', initialShippingMethod);

  // 기존 값이 하나라도 있으면 "수정", 아무것도 없으면 "등록"
  const isRegistered = hasAnyRegisteredFulfillmentField(
    initialRegisteredShippingMethod ||
      initialEstimatedDelivery ||
      initialCourier ||
      initialTrackingNumber
      ? {
          shippingMethod: initialRegisteredShippingMethod,
          estimatedDate: initialEstimatedDelivery,
          invoice: {
            courier: initialCourier,
            trackingNumber: initialTrackingNumber,
          },
        }
      : null,
  );
  /**
   * ---- 이탈(탭 닫기/새로고침/뒤로가기/링크이동) 보호 ----
   * - baseline은 "초기 props" 기준으로 잡는다.
   * - 택배배송이 아닌 경우(courier/tracking은 의미 없으므로) 비교 시 ''로 정규화한다.
   */
  const baseline = useMemo(() => {
    const normalizedBaseMethod =
      normalizeOrderShippingMethod(initialShippingMethod) ??
      String(initialShippingMethod ?? "").trim();
    const baseMethod = isVisitPickupOrder ? fixedVisitMethod : normalizedBaseMethod;
    const baseEstimated = initialEstimatedDelivery
      ? new Date(initialEstimatedDelivery).toISOString().split("T")[0]
      : "";

    // 택배배송이 아니면 택배정보는 의미 없으므로 baseline에서도 ''로 맞춘다
    const baseCourier = isCourierShippingMethod(baseMethod)
      ? normalizeCourierCode(initialCourier)
      : "";
    const baseTracking = isCourierShippingMethod(baseMethod)
      ? normalizeTrackingNumber(initialTrackingNumber)
      : "";

    return {
      shippingMethod: baseMethod,
      estimatedDelivery: baseEstimated,
      courier: baseCourier,
      trackingNumber: baseTracking,
    };
  }, [
    initialShippingMethod,
    initialEstimatedDelivery,
    initialCourier,
    initialTrackingNumber,
    isVisitPickupOrder,
  ]);

  const isDirty = useMemo(() => {
    const currentMethod = isVisitPickupOrder ? fixedVisitMethod : shippingMethod;
    const curCourier = isCourierShippingMethod(currentMethod) ? normalizeCourierCode(courier) : "";
    const curTracking = isCourierShippingMethod(currentMethod)
      ? normalizeTrackingNumber(trackingNumber)
      : "";

    return (
      baseline.shippingMethod !== currentMethod ||
      baseline.estimatedDelivery !== estimatedDelivery ||
      baseline.courier !== curCourier ||
      baseline.trackingNumber !== curTracking
    );
  }, [baseline, shippingMethod, estimatedDelivery, courier, trackingNumber, isVisitPickupOrder]);

  // 저장 중에는 굳이 경고 띄우지 않도록(UX)
  useUnsavedChangesGuard(isDirty && !isSubmitting);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!shippingMethod && !isVisitPickupOrder) {
      showErrorToast("배송 방법을 선택해주세요");
      return;
    }

    if (!estimatedDelivery) {
      showErrorToast("예상 수령일을 입력해주세요");
      return;
    }

    const effectiveMethod = isVisitPickupOrder ? fixedVisitMethod : shippingMethod;

    if (isCourierShippingMethod(effectiveMethod)) {
      if (!courier) {
        showErrorToast("택배사를 선택해주세요");
        return;
      }
      const normalizedTrackingNumber = normalizeTrackingNumber(trackingNumber);
      if (!normalizedTrackingNumber) {
        showErrorToast("운송장 번호를 입력해주세요");
        return;
      }
      if (normalizedTrackingNumber.length < 9 || normalizedTrackingNumber.length > 20) {
        showErrorToast("운송장 번호는 숫자 9~20자리로 입력해주세요");
        return;
      }
    }

    setIsSubmitting(true);

    try {
      await adminMutator(`/api/admin/orders/${orderId}/shipping`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "include",
        body: JSON.stringify({
          expectedRevision: fulfillmentRevision,
          expectedShipping: {
            status: initialOrderStatus,
            shippingMethod: initialRegisteredShippingMethod ?? "",
            estimatedDate: initialEstimatedDelivery ?? "",
            courier: initialCourier ?? "",
            trackingNumber: initialTrackingNumber ?? "",
          },
          shippingMethod: effectiveMethod, // 공통 필드
          estimatedDate: estimatedDelivery, // 공통 필드
          courier: isCourierShippingMethod(effectiveMethod)
            ? normalizeCourierCode(courier) // 택배 선택 시 입력값
            : "", // 그 외는 빈 문자열로 초기화
          trackingNumber: isCourierShippingMethod(effectiveMethod)
            ? normalizeTrackingNumber(trackingNumber)
            : "",
        }),
      });

      showSuccessToast(
        isVisitPickupOrder
          ? isRegistered
            ? "방문 수령 정보가 수정되었습니다"
            : "방문 수령 정보가 등록되었습니다"
          : isRegistered
            ? "배송 정보가 수정되었습니다"
            : "배송 정보가 등록되었습니다",
      );

      router.refresh();

      if (onSuccess) {
        onSuccess();
      }
      router.push(`/admin/orders/${orderId}`);
    } catch (error) {
      if (error instanceof AdminFetchError && error.status === 409) {
        setHasConflict(true);
      }
      showErrorToast(getAdminErrorMessage(error));
      console.error("배송 정보 업데이트 오류:", error);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AdminPageSection
      title="배송 정보 입력"
      description="처리 상태에 맞춰 수령 예정일과 운송장 정보를 관리합니다."
      icon={Truck}
      className="mx-auto w-full max-w-md"
      contentClassName="p-0"
    >
      <form onSubmit={handleSubmit}>
        <div className="space-y-4 p-6">
          {hasConflict && (
            <div role="alert" className="rounded-md border border-destructive p-3 text-ui-body-sm">
              <p>주문 정보가 변경되어 저장하지 못했습니다. 입력값은 유지되어 있습니다.</p>
              <Link href={`/admin/orders/${orderId}`} target="_blank" rel="noopener noreferrer" className="underline">
                새 탭에서 최신 주문·배송 정보 확인
              </Link>
              <p>확인 후 이 화면을 새로고침하고 변경 내용을 다시 입력해주세요.</p>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="shipping-method" className={adminTypography.bodyStrong}>
              {isVisitPickupOrder ? "수령 방법" : "배송 방법"}
            </Label>
            {isVisitPickupOrder ? (
              <Input id="shipping-method" value="방문 수령" readOnly disabled />
            ) : (
              <Select value={shippingMethod} onValueChange={setShippingMethod}>
                <SelectTrigger id="shipping-method">
                  <SelectValue placeholder="배송 방법을 선택하세요" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="courier">택배 배송</SelectItem>
                  <SelectItem value="quick">퀵 배송 (당일)</SelectItem>
                </SelectContent>
              </Select>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="estimated-delivery" className={adminTypography.bodyStrong}>
              예상 수령일
            </Label>
            <Input
              id="estimated-delivery"
              type="date"
              value={estimatedDelivery}
              onChange={(e) => setEstimatedDelivery(e.target.value)}
              min={new Date().toISOString().split("T")[0]}
            />
          </div>

          {!isVisitPickupOrder && isCourierShippingMethod(shippingMethod) && (
            <>
              <div className="space-y-2">
                <Label htmlFor="courier" className={adminTypography.bodyStrong}>
                  택배사
                </Label>
                <Select value={courier} onValueChange={setCourier}>
                  <SelectTrigger id="courier">
                    <SelectValue placeholder="택배사를 선택하세요" />
                  </SelectTrigger>
                  <SelectContent>
                    {getSelectableCourierCatalog().map((item) => (
                      <SelectItem key={item.code} value={item.code}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="tracking-number" className={adminTypography.bodyStrong}>
                  운송장 번호
                </Label>
                <Input
                  id="tracking-number"
                  value={trackingNumber}
                  onChange={(e) => setTrackingNumber(normalizeTrackingNumber(e.target.value))}
                  placeholder="예: 1234567890"
                />
              </div>
            </>
          )}
        </div>

        <div className="border-t border-border/60 p-6 pt-4">
          <Button type="submit" className="w-full" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                저장 중...
              </>
            ) : (
              "저장"
            )}
          </Button>
        </div>
      </form>
    </AdminPageSection>
  );
}
