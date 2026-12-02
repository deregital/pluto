import { inArray } from "drizzle-orm";

import { nightHighlights } from "@/lib/night-record";
import { nightEnd } from "@/lib/nights";
import { formatTime, nightDateKey } from "@/lib/time";
import { mapWithConcurrency } from "@/lib/utils";
import { getDb } from "@/server/db";
import { instances } from "@/server/db/schema";
import { readAgenda } from "@/server/services/guardia/agenda-sync";
import { instanceColor } from "@/lib/instance-colors";
import {
  getTestInstanceIds,
  isGuardiaDbConfigured,
} from "@/server/services/guardia/instance-settings";
import { getGuardiaInstances } from "@/server/services/guardia/instances";
import {
  fetchMetricsFor,
  metricsKey,
} from "@/server/services/guardia/metrics-fetch";
import {
  getStoredNights,
  nightHref,
  nightKey,
} from "@/server/services/guardia/nights-store";
import {
  buildNights,
  nightState,
  shortEventNames,
  type NightState,
} from "@/server/services/guardia/tonight";

/**
 * El calendario: todas las noches de todas las productoras de todas las
 * instalaciones en un rango de días. Lee la agenda en vivo de cada instalación
 * (en las de varias productoras, de todas) y sus totales; las noches que ya
 * cerraron salen de lo guardado, sin volver a preguntar.
 */

export type CalendarNight = {
  key: string;
  href: string;
  instanceId: string;
  instanceName: string;
  colorHex: string;
  isTest: boolean;
  tenantName: string;
  /** "2026-11-27". */
  nightDate: string;
  startsAt: string;
  /** "23:45". */
  timeLabel: string;
  locationName: string | null;
  eventCount: number;
  /** Los nombres de sus eventos, cortos. */
  eventNames: string[];
  state: NightState;
  stats: {
    valid: number;
    sold: number;
    entered: number;
    attendance: number | null;
    raised: number;
    peak15: number | null;
  } | null;
  statsError: string | null;
};

export type CalendarInstance = {
  id: string;
  name: string;
  colorHex: string;
  isTest: boolean;
};

export type CalendarFailure = { instanceName: string; message: string };

export async function getCalendarNights({
  firstDay,
  lastDay,
  includeTests,
  now = new Date(),
}: {
  /** "2026-11-01", el primer día que se ve. */
  firstDay: string;
  lastDay: string;
  includeTests: boolean;
  now?: Date;
}) {
  const guardiaInstances = (await getGuardiaInstances()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const tests = await getTestInstanceIds();
  const isTest = (id: string) => tests.has(id);
  const watched = guardiaInstances.filter(
    (instance) => includeTests || !isTest(instance.id),
  );

  const lastBaseUrl = new Map<string, string>();
  // El hue se lee de Vercel; si esta vez no vino, el que guardó la agenda.
  const hues = new Map(
    guardiaInstances.map((instance) => [instance.id, instance.hue]),
  );
  if (isGuardiaDbConfigured() && watched.length > 0) {
    const rows = await getDb()
      .select({ id: instances.id, baseUrl: instances.baseUrl, hue: instances.hue })
      .from(instances)
      .where(
        inArray(
          instances.id,
          watched.map((instance) => instance.id),
        ),
      );
    for (const row of rows) {
      if (row.baseUrl) lastBaseUrl.set(row.id, row.baseUrl);
      if (hues.get(row.id) === null) hues.set(row.id, row.hue);
    }
  }

  // Las noches cruzan la medianoche: se piden desde las 6 del primer día
  // hasta las 6 del día después del último.
  const range = {
    from: new Date(`${firstDay}T06:00:00-03:00`),
    to: new Date(
      new Date(`${lastDay}T06:00:00-03:00`).getTime() + 24 * 3_600_000 - 1,
    ),
  };

  const failures: CalendarFailure[] = [];
  const agendas = await mapWithConcurrency(watched, 4, async (instance) => {
    try {
      const { baseUrl, agenda } = await readAgenda(
        instance,
        lastBaseUrl.get(instance.id),
        range,
      );
      return { instance, baseUrl, agenda };
    } catch (error) {
      failures.push({
        instanceName: instance.name,
        message:
          error instanceof Error ? error.message : "No se pudo leer la agenda.",
      });
      return null;
    }
  });

  const rows = agendas.flatMap((result) =>
    result
      ? result.agenda.tenants.flatMap((tenant) =>
          tenant.events
            .map((event) => ({
              baseUrl: result.baseUrl,
              event: {
                eventId: event.id,
                slug: event.slug,
                name: event.name,
                startsAt: new Date(event.startingDate),
                endsAt: new Date(event.endingDate),
                locationName: event.locationName,
                goneAt: null,
              },
              tenant: { slug: tenant.slug, name: tenant.name, url: tenant.url },
              instance: { id: result.instance.id, name: result.instance.name },
            }))
            .filter((row) => {
              const day = nightDateKey(row.event.startsAt);
              return day >= firstDay && day <= lastDay;
            }),
        )
      : [],
  );

  // Las noches cerradas ya tienen sus números guardados.
  const keys = [
    ...new Set(
      rows.map((row) =>
        nightKey(row.instance.id, row.tenant.slug, nightDateKey(row.event.startsAt)),
      ),
    ),
  ];
  const stored = isGuardiaDbConfigured()
    ? await getStoredNights(keys).catch(() => new Map())
    : new Map();
  const live = rows.filter((row) => {
    const key = nightKey(
      row.instance.id,
      row.tenant.slug,
      nightDateKey(row.event.startsAt),
    );
    return !stored.get(key)?.closedAt;
  });
  const metrics = await fetchMetricsFor(
    live.map((row) => ({
      instanceId: row.instance.id,
      baseUrl: row.baseUrl,
      tenantSlug: row.tenant.slug,
      eventId: row.event.eventId,
    })),
  );

  const built = buildNights(
    rows.map((row) => ({
      ...row,
      metrics: metrics.get(
        metricsKey(row.instance.id, row.tenant.slug, row.event.eventId),
      ),
    })),
    now,
    { keepEnded: true },
  );

  const nights: CalendarNight[] = built.map((night) => {
    const saved = stored.get(night.key);
    const record = saved?.closedAt ? saved.record : night.record;
    const startsAt = new Date(night.startsAt);
    const highlights = record ? nightHighlights(record) : null;
    const group = rows.filter(
      (row) =>
        row.instance.id === night.instanceId &&
        row.tenant.slug === night.tenantSlug &&
        nightDateKey(row.event.startsAt) === night.nightDate,
    );
    const endsAt = new Date(
      Math.max(
        ...group.map((row) =>
          nightEnd(row.event.startsAt, row.event.endsAt).getTime(),
        ),
      ),
    );
    return {
      key: night.key,
      href: nightHref(night.key),
      instanceId: night.instanceId,
      instanceName: night.instanceName,
      colorHex: instanceColor(hues.get(night.instanceId)),
      isTest: isTest(night.instanceId),
      tenantName: night.tenantName,
      nightDate: night.nightDate,
      startsAt: night.startsAt,
      timeLabel: formatTime(startsAt),
      locationName: night.locationName,
      eventCount: night.eventCount,
      eventNames: shortEventNames(group.map((row) => row.event.name)),
      // Si la guardia ya la cerró (la puerta cortó), no sigue "en curso".
      state: saved?.closedAt ? "ended" : nightState(startsAt, endsAt, now),
      stats: record
        ? {
            valid: record.tickets.valid,
            sold: record.tickets.sold,
            entered: record.tickets.entered,
            attendance: highlights?.attendance ?? null,
            raised: record.raised,
            peak15: highlights?.peak15?.entries ?? null,
          }
        : null,
      statsError: record
        ? null
        : (night.events.find((event) => event.error)?.error ??
          "Sin métricas."),
    };
  });

  const legend: CalendarInstance[] = guardiaInstances
    .filter((instance) => includeTests || !isTest(instance.id))
    .map((instance) => ({
      id: instance.id,
      name: instance.name,
      colorHex: instanceColor(hues.get(instance.id)),
      isTest: isTest(instance.id),
    }));

  return { nights, failures, instances: legend };
}
