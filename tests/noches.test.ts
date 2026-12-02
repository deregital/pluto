/**
 * Las cuentas de la noche y los avisos de la guardia: cuándo abrió la puerta,
 * el mejor cuarto de hora, la proyección contra las noches anteriores, y que
 * "se frenó la puerta" salte cuando se frena y no cuando la noche se apaga.
 *
 *   pnpm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { getCalendarRange } from "@/lib/calendar-ranges";
import { evaluateNight, type RuleNight } from "@/lib/guardia-rules";
import { instanceColor, NEUTRAL_COLOR } from "@/lib/instance-colors";
import { hslToHex } from "@/lib/utils";
import {
  bestWindow,
  buildNightRecord,
  doorOpenedAt,
  type NightRecord,
  nightHighlights,
  projectNight,
  reachedAt,
} from "@/lib/night-record";
import { formatTime, nightDateKey } from "@/lib/time";
import {
  nightHref,
  nightKey,
  nightKeyFromParam,
  parseNightKey,
} from "@/server/services/guardia/nights-store";
import {
  isDoneOnBoard,
  isNightClosed,
  reopenedSince,
  stateAfterAnalysis,
} from "@/server/services/guardia/tonight";

const MINUTE = 60_000;

/** Una curva con `perMinute` ingresos por minuto desde `start`, durante `minutes`. */
function curve(start: Date, perMinute: number[]) {
  return perMinute
    .map((entries, index) => ({
      minute: new Date(start.getTime() + index * MINUTE).toISOString(),
      entries,
    }))
    .filter((point) => point.entries > 0);
}

function record(
  valid: number,
  points: { minute: string; entries: number }[],
): NightRecord {
  const entered = points.reduce((total, point) => total + point.entries, 0);
  return {
    version: 1,
    asOf: points.at(-1)?.minute ?? new Date(0).toISOString(),
    tickets: {
      valid,
      sold: 0,
      entered,
      pending: valid - entered,
      scannedOutsideWindow: 0,
    },
    organizers: { valid: 0, entered: 0 },
    unpaid: 0,
    raised: 0,
    firstEntryAt: points[0]?.minute ?? null,
    lastEntryAt: points.at(-1)?.minute ?? null,
    entriesPerMinute: points,
    byTicketType: [],
    events: [],
    missingEvents: 0,
  };
}

/** Una noche típica: sube, pico, cola. 100 minutos de puerta. */
function typicalNight(start: Date, scale = 1) {
  const shape = Array.from({ length: 100 }, (_, minute) => {
    if (minute < 20) return Math.round((2 + minute / 4) * scale);
    if (minute < 50) return Math.round(9 * scale);
    if (minute < 80) return Math.round(4 * scale);
    return Math.round(1 * scale);
  });
  return curve(start, shape);
}

describe("la curva de la noche", () => {
  const start = new Date("2026-11-28T03:00:00.000Z"); // 00:00 en Argentina

  it("la puerta abre cuando entra el 1 %, no con una entrada probada antes", () => {
    const points = [
      { minute: new Date(start.getTime() - 120 * MINUTE).toISOString(), entries: 1 },
      ...curve(start, [3, 5, 5]),
    ];
    assert.equal(
      doorOpenedAt(points, 300)?.toISOString(),
      start.toISOString(),
    );
  });

  it("el mejor cuarto de hora es la ventana de 15 minutos con más ingresos", () => {
    const points = curve(start, [1, 1, ...Array(15).fill(10), 1, 1]);
    const best = bestWindow(points, 15);
    assert.equal(best?.entries, 150);
    assert.equal(best?.startsAt.toISOString(), points[2].minute);
  });

  it("la mitad adentro es cuando entró la mitad de los que vinieron", () => {
    const points = curve(start, [10, 10, 10, 10]);
    assert.equal(reachedAt(points, 20)?.toISOString(), points[1].minute);
    const highlights = nightHighlights(record(100, points));
    assert.equal(highlights.halfInsideAfter, 1);
    assert.equal(highlights.attendance, 0.4);
  });

  it("suma los eventos de la noche y junta los tipos de entrada con el mismo nombre", () => {
    const base = {
      asOf: start.toISOString(),
      organizers: { valid: 1, entered: 1 },
      unpaid: { mercadoPago: 1, transfer: 0, checkout: 1, other: 0 },
      raised: 1000,
      firstEntryAt: start.toISOString(),
      lastEntryAt: start.toISOString(),
      entriesPerMinute: [{ minute: start.toISOString(), entries: 2 }],
    };
    const merged = buildNightRecord(
      [
        {
          eventId: "a",
          name: "BEA",
          metrics: {
            ...base,
            tickets: { valid: 10, sold: 4, entered: 2, pending: 8, scannedOutsideWindow: 0 },
            byTicketType: [{ name: "General ", category: "PAID", valid: 10, entered: 2 }],
          },
        },
        {
          eventId: "b",
          name: "BHS",
          metrics: {
            ...base,
            tickets: { valid: 20, sold: 0, entered: 2, pending: 18, scannedOutsideWindow: 0 },
            byTicketType: [{ name: "General", category: "PAID", valid: 20, entered: 2 }],
          },
        },
        { eventId: "c", name: "CS", metrics: null },
      ],
      start.toISOString(),
    );
    assert.equal(merged.tickets.valid, 30);
    assert.equal(merged.unpaid, 4);
    assert.equal(merged.raised, 2000);
    assert.equal(merged.missingEvents, 1);
    assert.deepEqual(merged.entriesPerMinute, [
      { minute: start.toISOString(), entries: 4 },
    ]);
    assert.deepEqual(merged.byTicketType, [
      { name: "General", category: "PAID", valid: 30, entered: 4 },
    ]);
    assert.deepEqual(
      merged.events.map((event) => event.name),
      ["BHS", "BEA"],
    );
  });
});

describe("projectNight", () => {
  const day = (offset: number) =>
    new Date(Date.UTC(2026, 10, 10 + offset, 3, 0));
  // Cuatro noches anteriores: 1.000 entradas, asistencia de 50 % a 65 %.
  const history = [0.5, 0.55, 0.6, 0.65].map((rate, index) => {
    const points = typicalNight(day(index), rate / 0.5);
    return record(Math.round((points.reduce((t, p) => t + p.entries, 0)) / rate), points);
  });

  it("sin noches anteriores no proyecta", () => {
    assert.equal(projectNight(record(1000, []), [], day(10)), null);
  });

  it("antes de abrir, el ancla es la asistencia de las otras noches", () => {
    const projection = projectNight(record(2000, []), history, day(10));
    assert.ok(projection);
    assert.equal(projection.basis, 4);
    assert.equal(projection.pace, null);
    assert.ok(projection.expected.low >= 1000 && projection.expected.low < 1150);
    assert.ok(projection.expected.high > 1150 && projection.expected.high <= 1300);
    assert.ok(projection.expected.mid >= projection.expected.low);
    assert.ok(projection.expected.mid <= projection.expected.high);
  });

  it("con la puerta abierta compara contra las otras noches a la misma altura", () => {
    const start = day(10);
    const today = typicalNight(start, 1.6).filter(
      (point) => new Date(point.minute) < new Date(start.getTime() + 40 * MINUTE),
    );
    const now = new Date(start.getTime() + 40 * MINUTE);
    const projection = projectNight(record(1000, today), history, now);
    assert.ok(projection?.pace);
    // Abrió cuando entró el 1 % (10 personas), dos minutos después del primero.
    assert.equal(projection.pace.minutesOpen, 38);
    assert.ok(projection.pace.delta > 0.05, "viene mejor que las otras");
    // El ritmo empuja, pero el central no pasa el techo de las otras noches.
    assert.ok(projection.expected.mid <= projection.expected.high);
    // A esta altura la mitad del público ya suele estar adentro: esa hora ya
    // pasó y no se muestra; la de los últimos ingresos, sí.
    assert.equal(projection.halfInside, null);
    assert.ok(projection.lastEntries && projection.lastEntries.from > now);
  });

  it("la hora habitual del corte queda aunque ya haya pasado", () => {
    const start = day(10);
    const now = new Date(start.getTime() + 6 * 60 * MINUTE);
    const today = typicalNight(start, 1.6);
    const projection = projectNight(record(1000, today), history, now);
    assert.ok(projection);
    assert.equal(projection.lastEntries, null, "ya pasó: no se muestra");
    assert.ok(projection.usualLastEntryFrom);
    assert.ok(projection.usualLastEntryFrom < now);
  });

  it("al principio de la noche dice cuándo estaría adentro la mitad del público", () => {
    const start = day(10);
    const now = new Date(start.getTime() + 20 * MINUTE);
    const today = typicalNight(start).filter((point) => new Date(point.minute) < now);
    const projection = projectNight(record(1000, today), history, now);
    assert.ok(projection?.halfInside);
    assert.ok(projection.halfInside.to > now);
    assert.ok(projection.halfInside.from <= projection.halfInside.to);
  });

  it("nunca espera menos de los que ya entraron", () => {
    const start = day(10);
    const today = curve(start, Array(30).fill(30));
    const projection = projectNight(
      record(1000, today),
      history,
      new Date(start.getTime() + 30 * MINUTE),
    );
    assert.ok(projection);
    assert.equal(projection.expected.low, 900);
  });
});

describe("las reglas de la guardia", () => {
  const start = new Date("2026-11-28T03:00:00.000Z");
  const base = (overrides: Partial<RuleNight>): RuleNight => ({
    key: "inst|egresas|2026-11-27",
    instanceId: "inst",
    tenantName: "Egresas",
    state: "live",
    startsAt: start,
    endsAt: new Date(start.getTime() + 6 * 3_600_000),
    eventCount: 3,
    failedEvents: 0,
    goneEvents: [],
    suspiciousEnds: [],
    record: null,
    projection: null,
    typicalOpenDelayMinutes: null,
    closed: false,
    ...overrides,
  });
  const rules = (night: RuleNight, now: Date) =>
    evaluateNight(night, now).findings.map((finding) => finding.rule);

  it("avisa que se frenó la puerta cuando entraba gente y de golpe no entra nadie", () => {
    const points = curve(start, Array(30).fill(8));
    const now = new Date(start.getTime() + 45 * MINUTE);
    const night = base({ record: record(1000, points) });
    assert.ok(rules(night, now).includes("puerta-quieta"));
    const finding = evaluateNight(night, now).findings.find(
      (item) => item.rule === "puerta-quieta",
    );
    assert.equal(finding?.severity, "critical");
    assert.equal(finding?.detail, "Nadie entra desde las 00:29 y faltan 760.");
  });

  it("no avisa cuando la noche se apaga sola de a poco", () => {
    const shape = [...Array(30).fill(10), ...Array(30).fill(1)];
    const now = new Date(start.getTime() + 75 * MINUTE);
    const night = base({ record: record(1000, curve(start, shape)) });
    assert.ok(!rules(night, now).includes("puerta-quieta"));
  });

  it("no avisa si ya entró lo que suele entrar", () => {
    const points = curve(start, Array(30).fill(20));
    const now = new Date(start.getTime() + 45 * MINUTE);
    const night = base({
      record: record(1000, points),
      projection: {
        basis: 4,
        attendance: { low: 0.5, mid: 0.55, high: 0.6 },
        expected: { low: 500, mid: 600, high: 600 },
        pace: null,
        halfInside: null,
        lastEntries: null,
        usualLastEntryFrom: null,
      },
    });
    assert.ok(!rules(night, now).includes("puerta-quieta"));
  });

  it("sin noches anteriores, no avisa cuando la puerta cierra con un cuarto afuera", () => {
    // 750 de 1.000 a ritmo parejo y después nada: el final normal de la noche.
    const points = curve(start, Array(30).fill(25));
    const now = new Date(start.getTime() + 60 * MINUTE);
    const night = base({ record: record(1000, points) });
    assert.ok(!rules(night, now).includes("puerta-quieta"));
  });

  it("con noches anteriores, no avisa si cortó a la hora en que suelen cortar", () => {
    // Las otras noches llegaron al 85 %; hoy cortó en 75 %, a la hora de siempre.
    const points = curve(start, Array(30).fill(25));
    const lastEntry = new Date(points.at(-1)!.minute);
    const projection = (usualLastEntryFrom: Date): RuleNight["projection"] => ({
      basis: 6,
      attendance: { low: 0.8, mid: 0.85, high: 0.9 },
      expected: { low: 800, mid: 850, high: 900 },
      pace: null,
      halfInside: null,
      lastEntries: null,
      usualLastEntryFrom,
    });
    for (const minutesLater of [15, 60, 180]) {
      const now = new Date(lastEntry.getTime() + minutesLater * MINUTE);
      const atUsualTime = base({
        record: record(1000, points),
        projection: projection(new Date(lastEntry.getTime() + 10 * MINUTE)),
      });
      assert.ok(
        !rules(atUsualTime, now).includes("puerta-quieta"),
        `${minutesLater} minutos después del corte`,
      );
    }

    // El mismo corte dos horas antes de la hora habitual sí es un corte.
    const early = base({
      record: record(1000, points),
      projection: projection(new Date(lastEntry.getTime() + 120 * MINUTE)),
    });
    assert.ok(
      rules(early, new Date(lastEntry.getTime() + 15 * MINUTE)).includes(
        "puerta-quieta",
      ),
    );
  });

  it("avisa que no entró nadie una hora después de empezar", () => {
    const night = base({ record: record(500, []) });
    assert.ok(!rules(night, new Date(start.getTime() + 20 * MINUTE)).includes("nadie-entro"));
    assert.ok(rules(night, new Date(start.getTime() + 61 * MINUTE)).includes("nadie-entro"));
  });

  it("cuenta los hitos de la noche y el cierre una sola vez por noche", () => {
    const points = curve(start, Array(60).fill(10));
    const now = new Date(start.getTime() + 7 * 3_600_000);
    const { findings } = evaluateNight(
      base({ state: "ended", closed: true, record: record(1000, points) }),
      now,
    );
    const notices = findings.filter((item) => item.kind === "notice");
    assert.deepEqual(
      notices.map((item) => item.rule).sort(),
      ["abrio-la-puerta", "cierre", "mitad-de-las-entradas"],
    );
    for (const notice of notices) {
      assert.equal(notice.key, `${notice.rule}|inst|egresas|2026-11-27`);
    }
    assert.match(
      notices.find((item) => item.rule === "cierre")?.title ?? "",
      /: 600 de 1\.000 \(60 %\)$/,
    );
  });

  it("sin métricas en una noche en curso es urgente", () => {
    const { findings, evaluated } = evaluateNight(
      base({ failedEvents: 3 }),
      new Date(start.getTime() + 10 * MINUTE),
    );
    assert.equal(findings[0].rule, "sin-metricas");
    assert.equal(findings[0].severity, "critical");
    // Sin métricas no se evalúa la puerta: su aviso, si había, queda como estaba.
    assert.ok(!evaluated.includes("puerta-quieta|inst|egresas|2026-11-27"));
  });

  it("una noche cierra con media hora sin ingresos después del fin", () => {
    const endsAt = new Date(start.getTime() + 6 * 3_600_000);
    const late = record(100, [
      { minute: new Date(endsAt.getTime() + 10 * MINUTE).toISOString(), entries: 1 },
    ]);
    const closed = (rec: NightRecord | null, at: Date) =>
      isNightClosed({ startsAt: start, endsAt, record: rec, now: at });
    assert.equal(closed(late, new Date(endsAt.getTime() + 35 * MINUTE)), false);
    assert.equal(closed(late, new Date(endsAt.getTime() + 41 * MINUTE)), true);
    assert.equal(closed(null, new Date(endsAt.getTime() - MINUTE)), false);
  });

  describe("cierre por corte de la puerta, antes de la hora de fin", () => {
    // Como la noche del 1/12: el fin mal cargado la estira a 24 horas.
    const endsAt = new Date(start.getTime() + 24 * 3_600_000);
    const lastEntryOf = (points: { minute: string }[]) =>
      new Date(points.at(-1)!.minute);
    const after = (date: Date, minutes: number) =>
      new Date(date.getTime() + minutes * MINUTE);
    const projection = (
      usualLastEntryFrom: Date | null,
      low = 800,
    ): NonNullable<RuleNight["projection"]> => ({
      basis: 6,
      attendance: { low: low / 1000, mid: 0.85, high: 0.9 },
      expected: { low, mid: 850, high: 900 },
      pace: null,
      halfInside: null,
      lastEntries: null,
      usualLastEntryFrom,
    });

    it("cierra media hora después del último ingreso si cortó a la hora de siempre", () => {
      const points = curve(start, Array(30).fill(25));
      const last = lastEntryOf(points);
      const usual = projection(after(last, -10));
      const closed = (minutes: number) =>
        isNightClosed({
          startsAt: start,
          endsAt,
          record: record(1000, points),
          projection: usual,
          now: after(last, minutes),
        });
      assert.equal(closed(29), false);
      assert.equal(closed(31), true);
    });

    it("una puerta trabada a mitad de la noche no cierra hasta las dos horas", () => {
      const points = curve(start, Array(30).fill(25));
      const last = lastEntryOf(points);
      const stuck = projection(after(last, 120));
      const closed = (minutes: number) =>
        isNightClosed({
          startsAt: start,
          endsAt,
          record: record(1000, points),
          projection: stuck,
          now: after(last, minutes),
        });
      assert.equal(closed(31), false);
      assert.equal(closed(119), false);
      assert.equal(closed(121), true);
    });

    it("sin noches anteriores, cierra con un cuarto afuera y espera si falta mucho más", () => {
      const full = curve(start, Array(30).fill(25)); // 750 de 1.000
      const half = curve(start, Array(16).fill(25)); // 400 de 1.000
      const closed = (points: typeof full, minutes: number) =>
        isNightClosed({
          startsAt: start,
          endsAt,
          record: record(1000, points),
          now: after(lastEntryOf(points), minutes),
        });
      assert.equal(closed(full, 31), true);
      assert.equal(closed(half, 31), false);
      assert.equal(closed(half, 121), true);
    });

    it("los escaneos de prueba de la tarde no cierran la noche", () => {
      const tests = curve(new Date(start.getTime() - 5 * 3_600_000), [3]);
      const closed = (at: Date) =>
        isNightClosed({ startsAt: start, endsAt, record: record(1000, tests), now: at });
      assert.equal(closed(new Date(start.getTime() - 60 * MINUTE)), false);
      assert.equal(closed(new Date(start.getTime() + 3 * 3_600_000)), false);
    });

    it("si no entró nadie, cierra recién pasada la hora de fin", () => {
      const closed = (at: Date) =>
        isNightClosed({ startsAt: start, endsAt, record: record(1000, []), now: at });
      assert.equal(closed(new Date(start.getTime() + 6 * 3_600_000)), false);
      assert.equal(closed(after(endsAt, 31)), true);
    });
  });

  it("al cerrar avisa el último ingreso y el aviso se reescribe si cambian los números", () => {
    const points = curve(start, Array(30).fill(25));
    const night = base({ record: record(1000, points), closed: true });
    const closing = evaluateNight(night, new Date(start.getTime() + 3 * 3_600_000))
      .findings.find((finding) => finding.rule === "cierre");
    assert.ok(closing);
    assert.equal(closing.refresh, true);
    assert.equal(closing.title, "Cerró Egresas: 750 de 1.000 (75 %)");
    assert.equal(closing.detail, "Último ingreso a las 00:29.");
  });

  it("si volvió a entrar gente después del cierre, lo avisa", () => {
    const points = curve(start, Array(30).fill(25));
    const night = base({
      record: record(1000, points),
      reopened: { closedAt: new Date(start.getTime() + 60 * MINUTE), more: 3 },
    });
    const found = evaluateNight(night, new Date(start.getTime() + 70 * MINUTE))
      .findings.find((finding) => finding.rule === "volvio-a-entrar");
    assert.ok(found);
    assert.equal(found.detail, "Cerró a las 01:00 y entraron 3 más.");
    assert.ok(
      !rules({ ...night, closed: true }, new Date(start.getTime() + 2 * 3_600_000)).includes(
        "volvio-a-entrar",
      ),
    );
  });

  it("cerrada, la noche deja de estar en curso y sale del tablero dos horas después", () => {
    assert.equal(stateAfterAnalysis({ state: "live" }, { closed: true }), "ended");
    assert.equal(stateAfterAnalysis({ state: "live" }, { closed: false }), "live");

    const points = curve(start, Array(30).fill(25));
    const saved = {
      closedAt: new Date(start.getTime() + 60 * MINUTE),
      record: record(1000, points),
    };
    const last = new Date(points.at(-1)!.minute);
    assert.equal(isDoneOnBoard(saved, new Date(last.getTime() + 119 * MINUTE)), false);
    assert.equal(isDoneOnBoard(saved, new Date(last.getTime() + 121 * MINUTE)), true);
    assert.equal(isDoneOnBoard({ ...saved, closedAt: null }, new Date(last.getTime() + 300 * MINUTE)), false);

    const later = record(1000, curve(start, [...Array(30).fill(25), 0, 0, 3]));
    assert.deepEqual(reopenedSince(saved, { record: later }, { closed: false }), {
      closedAt: saved.closedAt,
      more: 3,
    });
    assert.equal(reopenedSince(saved, { record: later }, { closed: true }), null);
  });
});

describe("el color de cada instancia", () => {
  it("es su hue, como el borde de su tarjeta", () => {
    assert.equal(instanceColor(210), hslToHex(210, 100, 60));
    assert.equal(instanceColor("210"), hslToHex(210, 100, 60));
  });

  it("sin hue queda en gris", () => {
    assert.equal(instanceColor(null), NEUTRAL_COLOR);
    assert.equal(instanceColor(""), NEUTRAL_COLOR);
    assert.equal(instanceColor("abc"), NEUTRAL_COLOR);
  });
});

describe("la noche en la URL y en el calendario", () => {
  it("la clave va y vuelve, también con una URL como id", () => {
    const key = nightKey("https://egresas.test", null, "2026-11-27");
    assert.deepEqual(parseNightKey(key), {
      instanceId: "https://egresas.test",
      tenantSlug: null,
      nightDate: "2026-11-27",
    });
    const param = nightHref(key).split("/").at(-1)!;
    assert.match(param, /^[A-Za-z0-9_-]+$/);
    assert.equal(nightKeyFromParam(param), key);
    assert.equal(nightKeyFromParam("basura"), null);
  });

  it("la fecha de la noche es la de Argentina, y la madrugada es de la noche anterior", () => {
    assert.equal(nightDateKey(new Date("2026-11-28T02:30:00.000Z")), "2026-11-27");
    assert.equal(nightDateKey(new Date("2026-11-28T06:30:00.000Z")), "2026-11-27");
    assert.equal(nightDateKey(new Date("2026-11-28T10:00:00.000Z")), "2026-11-28");
    assert.equal(formatTime(new Date("2026-11-28T03:05:00.000Z")), "00:05");
  });

  it("el mes muestra semanas enteras de lunes a domingo", () => {
    const range = getCalendarRange({
      mode: "month",
      date: "2026-12-10",
      now: new Date("2026-12-01T12:00:00.000Z"),
    });
    assert.equal(range.firstDay, "2026-11-30");
    assert.equal(range.lastDay, "2027-01-03");
    assert.equal(range.today, "2026-12-01");
  });

  it("de noche en Argentina, hoy sigue siendo hoy aunque en UTC ya sea mañana", () => {
    const range = getCalendarRange({
      mode: "weekend",
      now: new Date("2026-12-05T02:00:00.000Z"), // viernes 4/12, 23:00
    });
    assert.equal(range.today, "2026-12-04");
    assert.equal(range.firstDay, "2026-12-04");
    assert.equal(range.lastDay, "2026-12-06");
  });
});
