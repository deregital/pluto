import { NextResponse } from "next/server";

import { isCronAuthorized } from "@/server/security/cron";
import { syncHistory } from "@/server/services/guardia/history";

export const maxDuration = 300;

/**
 * Lectura diaria del historial (schedule `guardia-historial`): las noches de
 * los últimos 90 días de cada productora, con sus números finales.
 */
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    return NextResponse.json(await syncHistory());
  } catch (error) {
    console.error("[guardia/historial] Sync failed", { error });
    return NextResponse.json({ error: "SYNC_FAILED" }, { status: 500 });
  }
}
