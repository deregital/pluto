/**
 * La guardia por WhatsApp contra una base de verdad y un Hermes de mentira:
 * una noche entera, vuelta por vuelta (antes de abrir, la puerta, una alerta
 * con su "sigue" y su "resuelto", entradas usadas dos veces, un reintento, el
 * cierre), y que nada de eso
 * frene la vuelta. Crea su propia base dentro del Postgres de pruebas (así no
 * se pisa con las otras pruebas de base) y la borra al terminar:
 *
 *   PLUTO_TEST_DATABASE_URL=postgres://... pnpm test
 *
 * Sin esa variable, se saltea.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import type { NightRecord } from "@/lib/night-record";
import type {
  HermesClient,
  HermesFailure,
  HermesMessage,
} from "@/server/services/guardia/hermes";
import type { WhatsappNight } from "@/server/services/guardia/whatsapp-plan";

const testUrl = process.env.PLUTO_TEST_DATABASE_URL?.trim();
const DATABASE = "pluto_whatsapp_test";
const MINUTE = 60_000;

const NIGHT_KEY = "prj_a||2026-12-04";
const TEST_NIGHT_KEY = "prj_test||2026-12-04";
// La noche abre a las 23:30 en Argentina (02:30 UTC) y termina a las 05:00.
const STARTS = new Date("2026-12-05T02:30:00.000Z");
const ENDS = new Date("2026-12-05T08:00:00.000Z");
const T0 = new Date("2026-12-05T01:00:00.000Z");
const T1 = new Date("2026-12-05T02:40:00.000Z");
const after1 = (minutes: number) => new Date(T1.getTime() + minutes * MINUTE);

const ENV = {
  GUARDIA_WHATSAPP: "on",
  VERCEL_ENV: "production",
  HERMES_URL: "https://hermes.test",
  INSTANCE_URL: "https://pluto.test",
};

type Call =
  | { type: "message"; body: HermesMessage; key: string }
  | { type: "open"; nombre: string; silencio: number }
  | { type: "end"; id: string };

/** Hermes de mentira: anota cada pedido y contesta como el de verdad. */
class FakeHermes implements HermesClient {
  calls: Call[] = [];
  next: HermesFailure | "throw" | "hang" | null = null;
  private count = 0;

  private take() {
    const next = this.next;
    this.next = null;
    if (next === "throw") throw new Error("se rompió todo");
    if (next === "hang") return new Promise<never>(() => {});
    return next;
  }

  async sendMessage(body: HermesMessage, key: string) {
    this.calls.push({ type: "message", body, key });
    const failure = await this.take();
    if (failure) return failure;
    return { ok: true as const, id: `m_${++this.count}`, estado: "en_cola", idempotente: false };
  }

  async openGuardia(guardia: { nombre: string; horas: number; silencio_min: number }) {
    this.calls.push({ type: "open", nombre: guardia.nombre, silencio: guardia.silencio_min });
    const failure = await this.take();
    if (failure) return failure;
    return { ok: true as const, id: `g_${++this.count}`, cierra: null };
  }

  async endGuardia(id: string) {
    this.calls.push({ type: "end", id });
    const failure = await this.take();
    return failure ?? { ok: true as const };
  }

  async getMessage() {
    return { ok: true as const, estado: "enviado" };
  }

  drain() {
    const calls = this.calls;
    this.calls = [];
    return calls;
  }
}

function boardNight(
  over: Partial<WhatsappNight> = {},
): WhatsappNight & { tenantSlug: string | null } {
  return {
    key: NIGHT_KEY,
    href: "/guardia/noche/abc",
    instanceId: "prj_a",
    tenantSlug: null,
    tenantName: "Productora",
    nightDate: "2026-12-04",
    startsAt: STARTS.toISOString(),
    endsAt: ENDS.toISOString(),
    state: "live",
    closed: false,
    isTest: false,
    eventCount: 2,
    metrics: {
      valid: 1500,
      entered: 400,
      percent: 27,
      last10Minutes: 40,
      previous10Minutes: 30,
      lastEntryLabel: "recién",
    },
    projection: null,
    ...over,
  };
}

function record(valid: number, entered: number): NightRecord {
  return {
    version: 1,
    asOf: after1(300).toISOString(),
    tickets: { valid, sold: valid, entered, pending: valid - entered, scannedOutsideWindow: 0 },
    organizers: { valid: 0, entered: 0 },
    unpaid: 0,
    raised: 0,
    firstEntryAt: T1.toISOString(),
    lastEntryAt: after1(200).toISOString(),
    entriesPerMinute: [{ minute: after1(20).toISOString(), entries: entered }],
    byTicketType: [],
    events: [],
    missingEvents: 0,
  };
}

describe("WhatsApp en la base", { skip: !testUrl }, () => {
  let db: typeof import("@/server/db");
  let schema: typeof import("@/server/db/schema");
  let store: typeof import("@/server/services/guardia/nights-store");
  let whatsapp: typeof import("@/server/services/guardia/whatsapp");
  const hermes = new FakeHermes();
  const testNight = boardNight({ key: TEST_NIGHT_KEY, instanceId: "prj_test", isTest: true });

  const round = (now: Date, nights = [boardNight(), testNight], env: Record<string, string> = ENV) =>
    whatsapp.sendRoundToWhatsapp({ nights }, now, { env, client: hermes, hardLimitMs: 2_000 });

  async function insertAlert(values: {
    kind: "alert" | "notice";
    rule: string;
    severity: "critical" | "warning" | "info";
    nightKey: string | null;
    instanceId?: string;
    title: string;
    detail?: string | null;
    at: Date;
    key?: string;
  }) {
    const [row] = await db
      .getDb()
      .insert(schema.guardiaAlerts)
      .values({
        key: values.key ?? `${values.rule}|${values.nightKey ?? values.instanceId}`,
        kind: values.kind,
        rule: values.rule,
        severity: values.severity,
        instanceId: values.instanceId ?? "prj_a",
        nightKey: values.nightKey,
        title: values.title,
        detail: values.detail ?? null,
        firstSeenAt: values.at,
        lastSeenAt: values.at,
      })
      .returning({ id: schema.guardiaAlerts.id });
    return row.id;
  }

  const sentRows = () =>
    db.getDb().select().from(schema.whatsappMessages).orderBy(schema.whatsappMessages.id);

  const messages = (calls: Call[]) =>
    calls.filter((call): call is Extract<Call, { type: "message" }> => call.type === "message");

  before(async () => {
    const admin = new pg.Client({ connectionString: testUrl });
    await admin.connect();
    await admin.query(`drop database if exists ${DATABASE} with (force)`);
    await admin.query(`create database ${DATABASE}`);
    await admin.end();
    const url = new URL(testUrl!);
    url.pathname = `/${DATABASE}`;
    process.env.PLUTO_DATABASE_URL = url.toString();

    db = await import("@/server/db");
    schema = await import("@/server/db/schema");
    store = await import("@/server/services/guardia/nights-store");
    whatsapp = await import("@/server/services/guardia/whatsapp");
    await migrate(db.getDb(), { migrationsFolder: "drizzle" });

    const conn = db.getDb();
    await conn.insert(schema.instances).values([
      { id: "prj_a", name: "a", baseUrl: "https://a.test" },
      { id: "prj_test", name: "prueba", baseUrl: "https://prueba.test" },
    ]);
    await conn.insert(schema.instanceSettings).values({ instanceId: "prj_test", isTest: true });
    // Los hechos de la noche de prueba también están: igual no manda nada.
    for (const rule of ["abre-pronto", "abrio-la-puerta"]) {
      await insertAlert({
        kind: "notice",
        rule,
        severity: "info",
        nightKey: TEST_NIGHT_KEY,
        instanceId: "prj_test",
        title: rule,
        at: T0,
      });
    }
  });

  after(async () => {
    await db.getDb().$client.end();
    const admin = new pg.Client({ connectionString: testUrl });
    await admin.connect();
    await admin.query(`drop database if exists ${DATABASE} with (force)`);
    await admin.end();
  });

  it("apagada no manda ni anota nada", async () => {
    const result = await round(T0, undefined, {});
    assert.equal(result.mode, "off");
    assert.equal(hermes.drain().length, 0);
    assert.equal((await sentRows()).length, 0);
  });

  it("90 minutos antes: todo listo, una sola vez", async () => {
    await insertAlert({
      kind: "notice",
      rule: "abre-pronto",
      severity: "info",
      nightKey: NIGHT_KEY,
      title: "Productora abre en 90 min",
      at: T0,
    });
    const upcoming = boardNight({ state: "upcoming", metrics: { ...boardNight().metrics!, entered: 0 } });
    const first = await round(T0, [upcoming, testNight]);
    assert.equal(first.sent, 1);
    const [call] = messages(hermes.drain());
    assert.equal(call.body.destino, "guardia");
    assert.equal(call.body.titulo, "Productora abre a las 23:30");
    assert.match(call.body.texto, /^\*Todo listo\*/);
    assert.equal(call.body.guardia_id, undefined);

    await round(new Date(T0.getTime() + 2 * MINUTE), [upcoming, testNight]);
    assert.equal(hermes.drain().length, 0);
  });

  it("abre la puerta: abre la guardia y el resumen sale con ella", async () => {
    await insertAlert({
      kind: "notice",
      rule: "abrio-la-puerta",
      severity: "info",
      nightKey: NIGHT_KEY,
      title: "Abrió la puerta de Productora a las 23:40",
      at: T1,
    });
    await round(T1);
    const calls = hermes.drain();
    assert.deepEqual(calls[0], { type: "open", nombre: "Productora vie 4/12", silencio: 40 });
    const [summary] = messages(calls);
    assert.equal(summary.body.guardia_id, "g_2");
    assert.equal(summary.body.titulo, "Productora · 23:40");
    assert.match(summary.body.texto, /- Entraron: 400 de 1\.500 \(27 %\)/);

    // A los 4 minutos, nada: el resumen es cada 10.
    await round(after1(4));
    assert.equal(hermes.drain().length, 0);
  });

  let doorAlert = 0;
  it("una alerta crítica sale al instante, con la guardia de la noche", async () => {
    doorAlert = await insertAlert({
      kind: "alert",
      rule: "puerta-quieta",
      severity: "critical",
      nightKey: NIGHT_KEY,
      title: "Se frenó la puerta de Productora",
      detail: "Nadie entra desde las 23:42 y faltan 1.100.",
      at: after1(5),
    });
    await round(after1(6));
    const [alert] = messages(hermes.drain());
    assert.equal(alert.body.nivel, "critico");
    assert.equal(alert.body.titulo, "Se frenó la puerta de Productora");
    assert.equal(alert.body.guardia_id, "g_2");
    assert.match(alert.body.texto, /https:\/\/pluto\.test\/guardia\/noche\/abc$/);

    // A los 10 minutos del primero, el resumen dice que la puerta está frenada.
    await round(after1(10));
    const [summary] = messages(hermes.drain());
    assert.match(summary.body.texto, /- Puerta: \*frenada\*/);
    assert.match(summary.body.texto, /- Alertas abiertas: 1/);
  });

  it("sigue abierta: un sigue a los 15 minutos, citando la alerta", async () => {
    await round(after1(16));
    assert.equal(hermes.drain().length, 0);
    await round(after1(21));
    const sent = messages(hermes.drain());
    const sigue = sent.find((call) => call.body.titulo.startsWith("Sigue:"));
    assert.ok(sigue);
    const rows = await sentRows();
    const opening = rows.find((row) => row.kind === "alerta" && row.alertId === doorAlert);
    assert.equal(sigue.body.responde_a, opening?.hermesId);
    assert.match(sigue.body.texto, /Abierta hace 16 min\./);
  });

  it("se resolvió: un resuelto, también citando la alerta", async () => {
    await db
      .getDb()
      .update(schema.guardiaAlerts)
      .set({ resolvedAt: after1(22) })
      .where(eq(schema.guardiaAlerts.id, doorAlert));
    await round(after1(23));
    const [resolved] = messages(hermes.drain());
    assert.equal(resolved.body.titulo, "Resuelto: Se frenó la puerta de Productora");
    assert.equal(resolved.body.texto, "Duró 17 min (23:45 a 00:02).");
    assert.ok(resolved.body.responde_a?.startsWith("m_"));

    await round(after1(25));
    assert.equal(messages(hermes.drain()).filter((call) => call.body.titulo.startsWith("Resuelto")).length, 0);
  });

  it("si Hermes frena, se reintenta en la vuelta siguiente con el mismo pedido", async () => {
    await insertAlert({
      kind: "alert",
      rule: "sin-metricas",
      severity: "warning",
      nightKey: NIGHT_KEY,
      title: "Faltan métricas de Productora",
      detail: "1 de 2 eventos no responden.",
      at: after1(26),
    });
    hermes.next = { ok: false, status: 429, codigo: "limite", retryAfterSeconds: 30 };
    const limited = await round(after1(26));
    assert.equal(limited.stopped, "limite");
    // Frenado, no sigue intentando en esta vuelta.
    const [first, ...rest] = messages(hermes.drain());
    assert.equal(rest.length, 0);
    assert.equal(first.body.nivel, "alerta");

    const retried = await round(after1(28));
    assert.equal(retried.stopped, null);
    const again = messages(hermes.drain()).find((call) => call.key === first.key);
    assert.ok(again);
    assert.deepEqual(again.body, first.body);
    const row = (await sentRows()).find((item) => item.kind === "alerta" && item.titulo === first.body.titulo);
    assert.equal(row?.status, "sent");
    assert.equal(row?.attempts, 2);
  });

  it("tres entradas usadas dos veces en la misma vuelta: un mensaje, con la guardia", async () => {
    const ids: number[] = [];
    for (const uuid of ["u1", "u2", "u3"]) {
      ids.push(
        await insertAlert({
          kind: "notice",
          rule: "escaneo-doble",
          severity: "warning",
          nightKey: NIGHT_KEY,
          key: `escaneo-doble|${NIGHT_KEY}|${uuid}`,
          title: "Una entrada se usó dos veces en Productora",
          detail: "Dos celulares la aceptaron sin conexión; lo avisó el …ab12 a las 00:08.",
          at: after1(29),
        }),
      );
    }
    await round(after1(29));
    const [double] = messages(hermes.drain());
    assert.equal(double.body.titulo, "3 entradas se usaron dos veces en Productora");
    assert.equal(double.body.nivel, "alerta");
    assert.equal(double.body.guardia_id, "g_2");
    assert.doesNotMatch(double.body.texto, /ab12/);
    const row = (await sentRows()).find((item) => item.kind === "escaneo-doble");
    assert.equal(row?.status, "sent");
    assert.equal(row?.alertId, ids[0]);

    // Una vez cada una: en la vuelta siguiente, nada de eso.
    await round(after1(30));
    assert.equal(
      messages(hermes.drain()).filter((call) => call.body.titulo.includes("dos veces")).length,
      0,
    );
  });

  it("si Hermes tira o se cuelga, la vuelta sigue y el envío queda para la próxima", async () => {
    await insertAlert({
      kind: "alert",
      rule: "evento-fuera-de-agenda",
      severity: "warning",
      nightKey: NIGHT_KEY,
      title: "Un evento de Productora salió de la agenda",
      detail: "Uno: borrado o con otra fecha.",
      at: after1(31),
    });
    hermes.next = "throw";
    const broken = await round(after1(32));
    assert.equal(broken.stopped, "error");
    const pending = (await sentRows()).filter((row) => row.status === "pending");
    assert.equal(pending.length, 1);
    const [lost] = messages(hermes.drain());

    // La próxima vuelta lo reintenta con la misma Idempotency-Key: si Hermes
    // ya lo tenía, no lo manda dos veces.
    await round(after1(34));
    const retry = messages(hermes.drain()).find((call) => call.key === lost.key);
    assert.ok(retry);
    assert.deepEqual(retry.body, lost.body);

    hermes.next = "hang";
    const started = Date.now();
    const hung = await round(after1(46));
    assert.equal(hung.stopped, "tiempo_agotado");
    assert.ok(Date.now() - started < 4_000);
    hermes.drain();
  });

  it("al cerrar: el total contra las anteriores, y termina la guardia", async () => {
    await store.saveNights(
      [
        {
          key: "prj_a||2026-11-27",
          instanceId: "prj_a",
          tenantSlug: null,
          tenantName: "Productora",
          nightDate: "2026-11-27",
          startsAt: new Date("2026-11-28T02:30:00.000Z"),
          endsAt: new Date("2026-11-28T08:00:00.000Z"),
          eventCount: 2,
          record: record(1400, 1100),
          closed: true,
        },
        {
          key: NIGHT_KEY,
          instanceId: "prj_a",
          tenantSlug: null,
          tenantName: "Productora",
          nightDate: "2026-12-04",
          startsAt: STARTS,
          endsAt: ENDS,
          eventCount: 2,
          record: record(1500, 1230),
          closed: true,
        },
      ],
      after1(300),
    );
    const closed = boardNight({ state: "ended", closed: true });
    await round(after1(300), [closed, testNight]);
    const calls = hermes.drain();
    assert.deepEqual(
      calls.map((call) => call.type),
      ["message", "end"],
    );
    const [closing] = messages(calls);
    assert.equal(closing.body.titulo, "Cerró Productora vie 4/12");
    assert.match(closing.body.texto, /- Entraron: 1\.230 de 1\.500 \(82 %\)/);
    assert.match(closing.body.texto, /- La anterior \(vie 27\/11\): 1\.100 de 1\.400 \(79 %\)/);
    assert.equal(closing.body.guardia_id, "g_2");
    assert.deepEqual(calls[1], { type: "end", id: "g_2" });

    // Y después, silencio.
    await round(after1(302), [closed, testNight]);
    assert.equal(hermes.drain().length, 0);
  });

  it("lo guardado: ids de Hermes para responder después, y nada de la noche de prueba", async () => {
    const rows = await sentRows();
    assert.equal(rows.filter((row) => row.nightKey === TEST_NIGHT_KEY).length, 0);
    assert.ok(rows.every((row) => row.destino === "guardia"));
    assert.ok(rows.filter((row) => row.status === "sent").every((row) => row.hermesId));
    assert.deepEqual(
      [...new Set(rows.map((row) => row.kind))].sort(),
      [
        "alerta",
        "cierre",
        "escaneo-doble",
        "fin-guardia",
        "guardia",
        "pre-apertura",
        "resuelto",
        "resumen",
        "sigue",
      ],
    );
    const [{ count }] = await db
      .getDb()
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.whatsappMessages)
      .where(eq(schema.whatsappMessages.kind, "guardia"));
    assert.equal(count, 1);
  });
});
