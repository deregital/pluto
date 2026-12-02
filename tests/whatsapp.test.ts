/**
 * La guardia por WhatsApp sin base ni red: los textos, el ritmo (resumen cada
 * 10 minutos, "sigue" cada 15, el "resuelto"), qué noches callan, la
 * configuración y el cliente de Hermes contra un Hermes de mentira.
 *
 *   pnpm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { NightRecord } from "@/lib/night-record";
import {
  createHermesClient,
  idempotencyKeyFor,
} from "@/server/services/guardia/hermes";
import {
  sendRoundToWhatsapp,
  whatsappConfig,
} from "@/server/services/guardia/whatsapp";
import {
  type AlertRow,
  alertMessage,
  closingMessage,
  fitTitle,
  guardiaHours,
  MAX_ATTEMPTS,
  type PlanInput,
  planWhatsapp,
  preOpenMessage,
  resolvedMessage,
  type SentRow,
  summaryMessage,
  type WhatsappNight,
} from "@/server/services/guardia/whatsapp-plan";

const MINUTE = 60_000;
// 23:00 en Argentina; la noche abre a las 23:30.
const NOW = new Date("2026-12-05T02:00:00.000Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);
const NIGHT_KEY = "prj_a||2026-12-04";

function night(over: Partial<WhatsappNight> = {}): WhatsappNight {
  return {
    key: NIGHT_KEY,
    href: "/guardia/noche/abc",
    instanceId: "prj_a",
    tenantName: "Productora",
    nightDate: "2026-12-04",
    startsAt: at(-30).toISOString(),
    endsAt: at(360).toISOString(),
    state: "live",
    closed: false,
    isTest: false,
    eventCount: 3,
    metrics: {
      valid: 1500,
      entered: 412,
      percent: 27,
      last10Minutes: 38,
      previous10Minutes: 52,
      lastEntryLabel: "recién",
    },
    projection: { rangeLabel: "1.250 a 1.400", verdict: "better", deltaLabel: "+6 pts" },
    ...over,
  };
}

let alertIds = 100;
function alertRow(over: Partial<AlertRow> = {}): AlertRow {
  return {
    id: alertIds++,
    kind: "alert",
    rule: "puerta-quieta",
    severity: "critical",
    instanceId: "prj_a",
    nightKey: NIGHT_KEY,
    title: "Se frenó la puerta de Productora",
    detail: "Nadie entra desde las 23:40 y faltan 300.",
    firstSeenAt: at(-5),
    resolvedAt: null,
    ...over,
  };
}

const doorOpened = (minutes = -20) =>
  alertRow({
    kind: "notice",
    rule: "abrio-la-puerta",
    severity: "info",
    title: "Abrió la puerta",
    detail: null,
    firstSeenAt: at(minutes),
  });

let sentIds = 1;
function sentRow(over: Partial<SentRow> & Pick<SentRow, "sendKey" | "kind">): SentRow {
  return {
    id: sentIds++,
    nightKey: NIGHT_KEY,
    alertId: null,
    nivel: "info",
    titulo: "t",
    texto: "x",
    guardiaId: null,
    respondeA: null,
    hermesId: `m_${sentIds}`,
    status: "sent",
    error: null,
    attempts: 1,
    createdAt: at(-1),
    sentAt: null,
    ...over,
  };
}

function plan(over: Partial<PlanInput> = {}) {
  return planWhatsapp({
    now: NOW,
    destino: "guardia",
    publicUrl: "https://pluto.test",
    nights: [night()],
    testInstanceIds: new Set(),
    stored: new Map(),
    history: new Map(),
    alerts: [],
    sent: [],
    ...over,
  });
}

function record(valid: number, entered: number, lastEntryAt: string | null = null) {
  return {
    version: 1,
    asOf: NOW.toISOString(),
    tickets: { valid, sold: valid, entered, pending: valid - entered, scannedOutsideWindow: 0 },
    organizers: { valid: 0, entered: 0 },
    unpaid: 0,
    raised: 0,
    firstEntryAt: null,
    lastEntryAt,
    entriesPerMinute: [
      { minute: at(-60).toISOString(), entries: Math.floor(entered / 2) },
      { minute: at(-50).toISOString(), entries: Math.ceil(entered / 2) },
    ],
    byTicketType: [],
    events: [],
    missingEvents: 0,
  } satisfies NightRecord;
}

describe("los textos de WhatsApp", () => {
  it("el resumen de la puerta: una línea por dato, sin tablas", () => {
    const body = summaryMessage(night(), { doorStopped: false, openAlerts: 0 }, NOW);
    assert.equal(body.nivel, "info");
    assert.equal(body.titulo, "Productora · 23:00");
    assert.equal(
      body.texto,
      [
        "- Entraron: 412 de 1.500 (27 %)",
        "- Últimos 10 min: 38 (los 10 anteriores: 52)",
        "- Proyección: 1.250 a 1.400 (viene mejor, +6 pts)",
        "- Puerta: entrando",
      ].join("\n"),
    );
    assert.doesNotMatch(body.texto, /\|/);
  });

  it("dice si la puerta está frenada o quieta, y cuántas alertas hay", () => {
    const stopped = summaryMessage(
      night({ metrics: { ...night().metrics!, last10Minutes: 0, lastEntryLabel: "hace 14 min" } }),
      { doorStopped: true, openAlerts: 1 },
      NOW,
    );
    assert.match(stopped.texto, /- Puerta: \*frenada\*, último ingreso hace 14 min/);
    assert.match(stopped.texto, /- Alertas abiertas: 1/);
    const quiet = summaryMessage(
      night({ metrics: { ...night().metrics!, last10Minutes: 0, lastEntryLabel: "hace 8 min" } }),
      { doorStopped: false, openAlerts: 0 },
      NOW,
    );
    assert.match(quiet.texto, /- Puerta: quieta, último ingreso hace 8 min/);
  });

  it("sin métricas en la vuelta, lo dice en vez de inventar números", () => {
    const body = summaryMessage(
      night({ metrics: null, projection: null }),
      { doorStopped: false, openAlerts: 1 },
      NOW,
    );
    assert.match(body.texto, /No llegaron las métricas/);
    assert.doesNotMatch(body.texto, /Entraron/);
  });

  it("antes de abrir: todo listo, o qué falta revisar", () => {
    const soon = night({ state: "upcoming", startsAt: at(85).toISOString() });
    const ready = preOpenMessage(soon, [], NOW, "https://pluto.test/guardia/noche/abc");
    assert.equal(ready.nivel, "info");
    assert.equal(ready.titulo, "Productora abre a las 00:25");
    assert.match(ready.texto, /^\*Todo listo\*\n- Entradas: 1\.500\n- Eventos: 3\n- Abre en 1 h 25 min/);
    assert.match(ready.texto, /https:\/\/pluto\.test\/guardia\/noche\/abc$/);

    const missing = preOpenMessage(
      soon,
      [{ title: "Faltan métricas de Productora", detail: "1 de 3 eventos no responden." }],
      NOW,
      null,
    );
    assert.equal(missing.nivel, "alerta");
    assert.match(
      missing.texto,
      /^\*Falta revisar\*\n- Faltan métricas de Productora: 1 de 3 eventos no responden\./,
    );
  });

  it("una alerta lleva el nivel de su gravedad y un título de 80 como mucho", () => {
    assert.equal(alertMessage(alertRow(), null).nivel, "critico");
    assert.equal(alertMessage(alertRow({ severity: "warning" }), null).nivel, "alerta");
    assert.equal(alertMessage(alertRow({ severity: "info" }), null).nivel, "info");
    const long = fitTitle("x".repeat(120));
    assert.equal(long.length, 80);
    assert.ok(long.endsWith("…"));
  });

  it("el resuelto dice cuánto duró", () => {
    const body = resolvedMessage({
      title: "Se frenó la puerta de Productora",
      firstSeenAt: at(0),
      resolvedAt: at(18),
    });
    assert.equal(body.titulo, "Resuelto: Se frenó la puerta de Productora");
    assert.equal(body.texto, "Duró 18 min (23:00 a 23:18).");
  });

  it("el cierre: total, contra las noches anteriores y el link", () => {
    const body = closingMessage(
      night({ closed: true, state: "ended" }),
      { record: record(1500, 1230, at(200).toISOString()) },
      [
        { nightDate: "2026-11-27", record: record(1400, 1100) },
        { nightDate: "2026-11-20", record: record(1300, 910) },
        { nightDate: "2026-11-13", record: record(1200, 960) },
      ],
      "https://pluto.test/guardia/noche/abc",
    );
    assert.equal(body.titulo, "Cerró Productora vie 4/12");
    assert.equal(
      body.texto,
      [
        "- Entraron: 1.230 de 1.500 (82 %)",
        "- Último ingreso: 02:20",
        "- Mejor cuarto de hora: 1.230 desde las 22:00",
        "- Contra otras 3 noches: por encima de lo habitual (70 % a 80 %)",
        "- La anterior (vie 27/11): 1.100 de 1.400 (79 %)",
        "https://pluto.test/guardia/noche/abc",
      ].join("\n"),
    );
  });

  it("la guardia de Hermes dura hasta un rato después del fin, entre 2 y 14 horas", () => {
    assert.equal(guardiaHours(at(360), NOW), 9);
    assert.equal(guardiaHours(at(-300), NOW), 2);
    assert.equal(guardiaHours(at(60 * 30), NOW), 14);
  });

  it("la Idempotency-Key es siempre la misma para el mismo envío y entra en 64", () => {
    const key = idempotencyKeyFor(`guardia|alerta|${"x".repeat(200)}`);
    assert.equal(key, idempotencyKeyFor(`guardia|alerta|${"x".repeat(200)}`));
    assert.notEqual(key, idempotencyKeyFor("guardia|alerta|otra"));
    assert.ok(key.length <= 64);
  });
});

describe("el ritmo de los envíos", () => {
  it("con la puerta abierta: abre la guardia y manda el primer resumen", () => {
    const result = plan({ alerts: [doorOpened()] });
    assert.equal(result.opens.length, 1);
    assert.equal(result.opens[0].sendKey, `guardia|guardia|${NIGHT_KEY}`);
    assert.equal(result.opens[0].silencioMin, 15);
    assert.deepEqual(result.messages.map((m) => m.kind), ["resumen"]);
  });

  it("un resumen cada 10 minutos, no antes", () => {
    const guardia = sentRow({
      sendKey: `guardia|guardia|${NIGHT_KEY}`,
      kind: "guardia",
      hermesId: "g_1",
      createdAt: at(-30),
    });
    const summaryAt = (minutes: number) =>
      sentRow({ sendKey: `guardia|resumen|${NIGHT_KEY}|${minutes}`, kind: "resumen", createdAt: at(minutes) });

    const early = plan({ alerts: [doorOpened()], sent: [guardia, summaryAt(-6)] });
    assert.equal(early.opens.length, 0);
    assert.equal(early.messages.length, 0);
    assert.equal(early.guardias.get(NIGHT_KEY), "g_1");

    const due = plan({ alerts: [doorOpened()], sent: [guardia, summaryAt(-10)] });
    assert.deepEqual(due.messages.map((m) => m.kind), ["resumen"]);
  });

  it("un resumen que falló no cuenta para el ritmo: sale en la vuelta siguiente", () => {
    const failed = sentRow({
      sendKey: `guardia|resumen|${NIGHT_KEY}|a`,
      kind: "resumen",
      status: "failed",
      error: "limite",
      createdAt: at(-2),
    });
    assert.deepEqual(plan({ alerts: [doorOpened()], sent: [failed] }).messages.map((m) => m.kind), ["resumen"]);
  });

  it("sin la puerta abierta no hay resumen ni guardia", () => {
    const result = plan({ nights: [night({ state: "upcoming" })] });
    assert.equal(result.opens.length, 0);
    assert.equal(result.messages.length, 0);
  });

  it("una alerta: al abrirse, después un sigue cada 15 minutos, citando la primera", () => {
    const alert = alertRow();
    const first = plan({ alerts: [alert] });
    assert.equal(first.messages[0].kind, "alerta");
    assert.equal(first.messages[0].nivel, "critico");

    const opening = sentRow({
      sendKey: `guardia|alerta|${alert.id}`,
      kind: "alerta",
      alertId: alert.id,
      nivel: "critico",
      hermesId: "m_open",
      createdAt: at(-10),
    });
    assert.equal(plan({ alerts: [alert], sent: [opening] }).messages.length, 0);

    // Cuenta desde que salió, no desde que se intentó la primera vez.
    assert.equal(
      plan({ alerts: [alert], sent: [{ ...opening, createdAt: at(-40), sentAt: at(-10) }] }).messages.length,
      0,
    );

    const later = plan({ alerts: [alert], sent: [{ ...opening, createdAt: at(-15) }] });
    assert.equal(later.messages.length, 1);
    assert.equal(later.messages[0].kind, "sigue");
    assert.equal(later.messages[0].respondeA, "m_open");
    assert.match(later.messages[0].titulo, /^Sigue: Se frenó la puerta/);

    const sigue = sentRow({
      sendKey: `guardia|sigue|${alert.id}|x`,
      kind: "sigue",
      alertId: alert.id,
      nivel: "critico",
      createdAt: at(-4),
    });
    assert.equal(
      plan({ alerts: [alert], sent: [{ ...opening, createdAt: at(-30) }, sigue] }).messages.length,
      0,
    );
  });

  it("si una alerta se pone crítica, avisa ya aunque no pasaron 15 minutos", () => {
    const alert = alertRow({ rule: "sin-metricas", severity: "critical" });
    const opening = sentRow({
      sendKey: `guardia|alerta|${alert.id}`,
      kind: "alerta",
      alertId: alert.id,
      nivel: "alerta",
      createdAt: at(-3),
    });
    const result = plan({ alerts: [alert], sent: [opening] });
    assert.equal(result.messages[0]?.kind, "sigue");
    assert.equal(result.messages[0]?.nivel, "critico");
  });

  it("resuelta: un resuelto, sólo si se avisó que se abrió y hace poco", () => {
    const alert = alertRow({ resolvedAt: at(-2) });
    const opening = sentRow({
      sendKey: `guardia|alerta|${alert.id}`,
      kind: "alerta",
      alertId: alert.id,
      hermesId: "m_open",
    });
    const result = plan({ alerts: [alert], sent: [opening] });
    assert.deepEqual(result.messages.map((m) => m.kind), ["resuelto"]);
    assert.equal(result.messages[0].respondeA, "m_open");

    assert.equal(plan({ alerts: [alert] }).messages.length, 0);
    assert.equal(
      plan({ alerts: [{ ...alert, resolvedAt: at(-90) }], sent: [opening] }).messages.length,
      0,
    );
    const done = sentRow({ sendKey: `guardia|resuelto|${alert.id}`, kind: "resuelto", alertId: alert.id });
    assert.equal(plan({ alerts: [alert], sent: [opening, done] }).messages.length, 0);
  });

  it("lo urgente sale primero", () => {
    const result = plan({
      alerts: [doorOpened(), alertRow({ severity: "warning", rule: "nadie-entro" }), alertRow()],
    });
    assert.deepEqual(
      result.messages.map((m) => `${m.kind}:${m.nivel}`),
      ["alerta:critico", "alerta:alerta", "resumen:info"],
    );
  });

  it("las noches chicas y las de prueba no mandan nada", () => {
    const alerts = [doorOpened(), alertRow()];
    const small = night({ metrics: { ...night().metrics!, valid: 80 } });
    assert.equal(plan({ nights: [small], alerts }).messages.length, 0);
    assert.equal(plan({ nights: [night({ isTest: true })], alerts }).messages.length, 0);
    assert.equal(plan({ alerts, testInstanceIds: new Set(["prj_a"]) }).messages.length, 0);
    // Sin métricas, el tamaño sale de lo guardado; sin nada, avisa igual.
    const unknown = night({ metrics: null });
    assert.equal(
      plan({ nights: [unknown], alerts, stored: new Map([[NIGHT_KEY, { record: record(50, 0) }]]) }).messages.length,
      0,
    );
    assert.ok(plan({ nights: [unknown], alerts }).messages.length > 0);
  });

  it("una alerta sin noche: lo crítico sale siempre, lo demás sólo con una noche en marcha", () => {
    const agenda = alertRow({
      rule: "agenda-falla",
      severity: "warning",
      nightKey: null,
      title: "No se puede leer la agenda",
    });
    assert.equal(plan({ nights: [], alerts: [agenda] }).messages.length, 0);
    assert.equal(plan({ alerts: [agenda] }).messages.length, 1);
    assert.equal(
      plan({ alerts: [{ ...agenda, instanceId: "prj_otra" }] }).messages.length,
      0,
    );
    assert.equal(
      plan({ nights: [], alerts: [{ ...agenda, severity: "critical", instanceId: null }] }).messages.length,
      1,
    );
  });

  it("antes de abrir, una sola vez y sólo si el aviso es de hace poco", () => {
    const soon = night({ state: "upcoming", startsAt: at(88).toISOString() });
    const notice = alertRow({ kind: "notice", rule: "abre-pronto", severity: "info", firstSeenAt: at(-2) });
    const result = plan({ nights: [soon], alerts: [notice] });
    assert.deepEqual(result.messages.map((m) => m.kind), ["pre-apertura"]);
    assert.equal(
      plan({ nights: [soon], alerts: [{ ...notice, firstSeenAt: at(-45) }] }).messages.length,
      0,
    );
    const done = sentRow({ sendKey: `guardia|pre-apertura|${NIGHT_KEY}`, kind: "pre-apertura" });
    assert.equal(plan({ nights: [soon], alerts: [notice], sent: [done] }).messages.length, 0);
  });

  it("al cerrar: el cierre y después el fin de la guardia, sin más resúmenes", () => {
    const closed = night({ closed: true, state: "ended" });
    const guardia = sentRow({
      sendKey: `guardia|guardia|${NIGHT_KEY}`,
      kind: "guardia",
      hermesId: "g_1",
      createdAt: at(-300),
    });
    const result = plan({ nights: [closed], alerts: [doorOpened(-300)], sent: [guardia] });
    assert.deepEqual(result.messages.map((m) => m.kind), ["cierre"]);
    assert.deepEqual(result.ends, [
      {
        sendKey: "guardia|fin-guardia|g_1",
        nightKey: NIGHT_KEY,
        guardiaId: "g_1",
        waitFor: `guardia|cierre|${NIGHT_KEY}`,
        retry: null,
      },
    ]);

    const closing = sentRow({ sendKey: `guardia|cierre|${NIGHT_KEY}`, kind: "cierre" });
    const after = plan({ nights: [closed], alerts: [doorOpened(-300)], sent: [guardia, closing] });
    assert.equal(after.messages.length, 0);
    assert.equal(after.ends[0].waitFor, null);

    const ended = sentRow({ sendKey: "guardia|fin-guardia|g_1", kind: "fin-guardia", guardiaId: "g_1" });
    const quiet = plan({ nights: [closed], alerts: [doorOpened(-300)], sent: [guardia, closing, ended] });
    assert.equal(quiet.messages.length + quiet.ends.length, 0);
    assert.equal(quiet.guardias.size, 0);
  });

  it("una noche que cerró sin que la siguiéramos no manda cierre", () => {
    assert.equal(plan({ nights: [night({ closed: true, state: "ended" })] }).messages.length, 0);
  });

  it("una guardia de una noche que salió del tablero se termina", () => {
    const guardia = sentRow({
      sendKey: "guardia|guardia|prj_a||2026-12-03",
      kind: "guardia",
      nightKey: "prj_a||2026-12-03",
      hermesId: "g_old",
    });
    assert.equal(plan({ sent: [guardia] }).ends[0]?.guardiaId, "g_old");
  });

  it("reintenta lo que falló con el mismo cuerpo, mientras importe", () => {
    const alert = alertRow();
    const failed = sentRow({
      sendKey: `guardia|alerta|${alert.id}`,
      kind: "alerta",
      alertId: alert.id,
      nivel: "critico",
      titulo: "el título de antes",
      texto: "el texto de antes",
      guardiaId: "g_1",
      status: "failed",
      error: "limite",
    });
    const retry = plan({ alerts: [alert], sent: [failed] }).messages[0];
    assert.equal(retry.texto, "el texto de antes");
    assert.deepEqual(retry.retry, { id: failed.id, guardiaId: "g_1" });

    // A medias (la vuelta se cortó): también, con la misma Idempotency-Key.
    assert.equal(
      plan({ alerts: [alert], sent: [{ ...failed, status: "pending", error: null }] }).messages[0].retry?.id,
      failed.id,
    );
    assert.equal(plan({ alerts: [alert], sent: [{ ...failed, attempts: 3 }] }).messages.length, 1);
    assert.equal(
      plan({ alerts: [alert], sent: [{ ...failed, attempts: MAX_ATTEMPTS }] }).messages.length,
      0,
    );
    assert.equal(
      plan({ alerts: [alert], sent: [{ ...failed, error: "cuerpo_invalido" }] }).messages.length,
      0,
    );
  });

  it("una guardia que quizá se abrió no se vuelve a pedir", () => {
    const unknown = sentRow({
      sendKey: `guardia|guardia|${NIGHT_KEY}`,
      kind: "guardia",
      hermesId: null,
      status: "failed",
      error: "sin_respuesta",
    });
    const result = plan({ alerts: [doorOpened()], sent: [unknown] });
    assert.equal(result.opens.length, 0);
    assert.deepEqual(result.messages.map((m) => m.kind), ["resumen"]);
    const refused = { ...unknown, error: "limite" };
    assert.equal(plan({ alerts: [doorOpened()], sent: [refused] }).opens[0]?.retry?.id, unknown.id);
  });

  it("las claves llevan el destino: el grupo de prueba no se come los envíos del de verdad", () => {
    const sentToTest = sentRow({
      sendKey: `guardia-test|guardia|${NIGHT_KEY}`,
      kind: "guardia",
      hermesId: "g_test",
    });
    const result = plan({ destino: "guardia-test", alerts: [doorOpened()], sent: [sentToTest] });
    assert.equal(result.opens.length, 0);
    assert.match(result.messages[0].sendKey, /^guardia-test\|resumen\|/);
  });
});

describe("la configuración", () => {
  it("apagada salvo que se pida", () => {
    assert.equal(whatsappConfig({}).mode, "off");
    assert.equal(whatsappConfig({ GUARDIA_WHATSAPP: "sí" }).mode, "off");
    assert.equal(whatsappConfig({ GUARDIA_WHATSAPP: "test" }).destino, "guardia-test");
  });

  it("al grupo de verdad sólo desde producción", () => {
    const preview = whatsappConfig({ GUARDIA_WHATSAPP: "on", VERCEL_ENV: "preview" });
    assert.equal(preview.mode, "test");
    assert.equal(preview.destino, "guardia-test");
    const production = whatsappConfig({ GUARDIA_WHATSAPP: "ON", VERCEL_ENV: "production" });
    assert.equal(production.mode, "on");
    assert.equal(production.destino, "guardia");
  });

  it("Hermes por HTTPS y con su origen como audience", () => {
    assert.deepEqual(whatsappConfig({ HERMES_URL: "https://hermes.test/" }).hermes, {
      baseUrl: "https://hermes.test",
      audience: "https://hermes.test",
    });
    assert.equal(whatsappConfig({ HERMES_URL: "http://hermes.test" }).hermes, null);
    assert.equal(whatsappConfig({ HERMES_URL: "no es una url" }).hermes, null);
    assert.equal(
      whatsappConfig({ HERMES_URL: "https://hermes.test", HERMES_AUDIENCE: "https://otra.test" }).hermes?.audience,
      "https://otra.test",
    );
  });

  it("el link a la noche sale de la URL de Pluto", () => {
    assert.equal(whatsappConfig({ INSTANCE_URL: "https://pluto.test/" }).publicUrl, "https://pluto.test");
    assert.equal(
      whatsappConfig({ VERCEL_PROJECT_PRODUCTION_URL: "pluto.test" }).publicUrl,
      "https://pluto.test",
    );
    assert.equal(whatsappConfig({}).publicUrl, null);
  });

  it("apagada, la vuelta no hace nada (ni toca la base)", async () => {
    const result = await sendRoundToWhatsapp({ nights: [{ ...night(), tenantSlug: null }] }, NOW, {
      env: {},
      client: {
        sendMessage: () => assert.fail("no debería mandar"),
        openGuardia: () => assert.fail("no debería abrir"),
        endGuardia: () => assert.fail("no debería cerrar"),
        getMessage: () => assert.fail("no debería leer"),
      },
    });
    assert.deepEqual(result, { mode: "off", sent: 0, failed: 0, stopped: null });
  });

  it("prendida sin HERMES_URL, no tira", async () => {
    const result = await sendRoundToWhatsapp({ nights: [] }, NOW, {
      env: { GUARDIA_WHATSAPP: "test" },
    });
    assert.equal(result.stopped, "sin_hermes_url");
  });
});

describe("el cliente de Hermes", () => {
  type Call = { url: string; init: RequestInit };
  function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
    const calls: Call[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const call = { url: String(url), init: init ?? {} };
      calls.push(call);
      return respond(call);
    }) as typeof fetch;
    return { calls, fetchImpl };
  }
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...headers },
    });

  it("manda el token OIDC en cada pedido, con la Idempotency-Key", async () => {
    const audiences: string[] = [];
    const { calls, fetchImpl } = fakeFetch(() =>
      json(200, { ok: true, id: "m_1", partes: 1, estado: "en_cola" }),
    );
    const client = createHermesClient({
      baseUrl: "https://hermes.test/",
      audience: "https://hermes.test",
      fetch: fetchImpl,
      getToken: async (audience) => {
        audiences.push(audience);
        return `token-${audiences.length}`;
      },
    });
    const message = { texto: "hola", nivel: "info" as const, titulo: "t", destino: "guardia-test" as const };
    assert.deepEqual(await client.sendMessage(message, "pluto-1"), {
      ok: true,
      id: "m_1",
      estado: "en_cola",
      idempotente: false,
    });
    await client.sendMessage(message, "pluto-2");

    assert.equal(calls[0].url, "https://hermes.test/v2/mensajes");
    assert.equal(calls[0].init.method, "POST");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer token-1");
    assert.equal(headers["Idempotency-Key"], "pluto-1");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), message);
    // El token se pide en cada envío, nunca una vez para siempre.
    assert.equal((calls[1].init.headers as Record<string, string>).Authorization, "Bearer token-2");
    assert.deepEqual(audiences, ["https://hermes.test", "https://hermes.test"]);
  });

  it("devuelve el codigo de Hermes y el Retry-After", async () => {
    const { fetchImpl } = fakeFetch(() =>
      json(429, { detail: { codigo: "limite", mensaje: "Pará un poco." } }, { "Retry-After": "40" }),
    );
    const client = createHermesClient({
      baseUrl: "https://hermes.test",
      audience: "https://hermes.test",
      fetch: fetchImpl,
      getToken: async () => "t",
    });
    assert.deepEqual(
      await client.sendMessage({ texto: "x", nivel: "info", titulo: "t", destino: "guardia" }, "k"),
      { ok: false, status: 429, codigo: "limite", retryAfterSeconds: 40 },
    );
  });

  it("sin respuesta, sin token o con un error raro, no tira", async () => {
    const hanging = createHermesClient({
      baseUrl: "https://hermes.test",
      audience: "a",
      timeoutMs: 50,
      fetch: ((_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })) as typeof fetch,
      getToken: async () => "t",
    });
    assert.deepEqual(await hanging.endGuardia("g_1"), {
      ok: false,
      status: null,
      codigo: "sin_respuesta",
      retryAfterSeconds: null,
    });

    const noToken = createHermesClient({
      baseUrl: "https://hermes.test",
      audience: "a",
      fetch: (() => assert.fail("sin token no se llama")) as typeof fetch,
      getToken: async () => {
        throw new Error("no OIDC");
      },
    });
    const withoutToken = await noToken.openGuardia({ nombre: "n", horas: 2, silencio_min: 15 });
    assert.equal(!withoutToken.ok && withoutToken.codigo, "sin_token");

    const { fetchImpl } = fakeFetch(() => new Response("bad gateway", { status: 502 }));
    const broken = createHermesClient({
      baseUrl: "https://hermes.test",
      audience: "a",
      fetch: fetchImpl,
      getToken: async () => "t",
    });
    const result = await broken.openGuardia({ nombre: "n", horas: 2, silencio_min: 15 });
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.codigo, "http_502");
  });

  it("abre y termina guardias", async () => {
    const { calls, fetchImpl } = fakeFetch((call) =>
      call.url.endsWith("/v2/guardias")
        ? json(200, { ok: true, id: "g_9", cierra: "2026-12-05T10:00:00Z", silencio_min: 15 })
        : json(200, { ok: true }),
    );
    const client = createHermesClient({
      baseUrl: "https://hermes.test",
      audience: "a",
      fetch: fetchImpl,
      getToken: async () => "t",
    });
    assert.deepEqual(await client.openGuardia({ nombre: "Productora vie 4/12", horas: 9, silencio_min: 15 }), {
      ok: true,
      id: "g_9",
      cierra: "2026-12-05T10:00:00Z",
    });
    assert.deepEqual(await client.endGuardia("g_9"), { ok: true });
    assert.equal(calls[1].url, "https://hermes.test/v2/guardias/g_9/terminar");
  });
});
