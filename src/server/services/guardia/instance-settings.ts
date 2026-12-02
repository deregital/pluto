import { eq } from "drizzle-orm";

import { getDb } from "@/server/db";
import { instanceSettings } from "@/server/db/schema";

export function isGuardiaDbConfigured() {
  return Boolean(process.env.PLUTO_DATABASE_URL?.trim());
}

/** Las instalaciones marcadas de prueba. Sin base, ninguna. */
export async function getTestInstanceIds(): Promise<Set<string>> {
  if (!isGuardiaDbConfigured()) return new Set();
  const rows = await getDb()
    .select({ instanceId: instanceSettings.instanceId })
    .from(instanceSettings)
    .where(eq(instanceSettings.isTest, true));
  return new Set(rows.map((row) => row.instanceId));
}

export async function setInstanceTest(instanceId: string, isTest: boolean) {
  const now = new Date();
  await getDb()
    .insert(instanceSettings)
    .values({ instanceId, isTest, updatedAt: now })
    .onConflictDoUpdate({
      target: instanceSettings.instanceId,
      set: { isTest, updatedAt: now },
    });
}
