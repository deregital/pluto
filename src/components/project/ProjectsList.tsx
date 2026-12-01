import ProjectCard from "@/components/project/ProjectCard";
import type { InstanceSetting } from "@/server/services/guardia/instance-settings";
import { RouterOutput } from "@/server/trpc";

export default function ProjectsList({
  projects,
  settings,
  settingsEnabled,
}: {
  projects: RouterOutput["vercel"]["getProjects"]["projects"];
  settings: Record<string, InstanceSetting>;
  settingsEnabled: boolean;
}) {
  return (
    <div className="flex w-full flex-col gap-4 lg:w-3/5">
      {projects.map((project) => (
        <div key={project.id}>
          <ProjectCard
            project={project}
            setting={settings[project.id] ?? null}
            settingsEnabled={settingsEnabled}
          />
        </div>
      ))}
    </div>
  );
}
