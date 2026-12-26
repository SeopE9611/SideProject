import type { PaymentLifecycleView } from "@/lib/payments/payment-lifecycle-view";
export type AdminRentalServicePickupMethod = "SELF_SEND" | "COURIER_VISIT" | "SHOP_VISIT" | null;

export const adminRentalQuickViews = ["all", "payment", "handover", "out", "overdue", "deposit", "cancel"] as const;
export type AdminRentalQuickView = (typeof adminRentalQuickViews)[number];

export type AdminRentalPaymentFilter = "all" | "unpaid" | "paid";
export type AdminRentalShippingFilter = "all" | "none" | "outbound-set" | "return-set" | "both-set";

export interface AdminRentalsListRequestDto {
  q: string;
  page: number;
  pageSize: number;
  pay: AdminRentalPaymentFilter;
  ship: AdminRentalShippingFilter;
  status: string;
  brand: string;
  from: string;
  to: string;
  /** server allowlist: createdAt | -createdAt | total | -total */
  sort: string;
}

export interface AdminRentalListItemDto {
  paymentLifecycle?: PaymentLifecycleView;
  work: {
    nextAction: string;
    attention: boolean;
    depositLabel: string;
    depositActionLabel: string | null;
  };
  portfolioDemoDataKind?: import("@/types/portfolio-demo").PortfolioDemoDataKind | null;
  servicePickupMethod?: AdminRentalServicePickupMethod;
  pickupMethodLabel?: string;
  id?: string;
  racketId?: string;
  brand: string;
  model: string;
  status: string;
  days: number;
  amount: {
    fee: number;
    deposit: number;
    stringPrice: number;
    stringingFee: number;
    total: number;
  };
  createdAt: string | Date | null;
  outAt: string | Date | null;
  dueAt: string | Date | null;
  returnedAt: string | Date | null;
  depositRefundedAt: string | Date | null;
  stringingApplicationId: string | null;
  withStringService: boolean;
  stringingApplicationStatus?: string | null;
  stringingReceptionLabel?: string | null;
  stringingRacketCount?: number | null;
  stringingTensionSummary?: string | null;
  stringingNames?: string[];
  stringingReservationLabel?: string | null;
  paymentStatusLabel: string;
  paymentStatusSource: "explicit" | "derived";
  shipping: {
    outbound: {
      courier: string;
      trackingNumber: string;
      shippedAt: string | Date | null;
    } | null;
    return: {
      courier: string;
      trackingNumber: string;
      shippedAt: string | Date | null;
    } | null;
  };
  cancelRequest: {
    status: "requested" | "approved" | "rejected";
    refundAccountReady?: boolean;
    refundBankLabel?: string | null;
  } | null;
  customer: {
    name: string;
    email: string;
  };
}

export interface AdminRentalsListResponseDto {
  page: number;
  pageSize: number;
  total: number;
  items: AdminRentalListItemDto[];
}
