"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";

import { isInstanceColor } from "@/lib/instance-colors";
import { auth } from "@/server/auth";
import { syncAgenda } from "@/server/services/guardia/agenda-sync";
import { syncHistory } from "@/server/services/guardia/history";
import {
  isGuardiaDbConfigured,
  updateInstanceSetting,
} from "@/server/services/guardia/instance-settings";

async function requireSession() {
  const session = await auth();
  if (!session) throw new Error("UNAUTHORIZED");
}

/**
 * "Leer agenda ahora" del tablero: la misma vuelta que corre el schedule. Si
 * hay instalaciones sin historial, se lee después, sin hacer esperar.
 */
export async function syncAgendaNow() {
  await requireSession();

  const summary = await syncAgenda();
  after(() =>
    syncHistory(new Date(), { onlyMissing: true }).catch((error) =>
      console.error("[guardia] History for new instances failed", { error }),
    ),
  );
  revalidatePath("/guardia");
  return {
    instancesOk: summary.instancesOk,
    instancesFailed: summary.instancesFailed,
    eventsSeen: summary.eventsSeen,
  };
}

/** Marca una instalación como de prueba o le cambia el color. */
export async function updateInstanceSettingsAction(
  instanceId: string,
  patch: { color?: string; isTest?: boolean },
) {
  await requireSession();
  if (!isGuardiaDbConfigured()) {
    throw new Error("Falta configurar PLUTO_DATABASE_URL.");
  }
  if (typeof instanceId !== "string" || instanceId.length === 0) {
    throw new Error("BAD_REQUEST");
  }
  const color = patch.color === undefined ? undefined : patch.color;
  if (color !== undefined && !isInstanceColor(color)) {
    throw new Error("BAD_REQUEST");
  }
  if (patch.isTest !== undefined && typeof patch.isTest !== "boolean") {
    throw new Error("BAD_REQUEST");
  }

  await updateInstanceSetting(instanceId, {
    ...(color !== undefined ? { color } : {}),
    ...(patch.isTest !== undefined ? { isTest: patch.isTest } : {}),
  });
  for (const path of ["/", "/instancias", "/calendario", "/guardia"]) {
    revalidatePath(path);
  }
}
