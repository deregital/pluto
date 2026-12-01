"use client";

import {
  eachDayOfInterval,
  format,
  isSameMonth,
  parseISO,
} from "date-fns";
import { es } from "date-fns/locale";
import {
  ChevronLeft,
  ChevronRight,
  FlaskConical,
  Search,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { ColorDot, TestBadge } from "@/components/guardia/GuardiaBoard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type CalendarMode } from "@/lib/calendar-ranges";
import { cn } from "@/lib/utils";
import type {
  CalendarFailure,
  CalendarInstance,
  CalendarNight,
} from "@/server/services/guardia/calendar";

const money = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 0,
});
const compactMoney = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  notation: "compact",
  minimumFractionDigits: 0,
  maximumFractionDigits: 1,
});
const numberFormat = new Intl.NumberFormat("es-AR");
const n = (value: number) => numberFormat.format(value);

const STATE_LABEL = {
  live: "En curso",
  upcoming: "Próxima",
  ended: "—",
} as const;

function normalize(value: string) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

function buildHref({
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

/** Una noche en el calendario: con la franja del color de su instancia. */
function NightPill({ night }: { night: CalendarNight }) {
  const stats = night.stats;
  return (
    <Link
      href={night.href}
      className="flex min-w-0 flex-col gap-0.5 rounded-md border border-l-[3px] bg-background p-2 text-xs transition-colors hover:bg-accent"
      style={{ borderLeftColor: night.colorHex || undefined }}
      title={`${night.tenantName} · ${night.instanceName}`}
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <p className="min-w-0 break-words font-medium leading-snug text-foreground">
          {night.tenantName}
        </p>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {night.timeLabel}
        </span>
      </div>
      <p className="truncate text-muted-foreground">
        {night.eventCount > 1
          ? `${n(night.eventCount)} eventos`
          : night.eventNames[0]}
        {night.locationName && <> · {night.locationName}</>}
      </p>
      {stats && (
        <p className="tabular-nums text-muted-foreground">
          {night.state === "ended"
            ? `${n(stats.entered)} de ${n(stats.valid)}`
            : `${n(stats.valid)} entradas`}
          {stats.raised > 0 && <> · {money.format(stats.raised)}</>}
        </p>
      )}
      {night.isTest && <TestBadge />}
    </Link>
  );
}

export default function CalendarDashboard({
  nights,
  failures,
  instances,
  mode,
  range,
  showTests,
}: {
  nights: CalendarNight[];
  failures: CalendarFailure[];
  instances: CalendarInstance[];
  mode: CalendarMode;
  range: {
    firstDay: string;
    lastDay: string;
    today: string;
    date: string;
    previousDate: string;
    nextDate: string;
    label: string;
  };
  showTests: boolean;
}) {
  const [query, setQuery] = useState("");
  const [selectedInstance, setSelectedInstance] = useState("all");

  const monthStart = useMemo(() => parseISO(range.date), [range.date]);
  const days = useMemo(
    () =>
      eachDayOfInterval({
        start: parseISO(range.firstDay),
        end: parseISO(range.lastDay),
      }).map((day) => ({ day, key: format(day, "yyyy-MM-dd") })),
    [range.firstDay, range.lastDay],
  );

  const filtered = useMemo(() => {
    const wanted = normalize(query.trim());
    return nights.filter((night) => {
      if (selectedInstance !== "all" && night.instanceId !== selectedInstance) {
        return false;
      }
      if (!wanted) return true;
      return normalize(
        `${night.tenantName} ${night.instanceName} ${night.locationName ?? ""} ${night.eventNames.join(" ")}`,
      ).includes(wanted);
    });
  }, [nights, query, selectedInstance]);

  const byDay = useMemo(() => {
    const map = new Map<string, CalendarNight[]>();
    for (const night of filtered) {
      map.set(night.nightDate, [...(map.get(night.nightDate) ?? []), night]);
    }
    return map;
  }, [filtered]);

  // Las de prueba se ven si se piden, pero nunca suman.
  const totals = useMemo(
    () =>
      filtered
        .filter((night) => !night.isTest)
        .reduce(
          (acc, night) => {
            acc.nights++;
            acc.valid += night.stats?.valid ?? 0;
            acc.raised += night.stats?.raised ?? 0;
            if (night.state === "ended") acc.entered += night.stats?.entered ?? 0;
            return acc;
          },
          { nights: 0, valid: 0, entered: 0, raised: 0 },
        ),
    [filtered],
  );

  const daysWithNights = days.filter(({ key }) => byDay.has(key));

  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 pb-10 pt-24">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Calendario</h1>

        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant={mode === "month" ? "default" : "outline"}>
            <Link href={buildHref({ mode: "month", date: range.date, tests: showTests })}>
              Mes
            </Link>
          </Button>
          <Button asChild variant={mode === "weekend" ? "default" : "outline"}>
            <Link
              href={buildHref({ mode: "weekend", date: range.date, tests: showTests })}
            >
              Fin de semana
            </Link>
          </Button>
          <Button asChild variant={showTests ? "secondary" : "outline"}>
            <Link
              href={buildHref({ mode, date: range.date, tests: !showTests })}
              aria-pressed={showTests}
            >
              <FlaskConical aria-hidden />
              Pruebas
            </Link>
          </Button>

        </div>
      </header>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Total label="Noches" value={n(totals.nights)} />
        <Total label="Entradas" value={n(totals.valid)} />
        <Total label="Ingresaron" value={n(totals.entered)} />
        <Total
          label="Recaudación"
          value={compactMoney.format(totals.raised)}
          title={money.format(totals.raised)}
        />
      </section>
      {failures.length > 0 && (
        <p className="text-sm text-destructive">
          No se pudo leer{" "}
          {failures.map((failure) => failure.instanceName).join(", ")}.
        </p>
      )}

      <section className="flex flex-col gap-3 rounded-md border bg-card p-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-2">
          <Button asChild variant="outline" size="icon">
            <Link
              aria-label="Período anterior"
              href={buildHref({ mode, date: range.previousDate, tests: showTests })}
            >
              <ChevronLeft />
            </Link>
          </Button>
          <p className="w-full max-w-48 flex-1 text-center font-medium first-letter:uppercase">
            {range.label}
          </p>
          <Button asChild variant="outline" size="icon">
            <Link
              aria-label="Período siguiente"
              href={buildHref({ mode, date: range.nextDate, tests: showTests })}
            >
              <ChevronRight />
            </Link>
          </Button>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative w-full sm:max-w-72">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar productora, evento o lugar"
              aria-label="Buscar productora, evento o lugar"
              className="pr-9"
            />
            <Search
              className="absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
          </div>
          <select
            value={selectedInstance}
            aria-label="Instancia"
            onChange={(event) => setSelectedInstance(event.target.value)}
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:w-auto"
          >
            <option value="all">Todas las instancias</option>
            {instances.map((instance) => (
              <option key={instance.id} value={instance.id}>
                {instance.name}
                {instance.isTest ? " (prueba)" : ""}
              </option>
            ))}
          </select>
        </div>
      </section>

      {instances.length > 0 && (
        <ul
          aria-label="Colores de las instancias"
          className="flex flex-wrap gap-x-4 gap-y-2 text-sm"
        >
          {instances.map((instance) => (
            <li key={instance.id} className="flex min-w-0 items-center gap-1.5">
              <ColorDot color={instance.colorHex} />
              <span className="truncate">{instance.name}</span>
              {instance.isTest && (
                <span className="text-xs text-muted-foreground">(prueba)</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {filtered.length === 0 ? (
        <p className="rounded-md border border-dashed p-10 text-center text-sm text-muted-foreground">
          No hay noches en este período.
        </p>
      ) : (
        <>
          {/* En el celular, sólo los días con noches, uno abajo del otro. */}
          <section aria-label="Noches por día" className="flex flex-col gap-4 md:hidden">
            {daysWithNights.map(({ day, key }) => (
              <div key={key}>
                <h2
                  className={cn(
                    "text-sm font-medium first-letter:uppercase",
                    key === range.today ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {format(day, "EEEE d 'de' MMMM", { locale: es })}
                  {key === range.today && " · hoy"}
                </h2>
                <div className="mt-2 flex flex-col gap-2">
                  {byDay.get(key)!.map((night) => (
                    <NightPill key={night.key} night={night} />
                  ))}
                </div>
              </div>
            ))}
          </section>

          <section
            aria-label="Calendario"
            className={cn(
              "hidden gap-px overflow-hidden rounded-md border bg-border md:grid",
              mode === "month" ? "md:grid-cols-7" : "md:grid-cols-3",
            )}
          >
            {days.map(({ day, key }) => {
              const dayNights = byDay.get(key) ?? [];
              const muted = mode === "month" && !isSameMonth(day, monthStart);
              return (
                <div
                  key={key}
                  className={cn(
                    "min-h-32 min-w-0 bg-background p-2",
                    muted && "bg-muted/40 text-muted-foreground",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs uppercase text-muted-foreground">
                      {format(day, "EEE", { locale: es })}
                    </p>
                    <p
                      className={cn(
                        "flex size-7 items-center justify-center rounded-full text-sm font-semibold",
                        key === range.today && "bg-primary text-primary-foreground",
                      )}
                    >
                      {format(day, "d")}
                    </p>
                  </div>
                  <div className="mt-2 flex flex-col gap-1.5">
                    {dayNights.map((night) => (
                      <NightPill key={night.key} night={night} />
                    ))}
                  </div>
                </div>
              );
            })}
          </section>
        </>
      )}

      {filtered.length > 0 && (
        <section className="hidden min-w-0 rounded-md border bg-card p-4 md:block">
          <div className="-mx-4 overflow-x-auto px-4">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Noche</th>
                  <th className="py-2 pr-4 font-medium">Productora</th>
                  <th className="py-2 pr-4 font-medium">Lugar</th>
                  <th className="py-2 pr-4 text-right font-medium">Entradas</th>
                  <th className="py-2 pr-4 text-right font-medium">
                    Ingresaron
                  </th>
                  <th className="py-2 text-right font-medium">Recaudado</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((night) => (
                  <tr key={`${night.key}-row`} className="border-b last:border-0">
                    <td className="py-2 pr-4 tabular-nums">
                      <Link
                        href={night.href}
                        className="underline-offset-4 hover:underline"
                      >
                        {format(parseISO(night.nightDate), "EEE d/M", {
                          locale: es,
                        })}{" "}
                        {night.timeLabel}
                      </Link>
                    </td>
                    <td className="py-2 pr-4">
                      <span className="inline-flex items-center gap-1.5">
                        <ColorDot color={night.colorHex} />
                        {night.tenantName}
                      </span>
                    </td>
                    <td className="py-2 pr-4">{night.locationName ?? "—"}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">
                      {night.stats ? n(night.stats.valid) : "—"}
                    </td>
                    <td className="py-2 pr-4 text-right tabular-nums">
                      {night.stats && night.state === "ended"
                        ? `${n(night.stats.entered)} · ${Math.round((night.stats.attendance ?? 0) * 100)} %`
                        : STATE_LABEL[night.state]}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {night.stats ? money.format(night.stats.raised) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </main>
  );
}

function Total({
  label,
  value,
  title,
}: {
  label: string;
  value: string;
  title?: string;
}) {
  return (
    <div className="min-w-0 rounded-md border bg-card px-4 py-3" title={title}>
      <p className="truncate text-sm text-muted-foreground">{label}</p>
      <p className="break-words text-xl font-semibold tabular-nums sm:text-2xl">
        {value}
      </p>
    </div>
  );
}
