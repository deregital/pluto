import { and, eq, gte, lt } from "drizzle-orm";

import {
  describeHighlights,
  describeProjection,
  type HighlightsView,
  type ProjectionView,
} from "@/lib/guardia-labels";
import {
  doorOpenedAt,
  enteredUntil,
  nightHighlights,
  type NightRecord,
} from "@/lib/night-record";
import { instanceColor } from "@/lib/instance-colors";
import {
  formatClock,
  formatLongDay,
  formatTime,
  nightDateToDate,
  nightDateKey,
} from "@/lib/time";
import { getDb } from "@/server/db";
import { agendaEvents, instances, tenants } from "@/server/db/schema";
import {
  AGENDA_HOURS_AHEAD,
  AGENDA_HOURS_BACK,
  readAgenda,
} from "@/server/services/guardia/agenda-sync";
import { type FeedItem, getFeed } from "@/server/services/guardia/alerts";
import { getTestInstanceIds } from "@/server/services/guardia/instance-settings";
import {
  fetchMetricsFor,
  metricsKey,
} from "@/server/services/guardia/metrics-fetch";
import {
  getHistoryFor,
  getStoredNight,
  historyId,
  nightHref,
  parseNightKey,
  type StoredNight,
} from "@/server/services/guardia/nights-store";
import {
  analyzeNight,
  buildNights,
  stateAfterAnalysis,
  entryBars,
  type NightRow,
  type NightState,
  type TonightEvent,
} from "@/server/services/guardia/tonight";

/**
 * Una noche entera, para su página: los números en vivo (o los finales), la
 * curva, la comparación con las noches anteriores de la productora y lo que
 * vio la guardia. Lo que dejaría el informe de una noche, más la plata.
 */

const MINUTE = 60_000;
/** Cada cuántos minutos se mira la curva de "ritmo comparado". */
const PACE_STEP_MINUTES = 5;
const PACE_MAX_MINUTES = 6 * 60;

export type CurveBucket = {
  /** "00:15". */
  label: string;
  /** Ingresos en ese tramo. */
  entries: number;
  /** Personas adentro al final del tramo. */
  inside: number;
};

export type PaceSeries = {
  key: string;
  label: string;
  today: boolean;
  /** Porcentaje de las entradas adentro cada 5 minutos desde que abrió. */
  points: { minutes: number; share: number }[];
};

export type HistoryRow = {
  key: string;
  href: string;
  dateLabel: string;
  current: boolean;
  closed: boolean;
  valid: number;
  entered: number;
  attendance: number | null;
  openedLabel: string | null;
  halfInsideAfter: number | null;
  peak15: number | null;
  lastEntryLabel: string | null;
  raised: number;
};

export type NightDetail = {
  key: string;
  generatedAtLabel: string;
  tenantName: string;
  tenantUrl: string | null;
  instanceName: string;
  colorHex: string;
  isTest: boolean;
  dateLabel: string;
  timeLabel: string | null;
  locationName: string | null;
  state: NightState;
  closed: boolean;
  startsInLabel: string | null;
  /** Los números vienen guardados: la instalación no respondió ahora. */
  fromStore: boolean;
  /** Si la página se actualiza sola: sólo cerca de la noche y hasta que cierra. */
  autoRefresh: boolean;
  warning: string | null;
  record: NightRecord | null;
  highlights: HighlightsView | null;
  projection: ProjectionView | null;
  last10Minutes: number;
  previous10Minutes: number;
  curve: { buckets: CurveBucket[]; bucketMinutes: number } | null;
  pace: PaceSeries[];
  events: TonightEvent[];
  emptyEvents: number;
  eventCount: number;
  history: HistoryRow[];
  feed: FeedItem[];
};

function argentinaDayRange(nightDate: string) {
  // La noche va de las 6 de la mañana de su día a las 6 del siguiente.
  const from = new Date(`${nightDate}T06:00:00-03:00`);
  return { from, to: new Date(from.getTime() + 24 * 3_600_000 - 1) };
}

/**
 * Si la agenda de Pluto ya trae esa noche al día: la vuelta de la agenda mira
 * de AGENDA_HOURS_BACK horas atrás a AGENDA_HOURS_AHEAD adelante.
 */
export function isAgendaFresh(range: { from: Date; to: Date }, now: Date) {
  return (
    range.to.getTime() >= now.getTime() - AGENDA_HOURS_BACK * 3_600_000 &&
    range.from.getTime() <= now.getTime() + AGENDA_HOURS_AHEAD * 3_600_000
  );
}

/** Cuánto antes de empezar la página de una noche empieza a actualizarse sola. */
const REFRESH_BEFORE_START_HOURS = 3;

/**
 * La página se actualiza sola mientras la noche está por empezar, en curso o
 * recién terminada sin cerrar. Una noche de la semana que viene o una vieja no
 * le pregunta nada a nadie cada 30 segundos.
 */
export function shouldAutoRefresh(
  state: NightState,
  closed: boolean,
  startsAt: Date,
  now: Date,
) {
  if (closed) return false;
  if (state === "upcoming") {
    return (
      startsAt.getTime() - now.getTime() <=
      REFRESH_BEFORE_START_HOURS * 3_600_000
    );
  }
  return true;
}

function historyRow(
  row: Pick<StoredNight, "key" | "nightDate" | "record">,
  current: boolean,
  closed = true,
): HistoryRow {
  const { record } = row;
  const highlights = nightHighlights(record);
  return {
    key: row.key,
    href: nightHref(row.key),
    dateLabel: formatLongDay(nightDateToDate(row.nightDate)),
    current,
    closed,
    valid: record.tickets.valid,
    entered: record.tickets.entered,
    attendance: highlights.attendance,
    openedLabel: highlights.openedAt ? formatTime(highlights.openedAt) : null,
    // Mientras sigue abierta, la mitad y el último todavía no se saben.
    halfInsideAfter: closed ? highlights.halfInsideAfter : null,
    peak15: highlights.peak15?.entries ?? null,
    lastEntryLabel:
      closed && record.lastEntryAt
        ? formatTime(new Date(record.lastEntryAt))
        : null,
    raised: record.raised,
  };
}

function paceSeries(
  key: string,
  label: string,
  record: NightRecord,
  today: boolean,
  untilMinutes: number,
): PaceSeries | null {
  const { valid } = record.tickets;
  const opened = doorOpenedAt(record.entriesPerMinute, valid);
  if (!opened || valid <= 0) return null;
  const points: PaceSeries["points"] = [];
  for (
    let minutes = 0;
    minutes <= Math.min(untilMinutes, PACE_MAX_MINUTES);
    minutes += PACE_STEP_MINUTES
  ) {
    const at = new Date(opened.getTime() + minutes * MINUTE);
    points.push({
      minutes,
      share: enteredUntil(record.entriesPerMinute, at) / valid,
    });
  }
  return { key, label, today, points };
}

function curveBuckets(
  record: NightRecord,
  startsAt: Date,
  endsAt: Date,
  now: Date,
) {
  const lastEntry = record.lastEntryAt ? new Date(record.lastEntryAt) : null;
  // Una noche cerrada se muestra hasta su último ingreso, no hasta las 6.
  const until =
    now > endsAt && lastEntry
      ? new Date(lastEntry.getTime() + 15 * MINUTE)
      : now;
  const { bars, bucketMinutes, start } = entryBars(
    record.entriesPerMinute,
    startsAt,
    endsAt,
    until,
    48,
  );
  let inside = enteredUntil(record.entriesPerMinute, new Date(start.getTime() - 1));
  const buckets = bars.map((bar) => {
    inside += bar.entries;
    return { label: bar.label, entries: bar.entries, inside };
  });
  return { buckets, bucketMinutes };
}

export async function getNightDetail(
  key: string,
  now = new Date(),
): Promise<NightDetail | null> {
  const parsed = parseNightKey(key);
  if (!parsed) return null;
  const db = getDb();

  const [[instance], stored] = await Promise.all([
    db.select().from(instances).where(eq(instances.id, parsed.instanceId)),
    getStoredNight(key),
  ]);
  if (!instance) return null;

  const range = argentinaDayRange(parsed.nightDate);
  // Una noche cerrada sale entera de lo guardado: no se le pregunta nada a la
  // instalación ni se recalcula con la agenda de hoy.
  const closedInStore = Boolean(stored?.closedAt);

  // Los eventos de esa noche que la agenda de Pluto ya tiene (la vuelta de la
  // agenda los trae cada 5 minutos alrededor de hoy, y el historial los de
  // las noches anteriores).
  const saved = (
    await db
      .select({ event: agendaEvents, tenant: tenants })
      .from(agendaEvents)
      .innerJoin(tenants, eq(tenants.id, agendaEvents.tenantId))
      .where(
        and(
          eq(tenants.instanceId, instance.id),
          gte(agendaEvents.startsAt, range.from),
          lt(agendaEvents.startsAt, range.to),
        ),
      )
  )
    .filter((row) => (row.tenant.slug ?? null) === parsed.tenantSlug)
    .map((row) => ({
      event: row.event,
      tenant: row.tenant,
      instance: { id: instance.id, name: instance.name },
    }));

  let warning: string | null = null;
  let rows: Omit<NightRow, "metrics">[] = saved;
  if (!closedInStore && !(saved.length > 0 && isAgendaFresh(range, now))) {
    // Una noche que la agenda de Pluto no sigue (más adelante que mañana, o
    // vieja y sin cerrar): se lee la agenda de ese día, una vez.
    try {
      const { agenda } = await readAgenda(
        { candidates: [] },
        instance.baseUrl,
        range,
      );
      const tenant = agenda.tenants.find(
        (item) => (item.slug ?? null) === parsed.tenantSlug,
      );
      rows = (tenant?.events ?? [])
        .map((event) => ({
          event: {
            eventId: event.id,
            slug: event.slug,
            name: event.name,
            startsAt: new Date(event.startingDate),
            endsAt: new Date(event.endingDate),
            locationName: event.locationName,
            goneAt: null,
          },
          tenant: {
            slug: tenant!.slug,
            name: tenant!.name,
            url: tenant!.url,
          },
          instance: { id: instance.id, name: instance.name },
        }))
        .filter((row) => nightDateKey(row.event.startsAt) === parsed.nightDate);
    } catch {
      warning = "La instalación no respondió: se muestra lo último guardado.";
    }
  }

  const metrics =
    !closedInStore && rows.length > 0 && !warning
      ? await fetchMetricsFor(
          rows
            .filter((row) => row.event.goneAt === null)
            .map((row) => ({
              instanceId: instance.id,
              baseUrl: instance.baseUrl,
              tenantSlug: row.tenant.slug,
              eventId: row.event.eventId,
            })),
        )
      : new Map();

  const [night] = buildNights(
    rows.map((row) => ({
      ...row,
      metrics: metrics.get(
        metricsKey(instance.id, row.tenant.slug, row.event.eventId),
      ),
    })),
    now,
    { keepEnded: true },
  );
  if (!night && !stored) return null;

  const [tests, historyMap] = await Promise.all([
    getTestInstanceIds(),
    getHistoryFor([parsed], parsed.nightDate),
  ]);
  const history = historyMap.get(historyId(parsed.instanceId, parsed.tenantSlug)) ?? [];

  const live = closedInStore ? null : night;
  const fromStore = !live?.record && Boolean(stored);
  const record = live?.record ?? stored?.record ?? null;
  const startsAt = night ? new Date(night.startsAt) : stored!.startsAt;
  const endsAt = night ? new Date(night.endsAt) : stored!.endsAt;

  // La página sólo muestra: guardar la noche y evaluar los avisos lo hace la
  // vuelta de control, que ve las noches del tablero.
  const analysis = live
    ? analyzeNight(live, history, now)
    : { closed: true, projection: null, typicalOpenDelayMinutes: null };
  const state: NightState = live
    ? stateAfterAnalysis(live, analysis)
    : "ended";

  const minutesOpen = record
    ? (() => {
        const opened = doorOpenedAt(record.entriesPerMinute, record.tickets.valid);
        if (!opened) return 0;
        const until = analysis.closed && record.lastEntryAt
          ? new Date(record.lastEntryAt)
          : now;
        return (until.getTime() - opened.getTime()) / MINUTE;
      })()
    : 0;
  const longestPast = Math.max(
    0,
    ...history.map((row) => {
      const opened = doorOpenedAt(
        row.record.entriesPerMinute,
        row.record.tickets.valid,
      );
      return opened && row.record.lastEntryAt
        ? (new Date(row.record.lastEntryAt).getTime() - opened.getTime()) /
            MINUTE
        : 0;
    }),
  );

  const pace = [
    ...history
      .slice(0, 8)
      .map((row) =>
        paceSeries(
          row.key,
          formatLongDay(nightDateToDate(row.nightDate)),
          row.record,
          false,
          longestPast,
        ),
      ),
    record
      ? paceSeries(key, "Este evento", record, true, minutesOpen)
      : null,
  ].filter((series): series is PaceSeries => series !== null);

  const feed = await getFeed(now, { nightKey: key }).catch(
    (): FeedItem[] => [],
  );
  const tenantName = night?.tenantName ?? stored!.tenantName;
  const currentRow = record
    ? historyRow(
        { key, nightDate: parsed.nightDate, record },
        true,
        analysis.closed,
      )
    : null;

  return {
    key,
    generatedAtLabel: formatClock(now),
    tenantName,
    tenantUrl: night?.tenantUrl ?? null,
    instanceName: instance.name,
    colorHex: instanceColor(instance.hue),
    isTest: tests.has(instance.id),
    dateLabel: formatLongDay(nightDateToDate(parsed.nightDate)),
    timeLabel: night?.timeLabel ?? null,
    locationName: night?.locationName ?? null,
    state,
    closed: analysis.closed,
    startsInLabel: live?.startsInLabel ?? null,
    autoRefresh: shouldAutoRefresh(state, analysis.closed, startsAt, now),
    fromStore,
    warning,
    record,
    highlights: record ? describeHighlights(nightHighlights(record)) : null,
    projection: analysis.projection
      ? describeProjection(analysis.projection)
      : null,
    last10Minutes: live?.metrics?.last10Minutes ?? 0,
    previous10Minutes: live?.metrics?.previous10Minutes ?? 0,
    curve:
      record && record.entriesPerMinute.length > 0
        ? curveBuckets(record, startsAt, endsAt, now)
        : null,
    pace,
    events: live?.events ?? [],
    emptyEvents: live?.emptyEvents ?? 0,
    eventCount: night?.eventCount ?? stored?.eventCount ?? 0,
    history: [
      ...(currentRow ? [currentRow] : []),
      ...history.map((row) => historyRow(row, false)),
    ],
    feed,
  };
}
