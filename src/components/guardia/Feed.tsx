import {
  CircleCheck,
  Info,
  Siren,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";

import { cn } from "@/lib/utils";
import type { FeedItem } from "@/server/services/guardia/alerts";

function FeedIcon({ item }: { item: FeedItem }) {
  if (item.kind === "alert" && !item.open) {
    return <CircleCheck className="size-4 text-muted-foreground" aria-hidden />;
  }
  if (item.severity === "critical") {
    return <Siren className="size-4 text-destructive" aria-hidden />;
  }
  if (item.severity === "warning") {
    return <TriangleAlert className="size-4 text-amber-600" aria-hidden />;
  }
  return <Info className="size-4 text-muted-foreground" aria-hidden />;
}

const SEVERITY_LABEL = {
  critical: "Urgente",
  warning: "Atención",
  info: "Dato",
} as const;

/** Un aviso abierto: lo que pide atención, arriba de todo. */
export function OpenAlert({
  item,
  showNightLink = true,
}: {
  item: FeedItem;
  showNightLink?: boolean;
}) {
  return (
    <li
      className={cn(
        "flex min-w-0 items-start gap-3 rounded-md border p-3",
        item.severity === "critical"
          ? "border-destructive/40 bg-destructive/5"
          : "border-amber-500/40 bg-amber-500/5",
      )}
    >
      <span className="mt-0.5 shrink-0">
        <FeedIcon item={item} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          <span className="sr-only">{SEVERITY_LABEL[item.severity]}: </span>
          {item.title}
        </p>
        {item.detail && (
          <p className="mt-0.5 break-words text-sm text-muted-foreground">
            {item.detail}
          </p>
        )}
        <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          <span>
            Desde las {item.timeLabel} ({item.sinceLabel})
          </span>
          {showNightLink && item.nightHref && (
            <Link
              href={item.nightHref}
              className="font-medium text-foreground underline-offset-4 hover:underline"
            >
              Ver la noche
            </Link>
          )}
        </p>
      </div>
    </li>
  );
}

/** Lo que fue pasando, de lo más nuevo a lo más viejo. */
export function Timeline({
  items,
  showNightLink = true,
  emptyText = "Todavía no pasó nada que contar.",
}: {
  items: FeedItem[];
  showNightLink?: boolean;
  emptyText?: string;
}) {
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyText}</p>;
  }
  return (
    <ol className="flex flex-col">
      {items.map((item) => (
        <li
          key={item.id}
          className="relative flex min-w-0 gap-3 border-l pb-4 pl-4 last:pb-0"
        >
          <span className="absolute -left-2 top-0.5 flex size-4 items-center justify-center rounded-full bg-background">
            <FeedIcon item={item} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs tabular-nums text-muted-foreground">
              {item.timeLabel}
              {item.open && (
                <span className="ml-2 font-medium text-destructive">
                  Abierto
                </span>
              )}
            </p>
            <p className="text-sm font-medium">
              <span className="sr-only">{SEVERITY_LABEL[item.severity]}: </span>
              {item.title}
            </p>
            {item.detail && (
              <p className="break-words text-sm text-muted-foreground">
                {item.detail}
              </p>
            )}
            {(item.resolvedLabel || (showNightLink && item.nightHref)) && (
              <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                {item.resolvedLabel && <span>{item.resolvedLabel}</span>}
                {showNightLink && item.nightHref && (
                  <Link
                    href={item.nightHref}
                    className="underline-offset-4 hover:underline"
                  >
                    Ver la noche
                  </Link>
                )}
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
