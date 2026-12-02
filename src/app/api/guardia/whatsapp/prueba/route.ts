import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { isCronAuthorized } from "@/server/security/cron";
import { createHermesClient } from "@/server/services/guardia/hermes";
import { whatsappConfig } from "@/server/services/guardia/whatsapp";

export const dynamic = "force-dynamic";

/**
 * Prueba de punta a punta de la guardia por WhatsApp, sin esperar una noche:
 * manda un mensaje al destino del modo actual (`GUARDIA_WHATSAPP`), o con
 * `?id=m_…` dice en qué está ese mensaje. Pide el mismo
 * `Authorization: Bearer CRON_SECRET` que los schedules. No escribe nada en la
 * base.
 */
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const config = whatsappConfig();
  if (config.mode === "off") {
    return NextResponse.json({ error: "WHATSAPP_OFF" }, { status: 409 });
  }
  if (!config.hermes) {
    return NextResponse.json({ error: "HERMES_URL_MISSING" }, { status: 500 });
  }
  const client = createHermesClient(config.hermes);

  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    const status = await client.getMessage(id);
    return NextResponse.json(status, { status: status.ok ? 200 : 502 });
  }

  const sent = await client.sendMessage(
    {
      titulo: "Prueba de Pluto",
      texto: [
        "La guardia automática llega a este grupo.",
        `- Modo: ${config.mode}`,
        `- Entorno: ${process.env.VERCEL_ENV ?? "local"}`,
      ].join("\n"),
      nivel: "info",
      destino: config.destino,
    },
    `pluto-prueba-${randomUUID()}`,
  );
  return NextResponse.json(
    { destino: config.destino, ...sent },
    { status: sent.ok ? 200 : 502 },
  );
}
