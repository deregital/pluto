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
import { rankCandidateDomains } from "@/server/services/guardia/instances";
import type { NightMetrics } from "@/server/services/guardia/instance-api";
import {
  buildNights,
  entryBars,
  formatAgo,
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
      goneAt: null,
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
