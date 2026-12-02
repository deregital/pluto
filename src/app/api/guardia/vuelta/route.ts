import { NextResponse } from "next/server";

import { isCronAuthorized } from "@/server/security/cron";
import { runControlRound } from "@/server/services/guardia/tonight";

// Una vuelta abierta más de 3 minutos se da por cortada (ver `runs.ts`).
export const maxDuration = 120;

/**
 * Vuelta de control, cada 2 minutos (schedule `guardia-vuelta`): lee las
 * métricas de las noches de la agenda, guarda cada noche y evalúa las reglas
 * aunque nadie tenga el tablero abierto. Es la única que escribe, de a una por
 * vez: si la anterior todavía corre, ésta no hace nada. Sin noches en la
 * agenda, no le pregunta nada a nadie.
 */
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    const { skipped, board } = await runControlRound(new Date());
    if (skipped) return NextResponse.json({ skipped: true });
    return NextResponse.json({
      skipped: false,
      nights: board.nights.length,
      live: board.totals.live,
      openAlerts: board.feed.filter((item) => item.open).length,
    });
  } catch (error) {
    console.error("[guardia/vuelta] Round failed", { error });
    return NextResponse.json({ error: "ROUND_FAILED" }, { status: 500 });
  }
}
