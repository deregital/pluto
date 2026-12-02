import { NextResponse } from "next/server";

import { isCronAuthorized } from "@/server/security/cron";
import { getTonightBoard } from "@/server/services/guardia/tonight";

/**
 * Vuelta de control, cada 2 minutos (schedule `guardia-vuelta`): lee las
 * métricas de las noches de la agenda, guarda cada noche y evalúa las reglas
 * aunque nadie tenga el tablero abierto. Sin noches en la agenda, no le
 * pregunta nada a nadie.
 */
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    const board = await getTonightBoard(new Date(), { showTests: true });
    return NextResponse.json({
      nights: board.nights.length,
      live: board.totals.live,
      openAlerts: board.feed.filter((item) => item.open).length,
    });
  } catch (error) {
    console.error("[guardia/vuelta] Round failed", { error });
    return NextResponse.json({ error: "ROUND_FAILED" }, { status: 500 });
  }
}
