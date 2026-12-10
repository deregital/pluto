import { after, NextResponse } from "next/server";

import { isCronAuthorized } from "@/server/security/cron";
import { syncAgendaOnSchedule } from "@/server/services/guardia/agenda-sync";
import { syncHistory } from "@/server/services/guardia/history";

// Si aparece una instalación nueva, la lectura de su historial corre después
// de responder y necesita tiempo.
export const maxDuration = 300;

/**
 * Vuelta de la agenda. La llama el schedule `guardia-agenda` (vercel.json)
 * cada 2 horas, con `Authorization: Bearer CRON_SECRET`; nadie más puede. No
 * es más seguido porque cada lectura despierta la base de todas las
 * instalaciones; para leerla en el momento está "Leer agenda" en el tablero.
 * Si aparece una instalación nueva, después lee sus noches anteriores.
 */
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    const summary = await syncAgendaOnSchedule();
    after(() =>
      syncHistory(new Date(), { onlyMissing: true }).catch((error) =>
        console.error("[guardia/agenda] History for new instances failed", {
          error,
        }),
      ),
    );
    return NextResponse.json(summary);
  } catch (error) {
    console.error("[guardia/agenda] Sync failed", { error });
    return NextResponse.json({ error: "SYNC_FAILED" }, { status: 500 });
  }
}
