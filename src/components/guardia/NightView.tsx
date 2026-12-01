"use client";

import { ArrowLeft, Radar } from "lucide-react";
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
const pct = (value: number | null) =>
  value === null ? "—" : `${Math.round(value * 100)} %`;

const STATE_LABEL = {
  live: "En curso",
  upcoming: "Más tarde",
  ended: "Terminó",
} as const;

const VERDICT_LABEL = {
  better: "Viene mejor que otras noches",
  usual: "Viene como otras noches",
  slower: "Viene más lento que otras noches",
} as const;

function Tile({
  label,
  value,
  hint,
  className,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 rounded-md border bg-card p-4", className)}>
      <p className="truncate text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 break-words text-xl font-semibold tabular-nums sm:text-2xl">
        {value}
      </p>
      {hint && (
        <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="min-w-0 rounded-md border bg-card p-4"
    >
      <h2 id={id} className="font-semibold">
        {title}
      </h2>
      {description && (
        <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
      )}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export default function NightView({ night }: { night: NightDetail }) {
  const router = useRouter();
  const live = night.state !== "ended" || !night.closed;

  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(id);
  }, [live, router]);

  const record = night.record;
  const tickets = record?.tickets;
  const percent =
    tickets && tickets.valid > 0 ? tickets.entered / tickets.valid : null;
  const invitations = tickets ? tickets.valid - tickets.sold : 0;
  const openAlerts = night.feed.filter((item) => item.open);
  const perMinute = Math.round((night.last10Minutes / 10) * 10) / 10;
  const finished = night.closed || night.state === "ended";
  const lastEntryLabel = night.history.find((row) => row.current)?.lastEntryLabel;

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 pb-10 pt-24">
      <div>
        <Link
          href="/guardia"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden />
          Noches de hoy
        </Link>
      </div>

      <header
        className="flex flex-col gap-2 border-b border-l-[3px] pb-5 pl-3"
        style={{ borderLeftColor: night.colorHex || undefined }}
      >
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Radar className="size-4" aria-hidden />
          <span>{night.instanceName}</span>
          <span aria-hidden>·</span>
          <span>{STATE_LABEL[night.state]}</span>
          {night.isTest && <TestBadge />}
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">
          {night.tenantName}
        </h1>
        <p className="text-sm text-muted-foreground first-letter:uppercase">
          {night.dateLabel}
          {night.timeLabel && <> · {night.timeLabel}</>}
          {night.locationName && <> · {night.locationName}</>}
          {night.eventCount > 1 && <> · {n(night.eventCount)} eventos</>}
        </p>
        <p className="text-xs text-muted-foreground">
          {live
            ? `Números de las ${night.generatedAtLabel}; se actualizan solos cada 30 segundos.`
            : "Números finales de la noche."}
          {night.tenantUrl && (
            <>
              {" "}
              <a
                href={`${night.tenantUrl}/admin`}
                target="_blank"
                rel="noreferrer"
                className="underline-offset-4 hover:underline"
              >
                Abrir el panel de la productora
              </a>
            </>
          )}
        </p>
      </header>

      {night.warning && (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
          {night.warning}
        </p>
      )}

      {openAlerts.length > 0 && (
        <ul className="grid gap-3 lg:grid-cols-2" aria-label="Avisos abiertos">
          {openAlerts.map((item) => (
            <OpenAlert key={item.id} item={item} showNightLink={false} />
          ))}
        </ul>
      )}

      {!record || !tickets ? (
        <p className="rounded-md border bg-card p-6 text-sm text-muted-foreground">
          No se pudieron leer las métricas de esta noche.
        </p>
      ) : (
        <>
          {finished && night.highlights && (
            <section
              aria-label="Resumen de la noche"
              className="rounded-md border bg-card p-4 text-sm leading-relaxed"
            >
              <p>
                Entraron <strong>{n(tickets.entered)}</strong> de{" "}
                {n(tickets.valid)} entradas ({pct(percent)}).
                {night.highlights.openedLabel && record.lastEntryAt && (
                  <>
                    {" "}
                    La puerta abrió a las {night.highlights.openedLabel}
                    {lastEntryLabel && ` y el último entró a las ${lastEntryLabel}`}
                    .
                  </>
                )}
                {night.highlights.peak15Label && (
                  <> El mejor cuarto de hora: {night.highlights.peak15Label}.</>
                )}
                {night.highlights.halfInsideLabel && (
                  <>
                    {" "}
                    La mitad del público ya estaba adentro a las{" "}
                    {night.highlights.halfInsideLabel}.
                  </>
                )}
              </p>
            </section>
          )}

          <section
            aria-label="Números de la noche"
            className="grid grid-cols-2 gap-3 md:grid-cols-4"
          >
            <Tile
              label={finished ? "Ingresaron" : "Adentro"}
              value={n(tickets.entered)}
              hint={`de ${n(tickets.valid)} · ${pct(percent)}`}
            />
            <Tile
              label={finished ? "No vinieron" : "Faltan"}
              value={n(tickets.pending)}
              hint={
                tickets.scannedOutsideWindow > 0
                  ? `${n(tickets.scannedOutsideWindow)} escaneadas fuera de hora`
                  : undefined
              }
            />
            {!finished ? (
              <Tile
                label="Ritmo"
                value={`${String(perMinute).replace(".", ",")}/min`}
                hint={`${n(night.last10Minutes)} en los últimos 10 min · ${n(night.previous10Minutes)} en los 10 anteriores`}
              />
            ) : (
              <Tile
                label="Mejor cuarto de hora"
                value={
                  night.highlights?.peak15Entries
                    ? n(night.highlights.peak15Entries)
                    : "—"
                }
                hint={
                  night.highlights?.peak15From
                    ? `Desde las ${night.highlights.peak15From}`
                    : undefined
                }
              />
            )}
            {night.projection ? (
              <Tile
                label="Se esperan"
                value={night.projection.midLabel}
                hint={`${night.projection.rangeLabel} · ${night.projection.attendanceLabel}`}
              />
            ) : (
              <Tile
                label="Recaudado"
                value={money.format(record.raised)}
                hint="Lo cobrado en las compras, sin arrepentidas"
              />
            )}
          </section>

          {night.projection && (
            <section className="rounded-md border bg-muted/50 p-4 text-sm">
              {night.projection.verdict && (
                <p
                  className={cn(
                    "font-medium",
                    night.projection.verdict === "slower" && "text-amber-700",
                  )}
                >
                  {VERDICT_LABEL[night.projection.verdict]}
                  {night.projection.paceLabel && (
                    <span className="font-normal text-muted-foreground">
                      {" "}
                      · {night.projection.paceLabel}
                    </span>
                  )}
                </p>
              )}
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
                <li>
                  Entrarían {night.projection.rangeLabel} personas; lo más
                  probable, {night.projection.midLabel}.
                </li>
                {night.projection.halfInsideLabel && (
                  <li>
                    Mitad del público adentro:{" "}
                    {night.projection.halfInsideLabel.toLowerCase()}.
                  </li>
                )}
                {night.projection.lastEntriesLabel && (
                  <li>
                    Últimos ingresos:{" "}
                    {night.projection.lastEntriesLabel.toLowerCase()}.
                  </li>
                )}
                {night.projection.rhythmAbove && (
                  <li>
                    El ritmo da para más que el techo de otras noches; puede
                    pasarlo, pero las noches grandes suelen cortar de golpe.
                  </li>
                )}
                <li>{night.projection.basisLabel}.</li>
              </ul>
            </section>
          )}

          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-md border bg-card p-4 text-sm sm:grid-cols-3 lg:grid-cols-6">
            <Fact
              label="Abrió la puerta"
              value={night.highlights?.openedLabel ?? "Todavía no"}
            />
            <Fact
              label="Mejor cuarto de hora"
              value={night.highlights?.peak15Label ?? "—"}
            />
            <Fact
              label="Más en un minuto"
              value={night.highlights?.busiestMinuteLabel ?? "—"}
            />
            <Fact label="Vendidas" value={n(tickets.sold)} />
            <Fact label="Invitaciones y gratis" value={n(invitations)} />
            <Fact label="Recaudado" value={money.format(record.raised)} />
            {record.organizers.valid > 0 && (
              <Fact
                label="Organizadores"
                value={`${n(record.organizers.entered)} de ${n(record.organizers.valid)}`}
              />
            )}
            {record.unpaid > 0 && (
              <Fact label="Reservas sin pagar" value={n(record.unpaid)} />
            )}
            {record.missingEvents > 0 && (
              <Fact
                label="Eventos sin métricas"
                value={n(record.missingEvents)}
              />
            )}
          </dl>

          <div className="grid items-start gap-6 lg:grid-cols-2">
            {night.curve && (
              <Section
                id="como-entro"
                title="Cómo fue entrando la gente"
                description="Arriba, cuántos había adentro; abajo, cuántos pasaron la puerta en cada tramo. Hora de Argentina."
              >
                <EntryCurveChart
                  buckets={night.curve.buckets}
                  bucketMinutes={night.curve.bucketMinutes}
                />
              </Section>
            )}
            {night.pace.length > 0 && (
              <Section
                id="ritmo"
                title="Ritmo comparado"
                description="Porcentaje de las entradas que ya estaba adentro, contado desde que abrió la puerta."
              >
                {night.pace.some((series) => !series.today) ? (
                  <PaceChart series={night.pace} />
                ) : (
                  <>
                    <PaceChart series={night.pace} />
                    <p className="mt-2 text-sm text-muted-foreground">
                      Todavía no hay noches anteriores de esta productora para
                      comparar.
                    </p>
                  </>
                )}
              </Section>
            )}
          </div>

          <div className="grid items-start gap-6 lg:grid-cols-2">
            {record.events.length > 1 && (
              <Section
                id="por-evento"
                title="Asistencia por evento"
                description="De las entradas de cada evento, cuántas pasaron la puerta."
              >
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
            {record.byTicketType.length > 0 && (
              <Section
                id="por-tipo"
                title="Por tipo de entrada"
                description="Sumados entre los eventos de la noche."
              >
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

      {night.events.some((item) => item.error || item.gone || item.endWarning) && (
        <Section id="eventos-problemas" title="Eventos con algo para mirar">
          <ul className="divide-y text-sm">
            {night.events
              .filter((item) => item.error || item.gone || item.endWarning)
              .map((item) => (
                <EventRow key={item.key} item={item} />
              ))}
          </ul>
        </Section>
      )}

      {night.history.length > 1 && (
        <Section
          id="noches-anteriores"
          title="Contra las noches anteriores"
          description="La de hoy, resaltada. Mitad adentro: minutos desde que abrió la puerta hasta que entró la mitad del público."
        >
          <div className="-mx-4 overflow-x-auto px-4">
            <table className="w-full min-w-[44rem] text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Noche</th>
                  <th className="py-2 pr-4 text-right font-medium">Entradas</th>
                  <th className="py-2 pr-4 text-right font-medium">
                    Ingresaron
                  </th>
                  <th className="py-2 pr-4 text-right font-medium">
                    Asistencia
                  </th>
                  <th className="py-2 pr-4 font-medium">Abrió</th>
                  <th className="py-2 pr-4 text-right font-medium">
                    Mitad adentro
                  </th>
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
                        `${row.dateLabel} (${row.closed ? "esta" : "en curso"})`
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
                      {n(row.entered)}
                    </td>
                    <td className="py-2 pr-4 text-right tabular-nums">
                      {pct(row.attendance)}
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

      <Section id="avisos-noche" title="Lo que vio la guardia">
        <Timeline
          items={night.feed}
          showNightLink={false}
          emptyText="La guardia no vio nada que contar en esta noche."
        />
      </Section>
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
