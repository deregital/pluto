"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";

import LinkPending from "@/components/LinkPending";
import TestsToggle from "@/components/TestsToggle";
import { Button } from "@/components/ui/button";
import type { CalendarMode } from "@/lib/calendar-ranges";

export function calendarHref({
  mode,
  date,
  tests,
}: {
  mode: CalendarMode;
  date: string;
  tests: boolean;
}) {
  return `/calendario?mode=${mode}&date=${date}${tests ? "&pruebas=1" : ""}`;
}

/** La barra del calendario: queda quieta mientras carga el período. */
export default function CalendarToolbar({
  mode,
  showTests,
  range,
}: {
  mode: CalendarMode;
  showTests: boolean;
  range: {
    date: string;
    previousDate: string;
    nextDate: string;
    label: string;
  };
}) {
  const href = (next: { mode?: CalendarMode; date?: string }) =>
    calendarHref({
      mode: next.mode ?? mode,
      date: next.date ?? range.date,
      tests: showTests,
    });

  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Calendario</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant={mode === "month" ? "default" : "outline"}>
            <Link href={href({ mode: "month" })}>
              <LinkPending>Mes</LinkPending>
            </Link>
          </Button>
          <Button asChild variant={mode === "weekend" ? "default" : "outline"}>
            <Link href={href({ mode: "weekend" })}>
              <LinkPending>Fin de semana</LinkPending>
            </Link>
          </Button>
          <TestsToggle checked={showTests} />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button asChild variant="outline" size="icon">
          <Link
            aria-label="Período anterior"
            href={href({ date: range.previousDate })}
          >
            <LinkPending>
              <ChevronLeft />
            </LinkPending>
          </Link>
        </Button>
        <p className="w-full max-w-48 text-center font-medium first-letter:uppercase">
          {range.label}
        </p>
        <Button asChild variant="outline" size="icon">
          <Link
            aria-label="Período siguiente"
            href={href({ date: range.nextDate })}
          >
            <LinkPending>
              <ChevronRight />
            </LinkPending>
          </Link>
        </Button>
      </div>
    </header>
  );
}
