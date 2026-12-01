import { redirect } from "next/navigation";

import DomainsInfo from "@/components/general/DomainsInfo";
import CreateProjectModal from "@/components/project/CreateProjectModal";
import ProjectsList from "@/components/project/ProjectsList";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { auth } from "@/server/auth";
import {
  getInstanceSettings,
  isGuardiaDbConfigured,
} from "@/server/services/guardia/instance-settings";
import { trpc } from "@/server/trpc/server";

export default async function InstancesPage() {
  const session = await auth();
  if (!session) {
    redirect("/login");
  }

  const { projects } = await trpc.vercel.getProjects();
  const settings = await getInstanceSettings(
    [...projects]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((project) => project.id),
  ).catch((error) => {
    console.error("[instancias] Unable to read the settings", { error });
    return new Map();
  });

  return (
    <main className="container mx-auto mb-4 mt-20 flex flex-col items-center justify-center gap-4 px-4">
      <header className="flex w-full flex-col gap-3 sm:flex-row sm:items-end sm:justify-between lg:w-3/5">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold tracking-tight">
            Administración de instancias
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Las de prueba no cuentan en el calendario ni en la guardia, salvo
            que se pida verlas.
          </p>
        </div>
        <CreateProjectModal />
      </header>
      <Card className="w-full lg:w-3/5">
        <CardHeader>
          <CardTitle>Dominios</CardTitle>
        </CardHeader>
        <CardContent>
          <DomainsInfo />
        </CardContent>
      </Card>
      <ProjectsList
        projects={projects}
        settings={Object.fromEntries(settings)}
        settingsEnabled={isGuardiaDbConfigured()}
      />
    </main>
  );
}
