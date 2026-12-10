import { Loader2 } from "lucide-react";

/** "Cargando…" con su ruedita, para que se note que algo está pasando. */
export function LoadingLabel({ text = "Cargando…" }: { text?: string }) {
  return (
    <p
      role="status"
      className="flex items-center gap-2 text-sm text-muted-foreground"
    >
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {text}
    </p>
  );
}

function Block({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-md bg-muted ${className}`} />;
}

export function TilesSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {Array.from({ length: 4 }).map((_, index) => (
        <Block key={index} className="h-[4.5rem]" />
      ))}
    </div>
  );
}

export function CalendarBodySkeleton() {
  return (
    <div className="flex flex-col gap-5">
      <LoadingLabel text="Leyendo las agendas de las instancias…" />
      <TilesSkeleton />
      <Block className="h-9 w-full sm:max-w-md" />
      <div className="hidden gap-px overflow-hidden rounded-md border bg-border md:grid md:grid-cols-7">
        {Array.from({ length: 35 }).map((_, index) => (
          <div key={index} className="min-h-32 animate-pulse bg-background" />
        ))}
      </div>
      <div className="flex flex-col gap-2 md:hidden">
        {Array.from({ length: 4 }).map((_, index) => (
          <Block key={index} className="h-16" />
        ))}
      </div>
    </div>
  );
}

export function GuardiaSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 pb-10 pt-24">
      <div className="flex flex-col gap-1">
        <h1 className="text-3xl font-semibold tracking-tight">Guardia</h1>
        <LoadingLabel text="Leyendo las métricas de los eventos…" />
      </div>
      <TilesSkeleton />
      <div className="grid gap-3 xl:grid-cols-2">
        {Array.from({ length: 2 }).map((_, index) => (
          <Block key={index} className="h-48" />
        ))}
      </div>
    </div>
  );
}

export function PageSkeleton({ title, text }: { title: string; text?: string }) {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 pb-10 pt-24">
      <div className="flex flex-col gap-1">
        <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
        <LoadingLabel text={text} />
      </div>
      <TilesSkeleton />
      <Block className="h-64" />
    </div>
  );
}
