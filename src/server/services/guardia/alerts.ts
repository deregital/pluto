import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";

import type { Finding, Severity } from "@/lib/guardia-rules";
import { formatAgo, formatTime } from "@/lib/time";
import { getDb } from "@/server/db";
import { guardiaAlerts } from "@/server/db/schema";
import { nightHref } from "@/server/services/guardia/nights-store";

/**
 * Guarda lo que encontraron las reglas. Un aviso nuevo se abre, uno que sigue
 * pasando se actualiza (el texto cambia: "hace 14 min…") y uno que se evaluó y
 * ya no pasa se cierra. Los hechos (`notice`) se guardan una sola vez. Lo
 * pueden llamar a la vez el schedule y el tablero: la base no deja duplicar.
 */
export async function recordFindings(
  findings: Finding[],
  evaluated: string[],
  now: Date,
) {
  const db = getDb();
  if (findings.length > 0) {
    await db
      .insert(guardiaAlerts)
      .values(
        findings.map((finding) => ({
          ...finding,
          firstSeenAt: now,
          lastSeenAt: now,
        })),
      )
      .onConflictDoNothing();
  }

  const open = findings.filter((finding) => finding.kind === "alert");
  for (const finding of open) {
    await db
      .update(guardiaAlerts)
      .set({
        title: finding.title,
        detail: finding.detail,
        severity: finding.severity,
        lastSeenAt: now,
      })
      .where(
        and(
          eq(guardiaAlerts.key, finding.key),
          eq(guardiaAlerts.kind, "alert"),
          isNull(guardiaAlerts.resolvedAt),
        ),
      );
  }

  const active = new Set(open.map((finding) => finding.key));
  const solved = [...new Set(evaluated)].filter((key) => !active.has(key));
  if (solved.length > 0) {
    await db
      .update(guardiaAlerts)
      .set({ resolvedAt: now })
      .where(
        and(
          inArray(guardiaAlerts.key, solved),
          eq(guardiaAlerts.kind, "alert"),
          isNull(guardiaAlerts.resolvedAt),
        ),
      );
  }
}

/** Cierra los avisos de las noches que ya no están en el tablero. */
export async function resolveAlertsOfOtherNights(
  nightKeys: string[],
  now: Date,
) {
  await getDb()
    .update(guardiaAlerts)
    .set({ resolvedAt: now })
    .where(
      and(
        eq(guardiaAlerts.kind, "alert"),
        isNull(guardiaAlerts.resolvedAt),
        isNotNull(guardiaAlerts.nightKey),
        nightKeys.length > 0
          ? notInArray(guardiaAlerts.nightKey, nightKeys)
          : undefined,
      ),
    );
}

export type FeedItem = {
  id: number;
  kind: "alert" | "notice";
  rule: string;
  severity: Severity;
  title: string;
  detail: string | null;
  instanceId: string | null;
  nightKey: string | null;
  nightHref: string | null;
  open: boolean;
  /** "23:52", cuándo se vio por primera vez. */
  timeLabel: string;
  /** "hace 5 min". */
  sinceLabel: string;
  /** "Se resolvió a las 00:10". */
  resolvedLabel: string | null;
};

/**
 * Lo que pasó en las últimas horas, de lo más nuevo a lo más viejo, más los
 * avisos que siguen abiertos aunque sean más viejos.
 */
export async function getFeed(
  now: Date,
  options: { hours?: number; nightKey?: string; limit?: number } = {},
): Promise<FeedItem[]> {
  const since = new Date(now.getTime() - (options.hours ?? 16) * 3_600_000);
  const rows = await getDb()
    .select()
    .from(guardiaAlerts)
    .where(
      options.nightKey
        ? eq(guardiaAlerts.nightKey, options.nightKey)
        : or(
            gte(guardiaAlerts.lastSeenAt, since),
            and(
              eq(guardiaAlerts.kind, "alert"),
              isNull(guardiaAlerts.resolvedAt),
            ),
          ),
    )
    .orderBy(desc(guardiaAlerts.firstSeenAt), desc(guardiaAlerts.id))
    .limit(options.limit ?? 80);

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    rule: row.rule,
    severity: row.severity,
    title: row.title,
    detail: row.detail,
    instanceId: row.instanceId,
    nightKey: row.nightKey,
    nightHref: row.nightKey ? nightHref(row.nightKey) : null,
    open: row.kind === "alert" && row.resolvedAt === null,
    timeLabel: formatTime(row.firstSeenAt),
    sinceLabel: formatAgo(row.firstSeenAt, now),
    resolvedLabel: row.resolvedAt
      ? `Se resolvió a las ${formatTime(row.resolvedAt)}`
      : null,
  }));
}

/** Cuántos avisos abiertos hay, para el inicio. */
export async function countOpenAlerts(
  options: { excludeInstanceIds?: string[] } = {},
) {
  const excluded = options.excludeInstanceIds ?? [];
  const [row] = await getDb()
    .select({ count: sql<number>`count(*)::int` })
    .from(guardiaAlerts)
    .where(
      and(
        eq(guardiaAlerts.kind, "alert"),
        isNull(guardiaAlerts.resolvedAt),
        excluded.length > 0
          ? or(
              isNull(guardiaAlerts.instanceId),
              notInArray(guardiaAlerts.instanceId, excluded),
            )
          : undefined,
      ),
    );
  return row?.count ?? 0;
}
