"use client";

import { Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";

/** Un interruptor con su etiqueta. Mientras guarda o carga, muestra una ruedita. */
export function Switch({
  checked,
  onCheckedChange,
  label,
  pending = false,
  disabled = false,
  title,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  pending?: boolean;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-busy={pending}
      disabled={disabled || pending}
      title={title}
      onClick={() => onCheckedChange(!checked)}
      className="inline-flex h-9 items-center gap-2 rounded-md px-1 text-sm font-medium hover:cursor-pointer disabled:cursor-default disabled:opacity-60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <span
        aria-hidden
        className={cn(
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors",
          checked ? "bg-primary" : "bg-input",
        )}
      >
        <span
          className={cn(
            "flex size-4 items-center justify-center rounded-full bg-background shadow transition-transform",
            checked ? "translate-x-[18px]" : "translate-x-0.5",
          )}
        >
          {pending && (
            <Loader2 className="size-3 animate-spin text-muted-foreground" />
          )}
        </span>
      </span>
      {label}
    </button>
  );
}
