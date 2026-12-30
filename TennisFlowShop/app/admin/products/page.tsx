import ProductsClient from "@/app/admin/products/ProductsClient";
import { isPortfolioDemoReadOnly } from "@/lib/admin/portfolio-demo-readonly.server";
import { Suspense } from "react";
import ProductsLoading from "./loading";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "상품 관리",
};

export default function ProductsPage() {
  return (
    <Suspense fallback={<ProductsLoading />}>
      <ProductsClient readOnly={isPortfolioDemoReadOnly()} />
    </Suspense>
  );
}
