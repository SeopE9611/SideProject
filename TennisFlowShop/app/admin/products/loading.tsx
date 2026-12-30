import { Skeleton } from "@/components/ui/skeleton";
import styles from "./products.module.css";

export default function ProductsLoading() {
  return (
    <div role="status" className={`${styles.products} space-y-5`}>
      <span className="sr-only">상품 조회 중</span>
      <Skeleton className="h-10 w-52" />
      <div className={styles.kpis}>
        {[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-20 rounded-xl" />)}
      </div>
      <Skeleton className="h-16 w-full" />
      {[0, 1, 2, 3, 4].map((key) => <Skeleton key={key} className="h-20 w-full" />)}
    </div>
  );
}
