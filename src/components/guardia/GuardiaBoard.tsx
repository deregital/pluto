"use client";

import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  ExternalLink,
  FlaskConical,
  RefreshCw,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { syncAgendaNow } from "@/app/actions/guardia";
import { OpenAlert, Timeline } from "@/components/guardia/Feed";
import { Button } from "@/components/ui/button";
import type { ProjectionView } from "@/lib/guardia-labels";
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

const SECTIONS: { state: NightState; title: string }[] = [
  { state: "live", title: "En curso" },
  { state: "upcoming", title: "Más tarde" },
  { state: "ended", title: "Terminadas" },
];

export default function GuardiaBoard({ board }: { board: TonightBoard }) {
  const router = useRouter();
  const [isSyncing, startSync] = useTransition();
  const [syncError, setSyncError] = useState(false);

  useEffect(() => {
    const id = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(id);
  }, [router]);

  function readAgenda() {
    startSync(async () => {
      try {
        await syncAgendaNow();
        setSyncError(false);
      } catch {
        setSyncError(true);
      }
      router.refresh();
    });
  }

  const { totals } = board;
  const openAlerts = board.feed.filter((item) => item.open);
  const history = board.feed.filter((item) => !item.open);

  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 pb-10 pt-24">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold tracking-tight">Guardia</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Actualizado {board.generatedAtLabel} · agenda{" "}
            {board.agenda.lastRunLabel ?? "sin leer"}
            {syncError && (
              <span className="text-destructive"> · no se pudo leer</span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant={board.showTests ? "secondary" : "outline"}>
            <Link
              href={board.showTests ? "/guardia" : "/guardia?pruebas=1"}
              aria-pressed={board.showTests}
            >
              <FlaskConical aria-hidden />
              Pruebas
            </Link>
          </Button>
          <Button variant="outline" onClick={readAgenda} disabled={isSyncing}>
            <RefreshCw className={isSyncing ? "animate-spin" : undefined} />
            Leer agenda
          </Button>
        </div>
      </header>

      <section
        aria-label="Totales de las noches en curso"
        className="grid grid-cols-2 gap-3 md:grid-cols-4"
      >
        <Stat label="En curso" value={totals.live} />
        <Stat label="Adentro" value={totals.entered} />
        <Stat label="Faltan" value={totals.pending} />
        <Stat label="Últimos 10 min" value={totals.last10Minutes} />
      </section>

      {openAlerts.length > 0 && (
        <ul aria-label="Avisos abiertos" className="grid gap-3 lg:grid-cols-2">
          {openAlerts.map((item) => (
            <OpenAlert key={item.id} item={item} />
          ))}
        </ul>
      )}

      {board.agenda.failures.length > 0 && (
        <p className="flex items-start gap-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            No se pudo leer la agenda de{" "}
            {board.agenda.failures.map((failure) => failure.name).join(", ")}.
          </span>
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex min-w-0 flex-col gap-6">
          {board.nights.length === 0 ? (
            <p className="rounded-md border bg-card p-6 text-sm text-muted-foreground">
              {board.agenda.lastRunLabel
                ? "No hay noches en las próximas 18 horas."
                : "Todavía no se leyó la agenda."}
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
                    {title}
                  </h2>
                  <div className="mt-2 grid gap-3 xl:grid-cols-2">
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
          <div className="mt-2">
            <Timeline items={history.slice(0, 30)} />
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
          <ul className="mt-2 divide-y rounded-md border bg-card text-sm">
            {board.instances.map((instance) => (
              <li
                key={instance.id}
                className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
              >
                <span className="flex min-w-0 items-center gap-2 font-medium">
                  <ColorDot color={instance.colorHex} />
                  <span className="truncate">{instance.name}</span>
                  {instance.isTest && <TestBadge />}
                </span>
                <span className="text-muted-foreground">
                  {instance.versionLabel} · {instance.lastSyncLabel}
                </span>
                {instance.error && (
                  <span className="w-full text-destructive">
                    {instance.error}
                  </span>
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
    <span className="shrink-0 rounded-sm bg-secondary px-1.5 py-0.5 text-xs font-medium text-secondary-foreground">
      Prueba
    </span>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-0 rounded-md border bg-card px-4 py-3">
      <p className="truncate text-sm text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{n(value)}</p>
    </div>
  );
}

const VERDICT = {
  better: "viene mejor",
  usual: "viene como siempre",
  slower: "viene más lento",
} as const;

/** "Se esperan 1.014 a 1.215 · viene mejor (+7 pts)". */
export function ProjectionLine({
  projection,
}: {
  projection: ProjectionView;
}) {
  return (
    <p className="text-sm">
      Se esperan{" "}
      <span className="font-semibold tabular-nums">
        {projection.rangeLabel}
      </span>
      {projection.verdict && (
        <span
          className={cn(
            "text-muted-foreground",
            projection.verdict === "slower" && "text-amber-700",
          )}
        >
          {" "}
          · {VERDICT[projection.verdict]}
          {projection.deltaLabel && ` (${projection.deltaLabel})`}
        </span>
      )}
    </p>
  );
}

function Trend({ now, before }: { now: number; before: number }) {
  if (now === before) return null;
  const Icon = now > before ? ArrowUpRight : ArrowDownRight;
  return (
    <Icon
      className="ml-0.5 inline size-3.5 text-muted-foreground"
      aria-label={`${n(before)} en los 10 minutos anteriores`}
    />
  );
}

function NightCard({ night }: { night: BoardNight }) {
  const { metrics, projection } = night;
  const problems = night.events.filter(
    (item) => item.error || item.gone || item.endWarning,
  );

  return (
    <article
      className="flex min-w-0 flex-col gap-3 rounded-md border border-l-[3px] bg-card p-4"
      style={{ borderLeftColor: night.colorHex || undefined }}
    >
      <div className="min-w-0">
        <h3 className="flex min-w-0 items-center gap-2 font-medium">
          <Link
            href={night.href}
            className="truncate underline-offset-4 hover:underline"
          >
            {night.tenantName}
          </Link>
          {night.isTest && <TestBadge />}
        </h3>
        <p className="text-sm text-muted-foreground">
          {night.timeLabel}
          {night.locationName && <> · {night.locationName}</>}
          {night.eventCount > 1 && <> · {n(night.eventCount)} eventos</>}
        </p>
      </div>

      {!metrics ? (
        <p className="text-sm text-destructive">Sin métricas.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
            <p className="text-3xl font-semibold tabular-nums">
              {n(metrics.entered)}
              <span className="text-base font-normal text-muted-foreground">
                {" "}
                de {n(metrics.valid)}
                {night.state === "upcoming"
                  ? ` · ${night.startsInLabel}`
                  : ` · ${metrics.percent} %`}
              </span>
            </p>
            {night.state !== "upcoming" && (
              <EntryBars
                bars={metrics.bars}
                bucketMinutes={metrics.bucketMinutes}
              />
            )}
          </div>

          {projection && <ProjectionLine projection={projection} />}

          {night.state === "live" && (
            <dl className="grid grid-cols-3 gap-x-4 text-sm">
              <Detail label="Faltan" value={n(metrics.pending)} />
              <Detail
                label="10 min"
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
              <Detail label="Última" value={metrics.lastEntryLabel} />
            </dl>
          )}
        </>
      )}

      {problems.length > 0 && (
        <ul className="divide-y border-t text-sm" aria-label="Eventos con problemas">
          {problems.map((item) => (
            <EventRow key={item.key} item={item} />
          ))}
        </ul>
      )}
    </article>
  );
}

export function EventRow({ item }: { item: TonightEvent }) {
  const problem =
    item.error ?? (item.gone ? "Salió de la agenda." : item.endWarning);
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
        {problem && <p className="text-xs text-destructive">{problem}</p>}
      </div>
      {item.valid !== null && (
        <p className="shrink-0 text-right tabular-nums">
          {n(item.entered ?? 0)}
          <span className="text-muted-foreground"> de {n(item.valid)}</span>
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
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="truncate tabular-nums">{value}</dd>
    </div>
  );
}

const BARS_WIDTH = 160;
const BARS_HEIGHT = 36;
const BAR_GAP = 2;

/** Ingresos por tramo de la noche. */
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
    <svg
      width={BARS_WIDTH}
      height={BARS_HEIGHT}
      viewBox={`0 0 ${BARS_WIDTH} ${BARS_HEIGHT}`}
      role="img"
      aria-label={`Ingresos cada ${bucketMinutes} minutos`}
      className="shrink-0"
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
              <title>{`${bar.label} · ${n(bar.entries)}`}</title>
            </rect>
            {height > 0 && (
              <rect
                x={index * (barWidth + BAR_GAP)}
                y={BARS_HEIGHT - height}
                width={barWidth}
                height={height}
                rx={Math.min(2, barWidth / 2)}
                fill="var(--viz-series)"
                fillOpacity={0.8}
                pointerEvents="none"
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}
