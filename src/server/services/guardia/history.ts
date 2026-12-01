import { and, eq, isNotNull, ne, sql } from "drizzle-orm";

import { buildNightRecord } from "@/lib/night-record";
import { nightEnd } from "@/lib/nights";
import { isoDate, nightDateKey } from "@/lib/time";
import { mapWithConcurrency } from "@/lib/utils";
import { getDb } from "@/server/db";
import { instances, syncRuns, type SyncFailure } from "@/server/db/schema";
import { storeTenantEvents } from "@/server/services/guardia/agenda-sync";
import {
  fetchInstanceAgenda,
  InstanceApiError,
} from "@/server/services/guardia/instance-api";
import {
  fetchMetricsFor,
  metricsKey,
} from "@/server/services/guardia/metrics-fetch";
import {
  getStoredNights,
  nightKey,
  type NightToSave,
  saveNights,
} from "@/server/services/guardia/nights-store";
import { shortEventNames } from "@/server/services/guardia/tonight";

/**
 * El historial: las noches anteriores de cada productora, con sus números
 * finales, para comparar la de hoy y proyectar. Se lee una vez por día (y la
 * primera vez que aparece una instalación). Las noches de los últimos días se
 * vuelven a leer por si subieron escaneos tarde.
 */

const HISTORY_DAYS = 90;
const REFRESH_RECENT_DAYS = 3;
const STALE_AFTER_HOURS = 20;

export type HistorySyncSummary = {
  instancesOk: number;
  instancesFailed: number;
  nightsSaved: number;
};

export async function syncHistory(
  now = new Date(),
  options: { onlyMissing?: boolean; force?: boolean } = {},
): Promise<HistorySyncSummary> {
  const db = getDb();
  const rows = await db
    .select()
    .from(instances)
    .where(and(ne(instances.baseUrl, ""), isNotNull(instances.lastSyncedAt)));

  const due = rows.filter((row) => {
    if (options.force) return true;
    if (!row.historySyncedAt) return true;
    if (options.onlyMissing) return false;
    return (
      now.getTime() - row.historySyncedAt.getTime() >
      STALE_AFTER_HOURS * 3_600_000
    );
  });
  if (due.length === 0) {
    return { instancesOk: 0, instancesFailed: 0, nightsSaved: 0 };
  }

  const [run] = await db
    .insert(syncRuns)
    .values({ kind: "history", startedAt: now })
    .returning({ id: syncRuns.id });

  const range = {
    from: new Date(now.getTime() - HISTORY_DAYS * 24 * 3_600_000),
    to: new Date(now.getTime() - 12 * 3_600_000),
  };
  const refreshSince = isoDate(
    new Date(now.getTime() - REFRESH_RECENT_DAYS * 24 * 3_600_000),
  );

  const results = await mapWithConcurrency(due, 2, async (instance) => {
    try {
      const agenda = await fetchInstanceAgenda(instance.baseUrl, range);
      await db.transaction(async (tx) => {
        for (const tenant of agenda.tenants) {
          await storeTenantEvents(tx, instance, tenant, now);
        }
      });

      const groups = new Map<
        string,
        {
          tenant: (typeof agenda.tenants)[number];
          events: (typeof agenda.tenants)[number]["events"];
        }
      >();
      for (const tenant of agenda.tenants) {
        for (const event of tenant.events) {
          const key = nightKey(
            instance.id,
            tenant.slug,
            nightDateKey(new Date(event.startingDate)),
          );
          const group = groups.get(key) ?? { tenant, events: [] };
          group.events.push(event);
          groups.set(key, group);
        }
      }

      const stored = await getStoredNights([...groups.keys()]);
      const pending = [...groups.entries()].filter(([key, group]) => {
        const ended = group.events.every(
          (event) =>
            nightEnd(
              new Date(event.startingDate),
              new Date(event.endingDate),
            ).getTime() <
            now.getTime() - 30 * 60_000,
        );
        if (!ended) return false;
        const row = stored.get(key);
        return !row?.closedAt || row.nightDate >= refreshSince;
      });

      const metrics = await fetchMetricsFor(
        pending.flatMap(([, group]) =>
          group.events.map((event) => ({
            instanceId: instance.id,
            baseUrl: instance.baseUrl,
            tenantSlug: group.tenant.slug,
            eventId: event.id,
          })),
        ),
        { concurrency: 1 },
      );

      const toSave: NightToSave[] = [];
      for (const [key, group] of pending) {
        const labels = shortEventNames(group.events.map((event) => event.name));
        const events = group.events.map((event, index) => {
          const result = metrics.get(
            metricsKey(instance.id, group.tenant.slug, event.id),
          );
          return {
            eventId: event.id,
            name: labels[index],
            metrics: result && typeof result !== "string" ? result : null,
          };
        });
        if (events.every((event) => event.metrics === null)) continue;
        const starts = group.events.map((event) =>
          new Date(event.startingDate).getTime(),
        );
        const ends = group.events.map((event) =>
          nightEnd(
            new Date(event.startingDate),
            new Date(event.endingDate),
          ).getTime(),
        );
        toSave.push({
          key,
          instanceId: instance.id,
          tenantSlug: group.tenant.slug,
          tenantName: group.tenant.name,
          nightDate: key.slice(-10),
          startsAt: new Date(Math.min(...starts)),
          endsAt: new Date(Math.max(...ends)),
          eventCount: group.events.length,
          record: buildNightRecord(events, now.toISOString()),
          closed: true,
        });
      }
      await saveNights(toSave, now);
      await db
        .update(instances)
        .set({ historySyncedAt: now })
        .where(eq(instances.id, instance.id));
      return { ok: true as const, nightsSaved: toSave.length };
    } catch (error) {
      const message =
        error instanceof InstanceApiError || error instanceof Error
          ? error.message
          : String(error);
      console.error("[guardia/history] Instance failed", {
        instance: instance.name,
        error: message,
      });
      return {
        ok: false as const,
        nightsSaved: 0,
        failure: {
          instanceId: instance.id,
          name: instance.name,
          error: message,
        } satisfies SyncFailure,
      };
    }
  });

  const summary = {
    instancesOk: results.filter((result) => result.ok).length,
    instancesFailed: results.filter((result) => !result.ok).length,
    nightsSaved: results.reduce((total, result) => total + result.nightsSaved, 0),
  };
  await db
    .update(syncRuns)
    .set({
      finishedAt: sql`now()`,
      instancesOk: summary.instancesOk,
      instancesFailed: summary.instancesFailed,
      eventsSeen: summary.nightsSaved,
      failures: results.flatMap((result) =>
        !result.ok ? [result.failure] : [],
      ),
    })
    .where(eq(syncRuns.id, run.id));

  return summary;
}
