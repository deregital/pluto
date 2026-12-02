import { and, desc, eq, gt, isNotNull, isNull, lt } from "drizzle-orm";

import { getDb } from "@/server/db";
import { syncRuns, type SyncFailure } from "@/server/db/schema";

export type RunKind = "agenda" | "history" | "vuelta";

const MINUTE = 60_000;

/**
 * Cuánto puede estar abierta una vuelta antes de darla por cortada: más que lo
 * que la deja correr su ruta (`maxDuration`). Una función que murió nunca
 * cierra la suya, y sin esto las siguientes no podrían arrancar.
 */
const ABANDONED_AFTER: Record<RunKind, number> = {
  vuelta: 3 * MINUTE,
  agenda: 6 * MINUTE,
  history: 6 * MINUTE,
};

export function runFailure(name: string, error: unknown): SyncFailure {
  return {
    instanceId: "",
    name,
    error: error instanceof Error ? error.message : String(error),
  };
}

const ABANDONED = runFailure("Pluto", "La vuelta se cortó antes de terminar.");

/**
 * Abre una vuelta si no hay otra del mismo tipo corriendo y devuelve su id, o
 * `null` si ya hay una: la base no deja dos abiertas (índice único parcial),
 * así que dos schedules a la vez, o el schedule y el botón, no se pisan.
 */
export async function startRun(kind: RunKind, now: Date) {
  const db = getDb();
  await db
    .update(syncRuns)
    .set({ finishedAt: now, failures: [ABANDONED] })
    .where(
      and(
        eq(syncRuns.kind, kind),
        isNull(syncRuns.finishedAt),
        lt(syncRuns.startedAt, new Date(now.getTime() - ABANDONED_AFTER[kind])),
      ),
    );
  const [run] = await db
    .insert(syncRuns)
    .values({ kind, startedAt: now })
    .onConflictDoNothing()
    .returning({ id: syncRuns.id });
  return run?.id ?? null;
}

export async function finishRun(
  id: number,
  result: {
    instancesOk?: number;
    instancesFailed?: number;
    eventsSeen?: number;
    failures?: SyncFailure[];
  },
  now = new Date(),
) {
  await getDb()
    .update(syncRuns)
    .set({ finishedAt: now, ...result })
    .where(eq(syncRuns.id, id));
}

/**
 * Cómo vienen las vueltas: la última agenda que terminó (con sus fallas), la
 * última que leyó bien al menos una instalación y la última vuelta de control.
 */
export async function getRunStatus() {
  const db = getDb();
  const [[agendaLatest], [agendaOk], [vuelta]] = await Promise.all([
    db
      .select()
      .from(syncRuns)
      .where(and(eq(syncRuns.kind, "agenda"), isNotNull(syncRuns.finishedAt)))
      .orderBy(desc(syncRuns.finishedAt))
      .limit(1),
    db
      .select({ finishedAt: syncRuns.finishedAt })
      .from(syncRuns)
      .where(
        and(
          eq(syncRuns.kind, "agenda"),
          isNotNull(syncRuns.finishedAt),
          gt(syncRuns.instancesOk, 0),
        ),
      )
      .orderBy(desc(syncRuns.finishedAt))
      .limit(1),
    db
      .select({ finishedAt: syncRuns.finishedAt, failures: syncRuns.failures })
      .from(syncRuns)
      .where(and(eq(syncRuns.kind, "vuelta"), isNotNull(syncRuns.finishedAt)))
      .orderBy(desc(syncRuns.finishedAt))
      .limit(1),
  ]);
  return {
    agendaLatest: agendaLatest ?? null,
    agendaOkAt: agendaOk?.finishedAt ?? null,
    vueltaAt: vuelta?.finishedAt ?? null,
    vueltaFailed: (vuelta?.failures.length ?? 0) > 0,
  };
}
