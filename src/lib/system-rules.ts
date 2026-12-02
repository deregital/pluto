import type { Finding, Severity } from "@/lib/guardia-rules";
import { formatDuration, formatTime } from "@/lib/time";

/**
 * La capa de sistema de la guardia: lo que no se ve en los números de la
 * noche pero frena la puerta. Los celulares del escáner (si tienen la lista,
 * si suben lo que escanean, si andan trabados), los rechazos raros en la
 * puerta, los pagos que quedaron sin entradas y las invitaciones que rebotan.
 * Sale de PostHog (ver `services/guardia/system-layer.ts`) y sólo lo ve Pluto.
 *
 * Puras, como las reglas de negocio: reciben lo que trajo PostHog ya agrupado
 * y devuelven los avisos. Conservadoras a propósito: cada umbral sale de mirar
 * las noches anteriores, para que no avisen de más.
 */

const MINUTE = 60_000;

/** Lo que mira cada vuelta hacia atrás. */
export const SYSTEM_WINDOW_MINUTES = 20;
/**
 * Los hechos (un pago sin entradas, una entrada usada dos veces) se buscan más
 * atrás: se guardan una sola vez, y así no se pierden si una vuelta no corre.
 */
export const SYSTEM_FACT_WINDOW_MINUTES = 60;
/** Una noche que abre en menos de esto ya se vigila (como `abre-pronto`). */
export const SYSTEM_SOON_MINUTES = 120;
/** Desde cuánto antes de abrir se avisa del modo normal. */
const NORMAL_MODE_BEFORE_MINUTES = 30;
/** Un celular está en la puerta si mandó su ping (cada 30 s) hace menos de esto. */
const ACTIVE_MINUTES = 3;
/** Sin lista en modo rápido: cuánto tiene que durar para avisar. */
const NO_LIST_MINUTES = 5;
/** Un ping con el hilo principal trabado más que esto: el escáner se colgó. */
export const LAG_MS = 1500;
const LAG_PINGS = 3;
/** El primer ping después de abrir la página del escáner llega a los 30 s. */
export const RELOAD_PAGE_AGE_S = 45;
const RELOADS = 4;
/** Escaneos sin subir: cuánto sin sincronizar para avisar, y para que sea crítico. */
const STUCK_UPLOAD_MINUTES = 5;
const STUCK_UPLOAD_CRITICAL_MINUTES = 15;
const STUCK_UPLOAD_CRITICAL_PENDING = 20;
/** Pendientes que crecen dentro de la ventana. */
const GROWING_PENDING = 10;
/** Rechazos en la ventana: al menos esta cantidad y esta parte de los escaneos. */
const REJECTED_SCANS = 10;
const REJECTED_SHARE = 0.25;
/** Intentos de invitación fallidos en la ventana. */
const INVITATION_FAILURES = 30;
const BAD_SIGNAL = new Set(["2g", "slow-2g"]);

/** Las reglas que salen de los eventos del escáner. */
export const DOOR_ALERT_RULES = [
  "celular-sin-lista",
  "celular-no-sube",
  "escaner-lento",
  "rechazos-temprano",
  "rechazos-no-encontrada",
  "modo-normal",
] as const;
/** Las reglas que salen de los logs del servidor. */
export const LOG_ALERT_RULES = ["invitaciones-fallan"] as const;
export const SYSTEM_ALERT_RULES: readonly string[] = [
  ...DOOR_ALERT_RULES,
  ...LOG_ALERT_RULES,
];

/** Una noche del tablero, con lo que hace falta para reconocerla en PostHog. */
export type SystemNight = {
  key: string;
  instanceId: string;
  /** null en las instalaciones de una sola productora. */
  tenantSlug: string | null;
  tenantName: string;
  /** La URL de la productora y la base de la instalación. */
  urls: string[];
  eventIds: string[];
  state: "live" | "upcoming" | "ended";
  startsAt: Date;
  isTest: boolean;
};

/** Un celular del escáner en la ventana: su último ping y sus subidas. */
export type PhoneSignal = {
  instanceKey: string;
  host: string | null;
  /** `$device_id` de PostHog: uno por navegador, aunque se comparta el usuario. */
  device: string;
  /** Los últimos 4 caracteres del id, para nombrarlo en los avisos. */
  label: string;
  firstAt: Date | null;
  lastAt: Date | null;
  pings: number;
  /** `off` (normal), `shadow` o `local` (rápido). */
  mode: string | null;
  canDecide: boolean | null;
  staleReason: string | null;
  /** El último ping en que pudo decidir solo. */
  lastDecidedAt: Date | null;
  lastSyncAgeS: number | null;
  pending: number | null;
  /** Los pendientes del primer ping de la ventana. */
  pendingFirst: number | null;
  connectionType: string | null;
  /** Pings con el hilo trabado más de `LAG_MS`. */
  lagPings: number;
  lagMaxMs: number | null;
  /** Veces que se abrió la página del escáner. */
  reloads: number;
  sync: SyncSignal | null;
};

export type SyncSignal = {
  lastAt: Date | null;
  failures: number;
  forbidden: number;
  lastForbiddenAt: Date | null;
  lastOkAt: Date | null;
  pendingAfter: number | null;
};

/** Los escaneos de un evento en la ventana. */
export type ScanSignal = {
  instanceKey: string;
  host: string | null;
  eventId: string | null;
  scans: number;
  tooEarly: number;
  notFound: number;
};

/** Una entrada que dos celulares aceptaron sin conexión. */
export type ConflictSignal = {
  instanceKey: string;
  host: string | null;
  /** El uuid del evento de PostHog: un aviso por conflicto. */
  id: string;
  label: string;
  at: Date;
};

export type DoorSignals = {
  phones: PhoneSignal[];
  scans: ScanSignal[];
  conflicts: ConflictSignal[];
};

/** Un pedido cobrado al que no se le pudieron generar las entradas. */
export type PaymentFailure = {
  instanceKey: string;
  ticketGroupId: string;
  eventId: string | null;
  failures: number;
  lastFailedAt: Date;
  /** Si un reintento lo completó después, ya no falta nada. */
  completedAt: Date | null;
};

export type InvitationCategory = "dni" | "dni-limite" | "codigo" | "codigo-limite";

export type InvitationFailures = {
  instanceKey: string;
  eventId: string | null;
  category: InvitationCategory;
  count: number;
  people: number;
};

export type LogSignals = {
  payments: PaymentFailure[];
  invitations: InvitationFailures[];
};

export type OpenSystemAlert = { key: string; rule: string; nightKey: string | null };

// ------------------------------------------------------------ instance_key

/** "https://www.Ejemplo.com/x" → "ejemplo.com"; también sirve con un host suelto. */
export function bareHost(value: string) {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  try {
    const { hostname } = new URL(
      trimmed.includes("://") ? trimmed : `https://${trimmed}`,
    );
    return hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/**
 * Con qué `instance_key` llega la noche a PostHog. La app manda el slug de la
 * productora en las multi-tenant y el host de su `NEXT_PUBLIC_SITE_URL` en las
 * de una sola, que Pluto no tiene: se prueba con el host de la productora y el
 * de la instalación, con y sin `www.`.
 */
export function instanceKeysFor(night: Pick<SystemNight, "tenantSlug" | "urls">) {
  if (night.tenantSlug !== null) return [night.tenantSlug];
  const hosts = new Set(
    night.urls.map(bareHost).filter((host): host is string => host !== null),
  );
  return [...hosts].flatMap((host) => [host, `www.${host}`]);
}

function keyMatches(night: SystemNight, instanceKey: string) {
  if (night.tenantSlug !== null) {
    return night.tenantSlug.toLowerCase() === instanceKey.trim().toLowerCase();
  }
  const host = bareHost(instanceKey);
  return host !== null && night.urls.some((url) => bareHost(url) === host);
}

/** El host del navegador (`slug.dominio.com`) es de la instalación de la noche. */
function hostMatches(night: SystemNight, host: string) {
  const bare = bareHost(host);
  if (!bare) return false;
  return night.urls.some((url) => {
    const own = bareHost(url);
    return own !== null && (bare === own || bare.endsWith(`.${own}`));
  });
}

const STATE_ORDER = { live: 0, upcoming: 1, ended: 2 } as const;

/**
 * La noche a la que pertenece algo que llegó de PostHog. Primero por el
 * evento (los ids son únicos); si no, por la `instance_key`. Dos instalaciones
 * multi-tenant pueden tener una productora con el mismo slug: el host del
 * navegador desempata, y si sigue habiendo dos productoras no se adivina.
 * Entre noches de la misma productora gana la que está en curso.
 */
export function nightForSignal(
  nights: SystemNight[],
  signal: { instanceKey: string; host?: string | null; eventId?: string | null },
) {
  if (signal.eventId) {
    const byEvent = nights.find((night) =>
      night.eventIds.includes(signal.eventId as string),
    );
    if (byEvent) return byEvent;
  }

  let candidates = nights.filter((night) =>
    keyMatches(night, signal.instanceKey),
  );
  if (candidates.length > 1 && signal.host) {
    const byHost = candidates.filter((night) =>
      hostMatches(night, signal.host as string),
    );
    if (byHost.length > 0) candidates = byHost;
  }
  if (candidates.length === 0) return null;
  const tenants = new Set(
    candidates.map((night) => `${night.instanceId}|${night.tenantSlug ?? ""}`),
  );
  if (tenants.size > 1) return null;
  return [...candidates].sort(
    (a, b) =>
      STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
      a.startsAt.getTime() - b.startsAt.getTime(),
  )[0];
}

/** Se vigila: en curso o por abrir, y no de prueba. */
export function isWatched(
  night: Pick<SystemNight, "isTest" | "state" | "startsAt">,
  now: Date,
) {
  if (night.isTest) return false;
  if (night.state === "live") return true;
  return (
    night.state === "upcoming" &&
    night.startsAt.getTime() - now.getTime() <= SYSTEM_SOON_MINUTES * MINUTE
  );
}

// ------------------------------------------------------------ filas de PostHog

type Row = Record<string, unknown>;

function text(value: unknown) {
  if (typeof value === "string") return value;
  return value === null || value === undefined ? "" : String(value);
}

function orNull(value: string) {
  return value === "" ? null : value;
}

function number(value: unknown) {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/** Los conteos y medidas: -1 o vacío es que el celular no lo mandó. */
function measure(value: unknown) {
  const parsed = number(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

function count(value: unknown) {
  return measure(value) ?? 0;
}

/** Segundos Unix; 0 es "nunca" (un `maxIf` sin filas). */
function unixDate(value: unknown) {
  const seconds = number(value);
  return seconds !== null && seconds > 0 ? new Date(seconds * 1000) : null;
}

/** Las columnas `nums` y `strs` llegan como JSON (`toJSONString(map(...))`). */
function jsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object") return value as Record<string, unknown>;
  if (typeof value !== "string" || value === "") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** "anon / 0190…-…ab12 - Productora" → "ab12". */
export function deviceLabel(device: string) {
  const uuid =
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(
      device,
    )?.[0];
  const id = (uuid ?? device).replace(/[^0-9a-z]/gi, "");
  return id.slice(-4).toLowerCase() || "????";
}

/**
 * Lo que devuelve la consulta de la puerta: una fila por celular (`health`,
 * `sync`), por evento (`scan`) y por conflicto (`conflict`).
 */
export function parseDoorRows(rows: Row[]): DoorSignals {
  const phones = new Map<string, PhoneSignal>();
  const syncs = new Map<string, SyncSignal & { instanceKey: string; host: string | null }>();
  const scans: ScanSignal[] = [];
  const conflicts: ConflictSignal[] = [];

  for (const row of rows) {
    const kind = text(row.kind);
    const instanceKey = text(row.instance_key);
    if (!instanceKey) continue;
    const host = orNull(text(row.host));
    const subject = text(row.subject);
    const nums = jsonObject(row.nums);
    const strs = jsonObject(row.strs);

    if (kind === "health" && subject) {
      const canDecide = text(strs.can_decide);
      phones.set(`${instanceKey}|${subject}`, {
        instanceKey,
        host,
        device: subject,
        label: deviceLabel(subject),
        firstAt: unixDate(nums.first_at),
        lastAt: unixDate(nums.last_at),
        pings: count(nums.pings),
        mode: orNull(text(strs.mode)),
        canDecide:
          canDecide === "true" ? true : canDecide === "false" ? false : null,
        staleReason: orNull(text(strs.stale_reason)),
        lastDecidedAt: unixDate(nums.last_decided_at),
        lastSyncAgeS: measure(nums.last_sync_age_s),
        pending: measure(nums.pending),
        pendingFirst: measure(nums.pending_first),
        connectionType: orNull(text(strs.connection_type)),
        lagPings: count(nums.lag_pings),
        lagMaxMs: measure(nums.lag_max_ms),
        reloads: count(nums.reloads),
        sync: null,
      });
    } else if (kind === "sync" && subject) {
      syncs.set(`${instanceKey}|${subject}`, {
        instanceKey,
        host,
        lastAt: unixDate(nums.last_at),
        failures: count(nums.failures),
        forbidden: count(nums.forbidden),
        lastForbiddenAt: unixDate(nums.last_forbidden_at),
        lastOkAt: unixDate(nums.last_ok_at),
        pendingAfter: measure(nums.pending_after),
      });
    } else if (kind === "scan") {
      scans.push({
        instanceKey,
        host,
        eventId: orNull(text(row.event_id)),
        scans: count(nums.scans),
        tooEarly: count(nums.too_early),
        notFound: count(nums.not_found),
      });
    } else if (kind === "conflict" && subject) {
      const at = unixDate(nums.at);
      if (!at) continue;
      conflicts.push({
        instanceKey,
        host,
        id: subject,
        label: deviceLabel(text(strs.device)),
        at,
      });
    }
  }

  // Un celular que sólo sincronizó (sin pings de salud) también cuenta.
  for (const [id, sync] of syncs) {
    const phone = phones.get(id);
    const { instanceKey, host, ...rest } = sync;
    if (phone) {
      phone.sync = rest;
      continue;
    }
    const device = id.slice(instanceKey.length + 1);
    phones.set(id, {
      instanceKey,
      host,
      device,
      label: deviceLabel(device),
      firstAt: null,
      lastAt: null,
      pings: 0,
      mode: null,
      canDecide: null,
      staleReason: null,
      lastDecidedAt: null,
      lastSyncAgeS: null,
      pending: null,
      pendingFirst: null,
      connectionType: null,
      lagPings: 0,
      lagMaxMs: null,
      reloads: 0,
      sync: rest,
    });
  }

  return { phones: [...phones.values()], scans, conflicts };
}

const INVITATION_CATEGORIES = new Set<string>([
  "dni",
  "dni-limite",
  "codigo",
  "codigo-limite",
]);

/** Lo que devuelve la consulta de los logs: pagos fallidos e invitaciones. */
export function parseLogRows(rows: Row[]): LogSignals {
  const payments: PaymentFailure[] = [];
  const invitations: InvitationFailures[] = [];
  for (const row of rows) {
    const category = text(row.category);
    const instanceKey = text(row.instance_key);
    if (!instanceKey) continue;
    const eventId = orNull(text(row.event_id));
    if (category === "pago") {
      const lastFailedAt = unixDate(row.last_at);
      if (!lastFailedAt || count(row.n) === 0) continue;
      payments.push({
        instanceKey,
        ticketGroupId: text(row.subject),
        eventId,
        failures: count(row.n),
        lastFailedAt,
        completedAt: unixDate(row.completed_at),
      });
    } else if (INVITATION_CATEGORIES.has(category)) {
      invitations.push({
        instanceKey,
        eventId,
        category: category as InvitationCategory,
        count: count(row.n),
        people: count(row.people),
      });
    }
  }
  return { payments, invitations };
}

// ------------------------------------------------------------ reglas

const numberFormat = new Intl.NumberFormat("es-AR");
const n = (value: number) => numberFormat.format(value);

const STALE_REASONS: Record<string, string> = {
  loading: "todavía está bajando la lista",
  "never-synced": "nunca se sincronizó",
  "stale-pull": "la lista no se actualiza",
  "stale-push": "tiene escaneos viejos sin subir",
  "resync-after-wake": "se está poniendo al día después de apagarse la pantalla",
  claiming: "está esperando ser la única pestaña del escáner",
  "not-leader": "hay otra pestaña del escáner abierta en el celular",
  "no-locks": "el navegador no permite decidir sin conexión",
  storage: "no tiene lugar para guardar la lista",
  "snapshot-error": "no pudo bajar la lista",
};

function staleReasonLabel(reason: string | null) {
  return reason ? (STALE_REASONS[reason] ?? reason) : "sin motivo informado";
}

function finding(
  night: SystemNight,
  kind: Finding["kind"],
  key: string,
  rule: string,
  severity: Severity,
  title: string,
  detail: string | null,
): Finding {
  return {
    key,
    kind,
    rule,
    severity,
    title,
    detail,
    instanceId: night.instanceId,
    nightKey: night.key,
  };
}

export function phoneAlertKey(rule: string, nightKey: string, label: string) {
  return `${rule}|${nightKey}|${label}`;
}

const minutesSince = (date: Date, now: Date) =>
  (now.getTime() - date.getTime()) / MINUTE;

function isActive(phone: PhoneSignal, now: Date, minutes = ACTIVE_MINUTES) {
  return Boolean(phone.lastAt && minutesSince(phone.lastAt, now) <= minutes);
}

/** En modo rápido y hace rato que no puede decidir solo: no tiene la lista al día. */
function noList(night: SystemNight, phone: PhoneSignal, now: Date) {
  if (phone.mode !== "local" || phone.canDecide !== false) return null;
  if (!phone.lastAt || !phone.firstAt || !isActive(phone, now)) return null;
  const since = Math.max(
    phone.firstAt.getTime(),
    phone.lastDecidedAt?.getTime() ?? 0,
  );
  const minutes = (phone.lastAt.getTime() - since) / MINUTE;
  if (minutes < NO_LIST_MINUTES) return null;

  const reason = staleReasonLabel(phone.staleReason);
  const live = night.state === "live";
  return finding(
    night,
    "alert",
    phoneAlertKey("celular-sin-lista", night.key, phone.label),
    "celular-sin-lista",
    "warning",
    live
      ? `El celular …${phone.label} de ${night.tenantName} no decide solo`
      : `Recargá el escáner …${phone.label} de ${night.tenantName} antes de abrir`,
    live
      ? `En modo rápido sin lista hace ${formatDuration(minutes)}: ${reason}. Cada escaneo espera al servidor y sin red no lee. Recargá la página del escáner.`
      : `En modo rápido sin lista hace ${formatDuration(minutes)}: ${reason}.`,
  );
}

/** Lo que escanea no llega al servidor: perdió la sesión o no logra subir. */
function noUpload(night: SystemNight, phone: PhoneSignal, now: Date) {
  const recent =
    isActive(phone, now, STUCK_UPLOAD_MINUTES) ||
    Boolean(
      phone.sync?.lastAt &&
        minutesSince(phone.sync.lastAt, now) <= STUCK_UPLOAD_MINUTES,
    );
  if (!recent) return null;
  const key = phoneAlertKey("celular-no-sube", night.key, phone.label);
  const pending = phone.pending ?? phone.sync?.pendingAfter ?? 0;
  const sync = phone.sync;

  if (
    sync &&
    sync.forbidden > 0 &&
    sync.lastForbiddenAt &&
    (!sync.lastOkAt || sync.lastOkAt < sync.lastForbiddenAt)
  ) {
    return finding(
      night,
      "alert",
      key,
      "celular-no-sube",
      pending > 0 ? "critical" : "warning",
      `El celular …${phone.label} de ${night.tenantName} perdió la sesión`,
      `No puede subir escaneos${pending > 0 ? ` y tiene ${n(pending)} sin subir` : ""}. Que vuelvan a iniciar sesión en ese celular.`,
    );
  }

  const ageMinutes =
    phone.lastSyncAgeS !== null ? phone.lastSyncAgeS / 60 : null;
  if (pending > 0 && ageMinutes !== null && ageMinutes >= STUCK_UPLOAD_MINUTES) {
    const critical =
      pending >= STUCK_UPLOAD_CRITICAL_PENDING ||
      ageMinutes >= STUCK_UPLOAD_CRITICAL_MINUTES;
    const failures = sync?.failures ?? 0;
    return finding(
      night,
      "alert",
      key,
      "celular-no-sube",
      critical ? "critical" : "warning",
      `El celular …${phone.label} de ${night.tenantName} no sube escaneos`,
      `Tiene ${n(pending)} sin subir y no sincroniza hace ${formatDuration(ageMinutes)}${failures > 0 ? ` (${n(failures)} intentos fallidos)` : ""}. Revisá la señal de ese celular.`,
    );
  }

  const first = phone.pendingFirst ?? 0;
  if (pending >= GROWING_PENDING && pending - first >= GROWING_PENDING) {
    return finding(
      night,
      "alert",
      key,
      "celular-no-sube",
      "warning",
      `El celular …${phone.label} de ${night.tenantName} acumula escaneos sin subir`,
      `Tiene ${n(pending)} sin subir (eran ${n(first)} hace ${SYSTEM_WINDOW_MINUTES} min). Revisá la señal de ese celular.`,
    );
  }
  return null;
}

/** El escáner se cuelga seguido o se recarga una y otra vez, con la puerta abierta. */
function slowScanner(night: SystemNight, phone: PhoneSignal, now: Date) {
  if (night.state !== "live" || !isActive(phone, now)) return null;
  const parts = [
    phone.lagPings >= LAG_PINGS
      ? `se colgó ${n(phone.lagPings)} veces${phone.lagMaxMs ? ` (hasta ${(phone.lagMaxMs / 1000).toLocaleString("es-AR", { maximumFractionDigits: 1 })} s)` : ""}`
      : null,
    phone.reloads >= RELOADS ? `se recargó ${n(phone.reloads)} veces` : null,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return finding(
    night,
    "alert",
    phoneAlertKey("escaner-lento", night.key, phone.label),
    "escaner-lento",
    "warning",
    `El escáner …${phone.label} de ${night.tenantName} anda trabado`,
    `En los últimos ${SYSTEM_WINDOW_MINUTES} min ${parts.join(" y ")}. Probá cerrar otras apps o cambiar de celular.`,
  );
}

function rejections(
  night: SystemNight,
  scans: ScanSignal[],
): Finding[] {
  const total = scans.reduce((sum, scan) => sum + scan.scans, 0);
  const tooEarly = scans.reduce((sum, scan) => sum + scan.tooEarly, 0);
  const notFound = scans.reduce((sum, scan) => sum + scan.notFound, 0);
  const burst = (part: number) =>
    part >= REJECTED_SCANS && total > 0 && part / total >= REJECTED_SHARE;
  const found: Finding[] = [];
  if (burst(tooEarly)) {
    found.push(
      finding(
        night,
        "alert",
        `rechazos-temprano|${night.key}`,
        "rechazos-temprano",
        "warning",
        `Rebotan entradas por horario en ${night.tenantName}`,
        `${n(tooEarly)} de ${n(total)} escaneos de los últimos ${SYSTEM_WINDOW_MINUTES} min dicen que el evento todavía no empezó. Revisá la hora de inicio del evento.`,
      ),
    );
  }
  if (burst(notFound)) {
    found.push(
      finding(
        night,
        "alert",
        `rechazos-no-encontrada|${night.key}`,
        "rechazos-no-encontrada",
        "warning",
        `Entradas no encontradas en ${night.tenantName}`,
        `${n(notFound)} de ${n(total)} escaneos de los últimos ${SYSTEM_WINDOW_MINUTES} min no son de este evento: puede haber un evento equivocado abierto en un celular, o entradas falsas.`,
      ),
    );
  }
  return found;
}

/** La puerta en modo normal (cada escaneo espera al servidor) justo antes o durante. */
function normalMode(night: SystemNight, phones: PhoneSignal[], now: Date) {
  const minutesToStart = (night.startsAt.getTime() - now.getTime()) / MINUTE;
  const near =
    night.state === "live" ||
    (night.state === "upcoming" && minutesToStart <= NORMAL_MODE_BEFORE_MINUTES);
  if (!near) return null;
  const reporting = phones.filter(
    (phone) => phone.mode !== null && isActive(phone, now),
  );
  const normal = reporting.filter((phone) => phone.mode === "off");
  if (normal.length === 0) return null;
  const badSignal = normal.filter(
    (phone) => phone.connectionType && BAD_SIGNAL.has(phone.connectionType),
  );
  const all = normal.length === reporting.length;
  return finding(
    night,
    "alert",
    `modo-normal|${night.key}`,
    "modo-normal",
    badSignal.length > 0 ? "warning" : "info",
    all
      ? `${night.tenantName} está en modo normal`
      : `${n(normal.length)} de ${n(reporting.length)} celulares de ${night.tenantName} en modo normal`,
    [
      "Cada escaneo espera al servidor: con mala señal la fila se frena.",
      badSignal.length > 0
        ? `Con señal mala: ${badSignal.map((phone) => `…${phone.label} (${phone.connectionType})`).join(", ")}. Pasalo a modo rápido.`
        : "Si la señal es mala, pasalo a modo rápido.",
    ].join(" "),
  );
}

function conflictNotice(night: SystemNight, conflict: ConflictSignal) {
  return finding(
    night,
    "notice",
    `escaneo-doble|${night.key}|${conflict.id}`,
    "escaneo-doble",
    "warning",
    `Una entrada se usó dos veces en ${night.tenantName}`,
    `Dos celulares la aceptaron sin conexión; lo avisó el …${conflict.label} a las ${formatTime(conflict.at)}.`,
  );
}

function paymentNotice(night: SystemNight, payment: PaymentFailure) {
  const order = payment.ticketGroupId
    ? ` …${payment.ticketGroupId.replace(/[^0-9a-z]/gi, "").slice(-6)}`
    : "";
  return finding(
    night,
    "notice",
    `pago-sin-entradas|${night.key}|${payment.ticketGroupId || payment.lastFailedAt.toISOString()}`,
    "pago-sin-entradas",
    "critical",
    `Un pago de ${night.tenantName} quedó sin entradas`,
    `El pedido${order} se cobró pero no se generaron sus entradas (falló a las ${formatTime(payment.lastFailedAt)}). Revisalo en el panel.`,
  );
}

function invitationAlert(night: SystemNight, rows: InvitationFailures[]) {
  const sum = (categories: InvitationCategory[]) =>
    rows
      .filter((row) => categories.includes(row.category))
      .reduce((total, row) => total + row.count, 0);
  const dni = sum(["dni"]);
  const limit = sum(["dni-limite", "codigo-limite"]);
  const codes = sum(["codigo"]);
  const total = dni + limit + codes;
  if (total < INVITATION_FAILURES) return null;
  // Personas distintas por evento y categoría: es un piso, no la suma exacta.
  const people = Math.max(0, ...rows.map((row) => row.people));
  const parts = [
    dni > 0 ? `${n(dni)} con un DNI que no coincide` : null,
    limit > 0 ? `${n(limit)} frenados por el límite de intentos` : null,
    codes > 0 ? `${n(codes)} con un código inválido` : null,
  ].filter(Boolean);
  return finding(
    night,
    "alert",
    `invitaciones-fallan|${night.key}`,
    "invitaciones-fallan",
    "warning",
    `Muchas invitaciones rebotan en ${night.tenantName}`,
    `${n(total)} intentos fallidos en los últimos ${SYSTEM_WINDOW_MINUTES} min: ${parts.join(", ")}${people > 1 ? ` (al menos ${n(people)} personas)` : ""}.`,
  );
}

/**
 * Evalúa la capa de sistema. `door` o `logs` en null es que esa consulta no
 * se pudo hacer: sus reglas no se evalúan y sus avisos quedan como estaban.
 * Los avisos abiertos de una noche que ya no se vigila (cerró, es de prueba)
 * se cierran igual. Un celular que dejó de mandar pings cierra los suyos.
 */
export function evaluateSystem({
  nights,
  door,
  logs,
  openAlerts,
  now,
}: {
  /** Todas las noches del tablero: también sirven para desempatar. */
  nights: SystemNight[];
  door: DoorSignals | null;
  logs: LogSignals | null;
  openAlerts: OpenSystemAlert[];
  now: Date;
}): { findings: Finding[]; evaluated: string[] } {
  const findings: Finding[] = [];
  const evaluated: string[] = [];
  const watched = new Map(
    nights.filter((night) => isWatched(night, now)).map((night) => [night.key, night]),
  );
  const forWatched = <T extends { instanceKey: string; host?: string | null; eventId?: string | null }>(
    items: T[],
    options: { sameEventOnly?: boolean } = {},
  ) => {
    const byNight = new Map<string, T[]>();
    for (const item of items) {
      // Una invitación de otro evento de la productora no es de esta noche.
      if (
        options.sameEventOnly &&
        item.eventId &&
        !nights.some((night) => night.eventIds.includes(item.eventId as string))
      ) {
        continue;
      }
      const night = nightForSignal(nights, item);
      if (!night || !watched.has(night.key)) continue;
      byNight.set(night.key, [...(byNight.get(night.key) ?? []), item]);
    }
    return byNight;
  };

  if (door) {
    const phones = forWatched(door.phones);
    const scans = forWatched(door.scans);
    const conflicts = forWatched(door.conflicts);
    for (const night of watched.values()) {
      const nightPhones = phones.get(night.key) ?? [];
      for (const rule of ["rechazos-temprano", "rechazos-no-encontrada", "modo-normal"]) {
        evaluated.push(`${rule}|${night.key}`);
      }
      for (const phone of nightPhones) {
        for (const rule of ["celular-sin-lista", "celular-no-sube", "escaner-lento"]) {
          evaluated.push(phoneAlertKey(rule, night.key, phone.label));
        }
        for (const found of [
          noList(night, phone, now),
          noUpload(night, phone, now),
          slowScanner(night, phone, now),
        ]) {
          if (found) findings.push(found);
        }
      }
      findings.push(...rejections(night, scans.get(night.key) ?? []));
      const mode = normalMode(night, nightPhones, now);
      if (mode) findings.push(mode);
      for (const conflict of conflicts.get(night.key) ?? []) {
        findings.push(conflictNotice(night, conflict));
      }
    }
  }

  if (logs) {
    const payments = forWatched(logs.payments);
    const invitations = forWatched(logs.invitations, { sameEventOnly: true });
    for (const night of watched.values()) {
      evaluated.push(`invitaciones-fallan|${night.key}`);
      const invitation = invitationAlert(night, invitations.get(night.key) ?? []);
      if (invitation) findings.push(invitation);
      for (const payment of payments.get(night.key) ?? []) {
        if (payment.completedAt && payment.completedAt >= payment.lastFailedAt) {
          continue;
        }
        findings.push(paymentNotice(night, payment));
      }
    }
  }

  // Los avisos abiertos que esta vuelta no volvió a ver.
  const doorRules = new Set<string>(DOOR_ALERT_RULES);
  const logRules = new Set<string>(LOG_ALERT_RULES);
  const onBoard = new Set(nights.map((night) => night.key));
  for (const alert of openAlerts) {
    if (!alert.nightKey || !onBoard.has(alert.nightKey)) continue;
    const known = doorRules.has(alert.rule) || logRules.has(alert.rule);
    if (!known) continue;
    if (!watched.has(alert.nightKey)) {
      evaluated.push(alert.key);
    } else if (
      (door && doorRules.has(alert.rule)) ||
      (logs && logRules.has(alert.rule))
    ) {
      evaluated.push(alert.key);
    }
  }

  return { findings, evaluated: [...new Set(evaluated)] };
}
