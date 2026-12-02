/**
 * Las vueltas contra una base de verdad: que dos no se pisen, que una que murió
 * no frene a las siguientes y que una lectura vieja no pise una nueva. Necesita
 * un Postgres vacío para pruebas (la prueba borra todo lo que tiene):
 *
 *   PLUTO_TEST_DATABASE_URL=postgres://... pnpm test
 *
 * Sin esa variable, se saltea.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";

import type { NightRecord } from "@/lib/night-record";

const testUrl = process.env.PLUTO_TEST_DATABASE_URL?.trim();
const MINUTE = 60_000;

function record(asOf: string, entered: number) {
  return {
    version: 1,
    asOf,
    tickets: { valid: 100, sold: 0, entered, pending: 100 - entered, scannedOutsideWindow: 0 },
  } as unknown as NightRecord;
}

describe("vueltas en la base", { skip: !testUrl }, () => {
  let db: typeof import("@/server/db");
  let runs: typeof import("@/server/services/guardia/runs");
  let store: typeof import("@/server/services/guardia/nights-store");
  let schema: typeof import("@/server/db/schema");

  before(async () => {
    process.env.PLUTO_DATABASE_URL = testUrl;
    db = await import("@/server/db");
    runs = await import("@/server/services/guardia/runs");
    store = await import("@/server/services/guardia/nights-store");
    schema = await import("@/server/db/schema");
    const conn = db.getDb();
    await conn.execute(sql.raw("drop schema if exists drizzle cascade"));
    await conn.execute(sql.raw("drop schema public cascade"));
    await conn.execute(sql.raw("create schema public"));
    await migrate(conn, { migrationsFolder: "drizzle" });
  });

  after(async () => {
    await db.getDb().$client.end();
  });

  it("abre una sola vuelta aunque dos arranquen a la vez", async () => {
    const now = new Date("2026-12-05T02:00:00Z");
    const ids = await Promise.all([
      runs.startRun("vuelta", now),
      runs.startRun("vuelta", now),
      runs.startRun("vuelta", now),
    ]);
    assert.equal(ids.filter((id) => id !== null).length, 1);
    await runs.finishRun(ids.find((id) => id !== null)!, {}, now);
  });

  it("después de cerrarla se puede abrir la siguiente", async () => {
    const now = new Date("2026-12-05T02:02:00Z");
    const first = await runs.startRun("vuelta", now);
    assert.notEqual(first, null);
    assert.equal(await runs.startRun("vuelta", now), null);
    await runs.finishRun(first!, {}, now);
    const second = await runs.startRun("vuelta", new Date(now.getTime() + MINUTE));
    assert.notEqual(second, null);
    await runs.finishRun(second!, {}, now);
  });

  it("una vuelta que murió sin cerrar se da por cortada y no frena a las demás", async () => {
    const now = new Date("2026-12-05T03:00:00Z");
    const dead = await runs.startRun("vuelta", new Date(now.getTime() - 4 * MINUTE));
    assert.notEqual(dead, null);
    // A los 2 minutos todavía puede estar corriendo: se respeta.
    assert.equal(await runs.startRun("vuelta", new Date(now.getTime() - 2 * MINUTE)), null);
    const next = await runs.startRun("vuelta", now);
    assert.notEqual(next, null);
    const [row] = await db
      .getDb()
      .select()
      .from(schema.syncRuns)
      .where(eq(schema.syncRuns.id, dead!));
    assert.ok(row.finishedAt);
    assert.match(row.failures[0]?.error ?? "", /se cortó/);
    await runs.finishRun(next!, {}, now);
  });

  it("la agenda y la vuelta de control no se frenan entre sí", async () => {
    const now = new Date("2026-12-05T04:00:00Z");
    const vuelta = await runs.startRun("vuelta", now);
    const agenda = await runs.startRun("agenda", now);
    assert.notEqual(vuelta, null);
    assert.notEqual(agenda, null);
    await runs.finishRun(vuelta!, {}, now);
    await runs.finishRun(agenda!, { instancesOk: 7 }, now);
  });

  it("una agenda que falló no cuenta como leída", async () => {
    const ok = new Date("2026-12-05T05:00:00Z");
    const failed = new Date("2026-12-05T05:05:00Z");
    const okRun = await runs.startRun("agenda", ok);
    await runs.finishRun(okRun!, { instancesOk: 7 }, ok);
    const failedRun = await runs.startRun("agenda", failed);
    await runs.finishRun(
      failedRun!,
      { failures: [runs.runFailure("Vercel", "no devolvió instalaciones")] },
      failed,
    );

    const status = await runs.getRunStatus();
    assert.equal(status.agendaOkAt?.toISOString(), ok.toISOString());
    assert.equal(status.agendaLatest?.id, failedRun);
    assert.equal(status.agendaLatest?.failures[0]?.name, "Vercel");
  });

  it("una lectura más vieja no pisa la noche guardada", async () => {
    const conn = db.getDb();
    await conn
      .insert(schema.instances)
      .values({ id: "prj_test", name: "prueba", baseUrl: "https://prueba.test" })
      .onConflictDoNothing();
    const night = {
      key: store.nightKey("prj_test", null, "2026-12-04"),
      instanceId: "prj_test",
      tenantSlug: null,
      tenantName: "Prueba",
      nightDate: "2026-12-04",
      startsAt: new Date("2026-12-05T02:00:00Z"),
      endsAt: new Date("2026-12-05T08:00:00Z"),
      eventCount: 1,
      closed: false,
    };
    const now = new Date("2026-12-05T03:00:00Z");
    await store.saveNights([{ ...night, record: record("2026-12-05T03:00:00.000Z", 40) }], now);
    await store.saveNights([{ ...night, record: record("2026-12-05T02:58:00.000Z", 35) }], now);
    let saved = await store.getStoredNight(night.key);
    assert.equal(saved?.record.tickets.entered, 40);

    await store.saveNights([{ ...night, record: record("2026-12-05T03:02:00.000Z", 44) }], now);
    saved = await store.getStoredNight(night.key);
    assert.equal(saved?.record.tickets.entered, 44);
  });
});
