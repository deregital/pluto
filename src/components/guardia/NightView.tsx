"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

import AttendanceBars from "@/components/charts/AttendanceBars";
import EntryCurveChart from "@/components/charts/EntryCurveChart";
import PaceChart from "@/components/charts/PaceChart";
import { OpenAlert, Timeline } from "@/components/guardia/Feed";
import { EventRow, TestBadge } from "@/components/guardia/GuardiaBoard";
import { cn } from "@/lib/utils";
import type { NightDetail } from "@/server/services/guardia/night-detail";

const REFRESH_MS = 30_000;
const numberFormat = new Intl.NumberFormat("es-AR");
const n = (value: number) => numberFormat.format(value);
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
const pct = (value: number | null) =>
  value === null ? "—" : `${Math.round(value * 100)} %`;

const VERDICT = {
  better: "Viene mejor que otros eventos",
  usual: "Viene como otros eventos",
  slower: "Viene más lento que otros eventos",
} as const;

function Tile({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="min-w-0 rounded-md border bg-card px-4 py-3">
      <p className="truncate text-sm text-muted-foreground">{label}</p>
      <p className="break-words text-xl font-semibold tabular-nums sm:text-2xl">
        {value}
      </p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="min-w-0 rounded-md border bg-card p-4"
    >
      <h2 id={id} className="mb-3 font-medium">
        {title}
      </h2>
      {children}
    </section>
  );
}

export default function NightView({ night }: { night: NightDetail }) {
  const router = useRouter();
  const finished = night.closed || night.state === "ended";

  useEffect(() => {
    if (!night.autoRefresh) return;
    const id = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(id);
  }, [night.autoRefresh, router]);

  const record = night.record;
  const tickets = record?.tickets;
  const attendance =
    tickets && tickets.valid > 0 ? tickets.entered / tickets.valid : null;
  const openAlerts = night.feed.filter((item) => item.open);
  const pastFeed = night.feed.filter((item) => !item.open);
  const problems = night.events.filter(
    (item) => item.error || item.gone || item.endWarning,
  );
  const current = night.history.find((row) => row.current);
  const projection = night.projection;
  const projectionNotes = projection
    ? [
        projection.verdict
          ? `${VERDICT[projection.verdict]}${projection.deltaLabel ? ` (${projection.deltaLabel})` : ""}`
          : null,
        projection.halfInsideLabel
          ? `mitad del público adentro ${projection.halfInsideLabel}`
          : null,
        projection.lastEntriesLabel
          ? `últimos ingresos ${projection.lastEntriesLabel}`
          : null,
      ].filter(Boolean)
    : [];

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 pb-10 pt-24">
      <Link
        href="/guardia"
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden />
        Guardia
      </Link>

      <header
        className="border-l-[3px] pl-3"
        style={{ borderLeftColor: night.colorHex || undefined }}
      >
        <h1 className="flex flex-wrap items-center gap-2 text-3xl font-semibold tracking-tight">
          {night.tenantName}
          {night.isTest && <TestBadge />}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground first-letter:uppercase">
          {night.dateLabel}
          {night.timeLabel && <> · {night.timeLabel}</>}
          {night.locationName && <> · {night.locationName}</>}
          {night.eventCount > 1 && <> · {n(night.eventCount)} eventos</>}
        </p>
        <p className="text-xs text-muted-foreground">
          {night.instanceName}
          {!night.closed && <> · actualizado {night.generatedAtLabel}</>}
          {night.tenantUrl && (
            <>
              {" · "}
              <a
                href={`${night.tenantUrl}/admin`}
                target="_blank"
                rel="noreferrer"
                className="underline-offset-4 hover:underline"
              >
                panel
              </a>
            </>
          )}
        </p>
      </header>

      {night.warning && (
        <p className="text-sm text-amber-700 dark:text-amber-400">{night.warning}</p>
      )}

      {openAlerts.length > 0 && (
        <ul className="grid gap-3 lg:grid-cols-2" aria-label="Avisos abiertos">
          {openAlerts.map((item) => (
            <OpenAlert key={item.id} item={item} showNightLink={false} />
          ))}
        </ul>
      )}

      {!record || !tickets ? (
        <p className="text-sm text-muted-foreground">Sin métricas.</p>
      ) : (
        <>
          <section
            aria-label="Números del evento"
            className="grid grid-cols-2 gap-3 md:grid-cols-4"
          >
            <Tile
              label={finished ? "Ingresaron" : "Adentro"}
              value={n(tickets.entered)}
              hint={`de ${n(tickets.valid)} · ${pct(attendance)}`}
            />
            <Tile
              label={finished ? "No vinieron" : "Faltan"}
              value={n(tickets.pending)}
            />
            {finished ? (
              <Tile
                label="Mejor cuarto de hora"
                value={
                  night.highlights?.peak15Entries
                    ? n(night.highlights.peak15Entries)
                    : "—"
                }
                hint={
                  night.highlights?.peak15From
                    ? `desde las ${night.highlights.peak15From}`
                    : undefined
                }
              />
            ) : (
              <Tile
                label="Últimos 10 min"
                value={n(night.last10Minutes)}
                hint={`${n(night.previous10Minutes)} los 10 anteriores`}
              />
            )}
            {projection ? (
              <Tile label="Se esperan" value={projection.rangeLabel} />
            ) : (
              <Tile
                label="Recaudado"
                value={compactMoney.format(record.raised)}
                hint={money.format(record.raised)}
              />
            )}
          </section>

          {projectionNotes.length > 0 && (
            <p
              className={cn(
                "-mt-2 text-sm text-muted-foreground first-letter:uppercase",
                projection?.verdict === "slower" && "text-amber-700 dark:text-amber-400",
              )}
            >
              {projectionNotes.join(" · ")}.
            </p>
          )}

          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-md border bg-card p-4 text-sm sm:grid-cols-3 lg:grid-cols-6">
            <Fact
              label="Abrió la puerta"
              value={night.highlights?.openedLabel ?? "—"}
            />
            {finished && (
              <>
                <Fact
                  label="Mitad adentro"
                  value={night.highlights?.halfInsideLabel ?? "—"}
                />
                <Fact
                  label="Último ingreso"
                  value={current?.lastEntryLabel ?? "—"}
                />
              </>
            )}
            <Fact label="Vendidas" value={n(tickets.sold)} />
            <Fact
              label="Invitaciones"
              value={n(tickets.valid - tickets.sold)}
            />
            {projection && (
              <Fact label="Recaudado" value={money.format(record.raised)} />
            )}
            <Fact
              label="Organizadores"
              value={`${n(record.organizers.entered)} de ${n(record.organizers.valid)}`}
            />
          </dl>

          <div className="grid items-start gap-5 lg:grid-cols-2">
            {night.curve && (
              <Section id="como-entro" title="Cómo fue entrando la gente">
                <EntryCurveChart
                  buckets={night.curve.buckets}
                  bucketMinutes={night.curve.bucketMinutes}
                />
              </Section>
            )}
            {night.pace.some((series) => !series.today) && (
              <Section id="ritmo" title="Contra otros eventos, desde que abrió">
                <PaceChart series={night.pace} />
              </Section>
            )}
            {record.events.length > 1 && (
              <Section id="por-evento" title="Por evento">
                <AttendanceBars
                  rows={record.events.map((event) => ({
                    key: event.eventId,
                    label: event.name,
                    valid: event.valid,
                    entered: event.entered,
                  }))}
                />
              </Section>
            )}
            {record.byTicketType.length > 1 && (
              <Section id="por-tipo" title="Por tipo de entrada">
                <AttendanceBars
                  rows={record.byTicketType.map((type) => ({
                    key: `${type.category}|${type.name}`,
                    label: type.name,
                    valid: type.valid,
                    entered: type.entered,
                  }))}
                />
              </Section>
            )}
          </div>
        </>
      )}

      {problems.length > 0 && (
        <Section id="eventos-problemas" title="Eventos con problemas">
          <ul className="divide-y text-sm">
            {problems.map((item) => (
              <EventRow key={item.key} item={item} />
            ))}
          </ul>
        </Section>
      )}

      {night.history.length > 1 && (
        <Section id="noches-anteriores" title="Eventos anteriores">
          <div className="-mx-4 overflow-x-auto px-4">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Fecha</th>
                  <th className="py-2 pr-4 text-right font-medium">Entradas</th>
                  <th className="py-2 pr-4 text-right font-medium">
                    Ingresaron
                  </th>
                  <th className="py-2 pr-4 font-medium">Abrió</th>
                  <th className="py-2 pr-4 text-right font-medium">Mitad</th>
                  <th className="py-2 pr-4 text-right font-medium">
                    Mejor 15 min
                  </th>
                  <th className="py-2 pr-4 font-medium">Último</th>
                  <th className="py-2 text-right font-medium">Recaudado</th>
                </tr>
              </thead>
              <tbody>
                {night.history.map((row) => (
                  <tr
                    key={row.key}
                    className={cn(
                      "border-b last:border-0",
                      row.current && "bg-muted/60 font-medium",
                    )}
                  >
                    <td className="py-2 pr-4 first-letter:uppercase">
                      {row.current ? (
                        row.closed ? (
                          "Esta"
                        ) : (
                          "Esta (en curso)"
                        )
                      ) : (
                        <Link
                          href={row.href}
                          className="underline-offset-4 hover:underline"
                        >
                          {row.dateLabel}
                        </Link>
                      )}
                    </td>
                    <td className="py-2 pr-4 text-right tabular-nums">
                      {n(row.valid)}
                    </td>
                    <td className="py-2 pr-4 text-right tabular-nums">
                      {n(row.entered)} · {pct(row.attendance)}
                    </td>
                    <td className="py-2 pr-4 tabular-nums">
                      {row.openedLabel ?? "—"}
                    </td>
                    <td className="py-2 pr-4 text-right tabular-nums">
                      {row.halfInsideAfter !== null
                        ? `+${row.halfInsideAfter} min`
                        : "—"}
                    </td>
                    <td className="py-2 pr-4 text-right tabular-nums">
                      {row.peak15 !== null ? n(row.peak15) : "—"}
                    </td>
                    <td className="py-2 pr-4 tabular-nums">
                      {row.lastEntryLabel ?? "—"}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {money.format(row.raised)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      {pastFeed.length > 0 && (
        <Section id="avisos-noche" title="Lo que pasó">
          <Timeline items={pastFeed} showNightLink={false} />
        </Section>
      )}
    </main>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words tabular-nums">{value}</dd>
    </div>
  );
}
