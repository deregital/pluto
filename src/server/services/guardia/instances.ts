import { mapWithConcurrency } from "@/lib/utils";
import {
  getPlanetaProjects,
  getProjectProductionDomainNames,
} from "@/server/services/planeta-projects";
import { vercelApi } from "@/server/services/vercel-client";

/** A cuántos dominios de un proyecto se prueba por vuelta, como mucho. */
const MAX_CANDIDATES = 3;

export type GuardiaInstance = {
  id: string;
  name: string;
  /** URLs base para preguntarle, en orden de preferencia. */
  candidates: string[];
  /** Su `NEXT_PUBLIC_HUE`; null si no se pudo leer. */
  hue: number | null;
};

type ProjectEnv = { id?: string; key: string; target?: string[] | string };

/** El `NEXT_PUBLIC_HUE` de producción del proyecto (el que se ve). */
async function getProjectHue(projectId: string, env: ProjectEnv[] = []) {
  const entries = env.filter((item) => item.key === "NEXT_PUBLIC_HUE" && item.id);
  const entry =
    entries.find((item) => [item.target].flat().includes("production")) ??
    entries[0];
  if (!entry?.id) return null;
  try {
    const { value } = await vercelApi
      .get<{ value: string }>(`v1/projects/${projectId}/env/${entry.id}`)
      .json();
    const hue = Number.parseInt(value, 10);
    return Number.isFinite(hue) ? hue : null;
  } catch (error) {
    console.error("[guardia/instances] Unable to read the hue", {
      projectId,
      error,
    });
    return null;
  }
}

function normalizeUrl(value: string) {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;
}

/**
 * Los dominios por donde se le puede preguntar a una instalación. El panel
 * (`admin.`) y los comodines no sirven; primero el dominio raíz, que en las
 * multi-tenant responde por todas las productoras, y los de vercel.app al final.
 */
export function rankCandidateDomains(domains: string[]) {
  return [...new Set(domains.map((domain) => domain.toLowerCase()))]
    .filter(
      (domain) => !domain.startsWith("*.") && !domain.startsWith("admin."),
    )
    .sort((a, b) => {
      const aVercel = a.endsWith(".vercel.app") ? 1 : 0;
      const bVercel = b.endsWith(".vercel.app") ? 1 : 0;
      return (
        aVercel - bVercel ||
        a.split(".").length - b.split(".").length ||
        a.localeCompare(b)
      );
    })
    .slice(0, MAX_CANDIDATES)
    .map((domain) => `https://${domain}`);
}

/**
 * Las instalaciones que vigila la guardia: los proyectos de Vercel del repo de
 * la app. Con PLUTO_CALENDAR_INSTANCE_URLS (por ejemplo, en desarrollo) se
 * usan esas URLs en su lugar.
 */
export async function getGuardiaInstances(): Promise<GuardiaInstance[]> {
  const overrideUrls = process.env.PLUTO_CALENDAR_INSTANCE_URLS;
  if (overrideUrls) {
    return overrideUrls
      .split(",")
      .map(normalizeUrl)
      .filter(Boolean)
      .map((url) => ({
        id: url,
        name: new URL(url).host,
        candidates: [url],
        hue: null,
      }));
  }

  const { projects } = await getPlanetaProjects();
  return mapWithConcurrency(projects, 5, async (project) => ({
    id: project.id,
    name: project.name,
    candidates: rankCandidateDomains(
      await getProjectProductionDomainNames(project.id),
    ),
    hue: await getProjectHue(project.id, project.env as ProjectEnv[]),
  }));
}
