import { and, desc, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";

import type { NightRecord } from "@/lib/night-record";
import { getDb } from "@/server/db";
import { nights } from "@/server/db/schema";

/** `instancia|productora|aaaa-mm-dd`: una noche de una productora. */
export function nightKey(
  instanceId: string,
  tenantSlug: string | null,
  nightDate: string,
) {
  return `${instanceId}|${tenantSlug ?? ""}|${nightDate}`;
}

export function parseNightKey(key: string) {
  const match = /^(.*)\|([^|]*)\|(\d{4}-\d{2}-\d{2})$/.exec(key);
  if (!match) return null;
  return {
    instanceId: match[1],
    tenantSlug: match[2] === "" ? null : match[2],
    nightDate: match[3],
  };
}

/** La noche en la URL: el id de Vercel o una URL no entran tal cual. */
export function nightHref(key: string) {
  return `/guardia/noche/${Buffer.from(key).toString("base64url")}`;
}

export function nightKeyFromParam(param: string) {
  try {
    const key = Buffer.from(param, "base64url").toString("utf8");
    return parseNightKey(key) ? key : null;
  } catch {
    return null;
  }
}

export type NightToSave = {
  key: string;
  instanceId: string;
  tenantSlug: string | null;
  tenantName: string;
  nightDate: string;
  startsAt: Date;
  endsAt: Date;
  eventCount: number;
  record: NightRecord;
  /** Sus números ya son los finales. */
  closed: boolean;
};

/**
 * Guarda el último resumen de cada noche. Una noche cerrada se puede volver a
 * guardar (por ejemplo, con escaneos que subieron tarde) sin perder cuándo
 * cerró; si se guarda abierta (volvió a entrar gente), se reabre.
 */
export async function saveNights(list: NightToSave[], now: Date) {
  if (list.length === 0) return;
  await getDb()
    .insert(nights)
    .values(
      list.map(({ closed, ...night }) => ({
        ...night,
        closedAt: closed ? now : null,
        updatedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: nights.key,
      set: {
        tenantName: sql`excluded.tenant_name`,
        startsAt: sql`excluded.starts_at`,
        endsAt: sql`excluded.ends_at`,
        eventCount: sql`excluded.event_count`,
        // Una noche cerrada no se pisa con una lectura a la que le faltan más
        // eventos (una instalación que no respondió del todo).
        record: sql`case
          when ${nights.closedAt} is not null
            and coalesce((excluded.record->>'missingEvents')::int, 0)
              > coalesce((${nights.record}->>'missingEvents')::int, 0)
          then ${nights.record}
          else excluded.record
        end`,
        // Cerrada queda con la hora del primer cierre; si volvió a entrar gente,
        // se reabre y la próxima vez cierra con la hora nueva.
        closedAt: sql`case
          when excluded.closed_at is null then null
          else coalesce(${nights.closedAt}, excluded.closed_at)
        end`,
        updatedAt: sql`excluded.updated_at`,
      },
      // Una lectura más vieja que la guardada no la pisa (las dos son ISO en
      // UTC, así que se comparan como texto).
      setWhere: sql`coalesce(excluded.record->>'asOf', '') >= coalesce(${nights.record}->>'asOf', '')`,
    });
}

export type StoredNight = typeof nights.$inferSelect;

export async function getStoredNights(keys: string[]) {
  if (keys.length === 0) return new Map<string, StoredNight>();
  const rows = await getDb()
    .select()
    .from(nights)
    .where(inArray(nights.key, keys));
  return new Map(rows.map((row) => [row.key, row]));
}

const HISTORY_LIMIT = 12;

/**
 * Las noches cerradas anteriores de cada productora, de la más nueva a la más
 * vieja: contra eso se compara la de hoy.
 */
export async function getHistoryFor(
  tenants: { instanceId: string; tenantSlug: string | null }[],
  beforeNightDate: string,
) {
  const result = new Map<string, StoredNight[]>();
  const unique = [
    ...new Map(
      tenants.map((tenant) => [
        `${tenant.instanceId}|${tenant.tenantSlug ?? ""}`,
        tenant,
      ]),
    ).values(),
  ];
  if (unique.length === 0) return result;

  const rows = await getDb()
    .select()
    .from(nights)
    .where(
      and(
        inArray(
          nights.instanceId,
          unique.map((tenant) => tenant.instanceId),
        ),
        isNotNull(nights.closedAt),
        lt(nights.nightDate, beforeNightDate),
      ),
    )
    .orderBy(desc(nights.nightDate));

  for (const tenant of unique) {
    const id = `${tenant.instanceId}|${tenant.tenantSlug ?? ""}`;
    result.set(
      id,
      rows
        .filter(
          (row) =>
            row.instanceId === tenant.instanceId &&
            (row.tenantSlug ?? null) === tenant.tenantSlug,
        )
        .slice(0, HISTORY_LIMIT),
    );
  }
  return result;
}

export function historyId(instanceId: string, tenantSlug: string | null) {
  return `${instanceId}|${tenantSlug ?? ""}`;
}

export async function getStoredNight(key: string) {
  const [row] = await getDb()
    .select()
    .from(nights)
    .where(eq(nights.key, key))
    .limit(1);
  return row ?? null;
}
