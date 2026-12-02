import { getTestInstanceIds } from "@/server/services/guardia/instance-settings";
import {
  createHermesClient,
  type Destino,
  type HermesClient,
  type HermesFailure,
  idempotencyKeyFor,
} from "@/server/services/guardia/hermes";
import {
  getHistoryFor,
  getStoredNights,
  historyId,
} from "@/server/services/guardia/nights-store";
import type { BoardNight } from "@/server/services/guardia/tonight";
import {
  type PastNight,
  planWhatsapp,
  type WhatsappNight,
} from "@/server/services/guardia/whatsapp-plan";
import {
  finishSend,
  loadWhatsappState,
  reserveSend,
  retrySend,
} from "@/server/services/guardia/whatsapp-store";

/**
 * La guardia por WhatsApp: al final de cada vuelta de control, manda a Hermes
 * lo que pide atención (ver `whatsapp-plan.ts`). Está apagada salvo que
 * `GUARDIA_WHATSAPP` diga otra cosa:
 * - `off` (o nada): no hace nada, ni lee la base.
 * - `test`: manda al grupo de pruebas (`guardia-test`).
 * - `on`: manda al grupo de la guardia, sólo desde producción (en un preview
 *   o en local vale como `test`).
 * Nunca tira ni frena la vuelta: cada llamada tiene su tiempo máximo, la
 * vuelta le da un rato fijo y todo error queda en el log, sin datos de nadie.
 */

export type WhatsappMode = "off" | "test" | "on";

export type WhatsappConfig = {
  mode: WhatsappMode;
  destino: Destino;
  hermes: { baseUrl: string; audience: string } | null;
  publicUrl: string | null;
};

export function whatsappConfig(
  env: Record<string, string | undefined> = process.env,
): WhatsappConfig {
  const raw = env.GUARDIA_WHATSAPP?.trim().toLowerCase();
  let mode: WhatsappMode = raw === "on" ? "on" : raw === "test" ? "test" : "off";
  // Al grupo de verdad, sólo desde producción.
  if (mode === "on" && env.VERCEL_ENV !== "production") mode = "test";

  let hermes: WhatsappConfig["hermes"] = null;
  const url = env.HERMES_URL?.trim();
  if (url) {
    try {
      const parsed = new URL(url);
      const local = ["localhost", "127.0.0.1"].includes(parsed.hostname);
      if (parsed.protocol === "https:" || local) {
        hermes = {
          baseUrl: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`,
          audience: env.HERMES_AUDIENCE?.trim() || parsed.origin,
        };
      }
    } catch {
      // Una URL que no es URL: como si no estuviera.
    }
  }

  const productionHost = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  const publicUrl =
    env.INSTANCE_URL?.trim() ||
    (productionHost ? `https://${productionHost}` : "");

  return {
    mode,
    destino: mode === "on" ? "guardia" : "guardia-test",
    hermes,
    publicUrl: publicUrl ? publicUrl.replace(/\/+$/, "") : null,
  };
}

/** Lo que la vuelta le da a WhatsApp: después de esto no arranca otro envío. */
const STEP_BUDGET_MS = 20_000;
/** Y esto como mucho, aunque algo se cuelgue: la vuelta sigue sin esperar. */
const STEP_HARD_LIMIT_MS = 30_000;
/** Hermes deja 30 por minuto; las vueltas son cada 2. */
const MAX_SENDS_PER_ROUND = 12;
/**
 * Con estos errores no tiene sentido seguir en esta vuelta: Hermes no está,
 * nos frenó o no nos deja entrar. La próxima vuelta lo vuelve a intentar.
 */
const STOP_CODES = new Set([
  "limite",
  "sin_respuesta",
  "sin_token",
  "token_invalido",
  "cliente_desconocido",
  "sin_permiso",
  "destino_no_permitido",
]);

export type WhatsappRoundResult = {
  mode: WhatsappMode;
  sent: number;
  failed: number;
  /** Por qué no se mandó nada o se cortó antes: un `codigo`, nunca datos. */
  stopped: string | null;
};

export type WhatsappDeps = {
  env?: Record<string, string | undefined>;
  client?: HermesClient;
  /** Para las pruebas: el reloj del presupuesto de la vuelta. */
  clock?: () => number;
  /** Para las pruebas: el tiempo máximo de todo el paso. */
  hardLimitMs?: number;
};

function errorMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

function shouldStop(failure: HermesFailure) {
  return (
    STOP_CODES.has(failure.codigo) ||
    (failure.status !== null && failure.status >= 500)
  );
}

/** Lo que hace falta de cada noche del tablero (`BoardNight` alcanza). */
type RoundNight = WhatsappNight & Pick<BoardNight, "tenantSlug">;
type RoundBoard = { nights: RoundNight[] };

async function runStep(
  board: RoundBoard,
  now: Date,
  config: WhatsappConfig & { hermes: NonNullable<WhatsappConfig["hermes"]> },
  deps: WhatsappDeps,
): Promise<WhatsappRoundResult> {
  const clock = deps.clock ?? Date.now;
  const deadline = clock() + STEP_BUDGET_MS;
  const client = deps.client ?? createHermesClient(config.hermes);
  const { destino } = config;
  const result: WhatsappRoundResult = {
    mode: config.mode,
    sent: 0,
    failed: 0,
    stopped: null,
  };

  const nightKeys = board.nights.map((night) => night.key);
  const [testInstanceIds, state, stored] = await Promise.all([
    getTestInstanceIds(),
    loadWhatsappState({ destino, nightKeys, now }),
    getStoredNights(nightKeys),
  ]);

  // Las noches anteriores, sólo para las que cerraron (el mensaje de cierre).
  const closed = board.nights.filter(
    (night) =>
      night.closed && !night.isTest && !testInstanceIds.has(night.instanceId),
  );
  const history = new Map<string, PastNight[]>();
  if (closed.length > 0) {
    const past = await getHistoryFor(
      closed,
      closed.map((night) => night.nightDate).sort().at(-1)!,
    );
    for (const night of closed) {
      history.set(
        night.key,
        (past.get(historyId(night.instanceId, night.tenantSlug)) ?? [])
          .filter((row) => row.nightDate < night.nightDate)
          .map((row) => ({ nightDate: row.nightDate, record: row.record })),
      );
    }
  }

  const plan = planWhatsapp({
    now,
    destino,
    publicUrl: config.publicUrl,
    nights: board.nights,
    testInstanceIds,
    stored,
    history,
    alerts: state.alerts,
    sent: state.sent,
  });

  const guardias = new Map(plan.guardias);
  const outcome = new Map<string, "sent" | "failed">();
  let attempted = 0;
  const canSend = () =>
    result.stopped === null &&
    attempted < MAX_SENDS_PER_ROUND &&
    clock() < deadline;
  const fail = async (id: number, kind: string, failure: HermesFailure) => {
    result.failed++;
    await finishSend(id, { status: "failed", error: failure.codigo }, now);
    console.warn("[guardia/whatsapp] Send failed", {
      kind,
      codigo: failure.codigo,
      status: failure.status,
    });
    if (shouldStop(failure)) result.stopped = failure.codigo;
  };
  /** Reserva la fila (o suma un intento) antes de llamar a Hermes. */
  const claim = async (
    retry: { id: number } | null,
    send: Parameters<typeof reserveSend>[0],
  ) => {
    if (retry) {
      await retrySend(retry.id, now);
      return retry.id;
    }
    return reserveSend(send, now);
  };

  for (const open of plan.opens) {
    if (!canSend()) break;
    attempted++;
    const id = await claim(open.retry, {
      sendKey: open.sendKey,
      destino,
      kind: "guardia",
      nightKey: open.nightKey,
      alertId: null,
      titulo: open.nombre,
    });
    if (id === null) continue;
    const opened = await client.openGuardia({
      nombre: open.nombre,
      horas: open.horas,
      silencio_min: open.silencioMin,
    });
    if (opened.ok) {
      result.sent++;
      guardias.set(open.nightKey, opened.id);
      await finishSend(id, { status: "sent", hermesId: opened.id }, now);
    } else {
      await fail(id, "guardia", opened);
    }
  }

  for (const message of plan.messages) {
    if (!canSend()) break;
    attempted++;
    // Un reintento sale igual que la primera vez, con la misma guardia.
    const guardiaId = message.retry
      ? message.retry.guardiaId
      : message.nightKey
        ? (guardias.get(message.nightKey) ?? null)
        : null;
    const id = await claim(message.retry, {
      sendKey: message.sendKey,
      destino,
      kind: message.kind,
      nightKey: message.nightKey,
      alertId: message.alertId,
      nivel: message.nivel,
      titulo: message.titulo,
      texto: message.texto,
      guardiaId,
      respondeA: message.respondeA,
    });
    if (id === null) continue;
    const response = await client.sendMessage(
      {
        texto: message.texto,
        nivel: message.nivel,
        titulo: message.titulo,
        destino,
        ...(guardiaId ? { guardia_id: guardiaId } : {}),
        ...(message.respondeA ? { responde_a: message.respondeA } : {}),
      },
      idempotencyKeyFor(message.sendKey),
    );
    // Esa clave ya se usó con otro cuerpo: el mensaje ya había salido.
    if (response.ok || response.codigo === "idempotencia_distinta") {
      result.sent++;
      outcome.set(message.sendKey, "sent");
      await finishSend(
        id,
        { status: "sent", hermesId: response.ok ? response.id : null },
        now,
      );
    } else {
      outcome.set(message.sendKey, "failed");
      await fail(id, message.kind, response);
    }
  }

  for (const end of plan.ends) {
    if (!canSend()) break;
    // El cierre sale antes que el fin de la guardia; si no salió, la próxima.
    if (end.waitFor && outcome.get(end.waitFor) !== "sent") continue;
    attempted++;
    const id = await claim(end.retry, {
      sendKey: end.sendKey,
      destino,
      kind: "fin-guardia",
      nightKey: end.nightKey,
      alertId: null,
      guardiaId: end.guardiaId,
    });
    if (id === null) continue;
    const ended = await client.endGuardia(end.guardiaId);
    // Si Hermes ya no la tiene (se cerró sola), también terminó.
    if (ended.ok || ended.codigo === "no_encontrado") {
      result.sent++;
      await finishSend(id, { status: "sent", hermesId: end.guardiaId }, now);
    } else {
      await fail(id, "fin-guardia", ended);
    }
  }

  if (result.sent + result.failed > 0) {
    console.info("[guardia/whatsapp] Round", {
      mode: result.mode,
      sent: result.sent,
      failed: result.failed,
      stopped: result.stopped,
    });
  }
  return result;
}

/**
 * Lo que la vuelta de control le pasa a WhatsApp, ya con las noches y los
 * avisos guardados. Siempre vuelve: nunca tira y no tarda más de
 * `STEP_HARD_LIMIT_MS`.
 */
export async function sendRoundToWhatsapp(
  board: RoundBoard,
  now: Date,
  deps: WhatsappDeps = {},
): Promise<WhatsappRoundResult> {
  const config = whatsappConfig(deps.env);
  const idle = (stopped: string | null): WhatsappRoundResult => ({
    mode: config.mode,
    sent: 0,
    failed: 0,
    stopped,
  });
  if (config.mode === "off") return idle(null);
  if (!config.hermes) {
    console.error("[guardia/whatsapp] HERMES_URL is missing or invalid");
    return idle("sin_hermes_url");
  }
  const hermes = config.hermes;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<WhatsappRoundResult>((resolve) => {
    timer = setTimeout(() => {
      console.error("[guardia/whatsapp] Step took too long, the round goes on");
      resolve(idle("tiempo_agotado"));
    }, deps.hardLimitMs ?? STEP_HARD_LIMIT_MS);
  });
  try {
    return await Promise.race([
      runStep(board, now, { ...config, hermes }, deps),
      limit,
    ]);
  } catch (error) {
    console.error("[guardia/whatsapp] Step failed", { error: errorMessage(error) });
    return idle("error");
  } finally {
    clearTimeout(timer);
  }
}
