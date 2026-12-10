import { redirect } from "next/navigation";
import { Suspense } from "react";

import GuardiaBoard from "@/components/guardia/GuardiaBoard";
import GuardiaHeader from "@/components/guardia/GuardiaHeader";
import {
  LoadingLabel,
  TilesSkeleton,
} from "@/components/loading/Skeletons";
import { auth } from "@/server/auth";
import { getTonightBoard } from "@/server/services/guardia/tonight";

export default async function GuardiaPage({
  searchParams,
}: {
  searchParams: Promise<{ pruebas?: string }>;
}) {
  const session = await auth();
  if (!session) {
    redirect("/login");
  }

  if (!process.env.PLUTO_DATABASE_URL?.trim()) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 pt-24">
        <p className="rounded-md border bg-card p-4 text-sm">
          Falta configurar <code>PLUTO_DATABASE_URL</code>: la guardia guarda la
          agenda en la base de Pluto.
        </p>
      </div>
    );
  }

  const showTests = (await searchParams).pruebas === "1";
  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 pb-10 pt-24">
      <GuardiaHeader showTests={showTests} />
      {/* Con otra clave, prender o apagar "Pruebas" muestra que está
          cargando; la actualización de cada 30 segundos no. */}
      <Suspense
        key={String(showTests)}
        fallback={
          <div className="flex flex-col gap-6">
            <div className="-mt-4">
              <LoadingLabel text="Leyendo las métricas de los eventos…" />
            </div>
            <TilesSkeleton />
          </div>
        }
      >
        <Board showTests={showTests} />
      </Suspense>
    </main>
  );
}

async function Board({ showTests }: { showTests: boolean }) {
  return <GuardiaBoard board={await getTonightBoard(new Date(), { showTests })} />;
}
