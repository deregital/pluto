/**
 * El resumen de una noche (sólo totales) y las cuentas que salen de su curva
 * de ingresos: cuándo abrió la puerta, el mejor cuarto de hora, cuándo estaba
 * adentro la mitad del público, y la proyección contra las noches anteriores.
 * Todo puro, para usarlo igual en el tablero, en la página de la noche y en
 * los avisos.
 */

export type CurvePoint = { minute: string; entries: number };

export type NightRecord = {
  version: 1;
  /** Hora de la base de la instalación cuando se calcularon. */
  asOf: string;
  tickets: {
    valid: number;
    sold: number;
    entered: number;
    pending: number;
    scannedOutsideWindow: number;
  };
  organizers: { valid: number; entered: number };
  unpaid: number;
  /** Lo cobrado en las compras pagas, sin las arrepentidas. */
  raised: number;
  firstEntryAt: string | null;
  lastEntryAt: string | null;
  /** Ingresos por minuto (sólo los minutos con ingresos), en orden. */
  entriesPerMinute: CurvePoint[];
  byTicketType: {
    name: string;
    category: string;
    valid: number;
    entered: number;
  }[];
  events: { eventId: string; name: string; valid: number; entered: number }[];
  /** Eventos de la noche cuyas métricas no llegaron. */
  missingEvents: number;
};

/** Lo que trae cada evento de la instalación (ver `NightMetrics`). */
export type EventMetricsInput = {
  asOf: string;
  tickets: NightRecord["tickets"];
  organizers: NightRecord["organizers"];
  unpaid: {
    mercadoPago: number;
    transfer: number;
    checkout: number;
    other: number;
  };
  raised: number;
  firstEntryAt: string | null;
  lastEntryAt: string | null;
  byTicketType: {
    name: string;
    category: string;
    valid: number;
    entered: number;
  }[];
  entriesPerMinute: CurvePoint[];
};

const MINUTE = 60_000;

function sumCounts<T extends Record<string, number>>(list: T[], empty: T): T {
  const total = { ...empty };
  for (const item of list) {
    for (const key of Object.keys(empty) as (keyof T)[]) {
      total[key] = (total[key] + item[key]) as T[keyof T];
    }
  }
  return total;
}

function latest(values: (string | null)[]) {
  return (
    values.filter((value): value is string => value !== null).sort().at(-1) ??
    null
  );
}

function earliest(values: (string | null)[]) {
  return (
    values.filter((value): value is string => value !== null).sort()[0] ??
    null
  );
}

/** Suma los eventos de una noche en un solo resumen. */
export function buildNightRecord(
  events: {
    eventId: string;
    name: string;
    metrics: EventMetricsInput | null;
  }[],
  fallbackAsOf: string,
): NightRecord {
  const withMetrics = events.flatMap((item) =>
    item.metrics ? [{ ...item, metrics: item.metrics }] : [],
  );
  const metrics = withMetrics.map((item) => item.metrics);

  const perMinute = new Map<string, number>();
  for (const item of metrics) {
    for (const { minute, entries } of item.entriesPerMinute) {
      const key = new Date(minute).toISOString();
      perMinute.set(key, (perMinute.get(key) ?? 0) + entries);
    }
  }

  const byType = new Map<string, NightRecord["byTicketType"][number]>();
  for (const item of metrics) {
    for (const type of item.byTicketType) {
      const key = `${type.category}|${type.name.trim().toLowerCase()}`;
      const current = byType.get(key) ?? {
        name: type.name.trim(),
        category: type.category,
        valid: 0,
        entered: 0,
      };
      current.valid += type.valid;
      current.entered += type.entered;
      byType.set(key, current);
    }
  }

  return {
    version: 1,
    asOf: latest(metrics.map((item) => item.asOf)) ?? fallbackAsOf,
    tickets: sumCounts(
      metrics.map((item) => item.tickets),
      { valid: 0, sold: 0, entered: 0, pending: 0, scannedOutsideWindow: 0 },
    ),
    organizers: sumCounts(
      metrics.map((item) => item.organizers),
      { valid: 0, entered: 0 },
    ),
    unpaid: metrics.reduce(
      (total, item) =>
        total +
        item.unpaid.mercadoPago +
        item.unpaid.transfer +
        item.unpaid.checkout +
        item.unpaid.other,
      0,
    ),
    raised: metrics.reduce((total, item) => total + item.raised, 0),
    firstEntryAt: earliest(metrics.map((item) => item.firstEntryAt)),
    lastEntryAt: latest(metrics.map((item) => item.lastEntryAt)),
    entriesPerMinute: [...perMinute.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([minute, entries]) => ({ minute, entries })),
    byTicketType: [...byType.values()]
      .filter((type) => type.valid > 0 || type.entered > 0)
      .sort((a, b) => b.valid - a.valid),
    events: withMetrics
      .map(({ eventId, name, metrics: item }) => ({
        eventId,
        name,
        valid: item.tickets.valid,
        entered: item.tickets.entered,
      }))
      .sort((a, b) => b.valid - a.valid),
    missingEvents: events.length - withMetrics.length,
  };
}

/** Los ingresos que hubo hasta `until` (incluido el minuto que empieza ahí). */
export function enteredUntil(curve: CurvePoint[], until: Date) {
  let total = 0;
  for (const point of curve) {
    if (new Date(point.minute).getTime() > until.getTime()) break;
    total += point.entries;
  }
  return total;
}

/** El minuto en que el acumulado llegó a `target`. */
export function reachedAt(curve: CurvePoint[], target: number) {
  if (target <= 0) return null;
  let total = 0;
  for (const point of curve) {
    total += point.entries;
    if (total >= target) return new Date(point.minute);
  }
  return null;
}

/**
 * Cuándo abrió la puerta de verdad: el minuto en que entró el 1 % de las
 * entradas (al menos 3 personas). Así una entrada probada a la tarde no corre
 * la cuenta de la noche.
 */
export function doorOpenedAt(curve: CurvePoint[], valid: number) {
  return reachedAt(curve, Math.max(3, Math.ceil(valid * 0.01)));
}

/** La ventana de `minutes` minutos con más ingresos y desde cuándo. */
export function bestWindow(curve: CurvePoint[], minutes: number) {
  let best: { startsAt: Date; entries: number } | null = null;
  let start = 0;
  let total = 0;
  const times = curve.map((point) => new Date(point.minute).getTime());
  for (let end = 0; end < curve.length; end++) {
    total += curve[end].entries;
    while (times[end] - times[start] >= minutes * MINUTE) {
      total -= curve[start].entries;
      start++;
    }
    if (!best || total > best.entries) {
      best = { startsAt: new Date(times[start]), entries: total };
    }
  }
  return best;
}

export function busiestMinute(curve: CurvePoint[]) {
  let best: CurvePoint | null = null;
  for (const point of curve) {
    if (!best || point.entries > best.entries) best = point;
  }
  return best ? { at: new Date(best.minute), entries: best.entries } : null;
}

/** Ingresos en los `minutes` minutos que terminan en `now`. */
export function entriesInLast(curve: CurvePoint[], now: Date, minutes: number) {
  const since = now.getTime() - minutes * MINUTE;
  return curve
    .filter((point) => {
      const time = new Date(point.minute).getTime();
      return time >= since && time <= now.getTime();
    })
    .reduce((total, point) => total + point.entries, 0);
}

export type NightHighlights = {
  openedAt: Date | null;
  peak15: { startsAt: Date; entries: number } | null;
  busiestMinute: { at: Date; entries: number } | null;
  /** Cuándo estaba adentro la mitad de los que entraron (al cierre). */
  halfInsideAt: Date | null;
  /** Minutos desde que abrió la puerta hasta la mitad adentro. */
  halfInsideAfter: number | null;
  attendance: number | null;
};

export function nightHighlights(record: NightRecord): NightHighlights {
  const curve = record.entriesPerMinute;
  const { valid, entered } = record.tickets;
  const openedAt = doorOpenedAt(curve, valid);
  const halfInsideAt = reachedAt(curve, Math.ceil(entered / 2));
  return {
    openedAt,
    peak15: bestWindow(curve, 15),
    busiestMinute: busiestMinute(curve),
    halfInsideAt,
    halfInsideAfter:
      openedAt && halfInsideAt
        ? Math.round((halfInsideAt.getTime() - openedAt.getTime()) / MINUTE)
        : null,
    attendance: valid > 0 ? entered / valid : null,
  };
}

function quantile(sorted: number[], q: number) {
  if (sorted.length === 0) return 0;
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return (
    sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower)
  );
}

const median = (values: number[]) =>
  quantile([...values].sort((a, b) => a - b), 0.5);

/** Las noches que sirven para comparar: con gente suficiente. */
export function comparableNights(history: NightRecord[]) {
  return history.filter(
    (record) => record.tickets.valid >= 30 && record.tickets.entered >= 10,
  );
}

export type NightProjection = {
  /** Cuántas noches anteriores se usaron. */
  basis: number;
  /** Asistencia de las noches anteriores (proporción de las entradas). */
  attendance: { low: number; mid: number; high: number };
  /** Cuánta gente se espera que entre en total. */
  expected: { low: number; mid: number; high: number };
  /**
   * Cómo viene contra las otras noches a la misma altura (minutos desde que
   * abrió la puerta), en puntos de porcentaje de las entradas.
   */
  pace: {
    minutesOpen: number;
    today: number;
    others: number;
    delta: number;
  } | null;
  /** Cuándo llegaría la mitad del público, según las otras noches. */
  halfInside: { from: Date; to: Date } | null;
  /** Cuándo serían los últimos ingresos, según las otras noches. */
  lastEntries: { from: Date; to: Date } | null;
  /**
   * La hora del corte más temprano de las otras noches, contada desde que
   * abrió la puerta hoy. A diferencia de `lastEntries`, se mantiene aunque ya
   * haya pasado: la regla de la puerta la usa para no confundir el final con
   * un corte.
   */
  usualLastEntryFrom: Date | null;
};

/**
 * La proyección de la guardia: el ancla es la asistencia de las noches
 * anteriores de la misma productora; el ritmo de hoy mueve el número dentro de
 * ese rango, nunca afuera (una noche grande estira el pico y después corta).
 */
export function projectNight(
  today: Pick<NightRecord, "tickets" | "entriesPerMinute">,
  history: NightRecord[],
  now: Date,
): NightProjection | null {
  const past = comparableNights(history);
  const { valid, entered } = today.tickets;
  if (past.length === 0 || valid <= 0) return null;

  const rates = past
    .map((record) => record.tickets.entered / record.tickets.valid)
    .sort((a, b) => a - b);
  const attendance =
    rates.length >= 4
      ? {
          low: quantile(rates, 0.25),
          mid: quantile(rates, 0.5),
          high: quantile(rates, 0.75),
        }
      : { low: rates[0], mid: quantile(rates, 0.5), high: rates.at(-1)! };

  const openedAt = doorOpenedAt(today.entriesPerMinute, valid);
  const minutesOpen = openedAt
    ? Math.max(0, (now.getTime() - openedAt.getTime()) / MINUTE)
    : null;

  let pace: NightProjection["pace"] = null;
  let central = valid * attendance.mid;
  const halfAfter: number[] = [];
  const lastAfter: number[] = [];

  const progress: number[] = [];
  const shares: number[] = [];
  for (const record of past) {
    const opened = doorOpenedAt(record.entriesPerMinute, record.tickets.valid);
    if (!opened) continue;
    const half = reachedAt(
      record.entriesPerMinute,
      Math.ceil(record.tickets.entered / 2),
    );
    if (half) halfAfter.push((half.getTime() - opened.getTime()) / MINUTE);
    if (record.lastEntryAt) {
      lastAfter.push(
        (new Date(record.lastEntryAt).getTime() - opened.getTime()) / MINUTE,
      );
    }
    if (minutesOpen !== null) {
      const at = new Date(opened.getTime() + minutesOpen * MINUTE);
      const inside = enteredUntil(record.entriesPerMinute, at);
      shares.push(inside / record.tickets.valid);
      progress.push(inside / record.tickets.entered);
    }
  }

  if (minutesOpen !== null && shares.length > 0) {
    const others = median(shares);
    pace = {
      minutesOpen: Math.round(minutesOpen),
      today: entered / valid,
      others,
      delta: entered / valid - others,
    };
    const typicalProgress = median(progress);
    if (minutesOpen >= 15 && typicalProgress >= 0.15) {
      const byRhythm = entered / Math.min(1, typicalProgress);
      central = Math.min(
        valid * attendance.high,
        Math.max(valid * attendance.low, byRhythm),
      );
    }
  }

  // Sólo lo que todavía no pasó: una hora vieja no ayuda en la puerta.
  const range = (values: number[]) => {
    if (!openedAt || values.length === 0) return null;
    const to = new Date(openedAt.getTime() + Math.max(...values) * MINUTE);
    if (to < now) return null;
    return {
      from: new Date(openedAt.getTime() + Math.min(...values) * MINUTE),
      to,
    };
  };

  return {
    basis: past.length,
    attendance,
    expected: {
      low: Math.max(entered, Math.round(valid * attendance.low)),
      mid: Math.max(entered, Math.round(central)),
      high: Math.max(entered, Math.round(valid * attendance.high)),
    },
    pace,
    halfInside: range(halfAfter),
    lastEntries: range(lastAfter),
    usualLastEntryFrom:
      openedAt && lastAfter.length > 0
        ? new Date(openedAt.getTime() + Math.min(...lastAfter) * MINUTE)
        : null,
  };
}

/** "Viene mejor", "como siempre" o "más lento": con 5 puntos de margen. */
export function paceVerdict(delta: number) {
  if (delta >= 0.05) return "better" as const;
  if (delta <= -0.05) return "slower" as const;
  return "usual" as const;
}
