import { GetProjectsResponseBody } from "@vercel/sdk/models/getprojectsop.js";
import { cache } from "react";

import { mapWithConcurrency } from "@/lib/utils";
import { GITHUB_REPO_URL } from "@/server/config";
import {
  vercel,
  vercelApi,
  vercelDomainTarget,
} from "@/server/services/vercel-client";

const VERCEL_DOMAIN_FETCH_CONCURRENCY = 5;

export function normalizeHostname(value: string): string {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return value
      .replace(/^https?:\/\//i, "")
      .replace(/\/.*$/, "")
      .toLowerCase();
  }
}

function matchesProjectDomain(hostname: string, domain: string) {
  const normalizedDomain = domain.toLowerCase();
  if (!normalizedDomain.startsWith("*.")) {
    return hostname === normalizedDomain;
  }

  const suffix = normalizedDomain.slice(1);
  return hostname.endsWith(suffix) && hostname.length > suffix.length;
}

type VercelProject = {
  id: string;
  name: string;
  env?: { id?: string; key: string }[];
  updatedAt?: Date | string | number | null;
} & Record<string, unknown>;

type PlanetaProject = VercelProject & {
  domain: string;
};

const getProjectDomains = cache(async (projectId: string) => {
  if (vercelDomainTarget === "production") {
    const response = await vercel.projects.getProjectDomains({
      idOrName: projectId,
      teamId: process.env.VERCEL_TEAM_ID,
      production: "true",
      verified: "true",
    });

    return response.domains ?? [];
  }

  const { domains } = await vercelApi
    .get<{ domains?: { name?: string }[] }>(
      `v9/projects/${projectId}/domains`,
      {
        searchParams: { target: "preview", verified: "true" },
      },
    )
    .json();

  return domains ?? [];
});

export type ProjectDomain = {
  name?: string;
  apexName?: string;
  redirect?: string | null;
  createdAt?: number;
};

/** Los dominios que sirven el sitio: ni redirecciones ni comodines. */
function servingDomains(domains: ProjectDomain[]) {
  return domains.filter(
    (domain): domain is ProjectDomain & { name: string } =>
      Boolean(domain.name) &&
      !domain.redirect &&
      !domain.name!.startsWith("*."),
  );
}

/**
 * El dominio con que se reconoce un proyecto. Vercel los devuelve del más
 * nuevo al más viejo, así que el primero puede ser una redirección agregada
 * después (por ejemplo, el `www.` de otra marca). Se elige uno que sirva,
 * primero el dominio raíz, dejando el panel y los de vercel.app para el final,
 * y entre varios el más viejo.
 */
export function pickMainDomain(domains: ProjectDomain[]) {
  const rank = (domain: ProjectDomain & { name: string }) => {
    const name = domain.name.toLowerCase();
    if (name.endsWith(".vercel.app")) return 3;
    if (name.startsWith("admin.")) return 2;
    return domain.apexName && name === domain.apexName.toLowerCase() ? 0 : 1;
  };
  const [best] = servingDomains(domains).sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.createdAt ?? Number.MAX_SAFE_INTEGER) -
        (b.createdAt ?? Number.MAX_SAFE_INTEGER),
  );
  return best?.name ?? domains.find((domain) => domain.name)?.name ?? "";
}

/** All verified domains (production + preview) for hostname lookup. */
async function getAllProjectDomainNames(projectId: string) {
  const { domains } = await vercelApi
    .get<{ domains?: { name?: string }[] }>(
      `v9/projects/${projectId}/domains`,
      {
        searchParams: { verified: "true" },
      },
    )
    .json();

  return (domains ?? [])
    .map((domain) => domain.name?.toLowerCase())
    .filter(Boolean) as string[];
}

/** Los dominios de producción verificados de un proyecto, en el orden de Vercel. */
export async function getProjectProductionDomainNames(projectId: string) {
  const domains = await getProjectDomains(projectId);
  // Una redirección no responde los pedidos de la guardia.
  return servingDomains(domains as ProjectDomain[]).map((domain) =>
    domain.name.toLowerCase(),
  );
}

async function getProjectProductionDomain(projectId: string) {
  const domains = await getProjectDomains(projectId);

  return pickMainDomain(domains as ProjectDomain[]);
}

async function getPlanetaProjectItems() {
  try {
    const projectsResponse = await vercel.projects.getProjects(
      {
        teamId: process.env.VERCEL_TEAM_ID,
        repoUrl: GITHUB_REPO_URL,
      },
      {
        next: { tags: ["projects"] },
      },
    );

    return {
      projectItems: Array.isArray(projectsResponse)
        ? (projectsResponse as VercelProject[])
        : ((projectsResponse as { projects?: VercelProject[] }).projects ?? []),
      pagination: Array.isArray(projectsResponse)
        ? undefined
        : projectsResponse.pagination,
    };
  } catch (error) {
    console.error("Error getting projects from Vercel SDK", error);
  }

  const projectsResponse = await vercelApi
    .get<GetProjectsResponseBody>("v1/projects", {
      searchParams: {
        teamId: process.env.VERCEL_TEAM_ID ?? "",
        repoUrl: GITHUB_REPO_URL,
      },
    })
    .json();

  return {
    projectItems: Array.isArray(projectsResponse)
      ? (projectsResponse as VercelProject[])
      : ((projectsResponse as { projects?: VercelProject[] }).projects ?? []),
    pagination: Array.isArray(projectsResponse)
      ? undefined
      : projectsResponse.pagination,
  };
}

export async function getPlanetaProjects() {
  try {
    const { projectItems, pagination } = await getPlanetaProjectItems();
    const projects = await mapWithConcurrency(
      projectItems,
      VERCEL_DOMAIN_FETCH_CONCURRENCY,
      async (project) => {
        const domain = await getProjectProductionDomain(project.id);

        return {
          ...project,
          domain: domain ? `https://${domain}` : "",
        };
      },
    );

    return {
      projects: projects as PlanetaProject[],
      pagination,
    };
  } catch (error) {
    console.error("Error getting Planeta Nocturno projects", error);
    return {
      projects: [],
      pagination: [],
    };
  }
}

export async function findPlanetaProjectByHostname(hostname: string) {
  const targetHostname = normalizeHostname(hostname);
  const { projectItems } = await getPlanetaProjectItems();

  const matchedProject = (
    await mapWithConcurrency(
      projectItems,
      VERCEL_DOMAIN_FETCH_CONCURRENCY,
      async (project) => {
        const domainNames = await getAllProjectDomainNames(project.id);
        return domainNames.some((domain) =>
          matchesProjectDomain(targetHostname, domain),
        )
          ? project
          : null;
      },
    )
  ).find((project) => project !== null);

  return matchedProject
    ? {
        project: matchedProject,
        targetHostname,
      }
    : {
        project: null,
        targetHostname,
      };
}
