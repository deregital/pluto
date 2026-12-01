import { and, asc, desc, eq, gte, lte } from "drizzle-orm";

import { hasSuspiciousEnd, nightDayOf, nightEnd } from "@/lib/nights";
import { mapWithConcurrency } from "@/lib/utils";
import { getDb } from "@/server/db";
import { agendaEvents, instances, syncRuns, tenants } from "@/server/db/schema";
import {
  fetchNightMetrics,
  InstanceApiError,
  MAX_EVENTS_PER_METRICS_REQUEST,
  type NightMetrics,
} from "@/server/services/guardia/instance-api";

/**
 * El tablero "Noches de hoy": las noches de la agenda que empiezan en las
 * próximas 18 horas o terminaron hace menos de 2, con sus métricas en vivo.
 * Todo llega formateado (hora de Argentina) para que el navegador no tenga
 * que calcular nada con su propia zona horaria.
 */

const TIME_ZONE = "America/Argentina/Buenos_Aires";
const HOURS_AHEAD = 18;
const HOURS_AFTER_END = 2;
const MAX_BARS = 36;

const timeFormat = new Intl.DateTimeFormat("es-AR", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dayParts = new Intl.DateTimeFormat("es-AR", {
  timeZone: TIME_ZONE,
  weekday: "short",
  day: "numeric",
  month: "numeric",
});
/** "vie 27/11", en la hora de Argentina. */
function formatDay(date: Date) {
  const parts = Object.fromEntries(
    dayParts.formatToParts(date).map((part) => [part.type, part.value]),
  );
  return `${parts.weekday} ${parts.day}/${parts.month}`;
}
const clockFormat = new Intl.DateTimeFormat("es-AR", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const METRICS_ERRORS: Record<string, string> = {
  EVENT_NOT_FOUND:
    "La instalación no encuentra el evento: puede que lo hayan borrado.",
  TENANT_NOT_FOUND: "La productora ya no está activa en su instalación.",
  DATA_UNAVAILABLE: "La base de la productora no respondió.",
};

export type NightState = "live" | "upcoming" | "ended";

export type NightSummary = {
  valid: number;
  entered: number;
  pending: number;
  percent: number;
  last10Minutes: number;
  lastEntryLabel: string;
  organizers: { valid: number; entered: number };
  unpaid: number;
  scannedOutsideWindow: number;
  bars: { label: string; entries: number }[];
  bucketMinutes: number;
};

/** Un evento de la noche (en Egresas, una escuela; en otras, un grupo). */
export type TonightEvent = {
  key: string;
  name: string;
  /** El nombre sin el comienzo que repiten los demás eventos de la noche. */
  label: string;
  adminUrl: string;
  valid: number | null;
  entered: number | null;
  percent: number | null;
  error: string | null;
  gone: boolean;
  /** Si el fin cargado está demasiado lejos: casi siempre una fecha mal puesta. */
  endWarning: string | null;
};

/**
 * Una noche de una productora: todos sus eventos que empiezan el mismo día
 * (los que empiezan después de medianoche cuentan para la noche anterior).
 */
export type TonightNight = {
  key: string;
  tenantName: string;
  instanceName: string;
  timeLabel: string;
  /** El lugar, si todos los eventos comparten uno. */
  locationName: string | null;
  state: NightState;
  /** "en 3 h 20 min" para las que no empezaron. */
  startsInLabel: string | null;
  /** Los que tienen entradas o algo que avisar, de más a menos entradas. */
  events: TonightEvent[];
  /** Eventos sin entradas, que no se listan. */
  emptyEvents: number;
  eventCount: number;
  /** Suma de los eventos con métricas; null si ninguno respondió. */
  metrics: NightSummary | null;
};

export type TonightBoard = {
  generatedAtLabel: string;
  agenda: {
    lastRunLabel: string | null;
    failures: { name: string; error: string }[];
  };
  totals: {
    live: number;
    upcoming: number;
    entered: number;
    pending: number;
    last10Minutes: number;
  };
  nights: TonightNight[];
  instances: {
    id: string;
    name: string;
    modeLabel: string;
    versionLabel: string;
    lastSyncLabel: string;
    error: string | null;
  }[];
};

export function formatAgo(date: Date | null, now: Date) {
  if (!date) return "nunca";
  const minutes = Math.max(
    0,
    Math.round((now.getTime() - date.getTime()) / 60_000),
  );
  if (minutes < 1) return "recién";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `hace ${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

function formatIn(date: Date, now: Date) {
  const minutes = Math.max(
    0,
    Math.round((date.getTime() - now.getTime()) / 60_000),
  );
  if (minutes < 60) return `en ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `en ${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

function sameArgentinaDay(a: Date, b: Date) {
  return formatDay(a) === formatDay(b);
}

function timeLabel(startsAt: Date, endsAt: Date, now: Date) {
  const range = `${timeFormat.format(startsAt)} a ${timeFormat.format(endsAt)}`;
  return sameArgentinaDay(startsAt, now)
    ? range
    : `${formatDay(startsAt)}, ${range}`;
}

function nightState(startsAt: Date, endsAt: Date, now: Date): NightState {
  if (now < startsAt) return "upcoming";
  if (now > endsAt) return "ended";
  return "live";
}

/** Ingresos agrupados en barras de 5, 10, 15… minutos, como mucho MAX_BARS. */
export function entryBars(
  entriesPerMinute: NightMetrics["entriesPerMinute"],
  startsAt: Date,
  endsAt: Date,
  now: Date,
) {
  const firstEntry = entriesPerMinute[0]
    ? new Date(entriesPerMinute[0].minute)
    : null;
  const start = new Date(
    Math.max(
      startsAt.getTime() - 60 * 60_000,
      Math.min(startsAt.getTime(), firstEntry?.getTime() ?? startsAt.getTime()),
    ),
  );
  const end = new Date(
    Math.min(now.getTime(), endsAt.getTime() + 2 * 3_600_000),
  );
  const totalMinutes = Math.max(0, (end.getTime() - start.getTime()) / 60_000);
  const bucketMinutes = Math.max(5, Math.ceil(totalMinutes / MAX_BARS / 5) * 5);
  const count = Math.max(1, Math.ceil(totalMinutes / bucketMinutes));

  const bars = Array.from({ length: count }, (_, index) => {
    const bucketStart = new Date(
      start.getTime() + index * bucketMinutes * 60_000,
    );
    return { label: timeFormat.format(bucketStart), entries: 0 };
  });
  for (const { minute, entries } of entriesPerMinute) {
    const index = Math.floor(
      (new Date(minute).getTime() - start.getTime()) / (bucketMinutes * 60_000),
    );
    if (index >= 0 && index < bars.length) bars[index].entries += entries;
  }
  return { bars, bucketMinutes };
}

type SummaryInput = Pick<
  NightMetrics,
  "tickets" | "organizers" | "unpaid" | "lastEntryAt" | "entriesPerMinute"
>;

function summarize(
  metrics: SummaryInput,
  startsAt: Date,
  endsAt: Date,
  now: Date,
): NightSummary {
  const tenMinutesAgo = now.getTime() - 10 * 60_000;
  const { valid, entered, pending, scannedOutsideWindow } = metrics.tickets;
  return {
    valid,
    entered,
    pending,
    percent: valid > 0 ? Math.round((entered / valid) * 100) : 0,
    last10Minutes: metrics.entriesPerMinute
      .filter((row) => new Date(row.minute).getTime() >= tenMinutesAgo)
      .reduce((total, row) => total + row.entries, 0),
    lastEntryLabel: metrics.lastEntryAt
      ? formatAgo(new Date(metrics.lastEntryAt), now)
      : "todavía nadie",
    organizers: metrics.organizers,
    unpaid:
      metrics.unpaid.mercadoPago +
      metrics.unpaid.transfer +
      metrics.unpaid.checkout +
      metrics.unpaid.other,
    scannedOutsideWindow,
    ...entryBars(metrics.entriesPerMinute, startsAt, endsAt, now),
  };
}

function versionLabel(row: {
  commitSha: string | null;
  commitRef: string | null;
}) {
  if (!row.commitSha) return "sin dato";
  const sha = row.commitSha.slice(0, 7);
  return row.commitRef ? `${sha} (${row.commitRef})` : sha;
}

type NightRow = {
  event: Pick<
    typeof agendaEvents.$inferSelect,
    | "eventId"
    | "slug"
    | "name"
    | "startsAt"
    | "endsAt"
    | "locationName"
    | "goneAt"
  >;
  tenant: Pick<typeof tenants.$inferSelect, "slug" | "name" | "url">;
  instance: Pick<typeof instances.$inferSelect, "id" | "name">;
  /** Las métricas del evento, o por qué no se pudieron leer. */
  metrics: NightMetrics | string | undefined;
};

/** La fecha de la noche: lo que empieza antes de las 6 de la mañana es de la anterior. */
function nightDate(startsAt: Date) {
  return formatDay(nightDayOf(startsAt));
}

function addCounts<T extends Record<string, number>>(total: T, values: T): T {
  const result = { ...total };
  for (const key of Object.keys(values) as (keyof T)[]) {
    result[key] = (total[key] + values[key]) as T[keyof T];
  }
  return result;
}

function mergeMetrics(list: NightMetrics[]): SummaryInput {
  const [first, ...rest] = list;
  const perMinute = new Map<string, number>();
  for (const metrics of list) {
    for (const { minute, entries } of metrics.entriesPerMinute) {
      perMinute.set(minute, (perMinute.get(minute) ?? 0) + entries);
    }
  }
  return {
    tickets: rest.reduce(
      (total, m) => addCounts(total, m.tickets),
      first.tickets,
    ),
    organizers: rest.reduce(
      (total, m) => addCounts(total, m.organizers),
      first.organizers,
    ),
    unpaid: rest.reduce((total, m) => addCounts(total, m.unpaid), first.unpaid),
    lastEntryAt:
      list
        .map((metrics) => metrics.lastEntryAt)
        .filter((value): value is string => value !== null)
        .sort()
        .at(-1) ?? null,
    entriesPerMinute: [...perMinute.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([minute, entries]) => ({ minute, entries })),
  };
}

/**
 * Saca el comienzo que comparte la mayoría de los eventos de una noche
 * ("Egresas 2026 - BEA" → "BEA"), cortando sólo después de " - ", " | " o ": ".
 */
export function shortEventNames(names: string[]) {
  const separators = [" - ", " – ", " | ", ": "];
  const candidates = new Map<string, number>();
  for (const name of new Set(names)) {
    for (const separator of separators) {
      let index = name.indexOf(separator);
      while (index > 0) {
        const prefix = name.slice(0, index + separator.length);
        candidates.set(prefix, (candidates.get(prefix) ?? 0) + 1);
        index = name.indexOf(separator, index + 1);
      }
    }
  }
  const [prefix] =
    [...candidates.entries()]
      .filter(([, count]) => count >= 2 && count > names.length / 2)
      .sort(([a], [b]) => b.length - a.length)[0] ?? [];

  return names.map((name) => {
    const rest =
      prefix && name.startsWith(prefix) ? name.slice(prefix.length).trim() : "";
    return rest || name;
  });
}

/**
 * Agrupa los eventos en noches (productora + fecha de la noche) y suma sus
 * métricas. Una noche de Egresas son varias escuelas; la guardia la ve entera.
 */
export function buildNights(rows: NightRow[], now: Date): TonightNight[] {
  const groups = new Map<string, NightRow[]>();
  const shownSince = now.getTime() - HOURS_AFTER_END * 3_600_000;
  for (const row of rows) {
    // Con el fin acotado: una noche que "termina en enero" no sigue apareciendo.
    if (nightEnd(row.event.startsAt, row.event.endsAt).getTime() < shownSince) {
      continue;
    }
    const key = `${row.instance.id}|${row.tenant.slug}|${nightDate(row.event.startsAt)}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  const nights = [...groups.entries()].map(([key, group]) => {
    const startsAt = new Date(
      Math.min(...group.map((row) => row.event.startsAt.getTime())),
    );
    const endsAt = new Date(
      Math.max(
        ...group.map((row) =>
          nightEnd(row.event.startsAt, row.event.endsAt).getTime(),
        ),
      ),
    );
    const state = nightState(startsAt, endsAt, now);
    const withMetrics = group
      .map((row) => row.metrics)
      .filter(
        (metrics): metrics is NightMetrics =>
          metrics !== undefined && typeof metrics !== "string",
      );
    const locations = new Set(group.map((row) => row.event.locationName));

    const labels = shortEventNames(group.map((row) => row.event.name));
    const events: TonightEvent[] = group.map(
      ({ event, tenant, metrics }, index) => {
        const ok = metrics && typeof metrics !== "string" ? metrics : null;
        return {
          key: `${key}|${event.eventId}`,
          name: event.name,
          label: labels[index],
          adminUrl: `${tenant.url}/admin/event/${event.slug}`,
          valid: ok?.tickets.valid ?? null,
          entered: ok?.tickets.entered ?? null,
          percent:
            ok && ok.tickets.valid > 0
              ? Math.round((ok.tickets.entered / ok.tickets.valid) * 100)
              : null,
          error: ok
            ? null
            : typeof metrics === "string"
              ? metrics
              : "Sin métricas.",
          gone: event.goneAt !== null,
          endWarning: hasSuspiciousEnd(event.startsAt, event.endsAt)
            ? `Termina el ${formatDay(event.endsAt)}: revisá la fecha de fin.`
            : null,
        };
      },
    );
    const listed = events
      .filter(
        (item) =>
          item.error || item.gone || item.endWarning || (item.valid ?? 0) > 0,
      )
      .sort((a, b) => (b.valid ?? -1) - (a.valid ?? -1));

    const night: TonightNight = {
      key,
      tenantName: group[0].tenant.name,
      instanceName: group[0].instance.name,
      timeLabel: timeLabel(startsAt, endsAt, now),
      locationName: locations.size === 1 ? ([...locations][0] ?? null) : null,
      state,
      startsInLabel: state === "upcoming" ? formatIn(startsAt, now) : null,
      events: listed,
      emptyEvents: events.length - listed.length,
      eventCount: events.length,
      metrics:
        withMetrics.length > 0
          ? summarize(mergeMetrics(withMetrics), startsAt, endsAt, now)
          : null,
    };
    return { startsAt, night };
  });

  return nights
    .sort(
      (a, b) =>
        a.startsAt.getTime() - b.startsAt.getTime() ||
        a.night.tenantName.localeCompare(b.night.tenantName),
    )
    .map(({ night }) => night);
}

export async function getTonightBoard(now = new Date()): Promise<TonightBoard> {
  const db = getDb();
  const from = new Date(now.getTime() - HOURS_AFTER_END * 3_600_000);
  const to = new Date(now.getTime() + HOURS_AHEAD * 3_600_000);

  const [rows, [lastRun], instanceRows] = await Promise.all([
    db
      .select({ event: agendaEvents, tenant: tenants, instance: instances })
      .from(agendaEvents)
      .innerJoin(tenants, eq(tenants.id, agendaEvents.tenantId))
      .innerJoin(instances, eq(instances.id, tenants.instanceId))
      .where(
        and(lte(agendaEvents.startsAt, to), gte(agendaEvents.endsAt, from)),
      )
      .orderBy(asc(agendaEvents.startsAt), asc(agendaEvents.name)),
    db
      .select()
      .from(syncRuns)
      .where(eq(syncRuns.kind, "agenda"))
      .orderBy(desc(syncRuns.startedAt))
      .limit(1),
    // Las que la agenda tocó en el último día: una que salió de Vercel deja de verse.
    db
      .select()
      .from(instances)
      .where(gte(instances.updatedAt, new Date(now.getTime() - 24 * 3_600_000)))
      .orderBy(asc(instances.name)),
  ]);

  // Una tanda de métricas por instalación (hasta 50 noches por pedido).
  const metricsByKey = new Map<string, NightMetrics | string>();
  const byInstance = new Map<string, typeof rows>();
  for (const row of rows) {
    byInstance.set(row.instance.id, [
      ...(byInstance.get(row.instance.id) ?? []),
      row,
    ]);
  }
  await mapWithConcurrency(
    [...byInstance.values()],
    4,
    async (instanceRows) => {
      const { baseUrl } = instanceRows[0].instance;
      for (
        let i = 0;
        i < instanceRows.length;
        i += MAX_EVENTS_PER_METRICS_REQUEST
      ) {
        const chunk = instanceRows.slice(i, i + MAX_EVENTS_PER_METRICS_REQUEST);
        try {
          const response = await fetchNightMetrics(
            baseUrl,
            chunk.map((row) => ({
              tenant: row.tenant.slug,
              eventId: row.event.eventId,
            })),
          );
          for (const result of response.results) {
            const key = `${instanceRows[0].instance.id}|${result.tenant}|${result.eventId}`;
            metricsByKey.set(
              key,
              "metrics" in result
                ? result.metrics
                : (METRICS_ERRORS[result.error] ??
                    `La instalación respondió ${result.error}.`),
            );
          }
        } catch (error) {
          const message =
            error instanceof InstanceApiError
              ? error.message
              : "No se pudieron leer las métricas.";
          for (const row of chunk) {
            metricsByKey.set(
              `${row.instance.id}|${row.tenant.slug}|${row.event.eventId}`,
              message,
            );
          }
        }
      }
    },
  );

  const nights = buildNights(
    rows.map((row) => ({
      ...row,
      metrics: metricsByKey.get(
        `${row.instance.id}|${row.tenant.slug}|${row.event.eventId}`,
      ),
    })),
    now,
  );

  const live = nights.filter((night) => night.state === "live");
  return {
    generatedAtLabel: clockFormat.format(now),
    agenda: {
      lastRunLabel: lastRun ? formatAgo(lastRun.startedAt, now) : null,
      failures: (lastRun?.failures ?? []).map(({ name, error }) => ({
        name,
        error,
      })),
    },
    totals: {
      live: live.length,
      upcoming: nights.filter((night) => night.state === "upcoming").length,
      entered: live.reduce(
        (total, night) => total + (night.metrics?.entered ?? 0),
        0,
      ),
      pending: live.reduce(
        (total, night) => total + (night.metrics?.pending ?? 0),
        0,
      ),
      last10Minutes: live.reduce(
        (total, night) => total + (night.metrics?.last10Minutes ?? 0),
        0,
      ),
    },
    nights,
    instances: instanceRows.map((row) => ({
      id: row.id,
      name: row.name,
      modeLabel:
        row.mode === "multi"
          ? "Varias productoras"
          : row.mode === "single"
            ? "Una productora"
            : "Sin dato",
      versionLabel: versionLabel(row),
      lastSyncLabel: formatAgo(row.lastSyncedAt, now),
      error: row.lastError,
    })),
  };
}
