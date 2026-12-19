"use client";

import React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import Image from "next/image";
import { CatalogCardFrame, CatalogPrice, CatalogRating } from "@/components/commerce";
import { Button } from "@/components/ui/button";
import { SemanticBadge } from "@/components/badges/SemanticBadge";
import { RacketBadge } from "@/components/badges/RacketBadge";
import { Briefcase, Eye, ShoppingCart } from "lucide-react";
import useSWR from "swr";
import { racketBrandLabel } from "@/lib/constants";
import {
  canPurchaseRacket,
  commerceBadgeSpecs,
  getRacketAvailabilityState,
} from "@/lib/badge-style";
import { cn } from "@/lib/utils";
import { getEffectiveRacketPrice, getRacketDiscountRate } from "@/lib/racket-pricing";

const RentDialog = dynamic(() => import("@/app/rackets/[id]/_components/RentDialog"), {
  loading: () => null,
});

async function fetchAvailability(url: string) {
  const response = await fetch(url, { credentials: "include" });
  const data = response.ok ? await response.json() : null;
  if (data?.ok !== true || !Number.isFinite(data.quantity) || !Number.isFinite(data.available)) {
    throw new Error("라켓 재고를 확인하지 못했습니다.");
  }
  return data;
}

type RacketItem = {
  id: string;
  brand: string;
  model: string;
  price: number;
  condition: "A" | "B" | "C" | "D";
  images: string[];
  status: "available" | "sold" | "rented" | "inactive";
  rental?: {
    enabled: boolean;
    deposit: number;
    fee: { d7: number; d15: number; d30: number };
  };
  ratingAvg?: number;
  ratingAverage?: number;
  ratingCount?: number;
  reviewCount?: number;
  marketing?: {
    isFeatured?: boolean;
    isNew?: boolean;
    isSale?: boolean;
    salePrice?: number;
  };
};

type Props = {
  racket: RacketItem;
  viewMode: "grid" | "list";
  brandLabel: string;
  isApplyFlow?: boolean;
};

function useRacketAvailability(id: string, rentalEnabled?: boolean) {
  const { data, error } = useSWR<{ quantity: number; available: number }>(
    `/api/rentals/active-count/${id}`, fetchAvailability, { dedupingInterval: 5000 },
  );

  const quantity = data?.quantity ?? 0;
  const available = data?.available ?? 0;
  return getRacketAvailabilityState({
    ready: data !== undefined,
    lookupFailed: Boolean(error),
    quantity,
    available,
    rentedCount: Math.max(0, quantity - available),
    rentalEnabled,
  });
}

const RacketCard = React.memo(
  function RacketCard({ racket, viewMode, brandLabel, isApplyFlow = false }: Props) {
    const availability = useRacketAvailability(racket.id, racket.rental?.enabled);
    const canBuy = canPurchaseRacket(availability);
    const isSold = availability === "sold";
    const canRent = Boolean(racket.rental?.enabled && (availability === "loading" || canBuy));
    const buyDisabledTitle =
      availability === "loading" ? "재고를 확인하고 있습니다."
      : availability === "lookup_failed" ? "재고를 확인하지 못했습니다."
      : availability === "sold" ? "판매가 종료된 상품입니다."
      : availability === "all_rented" ? "현재 전량 대여중이라 구매가 불가합니다."
      : canBuy ? undefined : "구매 가능 수량이 없습니다.";
    const rentDisabledTitle = !canRent
      ? racket.rental?.enabled
        ? availability === "lookup_failed"
          ? "재고를 확인하지 못했습니다."
          : isSold
          ? "판매가 종료된 상품입니다."
          : "현재 전량 대여중이라 대여가 불가합니다."
        : "대여 불가 상태입니다"
      : undefined;
    const displayBrandLabel = racketBrandLabel(racket.brand) || brandLabel;
    const ratingAvg = Number(racket.ratingAvg ?? racket.ratingAverage ?? 0);
    const ratingCount = Number(racket.reviewCount ?? racket.ratingCount ?? 0);
    const ratingBadge = (
      <CatalogRating
        average={ratingAvg}
        count={ratingCount}
        size={viewMode === "list" ? "md" : "sm"}
      />
    );
    const buyLabel = isApplyFlow ? "스트링 선택" : "스트링 선택 후 구매";
    const salePrice = getEffectiveRacketPrice(racket);
    const discountRate = getRacketDiscountRate(racket);
    const hasSalePrice = discountRate > 0;
    const marketingBadgeSpecs = commerceBadgeSpecs(
      {
        isRecommended: racket.marketing?.isFeatured,
        isNew: racket.marketing?.isNew,
        isSale: hasSalePrice,
        discountRate,
      },
      "image",
      { excludeKinds: ["sale"] },
    );
    const marketingBadges = (
      <div className="absolute left-3 top-3 z-10 flex flex-wrap gap-1.5">
        {marketingBadgeSpecs.map((badge) => (
          <SemanticBadge key={badge.label} {...badge}>
            {badge.label}
          </SemanticBadge>
        ))}
      </div>
    );

    const priceBlock = (align: "left" | "right" = "right") => (
      <CatalogPrice
        regularPrice={racket.price}
        salePrice={hasSalePrice ? salePrice : null}
        label={hasSalePrice ? "할인가" : "판매가"}
        align={align === "right" ? "end" : "start"}
        size={viewMode === "list" ? "list" : "card"}
      />
    );

    const actionButtons = (options?: { compact?: boolean }) => {
      const compact = options?.compact ?? false;
      const buttonClassName = cn(
        "inline-flex h-11 min-h-11 w-full min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-2.5 text-center font-ui-medium bp-md:h-10 bp-md:min-h-10 [&_svg]:mr-0 [&_svg]:shrink-0",
        compact ? "text-ui-label bp-sm:text-ui-body-sm" : "text-ui-body-sm",
      );
      const disabledButtonClassName = cn(
        buttonClassName,
        "border border-border bg-muted/70 text-muted-foreground cursor-not-allowed opacity-100 disabled:opacity-100",
      );
      const iconClassName = "h-4 w-4 shrink-0";
      const buyButton = canBuy ? (
        <Button
          asChild
          size="sm"
          variant="highlight_soft"
          className={buttonClassName}
          onClick={(e) => e.stopPropagation()}
        >
          <Link
            href={`/rackets/${racket.id}/select-string`}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex w-full min-w-0 items-center justify-center gap-1.5 text-center"
          >
            <ShoppingCart className={iconClassName} />
            {buyLabel}
          </Link>
        </Button>
      ) : (
        <Button size="sm" className={disabledButtonClassName} disabled title={buyDisabledTitle}>
          <ShoppingCart className={iconClassName} />
          {availability === "loading" ? "재고 확인 중" : availability === "lookup_failed" ? "재고 확인 실패" : "구매 불가"}
        </Button>
      );
      const rentButton =
        racket.rental?.enabled && canRent ? (
          <RentDialog
            id={racket.id}
            rental={racket.rental}
            brand={displayBrandLabel}
            model={racket.model}
            size="sm"
            preventCardNav={true}
            full={false}
            className={buttonClassName}
            variant={canBuy ? "outline" : "highlight_soft"}
            label="스트링 선택 후 대여"
          />
        ) : (
          <Button
            size="sm"
            className={disabledButtonClassName}
            disabled
            aria-disabled
            title={rentDisabledTitle}
          >
            <Briefcase className={iconClassName} />
            대여 불가
          </Button>
        );

      return (
        <div className="grid w-full grid-cols-1 gap-2">
          {canBuy ? buyButton : canRent ? rentButton : buyButton}
          {canBuy ? rentButton : canRent ? buyButton : rentButton}
        </div>
      );
    };

    const media = (
      <Link
        href={`/rackets/${racket.id}`}
        className={cn(
          "relative block w-full overflow-hidden bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          viewMode === "list" ? "h-full min-h-[220px]" : "aspect-[4/3]",
        )}
        aria-label={`${displayBrandLabel} ${racket.model} 상세 보기`}
      >
        {marketingBadgeSpecs.length > 0 && marketingBadges}
        <Image
          src={racket.images?.[0] || "/placeholder.svg?height=300&width=300&query=tennis+racket"}
          alt={`${displayBrandLabel} ${racket.model}`}
          fill
          sizes={
            viewMode === "list"
              ? "(max-width: 575px) calc(100vw - 24px), (max-width: 767px) calc(100vw - 32px), (max-width: 1199px) 240px, 260px"
              : "(max-width: 575px) calc(100vw - 24px), (max-width: 1199px) 50vw, (max-width: 1499px) 33vw, 25vw"
          }
          className="object-contain object-center p-3 transition-transform duration-200 group-hover:scale-[1.02] motion-reduce:transform-none"
        />
      </Link>
    );

    const content = (
      <div className="min-w-0">
        <div
          className="mb-1.5 max-w-full truncate text-ui-label font-ui-medium uppercase tracking-[0.08em] text-muted-foreground"
          title={displayBrandLabel}
        >
          {displayBrandLabel}
        </div>
        <Link
          href={`/rackets/${racket.id}`}
          className="group/title block min-w-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <h3
            className={cn(
              "mb-2 line-clamp-2 break-words text-ui-body font-ui-medium leading-snug text-foreground transition-colors group-hover/title:text-primary",
              viewMode === "list"
                ? "bp-md:text-ui-card-title-lg bp-lg:line-clamp-3"
                : "bp-lg:line-clamp-3 bp-lg:text-ui-card-title-lg",
            )}
            title={racket.model}
          >
            {racket.model}
          </h3>
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {ratingBadge}
          <RacketBadge kind="condition" state={racket.condition} />
          <RacketBadge kind="availability" state={availability} />
        </div>
      </div>
    );

    if (viewMode === "list") {
      return (
        <CatalogCardFrame
          viewMode="list"
          media={media}
          content={content}
          price={priceBlock("right")}
          actions={
            <>
              {actionButtons({ compact: true })}
              <Button
                asChild
                size="sm"
                variant="outline"
                className="h-11 min-h-11 w-full justify-center whitespace-nowrap rounded-control bg-background text-ui-label font-ui-medium bp-sm:text-ui-body-sm bp-md:h-10 bp-md:min-h-10"
              >
                <Link href={`/rackets/${racket.id}`}>
                  <Eye className="mr-1.5 h-4 w-4 shrink-0" />
                  상세 보기
                </Link>
              </Button>
            </>
          }
        />
      );
    }

    // grid view
    return (
      <CatalogCardFrame
        viewMode="grid"
        media={media}
        content={content}
        price={priceBlock("left")}
        actions={actionButtons({ compact: true })}
      />
    );
  },
);

export default RacketCard;
