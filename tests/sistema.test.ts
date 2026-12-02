/**
 * La capa de sistema de la guardia (PostHog): de qué noche es cada cosa que
 * llega, cómo se leen las filas de las consultas y cuándo avisa cada regla.
 * Con filas de ejemplo: ni red ni base.
 *
 *   pnpm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  type DoorSignals,
  evaluateSystem,
  instanceKeysFor,
  isWatched,
  type LogSignals,
  nightForSignal,
  type OpenSystemAlert,
  parseDoorRows,
  parseLogRows,
  type PhoneSignal,
  type SystemNight,
} from "@/lib/system-rules";
import {
  doorQuery,
  logQuery,
  systemNightsFrom,
} from "@/server/services/guardia/system-layer";
import type { TonightNight } from "@/server/services/guardia/tonight";

const NOW = new Date("2026-11-28T03:00:00.000Z");
const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000);
const minutesAhead = (minutes: number) =>
  new Date(NOW.getTime() + minutes * 60_000);
const unix = (date: Date) => Math.round(date.getTime() / 1000);

const EVENT_A = "11111111-1111-4111-8111-111111111111";
const EVENT_B = "22222222-2222-4222-8222-222222222222";
const EVENT_OTHER = "99999999-9999-4999-8999-999999999999";
const DEVICE = "anon / 0190aaaa-bbbb-7ccc-8ddd-eeeeffff1a2b - Productora";

function night(overrides: Partial<SystemNight> = {}): SystemNight {
  return {
    key: "prj_multi|fiesta|2026-11-27",
    instanceId: "prj_multi",
    tenantSlug: "fiesta",
    tenantName: "Fiesta",
    urls: ["https://fiesta.tickets.example", "https://tickets.example"],
    eventIds: [EVENT_A],
    state: "live",
    startsAt: minutesAgo(60),
    isTest: false,
    ...overrides,
  };
}

const single = night({
  key: "prj_single||2026-11-27",
  instanceId: "prj_single",
  tenantSlug: null,
  tenantName: "Única",
  urls: ["https://www.ejemplo.com", "https://ejemplo.com"],
  eventIds: [EVENT_B],
});

function phone(overrides: Partial<PhoneSignal> = {}): PhoneSignal {
  return {
    instanceKey: "fiesta",
    host: "fiesta.tickets.example",
    device: DEVICE,
    label: "1a2b",
    firstAt: minutesAgo(20),
    lastAt: minutesAgo(0.5),
    pings: 40,
    mode: "local",
    canDecide: true,
    staleReason: null,
    lastDecidedAt: minutesAgo(0.5),
    lastSyncAgeS: 3,
    pending: 0,
    pendingFirst: 0,
    connectionType: "4g",
    lagPings: 0,
    lagMaxMs: 40,
    reloads: 0,
    sync: null,
    ...overrides,
  };
}

function door(overrides: Partial<DoorSignals> = {}): DoorSignals {
  return { phones: [], scans: [], conflicts: [], ...overrides };
}

function run(
  options: {
    nights?: SystemNight[];
    door?: DoorSignals | null;
    logs?: LogSignals | null;
    openAlerts?: OpenSystemAlert[];
  } = {},
) {
  return evaluateSystem({
    nights: options.nights ?? [night()],
    door: options.door === undefined ? door() : options.door,
    logs: options.logs === undefined ? { payments: [], invitations: [] } : options.logs,
    openAlerts: options.openAlerts ?? [],
    now: NOW,
  });
}

const rulesOf = (result: ReturnType<typeof run>) =>
  result.findings.map((finding) => finding.rule);

describe("instance_key", () => {
  it("una multi-tenant llega con el slug; una de una sola, con su host con y sin www", () => {
    assert.deepEqual(instanceKeysFor(night()), ["fiesta"]);
    assert.deepEqual(instanceKeysFor(single), ["ejemplo.com", "www.ejemplo.com"]);
  });

  it("reconoce la noche por el host, sin importar el www ni las mayúsculas", () => {
    const nights = [night(), single];
    assert.equal(nightForSignal(nights, { instanceKey: "ejemplo.com" })?.key, single.key);
    assert.equal(nightForSignal(nights, { instanceKey: "WWW.Ejemplo.com" })?.key, single.key);
    assert.equal(nightForSignal(nights, { instanceKey: "fiesta" })?.key, night().key);
    assert.equal(nightForSignal(nights, { instanceKey: "otra.com" }), null);
  });

  it("el evento manda: sus ids son únicos", () => {
    assert.equal(
      nightForSignal([night(), single], { instanceKey: "fiesta", eventId: EVENT_B })?.key,
      single.key,
    );
  });

  it("el mismo slug en dos instalaciones se desempata por el host, o no se adivina", () => {
    const other = night({
      key: "prj_otra|fiesta|2026-11-27",
      instanceId: "prj_otra",
      urls: ["https://fiesta.otra.example", "https://otra.example"],
      eventIds: [EVENT_B],
    });
    const nights = [night(), other];
    assert.equal(
      nightForSignal(nights, { instanceKey: "fiesta", host: "fiesta.otra.example" })?.key,
      other.key,
    );
    assert.equal(
      nightForSignal(nights, { instanceKey: "fiesta", host: "fiesta.tickets.example" })?.key,
      night().key,
    );
    // Los logs del servidor no traen host.
    assert.equal(nightForSignal(nights, { instanceKey: "fiesta" }), null);
  });

  it("entre dos noches de la misma productora gana la que está en curso", () => {
    const tomorrow = night({
      key: "prj_multi|fiesta|2026-11-28",
      state: "upcoming",
      startsAt: minutesAhead(20 * 60),
      eventIds: [EVENT_B],
    });
    assert.equal(nightForSignal([tomorrow, night()], { instanceKey: "fiesta" })?.key, night().key);
  });

  it("arma las noches con la URL de la productora, la de la instalación y sus eventos", () => {
    const tonight = {
      key: "prj_multi|fiesta|2026-11-27",
      instanceId: "prj_multi",
      tenantSlug: "fiesta",
      tenantName: "Fiesta",
      tenantUrl: "https://fiesta.tickets.example",
      startsAt: minutesAgo(60).toISOString(),
    } as TonightNight;
    const [built] = systemNightsFrom(
      [{ night: tonight, state: "live" }],
      [
        {
          event: { eventId: EVENT_A, startsAt: minutesAgo(60) },
          tenant: { slug: "fiesta" },
          instance: { id: "prj_multi", baseUrl: "https://tickets.example" },
        },
        {
          event: { eventId: EVENT_B, startsAt: minutesAgo(30) },
          tenant: { slug: "fiesta" },
          instance: { id: "prj_multi", baseUrl: "https://tickets.example" },
        },
      ],
      new Set(["prj_multi"]),
    );
    assert.deepEqual(built.urls, ["https://fiesta.tickets.example", "https://tickets.example"]);
    assert.deepEqual(built.eventIds, [EVENT_A, EVENT_B]);
    assert.equal(built.isTest, true);
  });
});

describe("isWatched", () => {
  it("vigila las noches en curso y las que abren en menos de 2 horas, nunca las de prueba", () => {
    assert.equal(isWatched(night(), NOW), true);
    assert.equal(isWatched(night({ state: "upcoming", startsAt: minutesAhead(90) }), NOW), true);
    assert.equal(isWatched(night({ state: "upcoming", startsAt: minutesAhead(180) }), NOW), false);
    assert.equal(isWatched(night({ state: "ended" }), NOW), false);
    assert.equal(isWatched(night({ isTest: true }), NOW), false);
  });
});

describe("filas de PostHog", () => {
  it("junta los pings y las subidas de cada celular", () => {
    const signals = parseDoorRows([
      {
        kind: "health",
        instance_key: "fiesta",
        host: "fiesta.tickets.example",
        subject: DEVICE,
        event_id: "",
        nums: JSON.stringify({
          first_at: unix(minutesAgo(20)),
          last_at: unix(minutesAgo(1)),
          pings: 38,
          last_decided_at: 0,
          last_sync_age_s: -1,
          pending: 4,
          pending_first: 1,
          lag_pings: 1,
          lag_max_ms: 1800,
          reloads: 2,
        }),
        strs: JSON.stringify({
          mode: "local",
          can_decide: "false",
          stale_reason: "stale-pull",
          connection_type: "",
        }),
      },
      {
        kind: "sync",
        instance_key: "fiesta",
        host: "fiesta.tickets.example",
        subject: DEVICE,
        event_id: "",
        nums: JSON.stringify({
          last_at: unix(minutesAgo(2)),
          failures: 3,
          forbidden: 1,
          last_forbidden_at: unix(minutesAgo(2)),
          last_ok_at: 0,
          pending_after: 4,
        }),
        strs: "{}",
      },
      {
        kind: "scan",
        instance_key: "fiesta",
        host: null,
        subject: "",
        event_id: EVENT_A,
        nums: JSON.stringify({ scans: 30, too_early: 12, not_found: 1 }),
        strs: "{}",
      },
      {
        kind: "conflict",
        instance_key: "fiesta",
        host: "fiesta.tickets.example",
        subject: "0190cccc-0000-7000-8000-000000000001",
        event_id: "",
        nums: JSON.stringify({ at: unix(minutesAgo(5)) }),
        strs: JSON.stringify({ device: DEVICE }),
      },
    ]);

    assert.equal(signals.phones.length, 1);
    const [one] = signals.phones;
    assert.equal(one.label, "1a2b");
    assert.equal(one.canDecide, false);
    assert.equal(one.lastDecidedAt, null);
    assert.equal(one.lastSyncAgeS, null);
    assert.equal(one.connectionType, null);
    assert.equal(one.pending, 4);
    assert.equal(one.sync?.forbidden, 1);
    assert.equal(one.sync?.lastOkAt, null);
    assert.deepEqual(signals.scans[0], {
      instanceKey: "fiesta",
      host: null,
      eventId: EVENT_A,
      scans: 30,
      tooEarly: 12,
      notFound: 1,
    });
    assert.equal(signals.conflicts[0].label, "1a2b");
  });

  it("lee los pagos fallidos y las invitaciones", () => {
    const signals = parseLogRows([
      {
        category: "pago",
        instance_key: "ejemplo.com",
        event_id: "",
        subject: "0190dddd-0000-7000-8000-00000000abcd",
        n: 1,
        people: 0,
        last_at: unix(minutesAgo(10)),
        completed_at: 0,
      },
      {
        category: "dni",
        instance_key: "fiesta",
        event_id: EVENT_A,
        subject: "",
        n: "25",
        people: "9",
        last_at: unix(minutesAgo(1)),
        completed_at: 0,
      },
      { category: "otra-cosa", instance_key: "fiesta", n: 3 },
    ]);
    assert.equal(signals.payments.length, 1);
    assert.equal(signals.payments[0].completedAt, null);
    assert.equal(signals.payments[0].eventId, null);
    assert.deepEqual(signals.invitations, [
      { instanceKey: "fiesta", eventId: EVENT_A, category: "dni", count: 25, people: 9 },
    ]);
  });
});

describe("celular-sin-lista", () => {
  it("avisa con la puerta abierta si hace 5 min que no decide solo", () => {
    const result = run({
      door: door({
        phones: [
          phone({ canDecide: false, staleReason: "stale-pull", lastDecidedAt: minutesAgo(7) }),
        ],
      }),
    });
    const found = result.findings.find((item) => item.rule === "celular-sin-lista");
    assert.equal(found?.key, `celular-sin-lista|${night().key}|1a2b`);
    assert.equal(found?.severity, "warning");
    assert.match(found?.title ?? "", /…1a2b de Fiesta no decide solo/);
    assert.match(found?.detail ?? "", /la lista no se actualiza/);
  });

  it("antes de abrir pide recargar el escáner", () => {
    const result = run({
      nights: [night({ state: "upcoming", startsAt: minutesAhead(40) })],
      door: door({ phones: [phone({ canDecide: false, lastDecidedAt: null })] }),
    });
    assert.match(result.findings[0]?.title ?? "", /^Recargá el escáner …1a2b/);
  });

  it("no avisa por un rato corto, en modo normal ni por un celular que ya no está", () => {
    const shortly = phone({ canDecide: false, lastDecidedAt: minutesAgo(3) });
    const normal = phone({ mode: "off", canDecide: false, lastDecidedAt: null });
    const gone = phone({ canDecide: false, lastDecidedAt: null, lastAt: minutesAgo(8) });
    for (const item of [shortly, normal, gone]) {
      const result = run({ door: door({ phones: [item] }) });
      assert.deepEqual(rulesOf(result).filter((rule) => rule === "celular-sin-lista"), []);
      // Se evaluó: si estaba abierto, se cierra.
      assert.ok(result.evaluated.includes(`celular-sin-lista|${night().key}|1a2b`));
    }
  });
});

describe("celular-no-sube", () => {
  const forbidden = {
    lastAt: minutesAgo(1),
    failures: 2,
    forbidden: 1,
    lastForbiddenAt: minutesAgo(1),
    lastOkAt: minutesAgo(10),
    pendingAfter: 3,
  };

  it("perdió la sesión: crítico si tiene escaneos sin subir", () => {
    const result = run({ door: door({ phones: [phone({ pending: 3, sync: forbidden })] }) });
    const found = result.findings.find((item) => item.rule === "celular-no-sube");
    assert.equal(found?.severity, "critical");
    assert.match(found?.title ?? "", /perdió la sesión/);
  });

  it("si volvió a sincronizar después, ya no", () => {
    const result = run({
      door: door({
        phones: [phone({ sync: { ...forbidden, lastOkAt: minutesAgo(0.5) } })],
      }),
    });
    assert.deepEqual(rulesOf(result), []);
  });

  it("escaneos sin subir hace 5 min: aviso; hace 15 min o 20 escaneos: crítico", () => {
    const stuck = run({ door: door({ phones: [phone({ pending: 3, lastSyncAgeS: 6 * 60 })] }) });
    assert.equal(stuck.findings[0]?.severity, "warning");
    assert.match(stuck.findings[0]?.title ?? "", /no sube escaneos/);

    const late = run({ door: door({ phones: [phone({ pending: 3, lastSyncAgeS: 16 * 60 })] }) });
    assert.equal(late.findings[0]?.severity, "critical");
    const many = run({ door: door({ phones: [phone({ pending: 25, lastSyncAgeS: 6 * 60 })] }) });
    assert.equal(many.findings[0]?.severity, "critical");
  });

  it("los fallos sueltos de sincronización no avisan si no queda nada sin subir", () => {
    const result = run({
      door: door({
        phones: [
          phone({
            pending: 0,
            lastSyncAgeS: 9 * 60,
            sync: { ...forbidden, forbidden: 0, lastForbiddenAt: null, failures: 8 },
          }),
        ],
      }),
    });
    assert.deepEqual(rulesOf(result), []);
  });

  it("pendientes que crecen", () => {
    const result = run({ door: door({ phones: [phone({ pending: 14, pendingFirst: 2 })] }) });
    assert.match(result.findings[0]?.title ?? "", /acumula escaneos sin subir/);
  });
});

describe("escaner-lento", () => {
  it("avisa si se colgó 3 veces o se recargó 4, sólo con la puerta abierta", () => {
    const laggy = phone({ lagPings: 3, lagMaxMs: 2500 });
    assert.deepEqual(rulesOf(run({ door: door({ phones: [laggy] }) })), ["escaner-lento"]);
    assert.match(
      run({ door: door({ phones: [laggy] }) }).findings[0]?.detail ?? "",
      /se colgó 3 veces \(hasta 2,5 s\)/,
    );
    assert.deepEqual(rulesOf(run({ door: door({ phones: [phone({ reloads: 4 })] }) })), [
      "escaner-lento",
    ]);
    assert.deepEqual(rulesOf(run({ door: door({ phones: [phone({ reloads: 3, lagPings: 2 })] }) })), []);
    assert.deepEqual(
      rulesOf(
        run({
          nights: [night({ state: "upcoming", startsAt: minutesAhead(30) })],
          door: door({ phones: [laggy] }),
        }),
      ),
      [],
    );
  });
});

describe("rechazos", () => {
  const scan = (scans: number, tooEarly: number, notFound: number, eventId = EVENT_A) => ({
    instanceKey: "fiesta",
    host: "fiesta.tickets.example",
    eventId,
    scans,
    tooEarly,
    notFound,
  });

  it("muchos 'todavía no empezó' o 'no encontrada' juntos", () => {
    assert.deepEqual(rulesOf(run({ door: door({ scans: [scan(30, 12, 0)] }) })), [
      "rechazos-temprano",
    ]);
    assert.deepEqual(rulesOf(run({ door: door({ scans: [scan(20, 0, 5), scan(10, 0, 6)] }) })), [
      "rechazos-no-encontrada",
    ]);
  });

  it("no por unos pocos ni cuando son una parte chica de la puerta", () => {
    assert.deepEqual(rulesOf(run({ door: door({ scans: [scan(12, 9, 0)] }) })), []);
    assert.deepEqual(rulesOf(run({ door: door({ scans: [scan(100, 12, 12)] }) })), []);
  });

  it("un escaneo de otro evento en la misma puerta cuenta para la noche", () => {
    const result = run({ door: door({ scans: [scan(30, 12, 0, EVENT_OTHER)] }) });
    assert.deepEqual(rulesOf(result), ["rechazos-temprano"]);
  });
});

describe("modo-normal", () => {
  it("con la puerta abierta en modo normal; con mala señal pasa a aviso", () => {
    const calm = run({ door: door({ phones: [phone({ mode: "off" })] }) });
    assert.equal(calm.findings[0]?.rule, "modo-normal");
    assert.equal(calm.findings[0]?.severity, "info");
    assert.equal(calm.findings[0]?.title, "Fiesta está en modo normal");

    const bad = run({
      door: door({
        phones: [
          phone({ mode: "off", connectionType: "slow-2g" }),
          phone({ device: "otro", label: "9z9z" }),
        ],
      }),
    });
    assert.equal(bad.findings[0]?.severity, "warning");
    assert.equal(bad.findings[0]?.title, "1 de 2 celulares de Fiesta en modo normal");
    assert.match(bad.findings[0]?.detail ?? "", /…1a2b \(slow-2g\)/);
  });

  it("todavía no, si falta más de media hora para abrir", () => {
    const result = run({
      nights: [night({ state: "upcoming", startsAt: minutesAhead(60) })],
      door: door({ phones: [phone({ mode: "off" })] }),
    });
    assert.deepEqual(rulesOf(result), []);
    assert.ok(result.evaluated.includes(`modo-normal|${night().key}`));
  });
});

describe("hechos", () => {
  it("un aviso por cada entrada usada dos veces, con una clave que no cambia", () => {
    const conflict = {
      instanceKey: "fiesta",
      host: "fiesta.tickets.example",
      id: "0190cccc-0000-7000-8000-000000000001",
      label: "1a2b",
      at: minutesAgo(5),
    };
    const result = run({ door: door({ conflicts: [conflict] }) });
    assert.equal(result.findings[0]?.kind, "notice");
    assert.equal(result.findings[0]?.key, `escaneo-doble|${night().key}|${conflict.id}`);
  });

  it("un pago sin entradas es crítico, salvo que un reintento lo haya completado", () => {
    const payment = {
      instanceKey: "www.ejemplo.com",
      ticketGroupId: "0190dddd-0000-7000-8000-00000000abcd",
      eventId: null,
      failures: 1,
      lastFailedAt: minutesAgo(10),
      completedAt: null,
    };
    const failed = run({ nights: [single], logs: { payments: [payment], invitations: [] } });
    assert.equal(failed.findings[0]?.rule, "pago-sin-entradas");
    assert.equal(failed.findings[0]?.kind, "notice");
    assert.equal(failed.findings[0]?.severity, "critical");
    assert.equal(failed.findings[0]?.key, `pago-sin-entradas|${single.key}|${payment.ticketGroupId}`);
    assert.match(failed.findings[0]?.detail ?? "", /…00abcd/);

    const retried = run({
      nights: [single],
      logs: { payments: [{ ...payment, completedAt: minutesAgo(8) }], invitations: [] },
    });
    assert.deepEqual(rulesOf(retried), []);
  });
});

describe("invitaciones-fallan", () => {
  const failures = (count: number, eventId: string | null = EVENT_A) => ({
    instanceKey: "fiesta",
    eventId,
    category: "dni" as const,
    count,
    people: 12,
  });

  it("avisa con 30 intentos fallidos en la ventana", () => {
    const result = run({
      logs: {
        payments: [],
        invitations: [failures(20), { ...failures(10), category: "dni-limite" }],
      },
    });
    assert.equal(result.findings[0]?.rule, "invitaciones-fallan");
    assert.match(result.findings[0]?.detail ?? "", /20 con un DNI que no coincide, 10 frenados/);
    assert.deepEqual(rulesOf(run({ logs: { payments: [], invitations: [failures(29)] } })), []);
  });

  it("las de otro evento de la productora no son de esta noche; sin evento, por la instance_key", () => {
    assert.deepEqual(
      rulesOf(run({ logs: { payments: [], invitations: [failures(50, EVENT_OTHER)] } })),
      [],
    );
    assert.deepEqual(rulesOf(run({ logs: { payments: [], invitations: [failures(50, null)] } })), [
      "invitaciones-fallan",
    ]);
  });
});

describe("qué se cierra y qué no", () => {
  const openPhone = {
    key: `celular-sin-lista|${night().key}|old1`,
    rule: "celular-sin-lista",
    nightKey: night().key,
  };
  const openInvitations = {
    key: `invitaciones-fallan|${night().key}`,
    rule: "invitaciones-fallan",
    nightKey: night().key,
  };

  it("si PostHog no respondió, no evalúa esas reglas y sus avisos quedan abiertos", () => {
    const result = run({ door: null, logs: null, openAlerts: [openPhone, openInvitations] });
    assert.deepEqual(result.evaluated, []);
    assert.deepEqual(result.findings, []);
  });

  it("cada consulta responde por sus reglas", () => {
    const result = run({ door: null, openAlerts: [openPhone, openInvitations] });
    assert.ok(result.evaluated.includes(openInvitations.key));
    assert.ok(!result.evaluated.includes(openPhone.key));
  });

  it("un celular que dejó de mandar pings cierra los suyos", () => {
    const result = run({ openAlerts: [openPhone] });
    assert.ok(result.evaluated.includes(openPhone.key));
  });

  it("una noche que dejó de vigilarse cierra sus avisos aunque PostHog no responda", () => {
    const ended = night({ state: "ended" });
    const result = run({ nights: [ended], door: null, logs: null, openAlerts: [openPhone] });
    assert.deepEqual(result.evaluated, [openPhone.key]);
  });

  it("no evalúa nada de las noches de prueba", () => {
    const result = run({
      nights: [night({ isTest: true })],
      door: door({ phones: [phone({ mode: "off" })] }),
    });
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.evaluated, []);
  });
});

describe("consultas", () => {
  it("las claves y los textos van como placeholders, nunca en el texto", () => {
    const keys = ["fiesta", "x') OR 1=1 --"];
    for (const build of [doorQuery, logQuery]) {
      const { query, values } = build(keys, NOW);
      assert.ok(!query.includes("OR 1=1"));
      assert.ok(query.includes("IN ({k0}, {k1})"));
      assert.equal(values.k1, keys[1]);
      assert.equal(values.since, "2026-11-28 02:40:00");
    }
    assert.ok(!logQuery(keys, NOW).query.includes("Payment webhook"));
  });
});
