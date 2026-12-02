import { redirect } from "next/navigation";

import DomainsInfo from "@/components/general/DomainsInfo";
import CreateProjectModal from "@/components/project/CreateProjectModal";
import ProjectsList from "@/components/project/ProjectsList";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { auth } from "@/server/auth";
import {
  getTestInstanceIds,
  isGuardiaDbConfigured,
} from "@/server/services/guardia/instance-settings";
import { trpc } from "@/server/trpc/server";

export default async function InstancesPage() {
  const session = await auth();
  if (!session) {
    redirect("/login");
  }

  const { projects } = await trpc.vercel.getProjects();
  const tests = await getTestInstanceIds().catch((error: unknown) => {
    console.error("[instancias] Unable to read the test instances", { error });
    return new Set<string>();
  });

  return (
    <main className="container mx-auto mb-4 mt-20 flex flex-col items-center justify-center gap-4 px-4">
      <header className="flex w-full flex-col gap-3 sm:flex-row sm:items-end sm:justify-between lg:w-3/5">
        <h1 className="text-3xl font-semibold tracking-tight">Instancias</h1>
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
        testIds={[...tests]}
        settingsEnabled={isGuardiaDbConfigured()}
      />
    </main>
  );
}
