import ProjectCard from "@/components/project/ProjectCard";
import { RouterOutput } from "@/server/trpc";

export default function ProjectsList({
  projects,
  testIds,
  settingsEnabled,
}: {
  projects: RouterOutput["vercel"]["getProjects"]["projects"];
  testIds: string[];
  settingsEnabled: boolean;
}) {
  return (
    <div className="flex w-full flex-col gap-4 lg:w-3/5">
      {projects.map((project) => (
        <div key={project.id}>
          <ProjectCard
            project={project}
            isTest={testIds.includes(project.id)}
            settingsEnabled={settingsEnabled}
          />
        </div>
      ))}
    </div>
  );
}
