"use client";

import { Check, FlaskConical, Palette } from "lucide-react";
import { useOptimistic, useState, useTransition } from "react";

import { updateInstanceSettingsAction } from "@/app/actions/guardia";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { INSTANCE_COLORS, colorHex } from "@/lib/instance-colors";
import { cn } from "@/lib/utils";

/**
 * El color de la instancia en el calendario y la guardia, y si es de prueba.
 * Se guarda en la base de Pluto, no en la instancia: no hace falta redeployar.
 */
export default function InstanceSettingsControls({
  instanceId,
  instanceName,
  color,
  isTest,
  enabled,
}: {
  instanceId: string;
  instanceName: string;
  color: string;
  isTest: boolean;
  enabled: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [state, setOptimistic] = useOptimistic(
    { color, isTest },
    (current, patch: Partial<{ color: string; isTest: boolean }>) => ({
      ...current,
      ...patch,
    }),
  );

  function save(patch: { color?: string; isTest?: boolean }) {
    setError(null);
    startTransition(async () => {
      setOptimistic(patch);
      try {
        await updateInstanceSettingsAction(instanceId, patch);
      } catch {
        setError("No se pudo guardar. Probá de nuevo.");
      }
    });
  }

  const label = INSTANCE_COLORS.find((item) => item.id === state.color)?.label;
  const disabledHint = enabled
    ? undefined
    : "Falta configurar PLUTO_DATABASE_URL";

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              disabled={!enabled || pending}
              title={disabledHint}
              aria-label={`Color de ${instanceName}: ${label ?? "sin color"}. Cambiar`}
            >
              <span
                aria-hidden
                className="size-3 rounded-full"
                style={{ backgroundColor: colorHex(state.color) }}
              />
              <Palette aria-hidden />
              {label ?? "Color"}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto max-w-[calc(100vw-2rem)] p-3">
            <p className="mb-2 text-sm font-medium">
              Color en el calendario y la guardia
            </p>
            <div className="grid grid-cols-4 gap-2">
              {INSTANCE_COLORS.map((item) => {
                const selected = item.id === state.color;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      if (!selected) save({ color: item.id });
                    }}
                    aria-pressed={selected}
                    aria-label={item.label}
                    title={item.label}
                    className={cn(
                      "flex size-9 items-center justify-center rounded-full ring-offset-2 ring-offset-background transition-shadow hover:cursor-pointer focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
                      selected && "ring-2 ring-foreground",
                    )}
                    style={{ backgroundColor: item.hex }}
                  >
                    {selected && (
                      <Check className="size-4 text-white" aria-hidden />
                    )}
                  </button>
                );
              })}
            </div>
          </PopoverContent>
        </Popover>
        <Button
          variant={state.isTest ? "secondary" : "outline"}
          size="sm"
          disabled={!enabled || pending}
          title={disabledHint}
          aria-pressed={state.isTest}
          onClick={() => save({ isTest: !state.isTest })}
        >
          <FlaskConical aria-hidden />
          {state.isTest ? "De prueba" : "Marcar de prueba"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
