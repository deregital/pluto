import { and, eq, inArray, isNull } from "drizzle-orm";

import {
  type DoorSignals,
  evaluateSystem,
  instanceKeysFor,
  isWatched,
  LAG_MS,
  type LogSignals,
  type OpenSystemAlert,
  parseDoorRows,
  parseLogRows,
  RELOAD_PAGE_AGE_S,
  SYSTEM_ALERT_RULES,
  SYSTEM_FACT_WINDOW_MINUTES,
  SYSTEM_WINDOW_MINUTES,
  type SystemNight,
} from "@/lib/system-rules";
import { nightDateKey } from "@/lib/time";
import { getDb } from "@/server/db";
import { guardiaAlerts } from "@/server/db/schema";
import { nightKey } from "@/server/services/guardia/nights-store";
import {
  getPostHogQueryConfig,
  type PostHogQueryConfig,
  runHogQL,
} from "@/server/services/guardia/posthog";
import type { NightState, TonightNight } from "@/server/services/guardia/tonight";

/**
 * La capa de sistema en cada vuelta de control: sólo si hay noches en curso o
 * por abrir, le pregunta a PostHog por la puerta (los eventos del escáner) y
 * por los logs del servidor (pagos e invitaciones), de los últimos minutos y
 * agrupado allá. Son dos consultas porque PostHog no deja mezclar `events` y
 * `logs` (viven en clusters distintos); van en paralelo, con 10 s de tope cada
 * una. Si una falla, sus reglas no se evalúan esa vuelta y sus avisos quedan
 * como estaban; la vuelta sigue igual.
 */

const LOG_PREFIX = "[guardia/sistema]";

const FULFILLMENT_FAILED = "Payment webhook fulfillment failed";
const FULFILLMENT_COMPLETED = "Payment webhook fulfillment completed";
const INVITATION_MESSAGES = {
  dni: "Verificación de DNI de invitación fallida",
  dniLimit: "Rate limit de verificación de DNI alcanzado",
  code: "Código de invitación inválido",
  codeLimit: "Rate limit de códigos de invitación alcanzado",
};

type HogQLRequest = { query: string; values: Record<string, string> };

/** "2026-11-28 02:10:00", como lo lee `toDateTime(…, 'UTC')`. */
function hogqlDateTime(date: Date) {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

/** `IN ({k0}, {k1}, …)` con cada clave como placeholder. */
function keyPlaceholders(keys: string[]) {
  const values: Record<string, string> = Object.fromEntries(
    keys.map((key, index) => [`k${index}`, key]),
  );
  const list = keys.map((_, index) => `{k${index}}`).join(", ");
  return { values, list };
}

export function windowValues(now: Date) {
  return {
    since: hogqlDateTime(
      new Date(now.getTime() - SYSTEM_WINDOW_MINUTES * 60_000),
    ),
    factsSince: hogqlDateTime(
      new Date(now.getTime() - SYSTEM_FACT_WINDOW_MINUTES * 60_000),
    ),
  };
}

/**
 * La puerta: una fila por celular (`health`, cada 30 s; `sync`, las subidas),
 * por evento (`scan`) y por conflicto. Las columnas `nums` y `strs` van como
 * JSON para que las cuatro partes del UNION tengan la misma forma; las lee
 * `parseDoorRows`. Un celular es su `$device_id`: varios celulares pueden
 * compartir el mismo usuario (`distinct_id`).
 */
export function doorQuery(keys: string[], now: Date): HogQLRequest {
  const { values, list } = keyPlaceholders(keys);
  const scope = (since: "since" | "factsSince") => `
        AND timestamp >= toDateTime({${since}}, 'UTC')
        AND toString(properties.instance_key) IN (${list})
        AND NOT coalesce(toString(properties.$host), '') LIKE '%localhost%'`;
  const query = `
    SELECT * FROM (
      SELECT
        'health' AS kind,
        toString(properties.instance_key) AS instance_key,
        any(toString(properties.$host)) AS host,
        toString(properties.$device_id) AS subject,
        '' AS event_id,
        toJSONString(map(
          'first_at', toFloat(toUnixTimestamp(min(timestamp))),
          'last_at', toFloat(toUnixTimestamp(max(timestamp))),
          'pings', toFloat(count()),
          'last_decided_at', toFloat(toUnixTimestamp(maxIf(timestamp, toString(properties.can_decide) = 'true'))),
          'last_sync_age_s', argMax(coalesce(toFloat(properties.last_sync_age_s), -1), timestamp),
          'pending', argMax(coalesce(toFloat(properties.pending), -1), timestamp),
          'pending_first', argMin(coalesce(toFloat(properties.pending), -1), timestamp),
          'lag_pings', toFloat(countIf(toFloat(properties.lag_max_ms) >= ${LAG_MS})),
          'lag_max_ms', coalesce(max(toFloat(properties.lag_max_ms)), -1),
          'reloads', toFloat(countIf(toFloat(properties.page_age_s) <= ${RELOAD_PAGE_AGE_S}))
        )) AS nums,
        toJSONString(map(
          'mode', argMax(coalesce(toString(properties.mode), ''), timestamp),
          'can_decide', argMax(coalesce(toString(properties.can_decide), ''), timestamp),
          'stale_reason', argMax(coalesce(toString(properties.stale_reason), ''), timestamp),
          'connection_type', argMax(coalesce(toString(properties.connection_type), ''), timestamp)
        )) AS strs
      FROM events
      WHERE event = 'scanner_health'${scope("since")}
      GROUP BY instance_key, subject

      UNION ALL

      SELECT
        'sync' AS kind,
        toString(properties.instance_key) AS instance_key,
        any(toString(properties.$host)) AS host,
        toString(properties.$device_id) AS subject,
        '' AS event_id,
        toJSONString(map(
          'last_at', toFloat(toUnixTimestamp(max(timestamp))),
          'failures', toFloat(countIf(toString(properties.ok) = 'false')),
          'forbidden', toFloat(countIf(toString(properties.error_code) = 'FORBIDDEN')),
          'last_forbidden_at', toFloat(toUnixTimestamp(maxIf(timestamp, toString(properties.error_code) = 'FORBIDDEN'))),
          'last_ok_at', toFloat(toUnixTimestamp(maxIf(timestamp, toString(properties.ok) = 'true'))),
          'pending_after', argMax(coalesce(toFloat(properties.pending_after), -1), timestamp)
        )) AS nums,
        '{}' AS strs
      FROM events
      WHERE event = 'scanner_sync'${scope("since")}
      GROUP BY instance_key, subject

      UNION ALL

      SELECT
        'scan' AS kind,
        toString(properties.instance_key) AS instance_key,
        any(toString(properties.$host)) AS host,
        '' AS subject,
        coalesce(toString(properties.event_id), '') AS event_id,
        toJSONString(map(
          'scans', toFloat(count()),
          'too_early', toFloat(countIf(toString(properties.outcome) = 'too-early')),
          'not_found', toFloat(countIf(toString(properties.outcome) = 'not-found'))
        )) AS nums,
        '{}' AS strs
      FROM events
      WHERE event = 'ticket_scan_completed'${scope("since")}
      GROUP BY instance_key, event_id

      UNION ALL

      SELECT
        'conflict' AS kind,
        toString(properties.instance_key) AS instance_key,
        toString(properties.$host) AS host,
        toString(uuid) AS subject,
        '' AS event_id,
        toJSONString(map('at', toFloat(toUnixTimestamp(timestamp)))) AS nums,
        toJSONString(map('device', coalesce(toString(properties.$device_id), ''))) AS strs
      FROM events
      WHERE event = 'scanner_conflict'${scope("factsSince")}
    )
    LIMIT 5000
  `;
  return { query, values: { ...values, ...windowValues(now) } };
}

/**
 * Los logs del servidor de producción: los pedidos cobrados que no se pudieron
 * entregar (y si un reintento los completó después) y los intentos fallidos
 * de invitación por evento. Lo lee `parseLogRows`.
 */
export function logQuery(keys: string[], now: Date): HogQLRequest {
  const { values, list } = keyPlaceholders(keys);
  const scope = `
        AND toString(resource_attributes['deployment.environment.name']) = 'production'
        AND toString(attributes['instance_key']) IN (${list})`;
  const query = `
    SELECT * FROM (
      SELECT
        'pago' AS category,
        toString(attributes['instance_key']) AS instance_key,
        coalesce(maxIf(toString(attributes['eventId']), body = {completed}), '') AS event_id,
        coalesce(toString(attributes['ticketGroupId']), '') AS subject,
        countIf(body = {failed}) AS n,
        0 AS people,
        toUnixTimestamp(maxIf(timestamp, body = {failed})) AS last_at,
        toUnixTimestamp(maxIf(timestamp, body = {completed})) AS completed_at
      FROM logs
      WHERE timestamp >= toDateTime({factsSince}, 'UTC')
        AND body IN ({failed}, {completed})${scope}
      GROUP BY instance_key, subject
      HAVING n > 0

      UNION ALL

      SELECT
        multiIf(body = {dni}, 'dni', body = {dniLimit}, 'dni-limite', body = {code}, 'codigo', 'codigo-limite') AS category,
        toString(attributes['instance_key']) AS instance_key,
        coalesce(toString(attributes['eventId']), '') AS event_id,
        '' AS subject,
        count() AS n,
        uniqIf(toString(attributes['posthogDistinctId']), coalesce(toString(attributes['posthogDistinctId']), '') != '') AS people,
        toUnixTimestamp(max(timestamp)) AS last_at,
        0 AS completed_at
      FROM logs
      WHERE timestamp >= toDateTime({since}, 'UTC')
        AND body IN ({dni}, {dniLimit}, {code}, {codeLimit})${scope}
      GROUP BY category, instance_key, event_id
    )
    LIMIT 5000
  `;
  return {
    query,
    values: {
      ...values,
      ...windowValues(now),
      failed: FULFILLMENT_FAILED,
      completed: FULFILLMENT_COMPLETED,
      ...INVITATION_MESSAGES,
    },
  };
}

/** Las noches del tablero con lo que necesita la capa de sistema. */
export function systemNightsFrom(
  nights: { night: TonightNight; state: NightState }[],
  rows: {
    event: { eventId: string; startsAt: Date };
    tenant: { slug: string | null };
    instance: { id: string; baseUrl: string };
  }[],
  testInstanceIds: Set<string>,
): SystemNight[] {
  const eventIds = new Map<string, string[]>();
  const baseUrls = new Map<string, string>();
  for (const row of rows) {
    const key = nightKey(
      row.instance.id,
      row.tenant.slug,
      nightDateKey(row.event.startsAt),
    );
    eventIds.set(key, [...(eventIds.get(key) ?? []), row.event.eventId]);
    baseUrls.set(row.instance.id, row.instance.baseUrl);
  }
  return nights.map(({ night, state }) => ({
    key: night.key,
    instanceId: night.instanceId,
    tenantSlug: night.tenantSlug,
    tenantName: night.tenantName,
    urls: [night.tenantUrl, baseUrls.get(night.instanceId)].filter(
      (url): url is string => Boolean(url),
    ),
    eventIds: eventIds.get(night.key) ?? [],
    state,
    startsAt: new Date(night.startsAt),
    isTest: testInstanceIds.has(night.instanceId),
  }));
}

async function getOpenSystemAlerts(nightKeys: string[]): Promise<OpenSystemAlert[]> {
  if (nightKeys.length === 0) return [];
  return getDb()
    .select({
      key: guardiaAlerts.key,
      rule: guardiaAlerts.rule,
      nightKey: guardiaAlerts.nightKey,
    })
    .from(guardiaAlerts)
    .where(
      and(
        eq(guardiaAlerts.kind, "alert"),
        isNull(guardiaAlerts.resolvedAt),
        inArray(guardiaAlerts.rule, [...SYSTEM_ALERT_RULES]),
        inArray(guardiaAlerts.nightKey, nightKeys),
      ),
    );
}

async function fetchDoor(
  config: PostHogQueryConfig,
  keys: string[],
  now: Date,
): Promise<DoorSignals> {
  const { query, values } = doorQuery(keys, now);
  return parseDoorRows(await runHogQL(config, "pluto_guardia_puerta", query, values));
}

async function fetchLogs(
  config: PostHogQueryConfig,
  keys: string[],
  now: Date,
): Promise<LogSignals> {
  const { query, values } = logQuery(keys, now);
  return parseLogRows(await runHogQL(config, "pluto_guardia_logs", query, values));
}

let warnedUnconfigured = false;

/**
 * Los avisos de la capa de sistema para esta vuelta. Nunca tira: si algo
 * falla, lo deja en el log y devuelve lo que pudo (o nada).
 */
export async function evaluateSystemLayer(nights: SystemNight[], now: Date) {
  try {
    const watched = nights.filter((night) => isWatched(night, now));
    const config = watched.length > 0 ? getPostHogQueryConfig() : null;
    if (watched.length > 0 && !config && !warnedUnconfigured) {
      warnedUnconfigured = true;
      console.warn(
        `${LOG_PREFIX} Sin POSTHOG_PERSONAL_API_KEY o POSTHOG_PROJECT_ID: no se evalúa la capa de sistema`,
      );
    }

    let door: DoorSignals | null = null;
    let logs: LogSignals | null = null;
    const keys = [...new Set(watched.flatMap(instanceKeysFor))];
    if (config && keys.length > 0) {
      const [doorResult, logResult] = await Promise.allSettled([
        fetchDoor(config, keys, now),
        fetchLogs(config, keys, now),
      ]);
      if (doorResult.status === "fulfilled") {
        door = doorResult.value;
      } else {
        console.warn(`${LOG_PREFIX} No se pudo leer la puerta en PostHog`, {
          error: String(doorResult.reason),
        });
      }
      if (logResult.status === "fulfilled") {
        logs = logResult.value;
      } else {
        console.warn(`${LOG_PREFIX} No se pudieron leer los logs en PostHog`, {
          error: String(logResult.reason),
        });
      }
    }

    const openAlerts = await getOpenSystemAlerts(
      nights.map((night) => night.key),
    ).catch((error) => {
      console.error(`${LOG_PREFIX} No se pudieron leer los avisos abiertos`, {
        error,
      });
      return [] as OpenSystemAlert[];
    });

    return evaluateSystem({ nights, door, logs, openAlerts, now });
  } catch (error) {
    console.error(`${LOG_PREFIX} Falló la capa de sistema`, { error });
    return { findings: [], evaluated: [] };
  }
}
