import { createHash } from "node:crypto";

import { getVercelOidcToken } from "@vercel/oidc";

/**
 * Cliente de Hermes v2, el servicio que deja mensajes en el grupo de WhatsApp
 * de la guardia (sólo nuestro equipo, nunca los clientes). Entra con el token
 * OIDC de Vercel del deploy, pedido en cada envío para el audience de Hermes:
 * no hay clave guardada. Nunca tira: cada llamada devuelve `ok` o el `codigo`
 * de Hermes, y tiene su propio tiempo máximo para no frenar la vuelta.
 */

export type Nivel = "info" | "alerta" | "critico";
export type Destino = "guardia" | "guardia-test";

export type HermesMessage = {
  texto: string;
  nivel: Nivel;
  titulo: string;
  destino: Destino;
  guardia_id?: string;
  responde_a?: string;
};

export type HermesFailure = {
  ok: false;
  /** null si no hubo respuesta (tiempo agotado, red, token). */
  status: number | null;
  /** El `codigo` fijo de Hermes, o `sin_respuesta` / `sin_token` / `http_5xx`. */
  codigo: string;
  retryAfterSeconds: number | null;
};

export type SentMessage = {
  ok: true;
  id: string | null;
  estado: string | null;
  /** Hermes ya lo tenía con esa `Idempotency-Key`: no lo volvió a mandar. */
  idempotente: boolean;
};

export type OpenedGuardia = { ok: true; id: string; cierra: string | null };

export type HermesClient = {
  sendMessage(
    message: HermesMessage,
    idempotencyKey: string,
  ): Promise<SentMessage | HermesFailure>;
  openGuardia(guardia: {
    nombre: string;
    horas: number;
    silencio_min: number;
  }): Promise<OpenedGuardia | HermesFailure>;
  endGuardia(id: string): Promise<{ ok: true } | HermesFailure>;
  getMessage(id: string): Promise<
    { ok: true; estado: string | null } | HermesFailure
  >;
};

export type HermesConfig = {
  baseUrl: string;
  audience: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Para las pruebas; por defecto, el token OIDC de Vercel con ese audience. */
  getToken?: (audience: string) => Promise<string>;
};

const DEFAULT_TIMEOUT_MS = 5_000;
export const TITLE_MAX = 80;
const IDEMPOTENCY_KEY_MAX = 64;

/**
 * La `Idempotency-Key` de un envío: siempre la misma para la misma clave de
 * envío, y dentro de los 64 caracteres que acepta Hermes.
 */
export function idempotencyKeyFor(sendKey: string) {
  const digest = createHash("sha256").update(sendKey).digest("base64url");
  return `pluto-${digest}`.slice(0, IDEMPOTENCY_KEY_MAX);
}

function withTimeout<T>(promise: Promise<T>, ms: number) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function failure(
  status: number | null,
  codigo: string,
  retryAfterSeconds: number | null = null,
): HermesFailure {
  return { ok: false, status, codigo, retryAfterSeconds };
}

export function createHermesClient(config: HermesConfig): HermesClient {
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = config.fetch ?? globalThis.fetch;
  const getToken =
    config.getToken ??
    ((audience: string) => getVercelOidcToken({ audience }));

  async function call(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ ok: true; data: Record<string, unknown> } | HermesFailure> {
    let token: string;
    try {
      // En cada envío, nunca al cargar el módulo: el token cambia.
      token = await withTimeout(getToken(config.audience), timeoutMs);
    } catch {
      return failure(null, "sin_token");
    }

    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
    } catch {
      return failure(null, "sin_respuesta");
    }

    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = await withTimeout(response.json(), timeoutMs);
      if (parsed && typeof parsed === "object") {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      // Sin cuerpo JSON: alcanza con el status.
    }

    if (!response.ok) {
      const detail = data.detail;
      const codigo =
        detail && typeof detail === "object" && "codigo" in detail
          ? String((detail as { codigo: unknown }).codigo)
          : `http_${response.status}`;
      const retryAfter = Number(response.headers.get("retry-after"));
      return failure(
        response.status,
        codigo,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
      );
    }
    return { ok: true, data };
  }

  const text = (value: unknown) => (typeof value === "string" ? value : null);

  return {
    async sendMessage(message, idempotencyKey) {
      const result = await call("POST", "/v2/mensajes", message, {
        "Idempotency-Key": idempotencyKey,
      });
      if (!result.ok) return result;
      return {
        ok: true,
        id: text(result.data.id),
        estado: text(result.data.estado),
        idempotente: result.data.idempotente === true,
      };
    },

    async openGuardia(guardia) {
      const result = await call("POST", "/v2/guardias", guardia);
      if (!result.ok) return result;
      const id = text(result.data.id);
      if (!id) return failure(200, "respuesta_invalida");
      return { ok: true, id, cierra: text(result.data.cierra) };
    },

    async endGuardia(id) {
      const result = await call(
        "POST",
        `/v2/guardias/${encodeURIComponent(id)}/terminar`,
        {},
      );
      return result.ok ? { ok: true } : result;
    },

    async getMessage(id) {
      const result = await call(
        "GET",
        `/v2/mensajes/${encodeURIComponent(id)}`,
      );
      return result.ok
        ? { ok: true, estado: text(result.data.estado) }
        : result;
    },
  };
}
