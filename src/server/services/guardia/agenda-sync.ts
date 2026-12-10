import { and, eq, gte, inArray, isNull, lt, lte } from "drizzle-orm";

import type { Finding } from "@/lib/guardia-rules";
import { nightEnd } from "@/lib/nights";
import { formatDay, formatTime, nightDateKey } from "@/lib/time";
import { mapWithConcurrency } from "@/lib/utils";
import { getDb, type PlutoDb } from "@/server/db";
import {
  agendaEvents,
  instances,
  tenants,
  type SyncFailure,
} from "@/server/db/schema";
import { recordFindings } from "@/server/services/guardia/alerts";
import {
  finishRun,
  runFailure,
  startRun,
} from "@/server/services/guardia/runs";
import {
  fetchInstanceAgenda,
  InstanceApiError,
  type InstanceAgenda,
} from "@/server/services/guardia/instance-api";
import {
  getGuardiaInstances,
  type GuardiaInstance,
} from "@/server/services/guardia/instances";
import { nightKey } from "@/server/services/guardia/nights-store";

/** La agenda mira de 12 horas atrás a 36 horas adelante. */
export const AGENDA_HOURS_BACK = 12;
export const AGENDA_HOURS_AHEAD = 36;
const INSTANCE_CONCURRENCY = 4;

export function agendaWindow(now: Date) {
  return {
    from: new Date(now.getTime() - AGENDA_HOURS_BACK * 3_600_000),
    to: new Date(now.getTime() + AGENDA_HOURS_AHEAD * 3_600_000),
  };
}

function errorMessage(error: unknown) {
  if (error instanceof InstanceApiError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

/** Prueba los dominios de la instalación, empezando por el que anduvo la última vez. */
export async function readAgenda(
  instance: Pick<GuardiaInstance, "candidates">,
  lastBaseUrl: string | undefined,
  window: { from: Date; to: Date },
) {
  const candidates = [
    ...new Set([lastBaseUrl, ...instance.candidates].filter(Boolean)),
  ] as string[];
  if (candidates.length === 0) {
    throw new Error("No tiene un dominio de producción verificado.");
  }

  let lastError: unknown;
  for (const baseUrl of candidates) {
    try {
      return { baseUrl, agenda: await fetchInstanceAgenda(baseUrl, window) };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

type Tx = Parameters<Parameters<PlutoDb["transaction"]>[0]>[0];
type AgendaTenant = InstanceAgenda["tenants"][number];
type AgendaEvent = AgendaTenant["events"][number];


/** "23:30 (era 23:00)", con el día sólo si cambió. */
function moved(after: Date, before: Date) {
  return formatDay(after) === formatDay(before)
    ? `${formatTime(after)} (era ${formatTime(before)})`
    : `${formatDay(after)} ${formatTime(after)} (era ${formatDay(before)} ${formatTime(before)})`;
}

function describeEventChange(
  before: typeof agendaEvents.$inferSelect,
  after: AgendaEvent,
) {
  const changes: string[] = [];
  const startsAt = new Date(after.startingDate);
  const endsAt = new Date(after.endingDate);
  if (before.startsAt.getTime() !== startsAt.getTime()) {
    changes.push(`empieza ${moved(startsAt, before.startsAt)}`);
  }
  if (before.endsAt.getTime() !== endsAt.getTime()) {
    changes.push(`termina ${moved(endsAt, before.endsAt)}`);
  }
  if (before.name !== after.name) {
    changes.push(`nombre "${after.name}"`);
  }
  if ((before.locationName ?? "") !== (after.locationName ?? "")) {
    changes.push(`lugar ${after.locationName ?? "sin lugar"}`);
  }
  if (before.isActive !== after.isActive) {
    changes.push(after.isActive ? "publicado" : "despublicado");
  }
  return changes;
}

/** La noche está por empezar, en curso o recién terminada. */
function isAroundTonight(startsAt: Date, endsAt: Date, now: Date) {
  return (
    startsAt.getTime() - now.getTime() <= 18 * 3_600_000 &&
    nightEnd(startsAt, endsAt).getTime() + 2 * 3_600_000 >= now.getTime()
  );
}

function isLive(startsAt: Date, endsAt: Date, now: Date) {
  return startsAt <= now && now <= nightEnd(startsAt, endsAt);
}

/**
 * Guarda una productora y sus eventos. Devuelve qué cambió en los eventos de
 * esta noche (hora, nombre, lugar, publicación) para avisarlo.
 */
export async function storeTenantEvents(
  tx: Tx,
  instance: { id: string; name: string },
  tenant: AgendaTenant,
  now: Date,
) {
  const [row] = await tx
    .insert(tenants)
    .values({
      instanceId: instance.id,
      slug: tenant.slug,
      name: tenant.name,
      url: tenant.url,
      lastSeenAt: now,
    })
    .onConflictDoUpdate({
      target: [tenants.instanceId, tenants.slug],
      set: { name: tenant.name, url: tenant.url, lastSeenAt: now },
    })
    .returning({ id: tenants.id });

  const previous =
    tenant.events.length === 0
      ? []
      : await tx
          .select()
          .from(agendaEvents)
          .where(
            and(
              eq(agendaEvents.tenantId, row.id),
              inArray(
                agendaEvents.eventId,
                tenant.events.map((event) => event.id),
              ),
            ),
          );
  const previousById = new Map(previous.map((event) => [event.eventId, event]));

  // Lo que cambió, por noche: si mueven la hora de la noche, cambian todos
  // sus eventos juntos y alcanza con un aviso.
  const changed = new Map<
    string,
    { live: boolean; items: { name: string; changes: string[] }[] }
  >();
  for (const event of tenant.events) {
    const values = {
      slug: event.slug,
      name: event.name,
      startsAt: new Date(event.startingDate),
      endsAt: new Date(event.endingDate),
      locationName: event.locationName,
      locationAddress: event.locationAddress,
      coverImageUrl: event.coverImageUrl,
      isActive: event.isActive,
      inviteCondition: event.inviteCondition,
      lastSeenAt: now,
      goneAt: null,
    };
    await tx
      .insert(agendaEvents)
      .values({ tenantId: row.id, eventId: event.id, ...values })
      .onConflictDoUpdate({
        target: [agendaEvents.tenantId, agendaEvents.eventId],
        set: values,
      });

    const before = previousById.get(event.id);
    if (!before) continue;
    const changes = describeEventChange(before, event);
    const relevant =
      isAroundTonight(before.startsAt, before.endsAt, now) ||
      isAroundTonight(values.startsAt, values.endsAt, now);
    if (changes.length === 0 || !relevant) continue;
    const key = nightKey(instance.id, tenant.slug, nightDateKey(values.startsAt));
    const group = changed.get(key) ?? { live: false, items: [] };
    group.live ||=
      isLive(before.startsAt, before.endsAt, now) ||
      isLive(values.startsAt, values.endsAt, now);
    group.items.push({ name: event.name, changes });
    changed.set(key, group);
  }

  const notices: Finding[] = [...changed.entries()].map(([key, group]) => {
    const texts = group.items.map((item) => item.changes.join("; "));
    const same = texts.every((text) => text === texts[0]);
    const many = group.items.length > 1;
    const subject = many
      ? `${group.items.length} eventos de ${tenant.name}`
      : `un evento de ${tenant.name}`;
    return {
      key: `evento-cambio|${key}|${now.toISOString()}`,
      kind: "notice",
      rule: "evento-cambio",
      severity: group.live ? "warning" : "info",
      title: group.live
        ? `Editaron ${subject} con la puerta abierta`
        : `Editaron ${subject}`,
      detail:
        many && same
          ? `${texts[0][0].toUpperCase()}${texts[0].slice(1)}.`
          : `${group.items.map((item, index) => `${item.name}: ${texts[index]}`).join(". ")}.`,
      instanceId: instance.id,
      nightKey: key,
    };
  });

  return { tenantId: row.id, eventsSeen: tenant.events.length, notices };
}

async function storeAgenda(
  db: PlutoDb,
  instance: GuardiaInstance,
  baseUrl: string,
  agenda: InstanceAgenda,
  now: Date,
  window: { from: Date; to: Date },
) {
  return db.transaction(async (tx) => {
    const { version } = agenda.instance;
    const [before] = await tx
      .select({ deploymentId: instances.deploymentId })
      .from(instances)
      .where(eq(instances.id, instance.id));

    const instanceValues = {
      name: instance.name,
      // Si esta vez no se pudo leer el hue, queda el de antes.
      ...(instance.hue !== null ? { hue: instance.hue } : {}),
      baseUrl,
      mode: agenda.instance.mode,
      commitSha: version.commitSha,
      commitRef: version.commitRef,
      deploymentId: version.deploymentId,
      lastSyncedAt: now,
      lastError: null,
      lastErrorAt: null,
      updatedAt: now,
    };
    await tx
      .insert(instances)
      .values({ id: instance.id, ...instanceValues })
      .onConflictDoUpdate({ target: instances.id, set: instanceValues });

    let eventsSeen = 0;
    const seenTenantIds: number[] = [];
    const notices: Finding[] = [];
    for (const tenant of agenda.tenants) {
      const stored = await storeTenantEvents(tx, instance, tenant, now);
      seenTenantIds.push(stored.tenantId);
      eventsSeen += stored.eventsSeen;
      notices.push(...stored.notices);
    }

    // Lo que estaba en la ventana y ya no vino: se borró o se movió de
    // fecha. Sólo para las productoras que respondieron.
    if (seenTenantIds.length > 0) {
      await tx
        .update(agendaEvents)
        .set({ goneAt: now })
        .where(
          and(
            inArray(agendaEvents.tenantId, seenTenantIds),
            isNull(agendaEvents.goneAt),
            lt(agendaEvents.lastSeenAt, now),
            lte(agendaEvents.startsAt, window.to),
            gte(agendaEvents.endsAt, window.from),
          ),
        );
    }

    // Una versión nueva con una noche cerca: con la puerta abierta, avisa.
    const deployed =
      before?.deploymentId &&
      version.deploymentId &&
      before.deploymentId !== version.deploymentId;
    if (deployed) {
      const tonight = agenda.tenants.flatMap((tenant) =>
        tenant.events
          .map((event) => ({
            startsAt: new Date(event.startingDate),
            endsAt: new Date(event.endingDate),
          }))
          .filter((event) => isAroundTonight(event.startsAt, event.endsAt, now)),
      );
      if (tonight.length > 0) {
        const live = tonight.some((event) =>
          isLive(event.startsAt, event.endsAt, now),
        );
        const sha = version.commitSha?.slice(0, 7);
        notices.push({
          key: `deploy|${instance.id}|${version.deploymentId}`,
          kind: "notice",
          rule: "deploy",
          severity: live ? "warning" : "info",
          title: live
            ? `Deploy en ${instance.name} con la puerta abierta`
            : `Deploy en ${instance.name}`,
          detail: sha ? `Commit ${sha}.` : null,
          instanceId: instance.id,
          nightKey: null,
        });
      }
    }

    return { eventsSeen, notices };
  });
}

export type AgendaSyncSummary = {
  runId: number | null;
  /** Ya había otra lectura de la agenda corriendo: ésta no hizo nada. */
  skipped: boolean;
  instancesOk: number;
  instancesFailed: number;
  eventsSeen: number;
  failures: SyncFailure[];
};

/**
 * Una vuelta de la agenda: le pregunta a cada instalación qué eventos tiene en
 * la ventana y lo guarda. Una instalación que falla no frena a las demás. Si
 * no se puede ni saber cuáles son las instalaciones, la vuelta queda como
 * fallida: una agenda vacía no es una agenda leída.
 */
export async function syncAgenda(now = new Date()): Promise<AgendaSyncSummary> {
  const runId = await startRun("agenda", now);
  if (runId === null) {
    return {
      runId: null,
      skipped: true,
      instancesOk: 0,
      instancesFailed: 0,
      eventsSeen: 0,
      failures: [],
    };
  }

  try {
    const summary = await readAllAgendas(now);
    await finishRun(runId, summary);
    return { runId, skipped: false, ...summary };
  } catch (error) {
    await finishRun(runId, {
      failures: [runFailure("Vercel", error)],
    }).catch((finishError) =>
      console.error("[guardia/agenda] Unable to close the run", {
        error: finishError,
      }),
    );
    throw error;
  }
}

/** Cuántas veces relee el schedule si algo falló, y cuánto espera antes. */
const SCHEDULE_REREADS = 2;
const REREAD_AFTER_MS = 15_000;

/**
 * La lectura del schedule, cada 2 horas (`AGENDA_EVERY_MINUTES`). Entre una y
 * otra las bases de las instalaciones se duermen, y la primera lectura las
 * encuentra frías: una productora puede no llegar a responder a tiempo. Como
 * la próxima vuelta está lejos, si algo falló relee enseguida, con las bases
 * ya despiertas. Si después de eso sigue fallando, queda como falla.
 */
export async function syncAgendaOnSchedule(
  options: {
    sync?: (now: Date) => Promise<AgendaSyncSummary>;
    wait?: (ms: number) => Promise<void>;
  } = {},
): Promise<AgendaSyncSummary> {
  const sync = options.sync ?? syncAgenda;
  const wait =
    options.wait ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  for (let reread = 0; ; reread += 1) {
    const last = reread >= SCHEDULE_REREADS;
    try {
      const summary = await sync(new Date());
      if (last || summary.skipped || summary.failures.length === 0) {
        return summary;
      }
    } catch (error) {
      if (last) throw error;
      console.error("[guardia/agenda] Sync failed, reading again", { error });
    }
    await wait(REREAD_AFTER_MS);
  }
}

async function readAllAgendas(now: Date) {
  const db = getDb();
  const window = agendaWindow(now);
  const guardiaInstances = await getGuardiaInstances();
  // Vercel siempre tiene instalaciones: cero quiere decir que no se pudieron
  // listar, y entonces no hay que dar la agenda por leída.
  if (guardiaInstances.length === 0) {
    throw new Error(
      "Vercel no devolvió ninguna instalación: no se pudo leer la agenda.",
    );
  }
  const known =
    guardiaInstances.length === 0
      ? []
      : await db
          .select({ id: instances.id, baseUrl: instances.baseUrl })
          .from(instances)
          .where(
            inArray(
              instances.id,
              guardiaInstances.map((instance) => instance.id),
            ),
          );
  const lastBaseUrl = new Map(known.map((row) => [row.id, row.baseUrl]));

  const results = await mapWithConcurrency(
    guardiaInstances,
    INSTANCE_CONCURRENCY,
    async (instance) => {
      try {
        const { baseUrl, agenda } = await readAgenda(
          instance,
          lastBaseUrl.get(instance.id),
          window,
        );
        const { eventsSeen, notices } = await storeAgenda(
          db,
          instance,
          baseUrl,
          agenda,
          now,
          window,
        );
        await recordFindings(notices, [], now).catch((error) =>
          console.error("[guardia/agenda] Unable to record notices", {
            instance: instance.name,
            error,
          }),
        );
        const tenantFailures = agenda.failedTenants.map((tenant) => ({
          instanceId: instance.id,
          name: `${instance.name} / ${tenant.name}`,
          error: "La productora no respondió.",
        }));
        return { ok: true as const, eventsSeen, failures: tenantFailures };
      } catch (error) {
        const message = errorMessage(error);
        console.error("[guardia/agenda] Instance failed", {
          instance: instance.name,
          error: message,
        });
        const failed = {
          name: instance.name,
          lastError: message,
          lastErrorAt: now,
          updatedAt: now,
        };
        await db
          .insert(instances)
          .values({
            id: instance.id,
            baseUrl:
              lastBaseUrl.get(instance.id) ?? instance.candidates[0] ?? "",
            ...failed,
          })
          .onConflictDoUpdate({ target: instances.id, set: failed });
        return {
          ok: false as const,
          eventsSeen: 0,
          failures: [
            { instanceId: instance.id, name: instance.name, error: message },
          ],
        };
      }
    },
  );

  return {
    instancesOk: results.filter((result) => result.ok).length,
    instancesFailed: results.filter((result) => !result.ok).length,
    eventsSeen: results.reduce((total, result) => total + result.eventsSeen, 0),
    failures: results.flatMap((result) => result.failures),
  };
}
