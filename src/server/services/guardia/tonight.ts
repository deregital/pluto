import { and, asc, eq, gte, lte } from "drizzle-orm";

import {
  evaluateAgenda,
  evaluateInstance,
  evaluateNight,
  type Finding,
  looksLikeNaturalEnd,
  STALE_AGENDA_MINUTES,
} from "@/lib/guardia-rules";
import {
  describeProjection,
  type ProjectionView,
} from "@/lib/guardia-labels";
import {
  buildNightRecord,
  doorOpenedAt,
  entriesInLast,
  type NightProjection,
  type NightRecord,
  projectNight,
} from "@/lib/night-record";
import { hasSuspiciousEnd, MAX_NIGHT_HOURS, nightEnd } from "@/lib/nights";
import {
  formatAgo,
  formatClock,
  formatDay,
  formatIn,
  formatTime,
  nightDateKey,
} from "@/lib/time";
import { getDb } from "@/server/db";
import { agendaEvents, instances, tenants } from "@/server/db/schema";
import {
  type FeedItem,
  getFeed,
  recordFindings,
  resolveAlertsOfOtherNights,
} from "@/server/services/guardia/alerts";
import type { NightMetrics } from "@/server/services/guardia/instance-api";
import { instanceColor } from "@/lib/instance-colors";
import { getTestInstanceIds } from "@/server/services/guardia/instance-settings";
import {
  fetchMetricsFor,
  metricsKey,
} from "@/server/services/guardia/metrics-fetch";
import {
  getHistoryFor,
  getStoredNights,
  historyId,
  nightHref,
  nightKey,
  saveNights,
  type StoredNight,
} from "@/server/services/guardia/nights-store";
import {
  finishRun,
  getRunStatus,
  runFailure,
  startRun,
} from "@/server/services/guardia/runs";
import { sendRoundToWhatsapp } from "@/server/services/guardia/whatsapp";
import {
  evaluateSystemLayer,
  systemNightsFrom,
} from "@/server/services/guardia/system-layer";

export { formatAgo };

/**
 * El tablero de la guardia: las noches de la agenda que empiezan en las
 * próximas 18 horas o terminaron hace menos de 2, con sus métricas en vivo, su
 * proyección contra las noches anteriores y los avisos. Mirarlo no cambia
 * nada: guardar cada noche y evaluar las reglas lo hace sólo la vuelta de
 * control (`runControlRound`), de a una por vez. Todo llega formateado (hora
 * de Argentina) para que el navegador no tenga que calcular nada con su
 * propia zona horaria.
 */

const HOURS_AHEAD = 18;
const HOURS_AFTER_END = 2;
const MAX_BARS = 36;
/** Una noche cierra con 30 minutos sin ingresos (ver `isNightClosed`). */
const CLOSE_AFTER_QUIET_MINUTES = 30;
/** Con la puerta abierta, dos horas sin ingresos cierran la noche igual. */
const CLOSE_ANYWAY_AFTER_QUIET_MINUTES = 120;
/** Una noche cerrada se ve en el tablero hasta 2 horas después de su último ingreso. */
const HOURS_SHOWN_AFTER_LAST_ENTRY = 2;
const MINUTE = 60_000;

export type NightState = "live" | "upcoming" | "ended";

export type NightSummary = {
  valid: number;
  entered: number;
  pending: number;
  percent: number;
  last10Minutes: number;
  /** Los 10 minutos anteriores a esos, para ver si sube o baja. */
  previous10Minutes: number;
  lastEntryLabel: string;
  organizers: { valid: number; entered: number };
  unpaid: number;
  scannedOutsideWindow: number;
  sold: number;
  raised: number;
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
  href: string;
  instanceId: string;
  tenantSlug: string | null;
  /** "2026-11-27". */
  nightDate: string;
  tenantName: string;
  tenantUrl: string;
  instanceName: string;
  timeLabel: string;
  startsAt: string;
  endsAt: string;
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
  failedEvents: number;
  goneEvents: string[];
  suspiciousEnds: string[];
  /** Suma de los eventos con métricas; null si ninguno respondió. */
  metrics: NightSummary | null;
  record: NightRecord | null;
};

/** Lo que llega al navegador de cada noche. */
export type BoardNight = Omit<TonightNight, "record"> & {
  colorHex: string;
  isTest: boolean;
  closed: boolean;
  projection: ProjectionView | null;
};

export type BoardInstance = {
  id: string;
  name: string;
  versionLabel: string;
  lastSyncLabel: string;
  error: string | null;
  colorHex: string;
  isTest: boolean;
};

export type TonightBoard = {
  generatedAtLabel: string;
  showTests: boolean;
  agenda: {
    /** Cuándo se leyó bien por última vez ("hace 3 min"). */
    lastRunLabel: string | null;
    /** No se lee bien hace más de `STALE_AGENDA_MINUTES`. */
    stale: boolean;
    failures: { name: string; error: string }[];
  };
  /** La vuelta de control: guarda las noches y abre o cierra los avisos. */
  round: {
    lastRunLabel: string | null;
    /** Hace rato que no corre: los avisos del tablero pueden estar viejos. */
    stale: boolean;
  };
  totals: {
    live: number;
    entered: number;
    pending: number;
    last10Minutes: number;
  };
  nights: BoardNight[];
  feed: FeedItem[];
  instances: BoardInstance[];
};

function sameArgentinaDay(a: Date, b: Date) {
  return formatDay(a) === formatDay(b);
}

export function nightTimeLabel(startsAt: Date, endsAt: Date, now: Date) {
  const range = `${formatTime(startsAt)} a ${formatTime(endsAt)}`;
  return sameArgentinaDay(startsAt, now)
    ? range
    : `${formatDay(startsAt)}, ${range}`;
}

export function nightState(startsAt: Date, endsAt: Date, now: Date): NightState {
  if (now < startsAt) return "upcoming";
  if (now > endsAt) return "ended";
  return "live";
}

/**
 * Cerrada, como en la guardia de antes: media hora sin ingresos, siempre que
 * el corte parezca el final de la noche (`looksLikeNaturalEnd`). Si no lo
 * parece (la puerta trabada), cierra igual con dos horas sin ingresos. Pasada
 * la hora de fin, alcanza con media hora sin ingresos, haya entrado alguien o
 * no. Los escaneos de prueba de la tarde no cuentan: la puerta tiene que haber
 * abierto cerca de la hora de inicio.
 */
export function isNightClosed({
  startsAt,
  endsAt,
  record,
  projection = null,
  now,
}: {
  startsAt: Date;
  endsAt: Date;
  record: Pick<NightRecord, "lastEntryAt" | "tickets" | "entriesPerMinute"> | null;
  projection?: NightProjection | null;
  now: Date;
}) {
  const lastEntry = record?.lastEntryAt ? new Date(record.lastEntryAt) : null;
  const quietSince = Math.max(endsAt.getTime(), lastEntry?.getTime() ?? 0);
  if (
    now.getTime() > endsAt.getTime() &&
    now.getTime() - quietSince >= CLOSE_AFTER_QUIET_MINUTES * MINUTE
  ) {
    return true;
  }

  if (!record || !lastEntry || now < startsAt) return false;
  const opened = doorOpenedAt(record.entriesPerMinute, record.tickets.valid);
  if (!opened || opened.getTime() < startsAt.getTime() - 60 * MINUTE) {
    return false;
  }
  const quiet = (now.getTime() - lastEntry.getTime()) / MINUTE;
  if (quiet >= CLOSE_ANYWAY_AFTER_QUIET_MINUTES) return true;
  return (
    quiet >= CLOSE_AFTER_QUIET_MINUTES &&
    looksLikeNaturalEnd(record, projection, lastEntry)
  );
}

/** Ingresos agrupados en barras de 5, 10, 15… minutos, como mucho MAX_BARS. */
export function entryBars(
  entriesPerMinute: NightMetrics["entriesPerMinute"],
  startsAt: Date,
  endsAt: Date,
  now: Date,
  maxBars = MAX_BARS,
) {
  const firstEntry = entriesPerMinute[0]
    ? new Date(entriesPerMinute[0].minute)
    : null;
  const start = new Date(
    Math.max(
      startsAt.getTime() - 60 * MINUTE,
      Math.min(startsAt.getTime(), firstEntry?.getTime() ?? startsAt.getTime()),
    ),
  );
  const end = new Date(
    Math.min(now.getTime(), endsAt.getTime() + 2 * 3_600_000),
  );
  const totalMinutes = Math.max(0, (end.getTime() - start.getTime()) / MINUTE);
  const bucketMinutes = Math.max(5, Math.ceil(totalMinutes / maxBars / 5) * 5);
  const count = Math.max(1, Math.ceil(totalMinutes / bucketMinutes));

  const bars = Array.from({ length: count }, (_, index) => {
    const bucketStart = new Date(start.getTime() + index * bucketMinutes * MINUTE);
    return { label: formatTime(bucketStart), entries: 0 };
  });
  for (const { minute, entries } of entriesPerMinute) {
    const index = Math.floor(
      (new Date(minute).getTime() - start.getTime()) / (bucketMinutes * MINUTE),
    );
    if (index >= 0 && index < bars.length) bars[index].entries += entries;
  }
  return { bars, bucketMinutes, start };
}

export function summarize(
  record: NightRecord,
  startsAt: Date,
  endsAt: Date,
  now: Date,
): NightSummary {
  const { valid, entered, pending, scannedOutsideWindow, sold } =
    record.tickets;
  const curve = record.entriesPerMinute;
  const last10Minutes = entriesInLast(curve, now, 10);
  const { bars, bucketMinutes } = entryBars(curve, startsAt, endsAt, now);
  return {
    valid,
    entered,
    pending,
    percent: valid > 0 ? Math.round((entered / valid) * 100) : 0,
    last10Minutes,
    previous10Minutes: entriesInLast(curve, now, 20) - last10Minutes,
    lastEntryLabel: record.lastEntryAt
      ? formatAgo(new Date(record.lastEntryAt), now)
      : "todavía nadie",
    organizers: record.organizers,
    unpaid: record.unpaid,
    scannedOutsideWindow,
    sold,
    raised: record.raised,
    bars,
    bucketMinutes,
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

export type NightRow = {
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

/** Agrupa filas de la agenda en noches: productora + fecha de la noche. */
export function groupIntoNights<
  Row extends {
    event: { startsAt: Date };
    tenant: { slug: string | null };
    instance: { id: string };
  },
>(rows: Row[]) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = nightKey(
      row.instance.id,
      row.tenant.slug,
      nightDateKey(row.event.startsAt),
    );
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return groups;
}

/** El fin de una noche: el del evento que termina último, con el fin acotado. */
function groupEnd(group: { event: { startsAt: Date; endsAt: Date } }[]) {
  return Math.max(
    ...group.map((row) =>
      nightEnd(row.event.startsAt, row.event.endsAt).getTime(),
    ),
  );
}

/**
 * Las filas de las noches que entran en el tablero: las que empiezan en las
 * próximas HOURS_AHEAD horas o terminaron hace menos de HOURS_AFTER_END. Se
 * decide por noche y no por evento: un evento que terminó temprano sigue
 * sumando mientras su noche siga en pie, así la noche guardada queda entera.
 */
export function rowsOfBoardNights<
  Row extends {
    event: { startsAt: Date; endsAt: Date };
    tenant: { slug: string | null };
    instance: { id: string };
  },
>(rows: Row[], now: Date) {
  const shownSince = now.getTime() - HOURS_AFTER_END * 3_600_000;
  const shownUntil = now.getTime() + HOURS_AHEAD * 3_600_000;
  return [...groupIntoNights(rows).values()]
    .filter(
      (group) =>
        Math.min(...group.map((row) => row.event.startsAt.getTime())) <=
          shownUntil && groupEnd(group) >= shownSince,
    )
    .flat();
}

/**
 * Lo que hay que pedirle a la base para armar el tablero: los eventos que
 * pueden ser de una noche del tablero. Se filtra por el comienzo (el fin
 * cargado puede estar mal) y con margen, porque una noche dura hasta
 * MAX_NIGHT_HOURS y sus eventos pueden empezar a cualquier hora de su día.
 */
export function boardQueryRange(now: Date) {
  return {
    startsFrom: new Date(
      now.getTime() - (2 * MAX_NIGHT_HOURS + HOURS_AFTER_END) * 3_600_000,
    ),
    startsTo: new Date(
      now.getTime() + (HOURS_AHEAD + MAX_NIGHT_HOURS) * 3_600_000,
    ),
  };
}

/** Una noche cerrada hace rato: ya no se muestra ni se le pregunta nada. */
export function isDoneOnBoard(
  stored: Pick<StoredNight, "closedAt" | "record"> | undefined,
  now: Date,
) {
  const lastEntry = stored?.record.lastEntryAt;
  return Boolean(
    stored?.closedAt &&
      lastEntry &&
      now.getTime() - new Date(lastEntry).getTime() >=
        HOURS_SHOWN_AFTER_LAST_ENTRY * 3_600_000,
  );
}

/**
 * Agrupa los eventos en noches (productora + fecha de la noche) y suma sus
 * métricas. Una noche de Egresas son varias escuelas; la guardia la ve entera.
 */
export function buildNights(
  rows: NightRow[],
  now: Date,
  options: { keepEnded?: boolean } = {},
): TonightNight[] {
  // Por noche y con el fin acotado: una noche que "termina en enero" no sigue
  // apareciendo, y un evento que terminó antes no se cae de su noche.
  const visible = options.keepEnded ? rows : rowsOfBoardNights(rows, now);

  const nights = [...groupIntoNights(visible).entries()].map(
    ([key, group]) => {
      const startsAt = new Date(
        Math.min(...group.map((row) => row.event.startsAt.getTime())),
      );
      const endsAt = new Date(groupEnd(group));
      const state = nightState(startsAt, endsAt, now);
      const locations = new Set(group.map((row) => row.event.locationName));

      const labels = shortEventNames(group.map((row) => row.event.name));
      const events: TonightEvent[] = group.map(
        ({ event, tenant, metrics }, index) => {
          // Un evento que salió de la agenda (borrado o mudado a otra fecha)
          // ya no suma en esta noche: se avisa aparte.
          const gone = event.goneAt !== null;
          const ok =
            !gone && metrics && typeof metrics !== "string" ? metrics : null;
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
            error:
              ok || gone
                ? null
                : typeof metrics === "string"
                  ? metrics
                  : "Sin métricas.",
            gone,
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

      const counted = group
        .map((row, index) => ({ row, label: labels[index] }))
        .filter(({ row }) => row.event.goneAt === null);
      const record = counted.some(
        ({ row }) => row.metrics && typeof row.metrics !== "string",
      )
        ? buildNightRecord(
            counted.map(({ row, label }) => ({
              eventId: row.event.eventId,
              name: label,
              metrics:
                row.metrics && typeof row.metrics !== "string"
                  ? row.metrics
                  : null,
            })),
            now.toISOString(),
          )
        : null;

      const night: TonightNight = {
        key,
        href: nightHref(key),
        instanceId: group[0].instance.id,
        tenantSlug: group[0].tenant.slug,
        nightDate: nightDateKey(startsAt),
        tenantName: group[0].tenant.name,
        tenantUrl: group[0].tenant.url,
        instanceName: group[0].instance.name,
        timeLabel: nightTimeLabel(startsAt, endsAt, now),
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        locationName: locations.size === 1 ? ([...locations][0] ?? null) : null,
        state,
        startsInLabel: state === "upcoming" ? formatIn(startsAt, now) : null,
        events: listed,
        emptyEvents: events.length - listed.length,
        eventCount: events.length,
        failedEvents: events.filter((item) => item.error !== null).length,
        goneEvents: events.filter((item) => item.gone).map((item) => item.label),
        suspiciousEnds: events
          .filter((item) => item.endWarning)
          .map((item) => item.label),
        metrics: record ? summarize(record, startsAt, endsAt, now) : null,
        record,
      };
      return { startsAt, night };
    },
  );

  return nights
    .sort(
      (a, b) =>
        a.startsAt.getTime() - b.startsAt.getTime() ||
        a.night.tenantName.localeCompare(b.night.tenantName),
    )
    .map(({ night }) => night);
}

/** Lo que suele tardar en abrir la puerta desde la hora de inicio. */
export function typicalOpenDelay(history: StoredNight[]) {
  const delays = history
    .map((row) => {
      const opened = doorOpenedAt(
        row.record.entriesPerMinute,
        row.record.tickets.valid,
      );
      return opened ? (opened.getTime() - row.startsAt.getTime()) / MINUTE : null;
    })
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b);
  return delays.length > 0 ? delays[Math.floor(delays.length / 2)] : null;
}

/**
 * Las cuentas de la noche que salen de sus noches anteriores: proyección,
 * demora de la puerta y si ya cerró. Las usan el tablero y la página de la
 * noche.
 */
export function analyzeNight(
  night: TonightNight,
  history: StoredNight[],
  now: Date,
) {
  // La proyección dice si el corte de la puerta es el final de la noche.
  const projection =
    night.record && night.state !== "ended"
      ? projectNight(
          night.record,
          history.map((row) => row.record),
          now,
        )
      : null;
  const closed =
    night.record !== null &&
    isNightClosed({
      startsAt: new Date(night.startsAt),
      endsAt: new Date(night.endsAt),
      record: night.record,
      projection,
      now,
    });
  return {
    closed,
    projection: closed ? null : projection,
    typicalOpenDelayMinutes: typicalOpenDelay(history),
  };
}

/** Cerrada, la noche ya no está en curso aunque falte para su hora de fin. */
export function stateAfterAnalysis(
  night: Pick<TonightNight, "state">,
  analysis: { closed: boolean },
): NightState {
  return analysis.closed ? "ended" : night.state;
}

/**
 * Si una noche que había cerrado volvió a tener ingresos: cuándo había
 * cerrado y cuántos entraron desde lo guardado.
 */
export function reopenedSince(
  stored: Pick<StoredNight, "closedAt" | "record"> | undefined,
  night: Pick<TonightNight, "record">,
  analysis: { closed: boolean },
) {
  if (!stored?.closedAt || analysis.closed || !night.record) return null;
  const more = night.record.tickets.entered - stored.record.tickets.entered;
  return more > 0 ? { closedAt: stored.closedAt, more } : null;
}

export function findingsForNight(
  night: TonightNight,
  analysis: ReturnType<typeof analyzeNight>,
  now: Date,
  reopened: { closedAt: Date; more: number } | null = null,
) {
  return evaluateNight(
    {
      key: night.key,
      instanceId: night.instanceId,
      tenantName: night.tenantName,
      state: stateAfterAnalysis(night, analysis),
      startsAt: new Date(night.startsAt),
      endsAt: new Date(night.endsAt),
      eventCount: night.eventCount,
      failedEvents: night.failedEvents,
      goneEvents: night.goneEvents,
      suspiciousEnds: night.suspiciousEnds,
      record: night.record,
      projection: analysis.projection,
      typicalOpenDelayMinutes: analysis.typicalOpenDelayMinutes,
      closed: analysis.closed,
      reopened,
    },
    now,
  );
}

/** La vuelta de control corre cada 2 minutos: 3 sin correr ya es un problema. */
const STALE_ROUND_MINUTES = 6;

function isOlderThan(date: Date | null, now: Date, minutes: number) {
  return !date || now.getTime() - date.getTime() >= minutes * 60_000;
}

/**
 * Una vuelta de control: arma el tablero con las métricas en vivo, guarda cada
 * noche y evalúa las reglas. Si ya hay otra corriendo (un schedule que se
 * atrasó, dos disparos juntos), no hace nada: así una vuelta vieja nunca pisa
 * lo que guardó una más nueva ni vuelve a abrir un aviso que ya se cerró.
 */
export async function runControlRound(now = new Date()) {
  const runId = await startRun("vuelta", now);
  if (runId === null) return { skipped: true as const, board: null };
  try {
    const board = await getTonightBoard(now, {
      showTests: true,
      persist: true,
    });
    // Con la vuelta todavía tomada, así dos vueltas no mandan lo mismo. Nunca
    // tira y tiene su tiempo máximo (ver `whatsapp.ts`).
    await sendRoundToWhatsapp(board, now);
    await finishRun(runId, {
      eventsSeen: board.nights.reduce(
        (total, night) => total + night.eventCount,
        0,
      ),
    });
    return { skipped: false as const, board };
  } catch (error) {
    await finishRun(runId, { failures: [runFailure("Pluto", error)] }).catch(
      (finishError) =>
        console.error("[guardia/vuelta] Unable to close the run", {
          error: finishError,
        }),
    );
    throw error;
  }
}

/**
 * El tablero. Sin `persist` sólo lee: es lo que ve quien lo mira. Con
 * `persist` también guarda las noches y los avisos, y eso lo hace sólo
 * `runControlRound`, que se asegura de que no haya dos vueltas a la vez.
 */
export async function getTonightBoard(
  now = new Date(),
  options: { showTests?: boolean; persist?: boolean } = {},
): Promise<TonightBoard> {
  const showTests = options.showTests ?? false;
  const db = getDb();
  const { startsFrom, startsTo } = boardQueryRange(now);

  const [candidates, runs, instanceRows] = await Promise.all([
    db
      .select({ event: agendaEvents, tenant: tenants, instance: instances })
      .from(agendaEvents)
      .innerJoin(tenants, eq(tenants.id, agendaEvents.tenantId))
      .innerJoin(instances, eq(instances.id, tenants.instanceId))
      .where(
        and(
          gte(agendaEvents.startsAt, startsFrom),
          lte(agendaEvents.startsAt, startsTo),
        ),
      )
      .orderBy(asc(agendaEvents.startsAt), asc(agendaEvents.name)),
    getRunStatus(),
    // Las que la agenda tocó en el último día: una que salió de Vercel deja de verse.
    db
      .select()
      .from(instances)
      .where(gte(instances.updatedAt, new Date(now.getTime() - 24 * 3_600_000)))
      .orderBy(asc(instances.name)),
  ]);

  // Sólo los eventos de las noches del tablero, y no los que salieron de la
  // agenda: a las instalaciones no se les pregunta de más. Una noche que ya
  // cerró sale del tablero 2 horas después de su último ingreso; si después
  // entra alguien, lo levanta la relectura del historial.
  const boardRows = rowsOfBoardNights(candidates, now);
  const stored = await getStoredNights([
    ...groupIntoNights(boardRows).keys(),
  ]).catch((error) => {
    console.error("[guardia/tonight] Unable to read the saved nights", {
      error,
    });
    return new Map<string, StoredNight>();
  });
  const rows = [...groupIntoNights(boardRows).entries()]
    .filter(([key]) => !isDoneOnBoard(stored.get(key), now))
    .flatMap(([, group]) => group);
  const metricsByKey = await fetchMetricsFor(
    rows
      .filter((row) => row.event.goneAt === null)
      .map((row) => ({
        instanceId: row.instance.id,
        baseUrl: row.instance.baseUrl,
        tenantSlug: row.tenant.slug,
        eventId: row.event.eventId,
      })),
  );

  const nights = buildNights(
    rows.map((row) => ({
      ...row,
      metrics: metricsByKey.get(
        metricsKey(row.instance.id, row.tenant.slug, row.event.eventId),
      ),
    })),
    now,
  );

  const hues = new Map(
    [...instanceRows, ...rows.map((row) => row.instance)].map((row) => [
      row.id,
      row.hue,
    ]),
  );
  const [tests, history] = await Promise.all([
    getTestInstanceIds(),
    getHistoryFor(
      nights,
      nights.map((night) => night.nightDate).sort().at(-1) ?? "9999-12-31",
    ),
  ]);

  const analyzed = nights.map((night) => {
    const past = (
      history.get(historyId(night.instanceId, night.tenantSlug)) ?? []
    ).filter((row) => row.nightDate < night.nightDate);
    return { night, analysis: analyzeNight(night, past, now) };
  });

  // La vuelta de control: guardar cada noche y evaluar las reglas. Si falla, la
  // vuelta queda como fallida; el tablero de quien mira no escribe nada.
  if (options.persist) {
    // La capa de sistema (PostHog) corre mientras se guardan las noches.
    const system = evaluateSystemLayer(
      systemNightsFrom(
        analyzed.map(({ night, analysis }) => ({
          night,
          state: stateAfterAnalysis(night, analysis),
        })),
        rows,
        tests,
      ),
      now,
    );
    await saveNights(
      analyzed.flatMap(({ night, analysis }) =>
        night.record
          ? [
              {
                key: night.key,
                instanceId: night.instanceId,
                tenantSlug: night.tenantSlug,
                tenantName: night.tenantName,
                nightDate: night.nightDate,
                startsAt: new Date(night.startsAt),
                endsAt: new Date(night.endsAt),
                eventCount: night.eventCount,
                record: night.record,
                closed: analysis.closed,
              },
            ]
          : [],
      ),
      now,
    );
    const findings: Finding[] = [];
    const evaluated: string[] = [];
    for (const { night, analysis } of analyzed) {
      const result = findingsForNight(
        night,
        analysis,
        now,
        reopenedSince(stored.get(night.key), night, analysis),
      );
      findings.push(...result.findings);
      evaluated.push(...result.evaluated);
    }
    for (const row of instanceRows) {
      const result = evaluateInstance(row);
      findings.push(...result.findings);
      evaluated.push(...result.evaluated);
    }
    const agenda = evaluateAgenda(
      runs.agendaOkAt,
      now,
      analyzed.filter(
        ({ night, analysis }) =>
          stateAfterAnalysis(night, analysis) === "live" &&
          !tests.has(night.instanceId),
      ).length,
    );
    findings.push(...agenda.findings);
    evaluated.push(...agenda.evaluated);
    const systemResult = await system;
    findings.push(...systemResult.findings);
    evaluated.push(...systemResult.evaluated);
    await recordFindings(findings, evaluated, now);
    await resolveAlertsOfOtherNights(
      nights.map((night) => night.key),
      now,
    );
  }

  const feed = await getFeed(now).catch((error) => {
    console.error("[guardia/tonight] Unable to read the feed", { error });
    return [] as FeedItem[];
  });

  const isTest = (id: string | null) => id !== null && tests.has(id);
  const boardNights: BoardNight[] = analyzed.map(({ night, analysis }) => {
    // El resumen entero (con la curva) no viaja al navegador.
    const rest: Partial<TonightNight> = { ...night };
    delete rest.record;
    return {
      ...(rest as Omit<TonightNight, "record">),
      state: stateAfterAnalysis(night, analysis),
      colorHex: instanceColor(hues.get(night.instanceId)),
      isTest: isTest(night.instanceId),
      closed: analysis.closed,
      projection: analysis.projection
        ? describeProjection(analysis.projection)
        : null,
    };
  });

  // Las de prueba nunca suman; se ven sólo si se pide.
  const counted = boardNights.filter((night) => !night.isTest);
  const live = counted.filter((night) => night.state === "live");
  const visibleFeed = feed.filter(
    (item) => showTests || !isTest(item.instanceId),
  );

  return {
    generatedAtLabel: formatClock(now),
    showTests,
    agenda: {
      lastRunLabel: runs.agendaOkAt ? formatAgo(runs.agendaOkAt, now) : null,
      stale: isOlderThan(runs.agendaOkAt, now, STALE_AGENDA_MINUTES),
      failures: (runs.agendaLatest?.failures ?? [])
        .filter((failure) => showTests || !isTest(failure.instanceId))
        .map(({ name, error }) => ({ name, error })),
    },
    round: {
      lastRunLabel: runs.vueltaAt ? formatAgo(runs.vueltaAt, now) : null,
      stale: isOlderThan(runs.vueltaAt, now, STALE_ROUND_MINUTES),
    },
    totals: {
      live: live.length,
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
    nights: boardNights.filter((night) => showTests || !night.isTest),
    feed: visibleFeed,
    instances: instanceRows
      .filter((row) => showTests || !isTest(row.id))
      .map((row) => ({
        id: row.id,
        name: row.name,
        versionLabel: versionLabel(row),
        lastSyncLabel: formatAgo(row.lastSyncedAt, now),
        error: row.lastError,
        colorHex: instanceColor(row.hue),
        isTest: isTest(row.id),
      })),
  };
}
