import AdminListPageSkeleton from "@/components/admin/AdminListPageSkeleton";

export default function OrdersLoading() {
  return (
    <AdminListPageSkeleton
      columnsClassName="grid-cols-[minmax(158px,1fr)_minmax(152px,1.1fr)_minmax(120px,0.7fr)_minmax(184px,1.3fr)_minmax(112px,0.6fr)_56px]"
      columnCount={6}
      rows={6}
      filterFieldCount={2}
      quickFilterCount={6}
      filterActionCount={2}
      headerActionCount={1}
    />
  );
}
