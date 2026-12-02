import { CalendarBodySkeleton } from "@/components/loading/Skeletons";

export default function CalendarLoading() {
  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 pb-10 pt-24">
      <h1 className="text-3xl font-semibold tracking-tight">Calendario</h1>
      <CalendarBodySkeleton />
    </main>
  );
}
