import { sql } from "drizzle-orm";

import {
  assignColors,
  colorHex,
  type InstanceColorId,
} from "@/lib/instance-colors";
import { getDb } from "@/server/db";
import { instanceSettings } from "@/server/db/schema";

export type InstanceSetting = {
  instanceId: string;
  color: InstanceColorId;
  colorHex: string;
  isTest: boolean;
};

export function isGuardiaDbConfigured() {
  return Boolean(process.env.PLUTO_DATABASE_URL?.trim());
}

function toSettings(
  ids: string[],
  colors: Map<string, InstanceColorId>,
  tests: Map<string, boolean>,
) {
  return new Map(
    ids.map((id) => {
      const color = colors.get(id)!;
      return [
        id,
        {
          instanceId: id,
          color,
          colorHex: colorHex(color),
          isTest: tests.get(id) ?? false,
        },
      ] as const;
    }),
  );
}

/**
 * El color y si es de prueba de cada instalación, en el orden pedido. A las
 * que todavía no tienen color se les asigna uno y queda guardado. Sin base,
 * los colores salen igual (por orden) y ninguna es de prueba.
 */
export async function getInstanceSettings(
  ids: string[],
): Promise<Map<string, InstanceSetting>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  if (!isGuardiaDbConfigured()) {
    return toSettings(unique, assignColors(unique, new Map()), new Map());
  }

  const db = getDb();
  // La tabla es chica: se lee entera para que el color nuevo sea el que menos
  // se usa entre todas, no sólo entre las pedidas.
  const read = () => db.select().from(instanceSettings);

  let rows = await read();
  // En orden fijo, para que el reparto no dependa de quién pidió primero.
  const missing = unique
    .filter((id) => !rows.some((row) => row.instanceId === id && row.color))
    .sort();
  if (missing.length > 0) {
    const assigned = assignColors(
      [...rows.map((row) => row.instanceId), ...missing],
      new Map(rows.map((row) => [row.instanceId, row.color])),
    );
    await db
      .insert(instanceSettings)
      .values(missing.map((id) => ({ instanceId: id, color: assigned.get(id) })))
      .onConflictDoUpdate({
        target: instanceSettings.instanceId,
        // Si otra vuelta le dio color recién, gana la primera.
        set: {
          color: sql`coalesce(${instanceSettings.color}, excluded.color)`,
        },
      });
    rows = await read();
  }

  return toSettings(
    unique,
    assignColors(
      unique,
      new Map(rows.map((row) => [row.instanceId, row.color])),
    ),
    new Map(rows.map((row) => [row.instanceId, row.isTest])),
  );
}

export async function updateInstanceSetting(
  instanceId: string,
  patch: { color?: InstanceColorId; isTest?: boolean },
) {
  const now = new Date();
  await getDb()
    .insert(instanceSettings)
    .values({ instanceId, ...patch, updatedAt: now })
    .onConflictDoUpdate({
      target: instanceSettings.instanceId,
      set: { ...patch, updatedAt: now },
    });
}
