import AdminPageShell from "@/components/admin/AdminPageShell";
import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <AdminPageShell variant="wide" className="space-y-5 pb-2">
      <span role="status" className="sr-only">대시보드 불러오는 중</span>
      <div aria-hidden="true" className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3 py-1">
          <div className="space-y-2">
            <Skeleton className="h-8 w-28" />
            <Skeleton className="h-4 w-48" />
          </div>
          <Skeleton className="h-10 w-36" />
        </div>
        <div className="grid grid-cols-2 gap-3 admin-md:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-28 rounded-xl" />)}
        </div>
        <div className="grid items-start gap-4 admin-md:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
          <div className="grid gap-4">
            <Skeleton className="h-80 rounded-xl" />
            <Skeleton className="h-28 rounded-xl" />
          </div>
          <div className="grid gap-4">
            <Skeleton className="h-64 rounded-xl" />
            <Skeleton className="h-52 rounded-xl" />
            <Skeleton className="h-32 rounded-xl" />
          </div>
        </div>
      </div>
    </AdminPageShell>
  );
}
