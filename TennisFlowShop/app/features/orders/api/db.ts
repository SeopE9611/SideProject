import { getStringingNiceCheckoutViews } from "@/lib/payments/nice/stringing-checkout-view";
import { resolveOrderPaymentLifecycle, resolvePaymentLifecycle } from "@/lib/payments/payment-lifecycle-view";
import { getNiceStringingPaymentLabel } from "@/lib/payments/nice/stringing-payment-policy";
// 주문 관련 DB 작업 전용 유틸
import { normalizeOrderStatus, normalizePaymentStatus } from "@/lib/admin-ops-normalize";
import { isApplicationEligibleForLinkedStage } from "@/lib/admin/linked-flow-stage";
import { getRefundBankLabel } from "@/lib/cancel-request/refund-account";
import clientPromise from "@/lib/mongodb";
import { normalizeOrderShippingMethod } from "@/lib/order-shipping";
import { resolveHistoricalStringingItemPrice } from "@/lib/orders/historical-order-item-price";
import { DBOrder } from "@/lib/types/order-db";
import { ObjectId } from "mongodb";
import { classifyPortfolioDemoData } from "@/lib/portfolio-demo/data-kind.server";
import { getVerifiedPortfolioDemoTourContext } from "@/lib/portfolio-demo/tour.server";

function hasRefundAccount(account: any): boolean {
  if (!account || typeof account !== "object") return false;
  const bank = String(account.bank ?? "").trim();
  const number = String(account.account ?? "").trim();
  const holder = String(account.holder ?? "").trim();
  return Boolean(bank && number && holder);
}

function resolveRefundBankLabel(account: any): string | null {
  if (!account || typeof account !== "object") return null;
  const bank = String(account.bank ?? "").trim();
  if (!bank) return null;
  return getRefundBankLabel(bank);
}

// 주문을 DB에 삽입하는 함수
export async function insertOrder(order: DBOrder) {
  const client = await clientPromise;
  const db = client.db();
  return db.collection("orders").insertOne(order);
}

// 사용자 정보를 userId로 찾아서 스냅샷으로 반환
export async function findUserSnapshot(userId: string) {
  const client = await clientPromise;
  const db = client.db();

  const user = await db.collection("users").findOne({ _id: new ObjectId(userId) });
  if (!user) return null;

  return {
    name: user.name || "(탈퇴한 회원)",
    email: user.email || "(탈퇴한 회원)",
  };
}

// 관리자 주문 목록 조회 + 변환
export async function fetchCombinedOrders(opts?: { userId?: ObjectId; isAdmin?: boolean }) {
  const client = await clientPromise;
  const db = client.db();

  // /api/orders는 공용으로 호출될 수 있으므로, 기본적으로 사용자 스코프를 강제합니다.
  // - admin: 전체 조회
  // - non-admin: 본인 userId 기반 필터
  const isAdmin = opts?.isAdmin === true;
  const userId = opts?.userId;
  const tourContext = isAdmin ? await getVerifiedPortfolioDemoTourContext() : null;

  const orderQuery = !isAdmin && userId ? { userId } : {};
  const stringingQuery = !isAdmin && userId ? { userId } : {};

  // 필요한 필드만 가져오고, 생성일 내림차순으로 정렬(서버에서 1차 정렬)
  const rawOrders = await db
    .collection("orders")
    .find(orderQuery, {
      projection: {
        _id: 1,
        customer: 1,
        userSnapshot: 1,
        guestInfo: 1,
        userId: 1,
        createdAt: 1,
        status: 1,
        paymentStatus: 1,
        paymentInfo: 1,
        totalPrice: 1,
        items: 1,
        shippingInfo: 1,
        cancelRequest: 1,
        isDemoData: 1, demoSeedKey: 1, isDemoInteraction: 1, demoSessionId: 1,
      },
    })
    .sort({ createdAt: -1 })
    .toArray();

  // 날짜 정렬/표시 안전화: Invalid Date → 0 처리
  const safeToTime = (d: any) => {
    const t = new Date(d as any).getTime();
    return Number.isFinite(t) ? t : 0;
  };

  const orders = await Promise.all(
    rawOrders.map(async (order) => {
      const customer: { name: string; email: string; phone: string } = order.customer
        ? {
            name: order.customer.name,
            email: order.customer.email ?? "-",
            phone: order.customer.phone ?? "-",
          }
        : order.userSnapshot
          ? {
              name: order.userSnapshot.name,
              email: order.userSnapshot.email ?? "-",
              phone: "-",
            }
          : order.guestInfo
            ? {
                name: `${order.guestInfo.name} (비회원)`,
                email: order.guestInfo.email ?? "-",
                phone: order.guestInfo.phone ?? "-",
              }
            : { name: "(고객 정보 없음)", email: "-", phone: "-" };

      // 원본 상태 문자열 (한글/영문 섞여 있을 수 있음)
      const rawCancelStatus = order.cancelRequest?.status as string | undefined;
      const refundAccount = (order as any)?.cancelRequest?.refundAccount ?? null;

      // 한글/영문 모두 지원해서 공통 코드로 정규화
      let cancelStatus: "requested" | "approved" | "rejected" | undefined;

      if (rawCancelStatus === "requested" || rawCancelStatus === "요청") {
        cancelStatus = "requested";
      } else if (rawCancelStatus === "approved" || rawCancelStatus === "승인") {
        cancelStatus = "approved";
      } else if (rawCancelStatus === "rejected" || rawCancelStatus === "거절") {
        cancelStatus = "rejected";
      } else {
        cancelStatus = undefined;
      }

      const si: any = (order as any)?.shippingInfo ?? {};
      const invoice: any = si?.invoice ?? {};

      const normalizedFromDelivery = (() => {
        // deliveryMethod(방문수령/택배수령 등)를 courier/visit/quick으로 정규화
        const code = normalizeOrderShippingMethod(si?.deliveryMethod);
        // courier는 기존 시스템에서 delivery로 저장하므로 delivery로 매핑
        if (code === "courier") return "delivery";
        // quick은 quick 그대로
        if (code === "quick") return "quick";
        // visit은 visit 그대로
        if (code === "visit") return "visit";
        // 알 수 없으면 undefined → 선택 없음 처리로 내려감
        return undefined;
      })();

      const normalizedFromPickup = (() => {
        const pickup = (order as any)?.servicePickupMethod as string | undefined;
        if (pickup === "SHOP_VISIT") return "visit";
        if (pickup === "COURIER_VISIT" || pickup === "SELF_SEND") return "delivery";
        return undefined;
      })();

      // 결제상태는 order.paymentStatus가 없을 수도 있어서 paymentInfo.status도 fallback(표시용)
      const paymentStatusRaw = (order as any)?.paymentStatus ?? (order as any)?.paymentInfo?.status;

      return {
        id: order._id.toString(),
        portfolioDemoDataKind: isAdmin ? classifyPortfolioDemoData({ marker: order, tourContext, ownerId: order.userId }) : null,
        __type: "order" as const,
        paymentLifecycle: resolveOrderPaymentLifecycle(order, new Date()),
        customer,
        userId: order.userId ? order.userId.toString() : null,
        date: order.createdAt,
        status: normalizeOrderStatus((order as any)?.status),
        paymentStatus: normalizePaymentStatus(paymentStatusRaw),
        paymentMethod:
          typeof (order as any)?.paymentInfo?.method === "string"
            ? (order as any).paymentInfo.method
            : null,
        paymentProvider:
          typeof (order as any)?.paymentInfo?.provider === "string"
            ? (order as any).paymentInfo.provider
            : null,
        paymentTid:
          typeof (order as any)?.paymentInfo?.tid === "string"
            ? (order as any).paymentInfo.tid
            : null,
        paymentInfo: {
          provider:
            typeof (order as any)?.paymentInfo?.provider === "string"
              ? (order as any).paymentInfo.provider
              : null,
          tid:
            typeof (order as any)?.paymentInfo?.tid === "string"
              ? (order as any).paymentInfo.tid
              : null,
          status:
            typeof (order as any)?.paymentInfo?.status === "string"
              ? (order as any).paymentInfo.status
              : null,
          niceSync: {
            pgStatus:
              typeof (order as any)?.paymentInfo?.niceSync?.pgStatus === "string"
                ? (order as any).paymentInfo.niceSync.pgStatus
                : null,
            lastSyncedAt:
              (order as any)?.paymentInfo?.niceSync?.lastSyncedAt instanceof Date
                ? (order as any).paymentInfo.niceSync.lastSyncedAt.toISOString()
                : typeof (order as any)?.paymentInfo?.niceSync?.lastSyncedAt === "string"
                  ? (order as any).paymentInfo.niceSync.lastSyncedAt
                  : null,
          },
        },
        type: "상품",
        total: order.totalPrice,
        items: order.items || [],
        shippingInfo: {
          // shippingInfo 누락/부분누락 방어
          name: si?.name ?? customer.name ?? "-",
          phone: si?.phone ?? customer.phone ?? "-",
          address: si?.address ?? "-",
          addressDetail: si?.addressDetail ?? "-",
          postalCode: si?.postalCode ?? "-",
          depositor: si?.depositor ?? "-",
          deliveryRequest: si?.deliveryRequest,
          shippingMethod: si?.shippingMethod ?? normalizedFromDelivery ?? normalizedFromPickup,
          estimatedDate: si?.estimatedDate,
          withStringService: si?.withStringService ?? false,
          invoice: {
            courier: invoice?.courier ?? null,
            trackingNumber: invoice?.trackingNumber ?? null,
          },
        },
        cancelStatus,
        refundAccountReady: cancelStatus ? hasRefundAccount(refundAccount) : undefined,
        refundBankLabel: cancelStatus ? resolveRefundBankLabel(refundAccount) : null,
      };
    }),
  );

  // 스트링 교체 서비스 신청서 불러오기
  // draft 제외 + 필수 참조(orderId, userId) 없는 고아 문서 제외
  // 대여 기반 신청서 제외(운영 오판 방지)
  const rawApps = await db
    .collection("stringing_applications")
    .find(
      {
        status: { $ne: "draft" }, // draft 제외
        ...stringingQuery,
        $or: [{ rentalId: { $exists: false } }, { rentalId: null }],
      },
      {
        projection: {
          _id: 1,
          orderId: 1,
          rentalId: 1,
          userId: 1,
          createdAt: 1,
          status: 1,
          paymentStatus: 1,
          paymentMethod: 1,
          paymentInfo: 1,
          servicePaid: 1, nicePaymentAttempt: 1, paymentSource: 1,
          customer: 1,
          userSnapshot: 1,
          guestName: 1,
          guestEmail: 1,
          guestPhone: 1,
          stringDetails: 1,
          stringItems: 1,
          totalPrice: 1,
          packageApplied: 1,
          packageInfo: 1,
          collectionMethod: 1,
          shippingInfo: 1,
          cancelRequest: 1,
          isDemoData: 1, demoSeedKey: 1, isDemoInteraction: 1, demoSessionId: 1,
        },
      },
    )
    .sort({ createdAt: -1 })
    .toArray();
  const checkoutViews = await getStringingNiceCheckoutViews(db, rawApps);
  const stringingOrders = (
    await Promise.all(
      rawApps.map(async (app, index) => {
        // (선택) 최후 방어 — 혹시 누락되면 스킵
        // if (!app?.orderId || !app?.userId) return null;

        // 고객 정보
        const customer = app.customer
          ? {
              name: app.customer.name,
              email: app.customer.email ?? "-",
              phone: app.customer.phone ?? "-",
            }
          : app.userSnapshot?.name
            ? {
                name: app.userSnapshot.name,
                email: app.userSnapshot.email ?? "-",
                phone: "-",
              }
            : {
                name: `${app.guestName ?? "비회원"} (비회원)`,
                email: app.guestEmail || "-",
                phone: app.guestPhone || "-",
              };

        // 상품 아이템
        const itemSnapshots = Array.isArray((app as any).stringItems)
          ? (app as any).stringItems
          : [];
        const lineSnapshots = Array.isArray(app.stringDetails?.lines)
          ? app.stringDetails.lines
          : [];
        const stringTypeIds = Array.isArray(app.stringDetails?.stringTypes)
          ? app.stringDetails.stringTypes.map((value: unknown) => String(value ?? ""))
          : [];
        const itemTypeIds = stringTypeIds.length
          ? stringTypeIds
          : itemSnapshots.map((item: any) => String(item?.productId ?? item?.id ?? "custom"));
        const items = await Promise.all(
          itemTypeIds.map(async (typeId: string, index: number) => {
            const snapshot =
              itemSnapshots[index] ??
              lineSnapshots.find(
                (line: any) => String(line?.stringProductId ?? "") === String(typeId),
              ) ??
              lineSnapshots[index];
            const historicalPrice = resolveHistoricalStringingItemPrice({
              mountingFee: snapshot?.mountingFee,
              isExplicitFree: Boolean((app as any).packageApplied),
            });
            if (typeId === "custom") {
              return {
                id: "custom",
                name: snapshot?.name ?? app.stringDetails?.customStringName ?? "커스텀 스트링",
                price: historicalPrice.displayPrice ?? 0,
                priceSnapshotStatus: historicalPrice.snapshotStatus,
                quantity:
                  typeof snapshot?.quantity === "number" && snapshot.quantity > 0
                    ? snapshot.quantity
                    : 1,
              };
            }
            const prod = ObjectId.isValid(typeId)
              ? await db
                  .collection("products")
                  .findOne({ _id: new ObjectId(typeId) }, { projection: { name: 1 } })
              : null;
            return {
              id: typeId,
              name: snapshot?.name ?? prod?.name ?? "알 수 없는 상품",
              price: historicalPrice.displayPrice ?? 0,
              priceSnapshotStatus: historicalPrice.snapshotStatus,
              quantity:
                typeof snapshot?.quantity === "number" && snapshot.quantity > 0
                  ? snapshot.quantity
                  : 1,
            };
          }),
        );
        const rawTotal =
          typeof (app as any).totalPrice === "number" && Number.isFinite((app as any).totalPrice)
            ? Math.max(0, (app as any).totalPrice)
            : null;
        const hasConfirmedTotalSnapshot =
          rawTotal !== null && (rawTotal > 0 || Boolean((app as any).packageApplied));

        // 장착 상품 요약 문자열 (첫 상품 + 종수/총수량)
        let stringSummary: string | undefined;
        if (items.length > 0) {
          const [first, ...rest] = items;
          const totalQty = items.reduce((sum, it) => sum + (it.quantity ?? 1), 0);

          if (rest.length === 0) {
            // 상품 1종만 있을 때: "이름 N개"
            stringSummary = `${first.name} ${first.quantity ?? 1}개`;
          } else {
            // 여러 종일 때: "이름 외 N종 · 총 M개"
            stringSummary = `${first.name} 외 ${rest.length}종 · 총 ${totalQty}개`;
          }
        }

        // 신청서 쪽 원본 상태 문자열
        const rawAppCancelStatus =
          ((app as any).cancelRequest?.status as string | undefined) ??
          ((app as any).status === "취소" && (app as any).adminCancel ? "approved" : undefined);
        const appRefundAccount = (app as any)?.cancelRequest?.refundAccount ?? null;

        let cancelStatus: "requested" | "approved" | "rejected" | undefined;

        if (rawAppCancelStatus === "requested" || rawAppCancelStatus === "요청") {
          cancelStatus = "requested";
        } else if (rawAppCancelStatus === "approved" || rawAppCancelStatus === "승인") {
          cancelStatus = "approved";
        } else if (rawAppCancelStatus === "rejected" || rawAppCancelStatus === "거절") {
          cancelStatus = "rejected";
        } else {
          cancelStatus = undefined;
        }

        return {
          id: app._id.toString(),
          portfolioDemoDataKind: isAdmin ? classifyPortfolioDemoData({ marker: app, tourContext, ownerId: app.userId }) : null,
          niceStringingPaymentLabel: getNiceStringingPaymentLabel(app),
          linkedOrderId: app.orderId?.toString() ?? null, // ← 단독 신청서는 null
          __type: "stringing_application" as const,
          paymentLifecycle: resolvePaymentLifecycle({ kind: "stringing", record: app, stringingCheckout: checkoutViews[index] }, new Date()),
          customer,
          userId: app.userId ? app.userId.toString() : null, // 비회원 null 허용
          date: app.createdAt,
          status: app.status,
          paymentStatus: normalizePaymentStatus(
            app.paymentStatus ?? app.paymentInfo?.status ?? "결제대기",
          ),
          paymentMethod:
            typeof app.paymentInfo?.method === "string"
              ? app.paymentInfo.method
              : typeof app.paymentMethod === "string"
                ? app.paymentMethod
                : null,
          paymentProvider:
            typeof app.paymentInfo?.provider === "string" ? app.paymentInfo.provider : null,
          paymentInfo: {
            provider:
              typeof app.paymentInfo?.provider === "string" ? app.paymentInfo.provider : null,
            status: typeof app.paymentInfo?.status === "string" ? app.paymentInfo.status : null,
          },
          type: "서비스",
          total: hasConfirmedTotalSnapshot ? rawTotal : 0,
          totalPriceSnapshotStatus: hasConfirmedTotalSnapshot ? "confirmed" : "needs_review",
          items,
          stringSummary,
          shippingInfo: {
            name: customer.name,
            phone: customer.phone,
            address: app.shippingInfo?.address ?? "-",
            addressDetail: app.shippingInfo?.addressDetail ?? "-", // 누락 방어
            postalCode: app.shippingInfo?.postalCode ?? "-",
            depositor: app.shippingInfo?.depositor ?? "-",
            deliveryRequest: app.shippingInfo?.deliveryRequest,
            shippingMethod: app.shippingInfo?.shippingMethod,
            estimatedDate: app.shippingInfo?.estimatedDate,
            withStringService: true,
            invoice: {
              courier: app.shippingInfo?.invoice?.courier ?? null,
              trackingNumber: app.shippingInfo?.invoice?.trackingNumber ?? null,
            },
          },
          cancelStatus,
          refundAccountReady: cancelStatus ? hasRefundAccount(appRefundAccount) : undefined,
          refundBankLabel: cancelStatus ? resolveRefundBankLabel(appRefundAccount) : null,
        };
      }),
    )
  ).filter(Boolean); // ← null 제거

  // 정책 A: /admin/orders(및 공용 목록 API)는 "상품 구매 + 교체서비스 신청"만 다룬다.
  // 대여 주문(rental_orders)은 /admin/rentals 및 전용 API에서만 관리한다.
  // 따라서 이 통합 목록에는 rental_orders를 append하지 않는다.
  const orderIds = new Set(orders.map((order) => order.id));
  const appsByOrderId = new Map<string, any[]>();

  const activeLinkedStringingOrders = (stringingOrders as any[]).filter(
    (app) =>
      Boolean(app?.linkedOrderId) &&
      isApplicationEligibleForLinkedStage({
        status: app?.status,
        cancelRequestStatus: app?.cancelStatus,
      }),
  );

  for (const app of activeLinkedStringingOrders) {
    if (!app.linkedOrderId || !orderIds.has(app.linkedOrderId)) continue;

    const linkedApps = appsByOrderId.get(app.linkedOrderId) ?? [];
    linkedApps.push(app);
    appsByOrderId.set(app.linkedOrderId, linkedApps);
  }

  const ordersWithLinkedApplications = orders.map((order) => {
    const latestLinkedApp = appsByOrderId.get(order.id)?.[0];
    if (!latestLinkedApp) return order;

    return {
      ...order,
      hasStringingApplication: true,
      isStringServiceApplied: true,
      linkedStringingApplicationId: latestLinkedApp.id,
      linkedStringingApplication: {
        id: latestLinkedApp.id,
        status: latestLinkedApp.status,
        cancelStatus: latestLinkedApp.cancelStatus,
        stringSummary: latestLinkedApp.stringSummary,
        items: latestLinkedApp.items,
        shippingInfo: latestLinkedApp.shippingInfo,
        total: latestLinkedApp.total,
      },
    };
  });

  // 정상 연결 신청서는 대표 주문 row에 흡수하고, 단독/고아 신청서만 독립 row로 유지한다.
  const standaloneOrOrphanStringingOrders = (stringingOrders as any[]).filter(
    (app) => !app?.linkedOrderId || !orderIds.has(app.linkedOrderId),
  );

  const combined = [...ordersWithLinkedApplications, ...standaloneOrOrphanStringingOrders].sort(
    (a: any, b: any) => safeToTime(b?.date) - safeToTime(a?.date),
  );
  return combined;
}
