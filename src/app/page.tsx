import { AlertTriangle, ChevronRight } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { SECTIONS } from "@/components/nav/sections";
import { auth } from "@/server/auth";
import {
  getHomeSummary,
  type HomeSummary,
} from "@/server/services/guardia/home";

function hintFor(href: string, summary: HomeSummary) {
  if (href === "/guardia") return summary.guardia;
  if (href === "/instancias") return summary.instances;
  return null;
}

/** El menú de inicio: cada sección de Pluto, con lo que pasa en ella. */
export default async function Home() {
  const session = await auth();
  if (!session) {
    redirect("/login");
  }

  const summary = await getHomeSummary().catch((error) => {
    console.error("[home] Unable to read the summary", { error });
    return { guardia: null, openAlerts: 0, instances: null };
  });
  const firstName = session.user?.name?.split(" ")[0];

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 pb-10 pt-24">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">
          {firstName ? `Hola, ${firstName}` : "Hola"}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          ¿Qué querés ver?
        </p>
      </header>

      <ul className="grid gap-3 md:grid-cols-3">
        {SECTIONS.map(({ href, title, description, icon: Icon }) => {
          const hint = hintFor(href, summary);
          const alerts = href === "/guardia" ? summary.openAlerts : 0;
          return (
            <li key={href} className="min-w-0">
              <Link
                href={href}
                className="group flex h-full min-w-0 flex-col gap-3 rounded-lg border bg-card p-5 transition-colors hover:border-ring hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-secondary text-secondary-foreground">
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <ChevronRight
                    className="size-5 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                    aria-hidden
                  />
                </div>
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold">{title}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {description}
                  </p>
                </div>
                {(hint || alerts > 0) && (
                  <div className="mt-auto flex flex-col gap-1 border-t pt-3 text-sm">
                    {alerts > 0 && (
                      <p className="flex items-center gap-1.5 font-medium text-destructive">
                        <AlertTriangle className="size-4 shrink-0" aria-hidden />
                        {alerts === 1
                          ? "1 aviso pide atención"
                          : `${alerts} avisos piden atención`}
                      </p>
                    )}
                    {hint && <p className="break-words">{hint}</p>}
                  </div>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
