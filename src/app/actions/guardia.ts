"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";

import { auth } from "@/server/auth";
import { syncAgenda } from "@/server/services/guardia/agenda-sync";
import { syncHistory } from "@/server/services/guardia/history";
import {
  isGuardiaDbConfigured,
  setInstanceTest,
} from "@/server/services/guardia/instance-settings";

async function requireSession() {
  const session = await auth();
  if (!session) throw new Error("UNAUTHORIZED");
}

/**
 * "Leer agenda" del tablero: la misma lectura que el schedule hace sola cada 2
 * horas, para cuando hace falta verla al día (un evento recién creado, un
 * cambio de hora). Si hay instalaciones sin historial, se lee después, sin
 * hacer esperar.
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

/** Marca una instalación como de prueba, o la desmarca. */
export async function setInstanceTestAction(instanceId: string, isTest: boolean) {
  await requireSession();
  if (!isGuardiaDbConfigured()) {
    throw new Error("Falta configurar PLUTO_DATABASE_URL.");
  }
  if (
    typeof instanceId !== "string" ||
    instanceId.length === 0 ||
    typeof isTest !== "boolean"
  ) {
    throw new Error("BAD_REQUEST");
  }

  await setInstanceTest(instanceId, isTest);
  for (const path of ["/", "/instancias", "/calendario", "/guardia"]) {
    revalidatePath(path);
  }
}
