import { redirect } from "next/navigation";
import { Suspense } from "react";

import CalendarDashboard from "@/components/calendar/CalendarDashboard";
import CalendarToolbar from "@/components/calendar/CalendarToolbar";
import { CalendarBodySkeleton } from "@/components/loading/Skeletons";
import { type CalendarMode, getCalendarRange } from "@/lib/calendar-ranges";
import { auth } from "@/server/auth";
import { getCalendarNights } from "@/server/services/guardia/calendar";

type CalendarPageProps = {
  searchParams?: Promise<{
    mode?: string;
    date?: string;
    pruebas?: string;
  }>;
};

export default async function CalendarPage({
  searchParams,
}: CalendarPageProps) {
  const session = await auth();
  if (!session) {
    redirect("/login");
  }

  const params = searchParams ? await searchParams : undefined;
  const mode: CalendarMode = params?.mode === "weekend" ? "weekend" : "month";
  const showTests = params?.pruebas === "1";
  const range = getCalendarRange({ mode, date: params?.date });

  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 pb-10 pt-24">
      <CalendarToolbar mode={mode} showTests={showTests} range={range} />
      {/* Otra clave por período: al cambiar de mes se ve que está cargando. */}
      <Suspense
        key={`${mode}|${range.date}|${showTests}`}
        fallback={<CalendarBodySkeleton />}
      >
        <CalendarBody mode={mode} showTests={showTests} range={range} />
      </Suspense>
    </main>
  );
}

async function CalendarBody({
  mode,
  showTests,
  range,
}: {
  mode: CalendarMode;
  showTests: boolean;
  range: ReturnType<typeof getCalendarRange>;
}) {
  const { nights, failures, instances } = await getCalendarNights({
    firstDay: range.firstDay,
    lastDay: range.lastDay,
    includeTests: showTests,
  });

  return (
    <CalendarDashboard
      nights={nights}
      failures={failures}
      instances={instances}
      mode={mode}
      range={{
        firstDay: range.firstDay,
        lastDay: range.lastDay,
        today: range.today,
        date: range.date,
        previousDate: range.previousDate,
        nextDate: range.nextDate,
        label: range.label,
      }}
    />
  );
}
