"use client";

import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  ChevronRight,
  ExternalLink,
  FlaskConical,
  Radar,
  RefreshCw,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { syncAgendaNow } from "@/app/actions/guardia";
import { OpenAlert, Timeline } from "@/components/guardia/Feed";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  BoardNight,
  NightState,
  TonightBoard,
  TonightEvent,
} from "@/server/services/guardia/tonight";

const REFRESH_MS = 30_000;
const numberFormat = new Intl.NumberFormat("es-AR");
const n = (value: number) => numberFormat.format(value);
const currencyFormat = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 0,
});
const count = (value: number, one: string, many: string) =>
  `${n(value)} ${value === 1 ? one : many}`;

const SECTIONS: { state: NightState; title: string }[] = [
  { state: "live", title: "En curso" },
  { state: "upcoming", title: "Más tarde" },
  { state: "ended", title: "Terminadas" },
];

export default function GuardiaBoard({ board }: { board: TonightBoard }) {
  const router = useRouter();
  const [isSyncing, startSync] = useTransition();
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  useEffect(() => {
    const id = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(id);
  }, [router]);

  function readAgenda() {
    startSync(async () => {
      try {
        const result = await syncAgendaNow();
        setSyncMessage(
          result.instancesFailed > 0
            ? `Agenda leída: ${count(result.instancesOk, "instalación bien", "instalaciones bien")} y ${count(result.instancesFailed, "con problemas", "con problemas")}.`
            : `Agenda leída: ${count(result.instancesOk, "instalación", "instalaciones")}, ${count(result.eventsSeen, "evento", "eventos")}.`,
        );
      } catch {
        setSyncMessage("No se pudo leer la agenda. Probá de nuevo.");
      }
      router.refresh();
    });
  }

  const { totals } = board;
  const openAlerts = board.feed.filter((item) => item.open);
  const testsHref = board.showTests ? "/guardia" : "/guardia?pruebas=1";

  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 pb-10 pt-24">
      <header className="flex flex-col gap-4 border-b pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Radar className="size-4" aria-hidden />
            Guardia virtual
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">
            Noches de hoy
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Métricas de las {board.generatedAtLabel}; se actualizan solas cada
            30 segundos. Agenda leída {board.agenda.lastRunLabel ?? "nunca"}.
          </p>
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link href={testsHref} aria-pressed={board.showTests}>
                <FlaskConical aria-hidden />
                {board.showTests ? "Esconder pruebas" : "Ver pruebas"}
              </Link>
            </Button>
            <Button variant="outline" onClick={readAgenda} disabled={isSyncing}>
              <RefreshCw className={isSyncing ? "animate-spin" : undefined} />
              {isSyncing ? "Leyendo la agenda…" : "Leer agenda ahora"}
            </Button>
          </div>
          {syncMessage && (
            <p role="status" className="text-sm text-muted-foreground">
              {syncMessage}
            </p>
          )}
        </div>
      </header>

      <section
        aria-label="Totales de las noches en curso"
        className="grid grid-cols-2 gap-3 md:grid-cols-5"
      >
        <Stat
          label="En curso"
          value={n(totals.live)}
          hint={
            totals.upcoming > 0
              ? `${n(totals.upcoming)} más tarde`
              : "Ninguna más tarde"
          }
        />
        <Stat
          label="Adentro"
          value={n(totals.entered)}
          hint="En las noches en curso"
        />
        <Stat
          label="Faltan"
          value={n(totals.pending)}
          hint="En las noches en curso"
        />
        <Stat
          label="Últimos 10 min"
          value={n(totals.last10Minutes)}
          hint="En todas las puertas"
        />
        <Stat
          label="Avisos abiertos"
          value={n(totals.openAlerts)}
          hint={totals.openAlerts > 0 ? "Piden atención" : "Nada que mirar"}
          tone={totals.openAlerts > 0 ? "alert" : undefined}
          className="col-span-2 md:col-span-1"
        />
      </section>

      {openAlerts.length > 0 && (
        <section aria-labelledby="pide-atencion">
          <h2
            id="pide-atencion"
            className="text-sm font-medium text-muted-foreground"
          >
            Pide atención · {openAlerts.length}
          </h2>
          <ul className="mt-3 grid gap-3 lg:grid-cols-2">
            {openAlerts.map((item) => (
              <OpenAlert key={item.id} item={item} />
            ))}
          </ul>
        </section>
      )}

      {board.agenda.failures.length > 0 && (
        <Notice>
          La última lectura de la agenda no pudo leer{" "}
          {board.agenda.failures
            .map((failure) => `${failure.name} (${failure.error})`)
            .join("; ")}
        </Notice>
      )}

      {board.hiddenTests > 0 && (
        <p className="text-sm text-muted-foreground">
          {board.hiddenTests === 1
            ? "Hay 1 noche de una instancia de prueba escondida. "
            : `Hay ${board.hiddenTests} noches de instancias de prueba escondidas. `}
          <Link
            href="/guardia?pruebas=1"
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            Verlas
          </Link>
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          {board.nights.length === 0 ? (
            <p className="rounded-md border bg-card p-6 text-sm text-muted-foreground">
              {board.agenda.lastRunLabel
                ? "No hay noches en la agenda para las próximas 18 horas."
                : "Todavía no se leyó la agenda. Tocá “Leer agenda ahora”."}
            </p>
          ) : (
            SECTIONS.map(({ state, title }) => {
              const nights = board.nights.filter(
                (night) => night.state === state,
              );
              if (nights.length === 0) return null;
              return (
                <section key={state} aria-labelledby={`noches-${state}`}>
                  <h2
                    id={`noches-${state}`}
                    className="text-sm font-medium text-muted-foreground"
                  >
                    {title} · {nights.length}
                  </h2>
                  <div className="mt-3 grid gap-3 xl:grid-cols-2">
                    {nights.map((night) => (
                      <NightCard key={night.key} night={night} />
                    ))}
                  </div>
                </section>
              );
            })
          )}
        </div>

        <aside aria-labelledby="lo-que-paso" className="min-w-0">
          <h2
            id="lo-que-paso"
            className="text-sm font-medium text-muted-foreground"
          >
            Lo que pasó
          </h2>
          <div className="mt-3 rounded-md border bg-card p-4">
            <Timeline
              items={board.feed.slice(0, 30)}
              emptyText="La guardia todavía no vio nada en las últimas horas."
            />
          </div>
        </aside>
      </div>

      {board.instances.length > 0 && (
        <section aria-labelledby="instalaciones">
          <h2
            id="instalaciones"
            className="text-sm font-medium text-muted-foreground"
          >
            Instalaciones
          </h2>
          <ul className="mt-3 divide-y rounded-md border bg-card">
            {board.instances.map((instance) => (
              <li key={instance.id} className="flex min-w-0 flex-col gap-1 p-3">
                <p className="flex min-w-0 items-center gap-2 font-medium">
                  <ColorDot color={instance.colorHex} />
                  <span className="truncate">{instance.name}</span>
                  {instance.isTest && <TestBadge />}
                </p>
                <p className="text-sm text-muted-foreground">
                  {instance.modeLabel} · versión {instance.versionLabel} · leída{" "}
                  {instance.lastSyncLabel}
                </p>
                {instance.error && (
                  <p className="flex items-start gap-1.5 text-sm text-destructive">
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0"
                      aria-hidden
                    />
                    <span>
                      <span className="sr-only">Error: </span>
                      {instance.error}
                    </span>
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

export function ColorDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="inline-block size-2.5 shrink-0 rounded-full"
      style={{ backgroundColor: color || "var(--viz-reference)" }}
    />
  );
}

export function TestBadge() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-sm bg-secondary px-1.5 py-0.5 text-xs font-medium text-secondary-foreground">
      <FlaskConical className="size-3" aria-hidden />
      Prueba
    </span>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
  className,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "alert";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-md border bg-card p-4",
        tone === "alert" && "border-destructive/40 bg-destructive/5",
        className,
      )}
    >
      <p className="truncate text-sm text-muted-foreground">{label}</p>
      <p
        className={cn(
          "mt-1 text-2xl font-semibold tabular-nums",
          tone === "alert" && "text-destructive",
        )}
      >
        {value}
      </p>
      <p className="mt-1 truncate text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

function Trend({ now, before }: { now: number; before: number }) {
  if (now === before || (now === 0 && before === 0)) return null;
  const up = now > before;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className="ml-1 inline-flex items-center text-muted-foreground"
      title={`${n(before)} en los 10 minutos anteriores`}
    >
      <Icon className="size-3.5" aria-hidden />
      <span className="sr-only">
        {up ? "Sube" : "Baja"}: {n(before)} en los 10 minutos anteriores
      </span>
    </span>
  );
}

const VERDICT_LABEL = {
  better: "Viene mejor que otras noches",
  usual: "Viene como otras noches",
  slower: "Viene más lento que otras noches",
} as const;

function NightCard({ night }: { night: BoardNight }) {
  const { metrics, projection } = night;

  return (
    <article
      className="flex min-w-0 flex-col gap-4 rounded-md border border-l-[3px] bg-card p-4"
      style={{ borderLeftColor: night.colorHex || undefined }}
    >
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex min-w-0 items-center gap-2 font-medium">
            <span className="truncate">{night.tenantName}</span>
            {night.isTest && <TestBadge />}
          </h3>
          <p className="text-sm text-muted-foreground">
            <span>{night.timeLabel}</span>
            {night.locationName && <> · {night.locationName}</>}
            {night.eventCount > 1 && <> · {n(night.eventCount)} eventos</>}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {night.instanceName}
          </p>
        </div>
        <Button asChild variant="ghost" size="sm" className="shrink-0">
          <Link href={night.href}>
            Ver noche
            <ChevronRight aria-hidden />
          </Link>
        </Button>
      </div>

      {!metrics && (
        <Notice>No se pudieron leer las métricas de esta noche.</Notice>
      )}

      {metrics && (
        <>
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <p className="text-3xl font-semibold tabular-nums">
                {n(metrics.entered)}{" "}
                <span className="text-base font-normal text-muted-foreground">
                  de {n(metrics.valid)}
                </span>
              </p>
              <p className="text-sm text-muted-foreground">
                {night.state === "upcoming"
                  ? `Empieza ${night.startsInLabel}`
                  : `${metrics.percent} % adentro`}
              </p>
            </div>
            {night.state !== "upcoming" && (
              <EntryBars
                bars={metrics.bars}
                bucketMinutes={metrics.bucketMinutes}
              />
            )}
          </div>

          {night.state !== "upcoming" && (
            <div
              className="h-1.5 overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-label="Porcentaje adentro"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={metrics.percent}
            >
              <div
                className="h-full rounded-full bg-primary"
                style={{ width: `${Math.min(100, metrics.percent)}%` }}
              />
            </div>
          )}

          {projection && (
            <div className="rounded-md bg-muted/60 p-3 text-sm">
              <p>
                Se esperan{" "}
                <span className="font-semibold tabular-nums">
                  {projection.rangeLabel}
                </span>{" "}
                <span className="text-muted-foreground">
                  ({projection.attendanceLabel})
                </span>
              </p>
              {projection.verdict && (
                <p
                  className={cn(
                    "mt-0.5 font-medium",
                    projection.verdict === "slower" && "text-amber-700",
                  )}
                >
                  {VERDICT_LABEL[projection.verdict]}
                  {projection.paceLabel && (
                    <span className="font-normal text-muted-foreground">
                      {" "}
                      · {projection.paceLabel}
                    </span>
                  )}
                </p>
              )}
              {projection.rhythmAbove && (
                <p className="mt-0.5 text-muted-foreground">
                  El ritmo da para más que el techo de otras noches: puede
                  pasarlo, pero las noches grandes suelen cortar de golpe.
                </p>
              )}
              {projection.halfInsideLabel && (
                <p className="mt-0.5 text-muted-foreground">
                  Mitad del público adentro:{" "}
                  {projection.halfInsideLabel.toLowerCase()}.
                </p>
              )}
              <p className="mt-0.5 text-xs text-muted-foreground">
                {projection.basisLabel}.
              </p>
            </div>
          )}

          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
            {night.state !== "upcoming" && (
              <>
                <Detail label="Faltan" value={n(metrics.pending)} />
                <Detail
                  label="Últimos 10 min"
                  value={
                    <>
                      {n(metrics.last10Minutes)}
                      <Trend
                        now={metrics.last10Minutes}
                        before={metrics.previous10Minutes}
                      />
                    </>
                  }
                />
                <Detail label="Última entrada" value={metrics.lastEntryLabel} />
              </>
            )}
            {metrics.organizers.valid > 0 && (
              <Detail
                label="Organizadores"
                value={`${n(metrics.organizers.entered)} de ${n(metrics.organizers.valid)}`}
              />
            )}
            {metrics.raised > 0 && (
              <Detail
                label="Recaudado"
                value={currencyFormat.format(metrics.raised)}
              />
            )}
            {metrics.unpaid > 0 && (
              <Detail label="Reservas sin pagar" value={n(metrics.unpaid)} />
            )}
            {metrics.scannedOutsideWindow > 0 && (
              <Detail
                label="Escaneos fuera de hora"
                value={n(metrics.scannedOutsideWindow)}
              />
            )}
          </dl>
        </>
      )}

      {night.events.length > 0 && (
        <ul
          className="divide-y border-t text-sm"
          aria-label="Eventos de la noche"
        >
          {night.events.slice(0, 6).map((item) => (
            <EventRow key={item.key} item={item} />
          ))}
        </ul>
      )}
      {(night.events.length > 6 || night.emptyEvents > 0) && (
        <p className="-mt-2 text-xs text-muted-foreground">
          {[
            night.events.length > 6
              ? `${n(night.events.length - 6)} eventos más en la página de la noche`
              : null,
            night.emptyEvents > 0
              ? night.emptyEvents === 1
                ? "1 evento sin entradas"
                : `${n(night.emptyEvents)} eventos sin entradas`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          .
        </p>
      )}
    </article>
  );
}

export function EventRow({ item }: { item: TonightEvent }) {
  const problem =
    item.error ??
    (item.gone
      ? "Salió de la agenda: lo borraron o le cambiaron la fecha."
      : item.endWarning);
  return (
    <li className="flex min-w-0 items-start justify-between gap-3 py-2">
      <div className="min-w-0">
        <a
          href={item.adminUrl}
          target="_blank"
          rel="noreferrer"
          title={item.name}
          className="flex min-w-0 items-center gap-1 underline-offset-4 hover:underline"
        >
          <span className="truncate">{item.label}</span>
          <ExternalLink
            className="size-3 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </a>
        {problem && (
          <p className="flex items-start gap-1 text-xs text-destructive">
            <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span>{problem}</span>
          </p>
        )}
      </div>
      {item.valid !== null && (
        <p className="shrink-0 text-right tabular-nums">
          {n(item.entered ?? 0)}
          <span className="text-muted-foreground"> de {n(item.valid)}</span>
          {item.percent !== null && (
            <span className="ml-2 inline-block w-10 text-muted-foreground">
              {item.percent} %
            </span>
          )}
        </p>
      )}
    </li>
  );
}

function Detail({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="leading-snug text-muted-foreground">{label}</dt>
      <dd className="truncate tabular-nums">{value}</dd>
    </div>
  );
}

const BARS_WIDTH = 160;
const BARS_HEIGHT = 40;
const BAR_GAP = 2;

/** Ingresos por tramo de la noche: una sola serie, sin leyenda. */
function EntryBars({
  bars,
  bucketMinutes,
}: {
  bars: { label: string; entries: number }[];
  bucketMinutes: number;
}) {
  const max = Math.max(1, ...bars.map((bar) => bar.entries));
  const barWidth = Math.max(
    1,
    (BARS_WIDTH - BAR_GAP * (bars.length - 1)) / bars.length,
  );

  return (
    <figure className="shrink-0 text-right">
      <svg
        width={BARS_WIDTH}
        height={BARS_HEIGHT}
        viewBox={`0 0 ${BARS_WIDTH} ${BARS_HEIGHT}`}
        role="img"
        aria-label={`Ingresos cada ${bucketMinutes} minutos`}
        style={{ color: "var(--viz-series)" }}
      >
        <line
          x1={0}
          x2={BARS_WIDTH}
          y1={BARS_HEIGHT - 0.5}
          y2={BARS_HEIGHT - 0.5}
          className="stroke-border"
        />
        {bars.map((bar, index) => {
          const height =
            bar.entries === 0
              ? 0
              : Math.max(2, (bar.entries / max) * (BARS_HEIGHT - 2));
          return (
            <g key={index}>
              <rect
                x={index * (barWidth + BAR_GAP)}
                y={0}
                width={barWidth}
                height={BARS_HEIGHT}
                fill="transparent"
              >
                <title>{`${bar.label} · ${n(bar.entries)} ingresos`}</title>
              </rect>
              {height > 0 && (
                <rect
                  x={index * (barWidth + BAR_GAP)}
                  y={BARS_HEIGHT - height}
                  width={barWidth}
                  height={height}
                  rx={Math.min(2, barWidth / 2)}
                  fill="currentColor"
                  fillOpacity={0.8}
                  pointerEvents="none"
                />
              )}
            </g>
          );
        })}
      </svg>
      <figcaption className="text-xs text-muted-foreground">
        Ingresos cada {bucketMinutes} min
      </figcaption>
    </figure>
  );
}
