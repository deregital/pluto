import DeleteProjectModal from "@/components/project/DeleteProjectModal";
import EditFaviconModal from "@/components/project/EditFaviconModal";
import EditProjectModal from "@/components/project/EditProjectModal";
import FaviconImage from "@/components/project/FaviconImage";
import InstanceSettingsControls from "@/components/project/InstanceSettingsControls";
import LastDeployments from "@/components/project/LastDeployments";
import RedeployModal from "@/components/project/RedeployModal";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { hslToHex } from "@/lib/utils";
import type { InstanceSetting } from "@/server/services/guardia/instance-settings";
import { RouterOutput } from "@/server/trpc";
import { trpc } from "@/server/trpc/server";
import { format } from "date-fns";
import Link from "next/link";

export default async function ProjectCard({
  project,
  setting,
  settingsEnabled,
}: {
  project: RouterOutput["vercel"]["getProjects"]["projects"][number];
  setting: InstanceSetting | null;
  settingsEnabled: boolean;
}) {
  if (!project.env) {
    return null;
  }

  const publicEnv = await trpc.vercel.getPublicEnv({
    projectId: project.id,
    envs: project.env
      .map((ev) => ({ id: ev.id ?? "", key: ev.key }))
      .filter((ev) => ev.id !== ""),
  });

  const hexColor = hslToHex(parseInt(publicEnv.NEXT_PUBLIC_HUE), 100, 60);

  const deployments = await trpc.vercel.getDeployments({
    projectId: project.id,
  });

  const masterDeployment = await trpc.vercel.getMasterDeployment({
    projectId: project.id,
  });

  return (
    <Card
      className="relative flex flex-col gap-4 border-2 p-4 sm:flex-row sm:p-0"
      style={{ borderColor: hexColor }}
    >
      <div className="relative flex shrink-0 items-center justify-center self-start sm:ml-4 sm:self-center">
        <FaviconImage faviconUrl={publicEnv.NEXT_PUBLIC_FAVICON_URL} />
        <EditFaviconModal project={project} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-between gap-3 sm:py-6 sm:pr-4">
        <CardHeader className="px-0">
          <CardTitle className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 break-words">
              {publicEnv.NEXT_PUBLIC_INSTANCE_NAME}{" "}
              <span className=" text-slate-500">({project.name})</span>
            </span>
            {setting?.isTest && (
              <span className="rounded-sm bg-secondary px-1.5 py-0.5 text-xs font-medium text-secondary-foreground">
                Prueba
              </span>
            )}
          </CardTitle>
          <CardDescription className="min-w-0 break-words">
            HUE: {publicEnv.NEXT_PUBLIC_HUE}
            {project.domain && (
              <Link target="_blank" href={project.domain}>
                <span className="ml-2 text-green-600 dark:text-green-400">
                  • <span className="hover:underline">{project.domain}</span>
                </span>
              </Link>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 px-0">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Última actualización:{" "}
            {format(project.updatedAt ?? new Date(), "dd/MM/yyyy HH:mm:ss")}
          </p>
          {setting && (
            <InstanceSettingsControls
              instanceId={project.id}
              instanceName={project.name}
              color={setting.color}
              isTest={setting.isTest}
              enabled={settingsEnabled}
            />
          )}
          <div className="flex flex-wrap items-center gap-1">
            <LastDeployments
              masterDeployment={masterDeployment}
              deployments={deployments}
            />
            <EditProjectModal
              project={{
                id: project.id,
                instanceName: publicEnv.NEXT_PUBLIC_INSTANCE_NAME,
                hue: Number(publicEnv.NEXT_PUBLIC_HUE),
                saturation: Number(publicEnv.NEXT_PUBLIC_SATURATION),
                instanceDescription: publicEnv.NEXT_PUBLIC_INSTANCE_DESCRIPTION,
                instanceContactEmail: publicEnv.INSTANCE_CONTACT_EMAIL,
                instanceWebUrl: publicEnv.INSTANCE_WEB_URL,
              }}
            />
            <RedeployModal projectId={project.id} />
            <DeleteProjectModal projectName={project.name} />
          </div>
        </CardContent>
      </div>
    </Card>
  );
}
