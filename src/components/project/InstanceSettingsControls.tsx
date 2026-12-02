"use client";

import { useOptimistic, useState, useTransition } from "react";

import { setInstanceTestAction } from "@/app/actions/guardia";
import { Switch } from "@/components/ui/switch";

/** Si la instancia es de prueba. Se guarda en la base de Pluto, sin redeployar. */
export default function InstanceSettingsControls({
  instanceId,
  isTest,
  enabled,
}: {
  instanceId: string;
  isTest: boolean;
  enabled: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState(false);
  const [checked, setOptimistic] = useOptimistic(isTest);

  function save(next: boolean) {
    setError(false);
    startTransition(async () => {
      setOptimistic(next);
      try {
        await setInstanceTestAction(instanceId, next);
      } catch {
        setError(true);
      }
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Switch
        checked={checked}
        onCheckedChange={save}
        label="De prueba"
        pending={pending}
        disabled={!enabled}
        title={enabled ? undefined : "Falta configurar PLUTO_DATABASE_URL"}
      />
      {error && (
        <p role="alert" className="text-xs text-destructive">
          No se pudo guardar.
        </p>
      )}
    </div>
  );
}
