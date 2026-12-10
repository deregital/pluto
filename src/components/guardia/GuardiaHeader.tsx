"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { syncAgendaNow } from "@/app/actions/guardia";
import TestsToggle from "@/components/TestsToggle";
import { Button } from "@/components/ui/button";

/** El encabezado de la guardia: queda quieto mientras cargan las noches. */
export default function GuardiaHeader({ showTests }: { showTests: boolean }) {
  const router = useRouter();
  const [isSyncing, startSync] = useTransition();
  const [syncError, setSyncError] = useState(false);

  function readAgenda() {
    startSync(async () => {
      try {
        await syncAgendaNow();
        setSyncError(false);
      } catch {
        setSyncError(true);
      }
      router.refresh();
    });
  }

  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-semibold tracking-tight">Guardia</h1>
      <div className="flex flex-wrap items-center gap-2">
        {syncError && (
          <p role="alert" className="text-sm text-destructive">
            No se pudo leer la agenda.
          </p>
        )}
        <TestsToggle checked={showTests} />
        <Button
          variant="outline"
          onClick={readAgenda}
          disabled={isSyncing}
          title="La agenda se lee sola cada 2 horas. Con esto se lee ahora."
        >
          <RefreshCw className={isSyncing ? "animate-spin" : undefined} />
          Leer agenda
        </Button>
      </div>
    </header>
  );
}
