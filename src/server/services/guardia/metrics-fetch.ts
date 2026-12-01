import { mapWithConcurrency } from "@/lib/utils";
import {
  fetchNightMetrics,
  InstanceApiError,
  MAX_EVENTS_PER_METRICS_REQUEST,
  type NightMetrics,
} from "@/server/services/guardia/instance-api";

const METRICS_ERRORS: Record<string, string> = {
  EVENT_NOT_FOUND:
    "La instalación no encuentra el evento: puede que lo hayan borrado.",
  TENANT_NOT_FOUND: "La productora ya no está activa en su instalación.",
  DATA_UNAVAILABLE: "La base de la productora no respondió.",
};

export type MetricsRequest = {
  instanceId: string;
  baseUrl: string;
  tenantSlug: string | null;
  eventId: string;
};

export function metricsKey(
  instanceId: string,
  tenantSlug: string | null,
  eventId: string,
) {
  return `${instanceId}|${tenantSlug}|${eventId}`;
}

/**
 * Las métricas de muchos eventos de muchas instalaciones: una tanda por
 * instalación (hasta 50 eventos por pedido). Cada evento vuelve con sus
 * métricas o con por qué no se pudieron leer.
 */
export async function fetchMetricsFor(
  requests: MetricsRequest[],
  options: { concurrency?: number } = {},
) {
  const result = new Map<string, NightMetrics | string>();
  const byInstance = new Map<string, MetricsRequest[]>();
  for (const request of requests) {
    byInstance.set(request.instanceId, [
      ...(byInstance.get(request.instanceId) ?? []),
      request,
    ]);
  }

  await mapWithConcurrency(
    [...byInstance.values()],
    options.concurrency ?? 4,
    async (list) => {
      const { instanceId, baseUrl } = list[0];
      for (let i = 0; i < list.length; i += MAX_EVENTS_PER_METRICS_REQUEST) {
        const chunk = list.slice(i, i + MAX_EVENTS_PER_METRICS_REQUEST);
        try {
          const response = await fetchNightMetrics(
            baseUrl,
            chunk.map((item) => ({
              tenant: item.tenantSlug,
              eventId: item.eventId,
            })),
          );
          for (const item of response.results) {
            result.set(
              metricsKey(instanceId, item.tenant, item.eventId),
              "metrics" in item
                ? item.metrics
                : (METRICS_ERRORS[item.error] ??
                    `La instalación respondió ${item.error}.`),
            );
          }
        } catch (error) {
          const message =
            error instanceof InstanceApiError
              ? error.message
              : "No se pudieron leer las métricas.";
          for (const item of chunk) {
            result.set(
              metricsKey(instanceId, item.tenantSlug, item.eventId),
              message,
            );
          }
        }
      }
    },
  );

  return result;
}
