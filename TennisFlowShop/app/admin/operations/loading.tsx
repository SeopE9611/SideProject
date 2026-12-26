import AdminListPageSkeleton from "@/components/admin/AdminListPageSkeleton";

export default function Loading() {
  return (
    <AdminListPageSkeleton
      columnsClassName="grid-cols-[minmax(160px,1fr)_minmax(144px,1fr)_108px_minmax(180px,1.3fr)_108px_52px]"
      columnCount={6}
      rows={6}
      filterColumnsClassName="grid-cols-[minmax(360px,1fr)]"
      filterFieldCount={1}
      quickFilterCount={6}
      headerActionCount={2}
    />
  );
}
