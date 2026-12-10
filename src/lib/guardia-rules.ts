import {
  bestWindow,
  doorOpenedAt,
  entriesInLast,
  type NightProjection,
  type NightRecord,
} from "@/lib/night-record";
import { formatDuration, formatIn, formatTime } from "@/lib/time";

/**
 * Las reglas fijas de la guardia, sin IA: lo que hoy se mira a mano en cada
 * noche. Un `alert` pide atención y se cierra solo cuando deja de pasar; un
 * `notice` cuenta algo que pasó (un hito, un cambio). Puras: reciben la noche
 * ya armada y devuelven lo que hay que avisar.
 */

export type Severity = "critical" | "warning" | "info";

export type Finding = {
  key: string;
  kind: "alert" | "notice";
  rule: string;
  severity: Severity;
  title: string;
  detail: string | null;
  instanceId: string | null;
  nightKey: string | null;
  /**
   * Un hecho que se reescribe si cambian sus números (el cierre, si después
   * entró más gente). Los demás hechos se guardan una sola vez.
   */
  refresh?: boolean;
};

export type RuleNight = {
  key: string;
  instanceId: string;
  tenantName: string;
  state: "live" | "upcoming" | "ended";
  startsAt: Date;
  endsAt: Date;
  eventCount: number;
  /** Eventos cuyas métricas no se pudieron leer. */
  failedEvents: number;
  goneEvents: string[];
  suspiciousEnds: string[];
  record: NightRecord | null;
  projection: NightProjection | null;
  /** Lo que suele tardar en abrir la puerta desde la hora de inicio. */
  typicalOpenDelayMinutes: number | null;
  /** Ya cerró: ver `isNightClosed`. */
  closed: boolean;
  /** Había cerrado y volvió a entrar gente. */
  reopened?: { closedAt: Date; more: number } | null;
};

const MINUTE = 60_000;
const numberFormat = new Intl.NumberFormat("es-AR");
const n = (value: number) => numberFormat.format(value);
const percent = (part: number, total: number) =>
  total > 0 ? Math.round((part / total) * 100) : 0;

/** Minutos sin ingresos para decir que se frenó la puerta. */
export const STOPPED_DOOR_MINUTES = 12;
/** Cuánto antes del corte habitual un corte ya cuenta como el final. */
const NATURAL_END_MARGIN_MINUTES = 30;
/** Sin historial, la puerta frenada sólo salta con al menos esta parte afuera. */
const NO_HISTORY_PENDING_SHARE = 0.4;
/** Avisar cuánto antes de la hora de inicio. */
export const OPENS_SOON_MINUTES = 90;

function alert(
  night: RuleNight,
  rule: string,
  severity: Severity,
  title: string,
  detail: string | null,
): Finding {
  return {
    key: `${rule}|${night.key}`,
    kind: "alert",
    rule,
    severity,
    title,
    detail,
    instanceId: night.instanceId,
    nightKey: night.key,
  };
}

function notice(
  night: RuleNight,
  rule: string,
  title: string,
  detail: string | null,
  severity: Severity = "info",
): Finding {
  return { ...alert(night, rule, severity, title, detail), kind: "notice" };
}

/**
 * Si un corte de la puerta parece el final de la noche y no la puerta
 * trabada. Lo usan la alarma de la puerta y el cierre de la noche.
 * - Con noches anteriores: ya entró lo que suele entrar, o cortó a la hora en
 *   que suelen cortar las otras noches (o hasta media hora antes).
 * - Sin noches para comparar no se sabe a qué hora suele cortar: el final
 *   normal deja un 20-30 % afuera, así que es el final si falta menos del 40 %.
 */
export function looksLikeNaturalEnd(
  record: Pick<NightRecord, "tickets">,
  projection: NightProjection | null,
  lastEntry: Date,
) {
  const { valid, entered, pending } = record.tickets;
  if (projection) {
    if (entered >= projection.expected.low) return true;
    return Boolean(
      projection.usualLastEntryFrom &&
        lastEntry.getTime() >=
          projection.usualLastEntryFrom.getTime() -
            NATURAL_END_MARGIN_MINUTES * MINUTE,
    );
  }
  return valid > 0 && pending / valid < NO_HISTORY_PENDING_SHARE;
}

/**
 * La puerta se frenó de golpe: entraba gente a buen ritmo y hace un rato no
 * entra nadie, con muchas entradas todavía afuera. El final natural de la
 * noche (la cola se apaga de a poco) no cuenta.
 */
function stoppedDoor(night: RuleNight, record: NightRecord, now: Date) {
  const { valid, entered, pending } = record.tickets;
  if (!record.lastEntryAt || entered === 0) return null;
  const lastEntry = new Date(record.lastEntryAt);
  const quietMinutes = (now.getTime() - lastEntry.getTime()) / MINUTE;
  if (quietMinutes < STOPPED_DOOR_MINUTES) return null;
  if (pending < 20 || pending / valid < 0.2) return null;

  const before = entriesInLast(record.entriesPerMinute, lastEntry, 15);
  const peak = bestWindow(record.entriesPerMinute, 15)?.entries ?? 0;
  if (before < 10 || before < peak * 0.25) return null;

  if (looksLikeNaturalEnd(record, night.projection, lastEntry)) return null;

  return { lastEntry };
}

export function evaluateNight(
  night: RuleNight,
  now: Date,
): { findings: Finding[]; evaluated: string[] } {
  const findings: Finding[] = [];
  const evaluated: string[] = [];
  const check = (rule: string) => evaluated.push(`${rule}|${night.key}`);
  const record = night.record;
  const minutesToStart = (night.startsAt.getTime() - now.getTime()) / MINUTE;
  const soon = night.state === "upcoming" && minutesToStart <= 120;
  const active = night.state === "live" || soon;

  check("sin-metricas");
  if (active && night.failedEvents > 0) {
    const all = night.failedEvents >= night.eventCount;
    findings.push(
      alert(
        night,
        "sin-metricas",
        all && night.state === "live" ? "critical" : "warning",
        all
          ? `No llegan las métricas de ${night.tenantName}`
          : `Faltan métricas de ${night.tenantName}`,
        all
          ? "La instalación no responde."
          : `${n(night.failedEvents)} de ${n(night.eventCount)} eventos no responden.`,
      ),
    );
  }

  check("evento-fuera-de-agenda");
  if (night.state !== "ended" && night.goneEvents.length > 0) {
    findings.push(
      alert(
        night,
        "evento-fuera-de-agenda",
        "warning",
        `Un evento de ${night.tenantName} salió de la agenda`,
        `${night.goneEvents.join(", ")}: borrado o con otra fecha.`,
      ),
    );
  }

  check("fecha-de-fin");
  if (night.state !== "ended" && night.suspiciousEnds.length > 0) {
    findings.push(
      alert(
        night,
        "fecha-de-fin",
        "warning",
        `Revisá la fecha de fin en ${night.tenantName}`,
        `${night.suspiciousEnds.join(", ")} termina más de 24 h después de empezar.`,
      ),
    );
  }

  if (soon && minutesToStart > 0 && minutesToStart <= OPENS_SOON_MINUTES) {
    const ready = night.failedEvents === 0 && night.goneEvents.length === 0;
    findings.push(
      notice(
        night,
        "abre-pronto",
        `${night.tenantName} abre ${formatIn(night.startsAt, now)}`,
        [
          record ? `${n(record.tickets.valid)} entradas.` : null,
          ready ? null : "Hay avisos abiertos.",
        ]
          .filter(Boolean)
          .join(" ") || null,
      ),
    );
  }

  if (!record) return { findings, evaluated };
  const { valid, entered, pending } = record.tickets;

  check("nadie-entro");
  if (night.state === "live" && entered === 0 && valid >= 30) {
    const delay = Math.max(30, (night.typicalOpenDelayMinutes ?? 30) + 30);
    const sinceStart = (now.getTime() - night.startsAt.getTime()) / MINUTE;
    if (sinceStart >= delay) {
      findings.push(
        alert(
          night,
          "nadie-entro",
          "warning",
          `Todavía no entró nadie a ${night.tenantName}`,
          `Empezó hace ${formatDuration(sinceStart)}.`,
        ),
      );
    }
  }

  check("puerta-quieta");
  if (night.state === "live") {
    const stopped = stoppedDoor(night, record, now);
    if (stopped) {
      findings.push(
        alert(
          night,
          "puerta-quieta",
          "critical",
          `Se frenó la puerta de ${night.tenantName}`,
          `Nadie entra desde las ${formatTime(stopped.lastEntry)} y faltan ${n(pending)}.`,
        ),
      );
    }
  }

  const opened = doorOpenedAt(record.entriesPerMinute, valid);
  if (opened) {
    findings.push(
      notice(
        night,
        "abrio-la-puerta",
        `Abrió la puerta de ${night.tenantName} a las ${formatTime(opened)}`,
        null,
      ),
    );
  }

  if (valid >= 30 && entered * 2 >= valid) {
    const half = record.entriesPerMinute.reduce<{
      total: number;
      at: string | null;
    }>(
      (acc, point) => {
        if (acc.at) return acc;
        const total = acc.total + point.entries;
        return { total, at: total * 2 >= valid ? point.minute : null };
      },
      { total: 0, at: null },
    ).at;
    findings.push(
      notice(
        night,
        "mitad-de-las-entradas",
        `Entró la mitad de las entradas de ${night.tenantName}${half ? ` a las ${formatTime(new Date(half))}` : ""}`,
        null,
      ),
    );
  }

  if (record.tickets.scannedOutsideWindow > 0 && night.state !== "ended") {
    findings.push(
      notice(
        night,
        "fuera-de-hora",
        `${n(record.tickets.scannedOutsideWindow)} escaneos fuera de horario en ${night.tenantName}`,
        "No cuentan como ingresos.",
      ),
    );
  }

  if (night.reopened && !night.closed) {
    findings.push(
      notice(
        night,
        "volvio-a-entrar",
        `Volvió a entrar gente en ${night.tenantName} después del cierre`,
        `Cerró a las ${formatTime(night.reopened.closedAt)} y entraron ${n(night.reopened.more)} más.`,
        "warning",
      ),
    );
  }

  if (night.closed) {
    findings.push({
      ...notice(
        night,
        "cierre",
        `Cerró ${night.tenantName}: ${n(entered)} de ${n(valid)} (${percent(entered, valid)} %)`,
        record.lastEntryAt
          ? `Último ingreso a las ${formatTime(new Date(record.lastEntryAt))}.`
          : null,
      ),
      // Si vuelve a cerrar con más gente, el cierre muestra los números nuevos.
      refresh: true,
    });
  }

  return { findings, evaluated };
}

export type RuleInstance = {
  id: string;
  name: string;
  lastError: string | null;
  lastErrorAt: Date | null;
  lastSyncedAt: Date | null;
};

/** Una instalación que la agenda no puede leer. */
export function evaluateInstance(instance: RuleInstance) {
  const key = `agenda-falla|${instance.id}`;
  const failing =
    instance.lastError !== null &&
    (!instance.lastSyncedAt ||
      (instance.lastErrorAt !== null &&
        instance.lastErrorAt >= instance.lastSyncedAt));
  const findings: Finding[] = failing
    ? [
        {
          key,
          kind: "alert",
          rule: "agenda-falla",
          severity: "warning",
          title: `No se puede leer la agenda de ${instance.name}`,
          detail: instance.lastError,
          instanceId: instance.id,
          nightKey: null,
        },
      ]
    : [];
  return { findings, evaluated: [key] };
}

/**
 * Cada cuánto corre sola la agenda (schedule `guardia-agenda` en vercel.json).
 * Cada lectura despierta la base de todas las instalaciones: por eso no es más
 * seguido. Para verla al día sin esperar está "Leer agenda" en el tablero.
 */
export const AGENDA_EVERY_MINUTES = 120;

/** Dos lecturas seguidas sin salir bien, con margen: ahí algo anda mal. */
export const STALE_AGENDA_MINUTES = 2 * AGENDA_EVERY_MINUTES + 30;

/**
 * La agenda que no se actualiza: los eventos nuevos, los cambios de hora y los
 * borrados dejan de verse. Con una noche en curso es crítico.
 */
export function evaluateAgenda(
  lastOkAt: Date | null,
  now: Date,
  liveNights: number,
) {
  const key = "agenda-vieja";
  const minutes = lastOkAt ? (now.getTime() - lastOkAt.getTime()) / MINUTE : null;
  const stale = minutes === null || minutes >= STALE_AGENDA_MINUTES;
  const findings: Finding[] = stale
    ? [
        {
          key,
          kind: "alert",
          rule: "agenda-vieja",
          severity: liveNights > 0 ? "critical" : "warning",
          title:
            minutes === null
              ? "La agenda todavía no se leyó bien"
              : `La agenda no se actualiza hace ${formatDuration(minutes)}`,
          detail:
            "Los eventos nuevos, los cambios de hora y los borrados no se ven hasta que vuelva a leerse.",
          instanceId: null,
          nightKey: null,
        },
      ]
    : [];
  return { findings, evaluated: [key] };
}
