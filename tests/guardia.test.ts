/**
 * Lo delicado de la guardia que no necesita base ni red: quién entra a Pluto,
 * por qué dominio se le pregunta a cada instalación y cómo se arman las barras.
 *
 *   pnpm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  getAllowedEmailEntries,
  isAllowedEmail,
} from "@/server/security/allowed-users";
import {
  AGENDA_EVERY_MINUTES,
  evaluateAgenda,
  STALE_AGENDA_MINUTES,
} from "@/lib/guardia-rules";
import { hasSuspiciousEnd, nightDayOf, nightEnd } from "@/lib/nights";
import { rankCandidateDomains } from "@/server/services/guardia/instances";
import { pickMainDomain } from "@/server/services/planeta-projects";
import type { NightMetrics } from "@/server/services/guardia/instance-api";
import {
  syncAgendaOnSchedule,
  type AgendaSyncSummary,
} from "@/server/services/guardia/agenda-sync";
import { historyRange } from "@/server/services/guardia/history";
import {
  isAgendaFresh,
  shouldAutoRefresh,
} from "@/server/services/guardia/night-detail";
import {
  boardQueryRange,
  buildNights,
  entryBars,
  formatAgo,
  rowsOfBoardNights,
  shortEventNames,
} from "@/server/services/guardia/tonight";

describe("isAllowedEmail", () => {
  const entries = getAllowedEmailEntries(" Ana@Ejemplo.com , @deregital.com ,");

  it("acepta los mails y dominios de la lista, sin importar mayúsculas", () => {
    assert.equal(isAllowedEmail("ana@ejemplo.com", entries), true);
    assert.equal(isAllowedEmail("ANA@EJEMPLO.COM", entries), true);
    assert.equal(isAllowedEmail("quien@deregital.com", entries), true);
  });

  it("rechaza todo lo demás, incluidos los dominios parecidos", () => {
    assert.equal(isAllowedEmail("beto@ejemplo.com", entries), false);
    assert.equal(isAllowedEmail("x@notderegital.com", entries), false);
    assert.equal(isAllowedEmail("x@deregital.com.ar", entries), false);
    assert.equal(isAllowedEmail(null, entries), false);
    assert.equal(isAllowedEmail("sin-arroba", entries), false);
  });

  it("sin lista no entra nadie", () => {
    assert.deepEqual(getAllowedEmailEntries(undefined), []);
    assert.equal(isAllowedEmail("ana@ejemplo.com", []), false);
  });
});

describe("rankCandidateDomains", () => {
  it("prueba primero el dominio raíz y descarta el panel y los comodines", () => {
    assert.deepEqual(
      rankCandidateDomains([
        "admin.ejemplo.com",
        "*.ejemplo.com",
        "ejemplo-tickets.vercel.app",
        "fiesta.ejemplo.com",
        "ejemplo.com",
      ]),
      [
        "https://ejemplo.com",
        "https://fiesta.ejemplo.com",
        "https://ejemplo-tickets.vercel.app",
      ],
    );
  });

  it("prueba a lo sumo tres dominios", () => {
    assert.equal(
      rankCandidateDomains(["a.x.com", "b.x.com", "c.x.com", "d.x.com"]).length,
      3,
    );
  });
});

describe("entryBars", () => {
  const start = new Date("2026-11-27T01:00:00.000Z");
  const end = new Date("2026-11-27T07:00:00.000Z");
  const minute = (offset: number) =>
    new Date(start.getTime() + offset * 60_000).toISOString();

  it("agrupa los ingresos en tramos desde el primero, como mucho 36 barras", () => {
    const now = new Date(start.getTime() + 60 * 60_000);
    const { bars, bucketMinutes } = entryBars(
      [
        { minute: minute(-10), entries: 2 },
        { minute: minute(3), entries: 4 },
        { minute: minute(4), entries: 1 },
        { minute: minute(55), entries: 3 },
      ],
      start,
      end,
      now,
    );
    assert.equal(bucketMinutes, 5);
    assert.equal(bars.length, 14);
    assert.equal(
      bars.reduce((total, bar) => total + bar.entries, 0),
      10,
    );
    assert.equal(bars[0].entries, 2);
    assert.equal(bars[2].entries, 5);
  });

  it("con la noche larga, agranda los tramos", () => {
    const now = new Date(end.getTime() + 2 * 3_600_000);
    const { bars, bucketMinutes } = entryBars([], start, end, now);
    assert.ok(bars.length <= 36);
    assert.equal(bucketMinutes, 15);
  });
});

describe("formatAgo", () => {
  const now = new Date("2026-11-27T03:00:00.000Z");
  it("dice cuánto hace en minutos u horas", () => {
    assert.equal(formatAgo(null, now), "nunca");
    assert.equal(formatAgo(new Date(now.getTime() - 20_000), now), "recién");
    assert.equal(
      formatAgo(new Date(now.getTime() - 7 * 60_000), now),
      "hace 7 min",
    );
    assert.equal(
      formatAgo(new Date(now.getTime() - 125 * 60_000), now),
      "hace 2 h 5 min",
    );
  });
});

describe("buildNights", () => {
  const metrics = (
    valid: number,
    entered: number,
    minute: string,
  ): NightMetrics => ({
    event: {
      id: "x",
      slug: "x",
      name: "x",
      startingDate: null,
      endingDate: null,
      inviteCondition: "INVITATION",
    },
    asOf: minute,
    tickets: {
      valid,
      sold: 0,
      entered,
      pending: valid - entered,
      scannedOutsideWindow: 0,
    },
    organizers: { valid: 1, entered: 1 },
    unpaid: { mercadoPago: 0, transfer: 0, checkout: 0, other: 0 },
    raised: 0,
    firstEntryAt: minute,
    lastEntryAt: entered > 0 ? minute : null,
    byTicketType: [],
    entriesPerMinute: entered > 0 ? [{ minute, entries: entered }] : [],
  });
  const row = (
    tenant: string,
    eventId: string,
    startsAt: string,
    result: NightMetrics | string,
    locationName: string | null = "AMERIKA",
  ) => ({
    event: {
      eventId,
      slug: eventId,
      name: `Evento ${eventId}`,
      startsAt: new Date(startsAt),
      endsAt: new Date(new Date(startsAt).getTime() + 6 * 3_600_000),
      locationName,
      goneAt: null as Date | null,
    },
    tenant: {
      slug: tenant,
      name: tenant.toUpperCase(),
      url: `https://${tenant}.test`,
    },
    instance: { id: "inst", name: "inst" },
    metrics: result,
  });
  const now = new Date("2026-11-25T03:52:00.000Z");

  it("junta los eventos de una productora en una noche, aunque empiecen después de medianoche", () => {
    const nights = buildNights(
      [
        row(
          "egresas",
          "a",
          "2026-11-25T02:50:00Z",
          metrics(500, 200, "2026-11-25T03:30:00.000Z"),
        ),
        row(
          "egresas",
          "b",
          "2026-11-25T03:10:00Z",
          metrics(300, 100, "2026-11-25T03:40:00.000Z"),
        ),
        row(
          "egresas",
          "c",
          "2026-11-25T02:59:00Z",
          metrics(0, 0, "2026-11-25T03:00:00.000Z"),
        ),
        row(
          "egresas",
          "d",
          "2026-11-25T02:59:00Z",
          "La base de la productora no respondió.",
        ),
        row(
          "otra",
          "e",
          "2026-11-25T01:00:00Z",
          metrics(50, 40, "2026-11-25T02:00:00.000Z"),
          null,
        ),
      ],
      now,
    );

    assert.deepEqual(
      nights.map((night) => night.tenantName),
      ["OTRA", "EGRESAS"],
    );
    const egresas = nights[1];
    assert.equal(egresas.eventCount, 4);
    assert.equal(egresas.locationName, "AMERIKA");
    assert.equal(egresas.state, "live");
    assert.equal(egresas.metrics?.valid, 800);
    assert.equal(egresas.metrics?.entered, 300);
    assert.equal(egresas.metrics?.organizers.valid, 3);
    assert.deepEqual(
      egresas.events.map((event) => [
        event.name,
        event.valid,
        event.error !== null,
      ]),
      [
        ["Evento a", 500, false],
        ["Evento b", 300, false],
        ["Evento d", null, true],
      ],
    );
    assert.equal(egresas.emptyEvents, 1);
    assert.equal(nights[0].locationName, null);
  });

  it("un evento que terminó antes sigue en su noche hasta que la noche termina", () => {
    // De 22 a 2 y de 0 a 6 (hora de Argentina), la misma noche.
    const early = row(
      "x",
      "temprano",
      "2026-11-25T01:00:00Z",
      metrics(200, 150, "2026-11-25T02:00:00.000Z"),
    );
    early.event.endsAt = new Date("2026-11-25T05:00:00Z");
    const late = row(
      "x",
      "tarde",
      "2026-11-25T03:00:00Z",
      metrics(300, 200, "2026-11-25T04:00:00.000Z"),
    );
    late.event.endsAt = new Date("2026-11-25T09:00:00Z");

    // 4:30 en Argentina: el primero terminó hace dos horas y media.
    const at = new Date("2026-11-25T07:30:00Z");
    const [night] = buildNights([early, late], at);
    assert.equal(night.eventCount, 2);
    assert.equal(night.metrics?.valid, 500);
    assert.equal(night.record?.tickets.entered, 350);
    assert.equal(rowsOfBoardNights([early, late], at).length, 2);

    // Dos horas después del fin de la noche ya no está.
    assert.deepEqual(
      buildNights([early, late], new Date("2026-11-25T11:01:00Z")),
      [],
    );
  });

  it("un evento que salió de la agenda no suma en la noche ni cuenta como falla", () => {
    const kept = row(
      "x",
      "queda",
      "2026-11-25T02:00:00Z",
      metrics(400, 100, "2026-11-25T03:00:00.000Z"),
    );
    const moved = row(
      "x",
      "mudado",
      "2026-11-25T02:00:00Z",
      metrics(300, 0, "2026-11-25T03:00:00.000Z"),
    );
    moved.event.goneAt = new Date("2026-11-25T03:30:00Z");
    const [night] = buildNights([kept, moved], now);
    assert.equal(night.metrics?.valid, 400);
    assert.equal(night.failedEvents, 0);
    assert.deepEqual(night.goneEvents, ["Evento mudado"]);
  });

  it("le pide a la base los eventos de noches que empezaron hasta dos días antes", () => {
    const { startsFrom, startsTo } = boardQueryRange(now);
    assert.equal(now.getTime() - startsFrom.getTime(), 50 * 3_600_000);
    assert.equal(startsTo.getTime() - now.getTime(), 42 * 3_600_000);
  });
});

describe("historial y página de la noche", () => {
  it("el historial lee hasta las 6 de hoy, con los eventos de después de medianoche", () => {
    // 12:17 en Argentina, la hora del schedule diario.
    const now = new Date("2026-12-05T15:17:00.000Z");
    const range = historyRange(now);
    assert.equal(range.to.toISOString(), "2026-12-05T09:00:00.000Z");
    const afterMidnight = new Date("2026-12-05T04:00:00.000Z"); // 1:00 en Argentina
    assert.ok(afterMidnight < range.to);
    assert.ok(range.to.getTime() - range.from.getTime() < 93 * 86_400_000);
  });

  it("la página de una noche se actualiza sola sólo cerca de la noche", () => {
    const now = new Date("2026-12-05T20:00:00.000Z");
    const inHours = (hours: number) =>
      new Date(now.getTime() + hours * 3_600_000);
    assert.equal(shouldAutoRefresh("upcoming", false, inHours(2), now), true);
    assert.equal(
      shouldAutoRefresh("upcoming", false, inHours(24 * 7), now),
      false,
    );
    assert.equal(shouldAutoRefresh("live", false, inHours(-2), now), true);
    assert.equal(shouldAutoRefresh("ended", false, inHours(-8), now), true);
    assert.equal(shouldAutoRefresh("ended", true, inHours(-8), now), false);
  });

  it("usa la agenda guardada para las noches que sigue la vuelta de la agenda", () => {
    const now = new Date("2026-12-05T20:00:00.000Z");
    const day = (date: string) => ({
      from: new Date(`${date}T06:00:00-03:00`),
      to: new Date(
        new Date(`${date}T06:00:00-03:00`).getTime() + 86_400_000 - 1,
      ),
    });
    assert.equal(isAgendaFresh(day("2026-12-05"), now), true);
    assert.equal(isAgendaFresh(day("2026-12-06"), now), true);
    assert.equal(isAgendaFresh(day("2026-12-12"), now), false);
    assert.equal(isAgendaFresh(day("2026-11-20"), now), false);
  });
});

describe("shortEventNames", () => {
  it("saca el comienzo que repite la mayoría y deja los demás enteros", () => {
    assert.deepEqual(
      shortEventNames([
        "Egresas 2026 - BEA",
        "Egresas 2026 - BHS",
        "Egresas 2026 - CARLOS STEEB",
        "24 de NOV: CARLOS STEEB en AMERIKA",
      ]),
      ["BEA", "BHS", "CARLOS STEEB", "24 de NOV: CARLOS STEEB en AMERIKA"],
    );
    assert.deepEqual(
      shortEventNames([
        "BATUCADA",
        "BATUCADA | Piaget",
        "BATUCADA | Siegel tarde",
      ]),
      ["BATUCADA", "Piaget", "Siegel tarde"],
    );
  });

  it("no toca nombres sin un comienzo compartido", () => {
    assert.deepEqual(shortEventNames(["Viernes", "Sábado"]), [
      "Viernes",
      "Sábado",
    ]);
    assert.deepEqual(shortEventNames(["Fiesta - A"]), ["Fiesta - A"]);
  });
});

describe("noches de un solo día", () => {
  const start = new Date("2026-12-02T02:45:00.000Z"); // 1/12 23:45 en Argentina

  it("lo que empieza de madrugada es de la noche anterior", () => {
    assert.equal(
      nightDayOf(new Date("2026-12-02T05:30:00.000Z")).toISOString(),
      "2026-12-01T23:30:00.000Z",
    );
  });

  it("un fin cargado un mes después no estira la noche", () => {
    const typo = new Date("2027-01-02T09:00:00.000Z"); // 02/01 en vez de 02/12
    assert.equal(
      nightEnd(start, typo).toISOString(),
      "2026-12-03T02:45:00.000Z",
    );
    assert.equal(hasSuspiciousEnd(start, typo), true);
    const ok = new Date("2026-12-02T09:00:00.000Z");
    assert.equal(nightEnd(start, ok).toISOString(), ok.toISOString());
    assert.equal(hasSuspiciousEnd(start, ok), false);
  });

  it("en el tablero, esa noche termina al día siguiente y avisa la fecha", () => {
    const row = {
      event: {
        eventId: "venta",
        slug: "venta",
        name: "1 de DIC en AMERIKA",
        startsAt: start,
        endsAt: new Date("2027-01-02T09:00:00.000Z"),
        locationName: "AMERIKA",
        goneAt: null,
      },
      tenant: { slug: null, name: "Egresas", url: "https://egresas.test" },
      instance: { id: "egresas", name: "egresas-tickets" },
      metrics: "Sin métricas.",
    };

    const [live] = buildNights([row], new Date("2026-12-02T04:00:00.000Z"));
    assert.equal(live.state, "live");
    assert.match(
      live.events[0].endWarning ?? "",
      /^Termina el .* revisá la fecha de fin\.$/,
    );

    const nextWeek = buildNights([row], new Date("2026-12-09T04:00:00.000Z"));
    assert.deepEqual(nextWeek, [], "una semana después ya no aparece");
  });
});

describe("pickMainDomain", () => {
  it("muestra el dominio que sirve, no la redirección agregada después", () => {
    // Como los devuelve Vercel: del más nuevo al más viejo.
    const domains = [
      {
        name: "www.otra-marca.test",
        apexName: "otra-marca.test",
        redirect: "otra-marca.test",
        createdAt: 4,
      },
      { name: "*.tickets.test", apexName: "tickets.test", redirect: null, createdAt: 3 },
      { name: "tickets.test", apexName: "tickets.test", redirect: null, createdAt: 2 },
      {
        name: "www.tickets.test",
        apexName: "tickets.test",
        redirect: "tickets.test",
        createdAt: 1,
      },
    ];
    assert.equal(pickMainDomain(domains), "tickets.test");
  });

  it("si el raíz redirige al www, muestra el www", () => {
    assert.equal(
      pickMainDomain([
        { name: "fiesta.test", apexName: "fiesta.test", redirect: "www.fiesta.test", createdAt: 2 },
        { name: "www.fiesta.test", apexName: "fiesta.test", redirect: null, createdAt: 1 },
      ]),
      "www.fiesta.test",
    );
  });

  it("deja el panel y vercel.app para el final, y sin dominios no rompe", () => {
    assert.equal(
      pickMainDomain([
        { name: "app.vercel.app", apexName: "vercel.app", redirect: null, createdAt: 1 },
        { name: "admin.fiesta.test", apexName: "fiesta.test", redirect: null, createdAt: 2 },
        { name: "entradas.fiesta.test", apexName: "fiesta.test", redirect: null, createdAt: 3 },
      ]),
      "entradas.fiesta.test",
    );
    assert.equal(pickMainDomain([]), "");
  });
});

describe("evaluateAgenda", () => {
  const now = new Date("2026-12-05T03:00:00Z");
  const minutesAgo = (minutes: number) =>
    new Date(now.getTime() - minutes * 60_000);

  it("no avisa si la agenda se leyó hace poco", () => {
    const result = evaluateAgenda(minutesAgo(6), now, 1);
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.evaluated, ["agenda-vieja"]);
  });

  it("no avisa entre una lectura y la siguiente, ni si una sola falló", () => {
    for (const minutes of [AGENDA_EVERY_MINUTES + 5, 2 * AGENDA_EVERY_MINUTES + 5]) {
      assert.deepEqual(evaluateAgenda(minutesAgo(minutes), now, 1).findings, []);
    }
  });

  it("avisa cuando van dos lecturas seguidas sin salir bien", () => {
    assert.equal(STALE_AGENDA_MINUTES, 270);
    const [finding] = evaluateAgenda(minutesAgo(280), now, 0).findings;
    assert.equal(finding.rule, "agenda-vieja");
    assert.equal(finding.severity, "warning");
    assert.equal(finding.nightKey, null);
    assert.match(finding.title, /hace 4 h 40 min/);
  });

  it("es crítico con una noche en curso", () => {
    const [finding] = evaluateAgenda(minutesAgo(300), now, 2).findings;
    assert.equal(finding.severity, "critical");
  });

  it("avisa si nunca se leyó bien", () => {
    const [finding] = evaluateAgenda(null, now, 0).findings;
    assert.match(finding.title, /todavía no se leyó/);
  });
});

describe("syncAgendaOnSchedule", () => {
  const summary = (failures: number, skipped = false): AgendaSyncSummary => ({
    runId: skipped ? null : 1,
    skipped,
    instancesOk: 3,
    instancesFailed: 0,
    eventsSeen: 10,
    failures: Array.from({ length: failures }, (_, index) => ({
      instanceId: "prj_1",
      name: `Productora ${index}`,
      error: "La productora no respondió.",
    })),
  });

  /** Corre el schedule con lecturas de mentira y cuenta lecturas y esperas. */
  async function run(results: (AgendaSyncSummary | Error)[]) {
    let reads = 0;
    const waits: number[] = [];
    const outcome = await syncAgendaOnSchedule({
      sync: async () => {
        const result = results[Math.min(reads, results.length - 1)];
        reads += 1;
        if (result instanceof Error) throw result;
        return result;
      },
      wait: async (ms) => {
        waits.push(ms);
      },
    }).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );
    return { ...outcome, reads, waits };
  }

  it("si salió bien, lee una sola vez", async () => {
    const result = await run([summary(0)]);
    assert.equal(result.reads, 1);
    assert.deepEqual(result.waits, []);
    assert.equal(result.value?.failures.length, 0);
  });

  it("si una productora no respondió, relee y se queda con la que salió bien", async () => {
    const result = await run([summary(2), summary(0)]);
    assert.equal(result.reads, 2);
    assert.equal(result.waits.length, 1);
    assert.equal(result.value?.failures.length, 0);
  });

  it("si sigue fallando, relee dos veces y devuelve la última con sus fallas", async () => {
    const result = await run([summary(2), summary(2), summary(1)]);
    assert.equal(result.reads, 3);
    assert.equal(result.waits.length, 2);
    assert.equal(result.value?.failures.length, 1);
  });

  it("si la lectura tira, relee; si tira siempre, tira", async () => {
    const recovered = await run([new Error("Vercel"), summary(0)]);
    assert.equal(recovered.reads, 2);
    assert.equal(recovered.value?.failures.length, 0);

    const broken = await run([new Error("Vercel")]);
    assert.equal(broken.reads, 3);
    assert.match(String(broken.error), /Vercel/);
  });

  it("si ya había otra lectura corriendo, no insiste", async () => {
    const result = await run([summary(0, true)]);
    assert.equal(result.reads, 1);
    assert.equal(result.value?.skipped, true);
  });
});
