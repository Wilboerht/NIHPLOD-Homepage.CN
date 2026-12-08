import { Skeleton } from "@/components/ui/Skeleton";

export default function JournalLoading() {
  return (
    <div className="mx-auto w-full max-w-[1320px] px-6 pt-12 lg:px-10">
      <Skeleton className="h-3 w-32" />
      <Skeleton className="mt-4 h-10 w-48" />
      <Skeleton className="mt-3 h-4 w-full max-w-xl" />
      <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }).map((_, index) => (
          <div key={index} className="overflow-hidden rounded-2xl border border-line">
            <Skeleton className="aspect-[16/10] w-full rounded-none" />
            <div className="space-y-3 p-5">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-5 w-full" />
              <Skeleton className="h-4 w-4/5" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
