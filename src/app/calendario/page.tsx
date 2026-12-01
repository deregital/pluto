import { redirect } from "next/navigation";

import CalendarDashboard from "@/components/calendar/CalendarDashboard";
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
  const { nights, failures, instances, hiddenTests } = await getCalendarNights({
    firstDay: range.firstDay,
    lastDay: range.lastDay,
    includeTests: showTests,
  });

  return (
    <CalendarDashboard
      nights={nights}
      failures={failures}
      instances={instances}
      hiddenTests={hiddenTests}
      mode={mode}
      showTests={showTests}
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
