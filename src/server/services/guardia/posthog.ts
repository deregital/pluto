/**
 * Consultas HogQL a PostHog, para la capa de sistema de la guardia. Hace
 * falta una personal API key con el scope "Query Read" (`query:read`): la que
 * sube los source maps (`POSTHOG_API_KEY`) no lo tiene.
 *
 * Límites de PostHog por proyecto: 240 consultas por minuto, 2400 por hora y 3
 * a la vez, y la consulta corta a los 10 s de ejecución.
 */

const DEFAULT_HOST = "https://us.posthog.com";
export const POSTHOG_TIMEOUT_MS = 10_000;

export type PostHogQueryConfig = {
  apiKey: string;
  projectId: string;
  host: string;
};

export function getPostHogQueryConfig(
  env: Record<string, string | undefined> = process.env,
): PostHogQueryConfig | null {
  const apiKey = env.POSTHOG_PERSONAL_API_KEY?.trim();
  const projectId = env.POSTHOG_PROJECT_ID?.trim();
  if (!apiKey || !projectId) return null;
  return {
    apiKey,
    projectId,
    // La API vive en us.posthog.com; us.i.posthog.com es sólo para mandar eventos.
    host: (env.POSTHOG_API_HOST?.trim() || DEFAULT_HOST)
      .replace(/\/+$/, "")
      .replace(".i.posthog.com", ".posthog.com"),
  };
}

export class PostHogQueryError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "PostHogQueryError";
  }
}

type HogQLResponse = { columns?: string[]; results?: unknown[][] };

/**
 * Corre una consulta HogQL y devuelve las filas como objetos. Los valores van
 * como placeholders (`{nombre}` en la consulta), nunca pegados en el texto.
 * Sin caché: cada vuelta quiere lo que pasó recién.
 */
export async function runHogQL(
  config: PostHogQueryConfig,
  name: string,
  query: string,
  values: Record<string, string | number>,
  { timeoutMs = POSTHOG_TIMEOUT_MS }: { timeoutMs?: number } = {},
) {
  let response: Response;
  try {
    response = await fetch(
      `${config.host}/api/projects/${encodeURIComponent(config.projectId)}/query/`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query: { kind: "HogQLQuery", query, values },
          name,
          refresh: "force_blocking",
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
  } catch (error) {
    const timedOut =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    throw new PostHogQueryError(
      timedOut
        ? `PostHog no respondió en ${Math.round(timeoutMs / 1000)} s`
        : `No se pudo llegar a PostHog: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!response.ok) {
    const body = (await response.text().catch(() => "")).slice(0, 300);
    throw new PostHogQueryError(
      `PostHog respondió ${response.status} a "${name}"${body ? `: ${body}` : ""}`,
      response.status,
    );
  }

  const data = (await response.json()) as HogQLResponse;
  const columns = data.columns ?? [];
  return (data.results ?? []).map((row) =>
    Object.fromEntries(columns.map((column, index) => [column, row[index]])),
  );
}
