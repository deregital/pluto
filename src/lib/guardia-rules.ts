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
  /** Ya cerró: 30 minutos sin ingresos después del fin. */
  closed: boolean;
};

const MINUTE = 60_000;
const numberFormat = new Intl.NumberFormat("es-AR");
const n = (value: number) => numberFormat.format(value);
const percent = (part: number, total: number) =>
  total > 0 ? Math.round((part / total) * 100) : 0;

/** Minutos sin ingresos para decir que se frenó la puerta. */
export const STOPPED_DOOR_MINUTES = 12;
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

  const projection = night.projection;
  if (projection) {
    // Ya entró lo que suele entrar, o ya es la hora en que suele cortar.
    if (entered >= projection.expected.low) return null;
    if (projection.lastEntries && now >= projection.lastEntries.from) {
      return null;
    }
  }

  return {
    quietMinutes,
    perMinute: Math.round((before / 15) * 10) / 10,
    lastEntry,
  };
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
          ? "La instalación no responde: la guardia no ve la puerta de esta noche."
          : `${n(night.failedEvents)} de ${n(night.eventCount)} eventos no responden; los números de la noche están incompletos.`,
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
        `${night.goneEvents.join(", ")}: lo borraron, lo desactivaron o le cambiaron la fecha.`,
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
        `${night.suspiciousEnds.join(", ")} termina más de 24 horas después de empezar: casi siempre es un mes mal cargado.`,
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
          record
            ? `${n(record.tickets.valid)} entradas en ${n(night.eventCount)} ${night.eventCount === 1 ? "evento" : "eventos"}.`
            : null,
          ready
            ? "Todo responde."
            : "Hay algo para mirar antes de abrir: revisá los avisos de esta noche.",
        ]
          .filter(Boolean)
          .join(" "),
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
          `Empezó hace ${formatDuration(sinceStart)} y hay ${n(valid)} entradas. Si la puerta ya abrió, puede ser un celular sin señal o en otro evento.`,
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
          `Hace ${formatDuration(stopped.quietMinutes)} que no entra nadie (el último, a las ${formatTime(stopped.lastEntry)}) y faltan ${n(pending)} (${percent(pending, valid)} %). Antes entraban ${String(stopped.perMinute).replace(".", ",")} por minuto. Puede ser el fin de la fila o la puerta sin señal: confirmalo con alguien en la puerta.`,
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
        `Abrió la puerta de ${night.tenantName}`,
        `Empezó a entrar gente a las ${formatTime(opened)}.`,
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
        `Ya entró la mitad de las entradas de ${night.tenantName}`,
        `${n(entered)} de ${n(valid)}${half ? `; la mitad llegó a las ${formatTime(new Date(half))}` : ""}.`,
      ),
    );
  }

  if (record.tickets.scannedOutsideWindow > 0 && night.state !== "ended") {
    findings.push(
      notice(
        night,
        "fuera-de-hora",
        `Hay escaneos fuera de horario en ${night.tenantName}`,
        `${n(record.tickets.scannedOutsideWindow)} entradas se escanearon fuera del horario de la noche: no cuentan como ingresos. Suele ser alguien probando el escáner antes.`,
      ),
    );
  }

  if (night.closed) {
    const peak = bestWindow(record.entriesPerMinute, 15);
    findings.push(
      notice(
        night,
        "cierre",
        `Cerró ${night.tenantName}: entraron ${n(entered)} de ${n(valid)}`,
        [
          `Asistencia ${percent(entered, valid)} %.`,
          peak && peak.entries > 0
            ? `El mejor cuarto de hora fue desde las ${formatTime(peak.startsAt)}, con ${n(peak.entries)}.`
            : null,
          record.lastEntryAt
            ? `El último entró a las ${formatTime(new Date(record.lastEntryAt))}.`
            : null,
        ]
          .filter(Boolean)
          .join(" "),
      ),
    );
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
