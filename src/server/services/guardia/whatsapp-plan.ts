import { formatNumber, type ProjectionView } from "@/lib/guardia-labels";
import type { Severity } from "@/lib/guardia-rules";
import {
  bestWindow,
  comparableNights,
  entriesInLast,
  type NightRecord,
} from "@/lib/night-record";
import {
  formatDuration,
  formatIn,
  formatNightDate,
  formatTime,
} from "@/lib/time";
import type { guardiaAlerts, whatsappMessages } from "@/server/db/schema";
import {
  type Destino,
  type Nivel,
  TITLE_MAX,
} from "@/server/services/guardia/hermes";
import type { BoardNight } from "@/server/services/guardia/tonight";

/**
 * Qué se manda por WhatsApp en cada vuelta, sin IA y sin red: recibe el
 * tablero, los avisos de `guardia_alerts` y lo que ya se mandó, y devuelve los
 * envíos. Al grupo va sólo lo que pide atención; lo demás queda en el tablero:
 * 1. Unos 90 minutos antes de abrir, una vez: todo listo o qué falta.
 * 2. Con la puerta abierta, un resumen fijo al ritmo de la puerta: cada 10
 *    minutos si entra gente, cada 30 si entra poca y ninguno si hace una hora
 *    que casi no entra nadie (ver `doorPace`).
 * 3. Cada alerta al abrirse, un "sigue" cada 15 minutos como mucho mientras
 *    siga abierta y un "resuelto" al cerrarse.
 * 4. Cada entrada usada dos veces, al momento y una sola vez: las que llegan
 *    en la misma vuelta, juntas en un mensaje.
 * 5. Al cerrar la noche: el total, la comparación con las anteriores y el link.
 * Las noches chicas y las instalaciones de prueba no mandan nada.
 */

export type MessageKind =
  | "pre-apertura"
  | "resumen"
  | "alerta"
  | "sigue"
  | "resuelto"
  | "escaneo-doble"
  | "cierre";

export type WhatsappNight = Pick<
  BoardNight,
  | "key"
  | "href"
  | "instanceId"
  | "tenantName"
  | "nightDate"
  | "startsAt"
  | "endsAt"
  | "state"
  | "closed"
  | "isTest"
  | "eventCount"
> & {
  metrics: Pick<
    NonNullable<BoardNight["metrics"]>,
    | "valid"
    | "entered"
    | "percent"
    | "last10Minutes"
    | "previous10Minutes"
    | "lastEntryLabel"
  > | null;
  projection: Pick<
    ProjectionView,
    "rangeLabel" | "verdict" | "deltaLabel"
  > | null;
};

export type AlertRow = Pick<
  typeof guardiaAlerts.$inferSelect,
  | "id"
  | "kind"
  | "rule"
  | "severity"
  | "instanceId"
  | "nightKey"
  | "title"
  | "detail"
  | "firstSeenAt"
  | "resolvedAt"
>;

export type SentRow = Pick<
  typeof whatsappMessages.$inferSelect,
  | "id"
  | "sendKey"
  | "kind"
  | "nightKey"
  | "alertId"
  | "nivel"
  | "titulo"
  | "texto"
  | "guardiaId"
  | "respondeA"
  | "hermesId"
  | "status"
  | "error"
  | "attempts"
  | "createdAt"
  | "sentAt"
>;

export type StoredNightLite = { record: NightRecord };
export type PastNight = { nightDate: string; record: NightRecord };

export type PlannedMessage = {
  kind: MessageKind;
  sendKey: string;
  nightKey: string | null;
  alertId: number | null;
  nivel: Nivel;
  titulo: string;
  texto: string;
  respondeA: string | null;
  /** Un envío que ya se intentó: va con el mismo cuerpo y la misma guardia. */
  retry: { id: number; guardiaId: string | null } | null;
  /** Menor, antes: si la vuelta no llega a todo, lo urgente sale primero. */
  priority: number;
};

export type PlannedGuardia = {
  sendKey: string;
  nightKey: string;
  nombre: string;
  horas: number;
  silencioMin: number;
  retry: { id: number } | null;
};

export type PlannedGuardiaEnd = {
  sendKey: string;
  nightKey: string;
  guardiaId: string;
  /**
   * El cierre que tiene que salir antes, en esta misma vuelta: si no sale, la
   * guardia sigue abierta y se cierra en la próxima.
   */
  waitFor: string | null;
  retry: { id: number } | null;
};

export type WhatsappPlan = {
  /** Las guardias de Hermes abiertas, por noche. */
  guardias: Map<string, string>;
  opens: PlannedGuardia[];
  messages: PlannedMessage[];
  ends: PlannedGuardiaEnd[];
};

export type PlanInput = {
  now: Date;
  destino: Destino;
  /** La URL de Pluto para el link a la noche; null, sin link. */
  publicUrl: string | null;
  /** Las noches del tablero, con las de prueba marcadas. */
  nights: WhatsappNight[];
  testInstanceIds: Set<string>;
  /** Lo guardado de cada noche (el resumen completo, para el cierre). */
  stored: Map<string, StoredNightLite>;
  /** Las noches cerradas anteriores de cada noche, de la más nueva a la más vieja. */
  history: Map<string, PastNight[]>;
  /** Alertas abiertas o resueltas hace poco y los hechos de las noches del tablero. */
  alerts: AlertRow[];
  /** Lo que ya se mandó a este destino. */
  sent: SentRow[];
};

const MINUTE = 60_000;
/** Debajo de esto, la noche no manda nada. */
export const SMALL_NIGHT_TICKETS = 100;
/** Con la puerta movida (entra gente), un resumen cada 10 minutos. */
export const SUMMARY_EVERY_MINUTES = 10;
/** Con la puerta lenta, uno cada 30. */
export const SLOW_SUMMARY_EVERY_MINUTES = 30;
/**
 * La puerta está movida con esto o más en los últimos 20 minutos (los dos
 * tramos de 10 del resumen). Con menos, lenta; con menos en toda la última
 * hora, quieta: sin resúmenes hasta que se vuelva a mover o cierre.
 */
export const DOOR_MOVING_ENTRIES = 5;
export const QUIET_DOOR_MINUTES = 60;
/** Las vueltas corren cada 2 minutos con un poco de demora: 9 ya son 10. */
const ROUND_SLACK_MINUTES = 1;
export const STILL_OPEN_EVERY_MINUTES = 15;
/**
 * Si la guardia de Hermes no recibe nada en este rato, avisa "Sin novedades"
 * (y repite cada 30 minutos). Tiene que ser más largo que el resumen de la
 * puerta lenta, con margen: si no, sale entre resumen y resumen. Con la puerta
 * quieta sí sale, y eso dice lo que pasa: no hay novedades.
 */
export const GUARDIA_SILENCE_MINUTES = SLOW_SUMMARY_EVERY_MINUTES + 10;
/**
 * Una entrada usada dos veces es noticia un rato: si la llave se prende a
 * mitad de la noche, las de antes no salen.
 */
export const DOUBLE_SCAN_FRESH_MINUTES = 15;
/** El aviso de antes de abrir sale si se vio hace menos que esto. */
const PRE_OPEN_FRESH_MINUTES = 30;
/** Un "resuelto" más viejo que esto ya no se manda. */
const RESOLVED_FRESH_MINUTES = 60;
/** Una noche que empieza en menos que esto ya cuenta como activa. */
const ACTIVE_BEFORE_START_MINUTES = 120;
/**
 * Un mensaje se reintenta mientras importe (la alerta sigue abierta, la noche
 * sigue en el tablero…): cada vuelta frena en el primer error de Hermes, así
 * que esto es a lo sumo uno cada 2 minutos. El tope es por las dudas.
 */
export const MAX_ATTEMPTS = 30;
/** Abrir o terminar una guardia: si no sale, Hermes la cierra sola. */
export const GUARDIA_MAX_ATTEMPTS = 3;
/** Errores que no se arreglan reintentando el mismo cuerpo. */
const FINAL_ERRORS = new Set(["cuerpo_invalido", "idempotencia_distinta"]);

const PRIORITY: Record<MessageKind | "critico", number> = {
  critico: 0,
  alerta: 1,
  "escaneo-doble": 1,
  resuelto: 2,
  cierre: 3,
  "pre-apertura": 4,
  resumen: 5,
  sigue: 6,
};

export function nivelFor(severity: Severity): Nivel {
  if (severity === "critical") return "critico";
  if (severity === "warning") return "alerta";
  return "info";
}

/** Hermes corta el título en 80 caracteres; mejor cortarlo bien acá. */
export function fitTitle(title: string, max = TITLE_MAX) {
  const clean = title.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** "2026-12-05T03:10": una clave de envío por minuto. */
function minuteStamp(now: Date) {
  return now.toISOString().slice(0, 16);
}

const minutesBetween = (from: Date, to: Date) =>
  (to.getTime() - from.getTime()) / MINUTE;

const percentOf = (part: number, total: number) =>
  total > 0 ? Math.round((part / total) * 100) : 0;

export function nightLink(publicUrl: string | null, href: string | null) {
  if (!publicUrl) return null;
  return `${publicUrl.replace(/\/+$/, "")}${href ?? "/guardia"}`;
}

/** Las entradas de la noche: las de esta vuelta, o las guardadas. */
export function nightTickets(
  night: Pick<WhatsappNight, "metrics">,
  stored: StoredNightLite | undefined,
) {
  return night.metrics?.valid ?? stored?.record.tickets.valid ?? null;
}

/** Sin saber cuántas entradas tiene, no es chica: mejor avisar de más. */
export function isSmallNight(
  night: Pick<WhatsappNight, "metrics">,
  stored: StoredNightLite | undefined,
) {
  const tickets = nightTickets(night, stored);
  return tickets !== null && tickets < SMALL_NIGHT_TICKETS;
}

/**
 * Cuánto se mueve la puerta, para el ritmo de los resúmenes: `busy` si entró
 * gente en los últimos 20 minutos, `slow` si entró poca, `quiet` si casi nadie
 * en la última hora (lo dice la curva guardada en esta misma vuelta) y
 * `unknown` si esta vuelta no trajo métricas.
 */
export type DoorPace = "busy" | "slow" | "quiet" | "unknown";

export function doorPace(
  night: Pick<WhatsappNight, "metrics">,
  stored: StoredNightLite | undefined,
  now: Date,
): DoorPace {
  const metrics = night.metrics;
  if (!metrics) return "unknown";
  if (metrics.last10Minutes + metrics.previous10Minutes >= DOOR_MOVING_ENTRIES) {
    return "busy";
  }
  const curve = stored?.record.entriesPerMinute;
  if (curve && entriesInLast(curve, now, QUIET_DOOR_MINUTES) < DOOR_MOVING_ENTRIES) {
    return "quiet";
  }
  return "slow";
}

/**
 * Cada cuántos minutos sale el resumen con la puerta así; null, ninguno. Sin
 * métricas sigue cada 10, como siempre: el resumen dice que no llegaron.
 */
export function summaryEveryMinutes(pace: DoorPace) {
  if (pace === "quiet") return null;
  return pace === "slow" ? SLOW_SUMMARY_EVERY_MINUTES : SUMMARY_EVERY_MINUTES;
}

// ---------------------------------------------------------------- Textos ---

type Body = { nivel: Nivel; titulo: string; texto: string };

const lines = (...parts: (string | null | false | undefined)[]) =>
  parts.filter((part): part is string => Boolean(part)).join("\n");

const alertLine = (alert: Pick<AlertRow, "title" | "detail">) =>
  `- ${alert.title}${alert.detail ? `: ${alert.detail}` : ""}`;

/** Una vez, unos 90 minutos antes de abrir: todo listo o qué falta. */
export function preOpenMessage(
  night: WhatsappNight,
  openAlerts: Pick<AlertRow, "title" | "detail">[],
  now: Date,
  link: string | null,
): Body {
  const startsAt = new Date(night.startsAt);
  const facts = [
    `- Entradas: ${night.metrics ? formatNumber(night.metrics.valid) : "sin dato"}`,
    `- Eventos: ${formatNumber(night.eventCount)}`,
    `- Abre ${formatIn(startsAt, now)}`,
  ];
  const ready = openAlerts.length === 0;
  return {
    nivel: ready ? "info" : "alerta",
    titulo: fitTitle(`${night.tenantName} abre a las ${formatTime(startsAt)}`),
    texto: ready
      ? lines("*Todo listo*", ...facts, link)
      : lines(
          "*Falta revisar*",
          ...openAlerts.map(alertLine),
          "",
          ...facts,
          link,
        ),
  };
}

function projectionLine(projection: WhatsappNight["projection"]) {
  if (!projection) return null;
  const pace =
    projection.verdict === "better"
      ? "viene mejor"
      : projection.verdict === "slower"
        ? "viene más lento"
        : projection.verdict === "usual"
          ? "como siempre"
          : null;
  const extra = [pace, projection.deltaLabel].filter(Boolean).join(", ");
  return `- Proyección: ${projection.rangeLabel}${extra ? ` (${extra})` : ""}`;
}

function doorLine(
  metrics: NonNullable<WhatsappNight["metrics"]>,
  doorStopped: boolean,
) {
  if (doorStopped) {
    return `- Puerta: *frenada*, último ingreso ${metrics.lastEntryLabel}`;
  }
  if (metrics.last10Minutes > 0) return "- Puerta: entrando";
  return `- Puerta: quieta, último ingreso ${metrics.lastEntryLabel}`;
}

/** Con la puerta abierta, al ritmo de la puerta: siempre las mismas líneas. */
export function summaryMessage(
  night: WhatsappNight,
  context: { doorStopped: boolean; openAlerts: number },
  now: Date,
): Body {
  const metrics = night.metrics;
  return {
    nivel: "info",
    titulo: fitTitle(`${night.tenantName} · ${formatTime(now)}`),
    texto: metrics
      ? lines(
          `- Entraron: ${formatNumber(metrics.entered)} de ${formatNumber(metrics.valid)} (${metrics.percent} %)`,
          `- Últimos 10 min: ${formatNumber(metrics.last10Minutes)} (los 10 anteriores: ${formatNumber(metrics.previous10Minutes)})`,
          projectionLine(night.projection),
          doorLine(metrics, context.doorStopped),
          context.openAlerts > 0 &&
            `- Alertas abiertas: ${formatNumber(context.openAlerts)}`,
        )
      : lines(
          "- No llegaron las métricas en esta vuelta",
          context.openAlerts > 0 &&
            `- Alertas abiertas: ${formatNumber(context.openAlerts)}`,
        ),
  };
}

export function alertMessage(
  alert: Pick<AlertRow, "severity" | "title" | "detail">,
  link: string | null,
): Body {
  return {
    nivel: nivelFor(alert.severity),
    titulo: fitTitle(alert.title),
    texto: lines(alert.detail ?? "Sin más detalle.", link),
  };
}

/**
 * Entradas que se usaron dos veces: dos celulares las aceptaron sin conexión.
 * Sólo la cuenta, nunca de quién ni qué entrada; el detalle está en la noche.
 */
export function doubleScanMessage(
  night: Pick<WhatsappNight, "tenantName">,
  notices: Pick<AlertRow, "severity">[],
  link: string | null,
): Body {
  const count = notices.length;
  const severity: Severity = notices.some((row) => row.severity === "critical")
    ? "critical"
    : notices.some((row) => row.severity === "warning")
      ? "warning"
      : "info";
  return {
    nivel: nivelFor(severity),
    titulo: fitTitle(
      count === 1
        ? `Una entrada se usó dos veces en ${night.tenantName}`
        : `${formatNumber(count)} entradas se usaron dos veces en ${night.tenantName}`,
    ),
    texto: lines(
      count === 1
        ? "Dos celulares la aceptaron sin conexión."
        : `${formatNumber(count)} entradas se usaron dos veces en los últimos minutos: cada una la aceptaron dos celulares sin conexión.`,
      link,
    ),
  };
}

export function stillOpenMessage(
  alert: Pick<AlertRow, "severity" | "title" | "detail" | "firstSeenAt">,
  now: Date,
): Body {
  return {
    nivel: nivelFor(alert.severity),
    titulo: fitTitle(`Sigue: ${alert.title}`),
    texto: lines(
      alert.detail,
      `Abierta hace ${formatDuration(minutesBetween(alert.firstSeenAt, now))}.`,
    ),
  };
}

export function resolvedMessage(
  alert: Pick<AlertRow, "title" | "firstSeenAt" | "resolvedAt">,
): Body {
  const resolvedAt = alert.resolvedAt ?? alert.firstSeenAt;
  return {
    nivel: "info",
    titulo: fitTitle(`Resuelto: ${alert.title}`),
    texto: `Duró ${formatDuration(minutesBetween(alert.firstSeenAt, resolvedAt))} (${formatTime(alert.firstSeenAt)} a ${formatTime(resolvedAt)}).`,
  };
}

/** Cómo terminó contra las noches anteriores de la productora. */
function comparisonLines(today: NightRecord["tickets"], past: PastNight[]) {
  const comparable = comparableNights(past.map((night) => night.record));
  const result: string[] = [];
  if (comparable.length >= 2) {
    const rates = comparable
      .map((record) => record.tickets.entered / record.tickets.valid)
      .sort((a, b) => a - b);
    const low = Math.round(rates[0] * 100);
    const high = Math.round(rates.at(-1)! * 100);
    const rate = percentOf(today.entered, today.valid);
    const verdict =
      rate > high
        ? "por encima de lo habitual"
        : rate < low
          ? "por debajo de lo habitual"
          : "dentro de lo habitual";
    result.push(
      `- Contra otros ${comparable.length} eventos: ${verdict} (${low} % a ${high} %)`,
    );
  }
  const previous = past.find(
    (night) => comparableNights([night.record]).length > 0,
  );
  if (previous) {
    const { entered, valid } = previous.record.tickets;
    result.push(
      `- El anterior (${formatNightDate(previous.nightDate)}): ${formatNumber(entered)} de ${formatNumber(valid)} (${percentOf(entered, valid)} %)`,
    );
  }
  return result;
}

/** Al cerrar: el total, la comparación con las anteriores y el link. */
export function closingMessage(
  night: WhatsappNight,
  stored: StoredNightLite | undefined,
  past: PastNight[],
  link: string | null,
): Body {
  const record = stored?.record ?? null;
  const tickets = record?.tickets ?? {
    valid: night.metrics?.valid ?? 0,
    entered: night.metrics?.entered ?? 0,
  };
  const peak = record ? bestWindow(record.entriesPerMinute, 15) : null;
  return {
    nivel: "info",
    titulo: fitTitle(
      `Cerró ${night.tenantName} ${formatNightDate(night.nightDate)}`,
    ),
    texto: lines(
      `- Entraron: ${formatNumber(tickets.entered)} de ${formatNumber(tickets.valid)} (${percentOf(tickets.entered, tickets.valid)} %)`,
      record?.lastEntryAt &&
        `- Último ingreso: ${formatTime(new Date(record.lastEntryAt))}`,
      peak &&
        peak.entries > 0 &&
        `- Mejor cuarto de hora: ${formatNumber(peak.entries)} desde las ${formatTime(peak.startsAt)}`,
      ...(record ? comparisonLines(record.tickets, past) : []),
      link,
    ),
  };
}

/** El nombre de la guardia en Hermes: sale en el "Sin novedades". */
export function guardiaName(night: Pick<WhatsappNight, "tenantName" | "nightDate">) {
  return fitTitle(`${night.tenantName} ${formatNightDate(night.nightDate)}`, 60);
}

/** Hasta un rato después del fin cargado; si cierra antes, se termina antes. */
export function guardiaHours(endsAt: Date, now: Date) {
  const hours = (endsAt.getTime() + 3 * 3_600_000 - now.getTime()) / 3_600_000;
  return Math.round(Math.min(14, Math.max(2, hours)) * 10) / 10;
}

// ------------------------------------------------------------------ Plan ---

/**
 * Un envío de una sola vez: nuevo, a reintentar (falló, o quedó a medias en
 * una vuelta que se cortó) o ya hecho. Uno a medias se reintenta con la misma
 * `Idempotency-Key` y el mismo cuerpo: si Hermes ya lo tenía, no lo repite.
 */
function oneShot(row: SentRow | undefined, maxAttempts = MAX_ATTEMPTS) {
  if (!row) return { state: "new" as const };
  if (row.status === "sent" || row.attempts >= maxAttempts) {
    return { state: "done" as const };
  }
  if (row.status === "failed" && FINAL_ERRORS.has(row.error ?? "")) {
    return { state: "done" as const };
  }
  return { state: "retry" as const, row };
}

/** Cuándo salió (o, si no se sabe, cuándo se intentó). */
const sentTime = (row: SentRow) => row.sentAt ?? row.createdAt;

function latest(rows: SentRow[]) {
  return rows.reduce<SentRow | null>(
    (best, row) => (!best || sentTime(row) > sentTime(best) ? row : best),
    null,
  );
}

export function planWhatsapp(input: PlanInput): WhatsappPlan {
  const { now, destino, nights, alerts, sent, testInstanceIds } = input;
  const keyOf = (...parts: (string | number)[]) => [destino, ...parts].join("|");
  const byKey = new Map(sent.map((row) => [row.sendKey, row]));
  const nightsByKey = new Map(nights.map((night) => [night.key, night]));

  // Una guardia terminó si ya se pidió terminarla (o se dejó de intentar).
  const ended = new Set(
    sent
      .filter(
        (row) =>
          row.kind === "fin-guardia" &&
          row.guardiaId &&
          (row.status !== "failed" || row.attempts >= GUARDIA_MAX_ATTEMPTS),
      )
      .map((row) => row.guardiaId!),
  );
  const guardias = new Map<string, string>();
  for (const row of sent) {
    if (
      row.kind === "guardia" &&
      row.status === "sent" &&
      row.hermesId &&
      row.nightKey &&
      !ended.has(row.hermesId)
    ) {
      guardias.set(row.nightKey, row.hermesId);
    }
  }

  const notice = (nightKey: string, rule: string) =>
    alerts.find(
      (row) =>
        row.kind === "notice" && row.nightKey === nightKey && row.rule === rule,
    );
  const openAlerts = alerts.filter(
    (row) =>
      row.kind === "alert" &&
      row.resolvedAt === null &&
      !(row.instanceId && testInstanceIds.has(row.instanceId)),
  );
  const muted = (night: WhatsappNight) =>
    night.isTest ||
    testInstanceIds.has(night.instanceId) ||
    isSmallNight(night, input.stored.get(night.key));
  const doorOpen = (night: WhatsappNight) =>
    !night.closed && Boolean(notice(night.key, "abrio-la-puerta"));
  const isActive = (night: WhatsappNight) =>
    !night.closed &&
    (night.state === "live" ||
      doorOpen(night) ||
      (night.state === "upcoming" &&
        minutesBetween(now, new Date(night.startsAt)) <=
          ACTIVE_BEFORE_START_MINUTES));
  const watched = (nightKey: string) =>
    guardias.has(nightKey) ||
    sent.some(
      (row) =>
        row.nightKey === nightKey &&
        row.status === "sent" &&
        row.kind !== "pre-apertura",
    );
  const linkOf = (nightKey: string | null) =>
    nightLink(
      input.publicUrl,
      nightKey ? (nightsByKey.get(nightKey)?.href ?? null) : null,
    );

  const messages: PlannedMessage[] = [];
  const opens: PlannedGuardia[] = [];
  const ends: PlannedGuardiaEnd[] = [];

  /** Agrega un envío de una sola vez, o su reintento con el cuerpo guardado. */
  const once = (
    sendKey: string,
    base: Pick<PlannedMessage, "kind" | "nightKey" | "alertId" | "priority">,
    build: () => Body & { respondeA?: string | null },
  ) => {
    const status = oneShot(byKey.get(sendKey));
    if (status.state === "done") return;
    if (status.state === "retry" && status.row.titulo && status.row.texto) {
      messages.push({
        ...base,
        sendKey,
        nivel: status.row.nivel ?? "info",
        titulo: status.row.titulo,
        texto: status.row.texto,
        respondeA: status.row.respondeA,
        retry: { id: status.row.id, guardiaId: status.row.guardiaId },
      });
      return;
    }
    const body = build();
    messages.push({
      ...base,
      sendKey,
      nivel: body.nivel,
      titulo: body.titulo,
      texto: body.texto,
      respondeA: body.respondeA ?? null,
      retry: status.state === "retry" ? { id: status.row.id, guardiaId: null } : null,
    });
  };

  /**
   * Las entradas usadas dos veces de una noche: el reintento de lo que no
   * salió y un solo mensaje con las nuevas. Un envío cubre todo lo anotado
   * hasta la vuelta en que se pidió (los avisos se anotan en esa misma vuelta,
   * antes de WhatsApp): así cada una sale una vez, aunque lleguen varias juntas.
   */
  const planDoubleScans = (night: WhatsappNight) => {
    const base = {
      kind: "escaneo-doble" as const,
      nightKey: night.key,
      priority: PRIORITY["escaneo-doble"],
    };
    const earlier = sent.filter(
      (row) => row.kind === "escaneo-doble" && row.nightKey === night.key,
    );
    for (const row of earlier) {
      // Siempre con el cuerpo guardado; armarlo de nuevo es por las dudas.
      once(row.sendKey, { ...base, alertId: row.alertId }, () =>
        doubleScanMessage(night, [{ severity: "warning" }], linkOf(night.key)),
      );
    }
    const fresh = alerts
      .filter((row) => {
        if (row.kind !== "notice" || row.rule !== "escaneo-doble") return false;
        if (row.nightKey !== night.key) return false;
        // Anotado en esta vuelta o antes, y hace poco.
        const age = minutesBetween(row.firstSeenAt, now);
        if (age < 0 || age > DOUBLE_SCAN_FRESH_MINUTES) return false;
        return !earlier.some((done) => row.firstSeenAt <= done.createdAt);
      })
      .sort(
        (a, b) =>
          a.firstSeenAt.getTime() - b.firstSeenAt.getTime() || a.id - b.id,
      );
    const sendKey = keyOf("escaneo-doble", night.key, minuteStamp(now));
    if (fresh.length === 0 || byKey.has(sendKey)) return;
    once(sendKey, { ...base, alertId: fresh[0].id }, () =>
      doubleScanMessage(night, fresh, linkOf(night.key)),
    );
  };

  // --- Las noches: antes de abrir, la puerta abierta y el cierre.
  for (const night of nights) {
    if (muted(night)) continue;
    const closeKey = keyOf("cierre", night.key);
    const closing = byKey.has(closeKey);
    const nightAlerts = openAlerts.filter((row) => row.nightKey === night.key);

    const opensSoon = notice(night.key, "abre-pronto");
    if (
      opensSoon &&
      night.state === "upcoming" &&
      !night.closed &&
      minutesBetween(opensSoon.firstSeenAt, now) <= PRE_OPEN_FRESH_MINUTES
    ) {
      once(
        keyOf("pre-apertura", night.key),
        {
          kind: "pre-apertura",
          nightKey: night.key,
          alertId: null,
          priority: PRIORITY["pre-apertura"],
        },
        () =>
          preOpenMessage(
            night,
            openAlerts.filter(
              (row) =>
                row.nightKey === night.key ||
                (row.nightKey === null &&
                  (row.instanceId === null ||
                    row.instanceId === night.instanceId)),
            ),
            now,
            linkOf(night.key),
          ),
      );
    }

    if (doorOpen(night) && !closing) {
      const guardiaKey = keyOf("guardia", night.key);
      const guardiaRow = byKey.get(guardiaKey);
      // Una guardia que quizá se abrió (sin respuesta) no se vuelve a pedir:
      // quedaría una de más avisando "Sin novedades".
      const canOpen =
        !guardiaRow ||
        (guardiaRow.status === "failed" &&
          guardiaRow.error !== "sin_respuesta" &&
          guardiaRow.attempts < GUARDIA_MAX_ATTEMPTS);
      if (!guardias.has(night.key) && canOpen) {
        opens.push({
          sendKey: guardiaKey,
          nightKey: night.key,
          nombre: guardiaName(night),
          horas: guardiaHours(new Date(night.endsAt), now),
          silencioMin: GUARDIA_SILENCE_MINUTES,
          retry: guardiaRow ? { id: guardiaRow.id } : null,
        });
      }

      // El primero sale siempre, al abrir; después, al ritmo de la puerta.
      const last = latest(
        sent.filter(
          (row) =>
            row.kind === "resumen" &&
            row.nightKey === night.key &&
            row.status !== "failed",
        ),
      );
      const every = summaryEveryMinutes(
        doorPace(night, input.stored.get(night.key), now),
      );
      if (
        !last ||
        (every !== null &&
          minutesBetween(sentTime(last), now) >= every - ROUND_SLACK_MINUTES)
      ) {
        const body = summaryMessage(
          night,
          {
            doorStopped: nightAlerts.some((row) => row.rule === "puerta-quieta"),
            openAlerts: nightAlerts.length,
          },
          now,
        );
        messages.push({
          kind: "resumen",
          sendKey: keyOf("resumen", night.key, minuteStamp(now)),
          nightKey: night.key,
          alertId: null,
          ...body,
          respondeA: null,
          retry: null,
          priority: PRIORITY.resumen,
        });
      }
    }

    if (!night.closed) planDoubleScans(night);

    if (night.closed && watched(night.key)) {
      once(
        closeKey,
        {
          kind: "cierre",
          nightKey: night.key,
          alertId: null,
          priority: PRIORITY.cierre,
        },
        () =>
          closingMessage(
            night,
            input.stored.get(night.key),
            input.history.get(night.key) ?? [],
            linkOf(night.key),
          ),
      );
    }
  }

  // --- Las alertas: al abrirse, "sigue" cada 15 minutos y "resuelto".
  const shouldSend = (alert: AlertRow) => {
    if (alert.instanceId && testInstanceIds.has(alert.instanceId)) return false;
    if (alert.nightKey) {
      const night = nightsByKey.get(alert.nightKey);
      return Boolean(night && !muted(night) && !night.closed);
    }
    // Sin noche (la agenda, una instalación): lo crítico sale siempre; lo
    // demás, sólo si hay una noche en marcha a la que le pueda pegar.
    if (alert.severity === "critical") return true;
    return nights.some(
      (night) =>
        !muted(night) &&
        isActive(night) &&
        (alert.instanceId === null || night.instanceId === alert.instanceId),
    );
  };

  for (const alert of alerts) {
    if (alert.kind !== "alert") continue;
    const openKey = keyOf("alerta", alert.id);
    const opening = byKey.get(openKey);

    if (alert.resolvedAt === null) {
      if (!shouldSend(alert)) continue;
      if (opening?.status !== "sent") {
        once(
          openKey,
          {
            kind: "alerta",
            nightKey: alert.nightKey,
            alertId: alert.id,
            priority:
              nivelFor(alert.severity) === "critico"
                ? PRIORITY.critico
                : PRIORITY.alerta,
          },
          () => alertMessage(alert, linkOf(alert.nightKey)),
        );
        continue;
      }
      const last = latest(
        sent.filter(
          (row) =>
            row.alertId === alert.id &&
            (row.kind === "alerta" || row.kind === "sigue") &&
            row.status !== "failed",
        ),
      )!;
      // Si se puso crítica, se avisa ya, sin esperar los 15 minutos.
      const escalated =
        nivelFor(alert.severity) === "critico" && last.nivel !== "critico";
      if (
        escalated ||
        minutesBetween(sentTime(last), now) >= STILL_OPEN_EVERY_MINUTES
      ) {
        messages.push({
          kind: "sigue",
          sendKey: keyOf("sigue", alert.id, minuteStamp(now)),
          nightKey: alert.nightKey,
          alertId: alert.id,
          ...stillOpenMessage(alert, now),
          respondeA: opening.hermesId,
          retry: null,
          priority: escalated ? PRIORITY.critico : PRIORITY.sigue,
        });
      }
      continue;
    }

    // Resuelta: sólo si se avisó que se abrió, y hace poco.
    if (opening?.status !== "sent") continue;
    if (minutesBetween(alert.resolvedAt, now) > RESOLVED_FRESH_MINUTES) continue;
    once(
      keyOf("resuelto", alert.id),
      {
        kind: "resuelto",
        nightKey: alert.nightKey,
        alertId: alert.id,
        priority: PRIORITY.resuelto,
      },
      () => ({ ...resolvedMessage(alert), respondeA: opening.hermesId }),
    );
  }

  // --- Las guardias que terminan: la noche cerró, salió del tablero o calló.
  for (const [nightKey, guardiaId] of guardias) {
    const night = nightsByKey.get(nightKey);
    if (night && !night.closed && !muted(night)) continue;
    const sendKey = keyOf("fin-guardia", guardiaId);
    const status = oneShot(byKey.get(sendKey), GUARDIA_MAX_ATTEMPTS);
    if (status.state === "done") continue;
    const closeKey = keyOf("cierre", nightKey);
    ends.push({
      sendKey,
      nightKey,
      guardiaId,
      waitFor: messages.some((message) => message.sendKey === closeKey)
        ? closeKey
        : null,
      retry: status.state === "retry" ? { id: status.row.id } : null,
    });
  }

  messages.sort((a, b) => a.priority - b.priority);
  return { guardias, opens, messages, ends };
}
