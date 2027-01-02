import { Skeleton } from "@/components/ui/skeleton";
import styles from "./_components/rackets.module.css";

export default function AdminRacketsLoading() {
  return (
    <div role="status" className={styles.shell}>
      <span className="sr-only">라켓과 대여 현황 조회 중</span>
      <Skeleton className="h-10 w-52" />
      <div className={styles.kpis}>
        {[0, 1, 2, 3].map(key => <Skeleton key={key} className="h-24 rounded-xl" />)}
      </div>
      <Skeleton className="h-28 w-full" />
      {[0, 1, 2, 3].map(key => <Skeleton key={key} className="h-20 w-full" />)}
    </div>
  );
}
