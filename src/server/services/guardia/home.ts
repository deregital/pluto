import { and, asc, eq, gte, lte } from "drizzle-orm";

import { formatIn, formatTime } from "@/lib/time";
import { getDb } from "@/server/db";
import { agendaEvents, instances, tenants } from "@/server/db/schema";
import { countOpenAlerts } from "@/server/services/guardia/alerts";
import {
  getInstanceSettings,
  isGuardiaDbConfigured,
} from "@/server/services/guardia/instance-settings";
import {
  groupIntoNights,
  nightState,
} from "@/server/services/guardia/tonight";

/** Lo que el menú de inicio cuenta de cada sección, sin preguntarle a nadie. */
export type HomeSummary = {
  guardia: string | null;
  openAlerts: number;
  instances: string | null;
};

export async function getHomeSummary(now = new Date()): Promise<HomeSummary> {
  if (!isGuardiaDbConfigured()) {
    return { guardia: null, openAlerts: 0, instances: null };
  }
  const db = getDb();
  const [rows, instanceRows] = await Promise.all([
    db
      .select({ event: agendaEvents, tenant: tenants, instance: instances })
      .from(agendaEvents)
      .innerJoin(tenants, eq(tenants.id, agendaEvents.tenantId))
      .innerJoin(instances, eq(instances.id, tenants.instanceId))
      .where(
        and(
          lte(agendaEvents.startsAt, new Date(now.getTime() + 18 * 3_600_000)),
          gte(agendaEvents.endsAt, now),
        ),
      )
      .orderBy(asc(agendaEvents.startsAt)),
    db.select({ id: instances.id }).from(instances),
  ]);
  const settings = await getInstanceSettings(instanceRows.map((row) => row.id));
  const tests = [...settings.values()]
    .filter((setting) => setting.isTest)
    .map((setting) => setting.instanceId);

  const nights = [...groupIntoNights(rows).values()]
    .filter((group) => !tests.includes(group[0].instance.id))
    .map((group) => {
      const startsAt = new Date(
        Math.min(...group.map((row) => row.event.startsAt.getTime())),
      );
      const endsAt = new Date(
        Math.max(...group.map((row) => row.event.endsAt.getTime())),
      );
      return {
        tenantName: group[0].tenant.name,
        startsAt,
        state: nightState(startsAt, endsAt, now),
      };
    })
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());

  const live = nights.filter((night) => night.state === "live");
  const next = nights.find((night) => night.state === "upcoming");
  const guardia =
    live.length > 0
      ? `${live.length === 1 ? "1 noche en curso" : `${live.length} noches en curso`}: ${live.map((night) => night.tenantName).join(", ")}`
      : next
        ? `Próxima: ${next.tenantName}, ${formatIn(next.startsAt, now)} (${formatTime(next.startsAt)})`
        : "Sin noches en las próximas 18 horas";

  const total = instanceRows.length;
  const realOnes = total - tests.filter((id) => instanceRows.some((row) => row.id === id)).length;
  return {
    guardia,
    openAlerts: await countOpenAlerts({ excludeInstanceIds: tests }),
    instances:
      total === 0
        ? null
        : `${realOnes === 1 ? "1 instancia" : `${realOnes} instancias`} vigiladas${realOnes < total ? ` y ${total - realOnes} de prueba` : ""}`,
  };
}
