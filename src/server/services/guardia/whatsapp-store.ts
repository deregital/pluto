import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";

import { getDb } from "@/server/db";
import { guardiaAlerts, whatsappMessages } from "@/server/db/schema";
import type { Destino } from "@/server/services/guardia/hermes";
import type {
  AlertRow,
  SentRow,
} from "@/server/services/guardia/whatsapp-plan";

/**
 * Lo que la guardia de WhatsApp lee y escribe en la base. Lo usa sólo la
 * vuelta de control, que corre de a una (ver `runControlRound`): por eso
 * reservar un envío y después marcarlo no necesita más cuidado que la clave
 * única.
 */

const MINUTE = 60_000;
/** Lo que se mandó en este rato alcanza para el ritmo y las guardias abiertas. */
const SENT_LOOKBACK_HOURS = 36;
/** Un "resuelto" de una alerta más vieja que esto ya no se manda. */
const RESOLVED_LOOKBACK_MINUTES = 60;
/** Los hechos de las noches que disparan un envío. */
const NOTICE_RULES = ["abre-pronto", "abrio-la-puerta", "escaneo-doble"];

export async function loadWhatsappState(input: {
  destino: Destino;
  nightKeys: string[];
  now: Date;
}): Promise<{ alerts: AlertRow[]; sent: SentRow[] }> {
  const db = getDb();
  const { destino, nightKeys, now } = input;
  const alerts = await db
    .select({
      id: guardiaAlerts.id,
      kind: guardiaAlerts.kind,
      rule: guardiaAlerts.rule,
      severity: guardiaAlerts.severity,
      instanceId: guardiaAlerts.instanceId,
      nightKey: guardiaAlerts.nightKey,
      title: guardiaAlerts.title,
      detail: guardiaAlerts.detail,
      firstSeenAt: guardiaAlerts.firstSeenAt,
      resolvedAt: guardiaAlerts.resolvedAt,
    })
    .from(guardiaAlerts)
    .where(
      or(
        and(
          eq(guardiaAlerts.kind, "alert"),
          or(
            isNull(guardiaAlerts.resolvedAt),
            gte(
              guardiaAlerts.resolvedAt,
              new Date(now.getTime() - RESOLVED_LOOKBACK_MINUTES * MINUTE),
            ),
          ),
        ),
        nightKeys.length > 0
          ? and(
              eq(guardiaAlerts.kind, "notice"),
              inArray(guardiaAlerts.rule, NOTICE_RULES),
              inArray(guardiaAlerts.nightKey, nightKeys),
            )
          : undefined,
      ),
    );

  // Lo reciente, más todo lo de las alertas que siguen y las noches del
  // tablero aunque sea más viejo (una alerta abierta hace dos días ya se avisó).
  const alertIds = alerts
    .filter((row) => row.kind === "alert")
    .map((row) => row.id);
  const sent = await db
    .select({
      id: whatsappMessages.id,
      sendKey: whatsappMessages.sendKey,
      kind: whatsappMessages.kind,
      nightKey: whatsappMessages.nightKey,
      alertId: whatsappMessages.alertId,
      nivel: whatsappMessages.nivel,
      titulo: whatsappMessages.titulo,
      texto: whatsappMessages.texto,
      guardiaId: whatsappMessages.guardiaId,
      respondeA: whatsappMessages.respondeA,
      hermesId: whatsappMessages.hermesId,
      status: whatsappMessages.status,
      error: whatsappMessages.error,
      attempts: whatsappMessages.attempts,
      createdAt: whatsappMessages.createdAt,
      sentAt: whatsappMessages.sentAt,
    })
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.destino, destino),
        or(
          gte(
            whatsappMessages.createdAt,
            new Date(now.getTime() - SENT_LOOKBACK_HOURS * 3_600_000),
          ),
          alertIds.length > 0
            ? inArray(whatsappMessages.alertId, alertIds)
            : undefined,
          nightKeys.length > 0
            ? inArray(whatsappMessages.nightKey, nightKeys)
            : undefined,
        ),
      ),
    );
  return { alerts, sent };
}

export type NewSend = {
  sendKey: string;
  destino: Destino;
  kind: SentRow["kind"];
  nightKey: string | null;
  alertId: number | null;
  nivel?: SentRow["nivel"];
  titulo?: string | null;
  texto?: string | null;
  guardiaId?: string | null;
  respondeA?: string | null;
};

/**
 * Anota un envío antes de hacerlo: si la vuelta se corta a la mitad, la
 * próxima sabe que quizá salió. Devuelve null si esa clave ya estaba.
 */
export async function reserveSend(send: NewSend, now: Date) {
  const [row] = await getDb()
    .insert(whatsappMessages)
    .values({
      ...send,
      status: "pending",
      attempts: 1,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: whatsappMessages.sendKey })
    .returning({ id: whatsappMessages.id });
  return row?.id ?? null;
}

/** Un reintento: otro intento más sobre la misma fila. */
export async function retrySend(id: number, now: Date) {
  await getDb()
    .update(whatsappMessages)
    .set({
      status: "pending",
      attempts: sql`${whatsappMessages.attempts} + 1`,
      updatedAt: now,
    })
    .where(eq(whatsappMessages.id, id));
}

export async function finishSend(
  id: number,
  result:
    | { status: "sent"; hermesId: string | null; guardiaId?: string | null }
    | { status: "failed"; error: string },
  now: Date,
) {
  await getDb()
    .update(whatsappMessages)
    .set(
      result.status === "sent"
        ? {
            status: "sent",
            hermesId: result.hermesId,
            ...(result.guardiaId !== undefined
              ? { guardiaId: result.guardiaId }
              : {}),
            error: null,
            sentAt: now,
            updatedAt: now,
          }
        : { status: "failed", error: result.error, updatedAt: now },
    )
    .where(eq(whatsappMessages.id, id));
}
