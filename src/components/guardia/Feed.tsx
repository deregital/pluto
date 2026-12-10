import { CircleCheck, Info, Siren, TriangleAlert } from "lucide-react";
import Link from "next/link";

import { cn } from "@/lib/utils";
import type { FeedItem } from "@/server/services/guardia/alerts";

function FeedIcon({ item }: { item: FeedItem }) {
  if (item.kind === "alert" && !item.open) {
    return (
      <CircleCheck
        className="size-4 text-muted-foreground"
        aria-label="Resuelto"
      />
    );
  }
  if (item.severity === "critical") {
    return <Siren className="size-4 text-destructive" aria-label="Urgente" />;
  }
  if (item.severity === "warning") {
    return (
      <TriangleAlert className="size-4 text-amber-600 dark:text-amber-400" aria-label="Atención" />
    );
  }
  return <Info className="size-4 text-muted-foreground" aria-hidden />;
}

function Title({ item, link }: { item: FeedItem; link: boolean }) {
  return link && item.nightHref ? (
    <Link href={item.nightHref} className="underline-offset-4 hover:underline">
      {item.title}
    </Link>
  ) : (
    <>{item.title}</>
  );
}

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
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium">
          <Title item={item} link={showNightLink} />
        </p>
        <p className="break-words text-muted-foreground">
          {item.detail && <>{item.detail} </>}
          <span className="whitespace-nowrap">Desde las {item.timeLabel}.</span>
        </p>
      </div>
    </li>
  );
}

/** Lo que fue pasando, de lo más nuevo a lo más viejo. */
export function Timeline({
  items,
  showNightLink = true,
}: {
  items: FeedItem[];
  showNightLink?: boolean;
}) {
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">Nada por ahora.</p>;
  }
  return (
    <ol className="flex flex-col gap-3 text-sm">
      {items.map((item) => (
        <li key={item.id} className="flex min-w-0 gap-2">
          <span className="w-10 shrink-0 tabular-nums text-muted-foreground">
            {item.timeLabel}
          </span>
          <span className="mt-0.5 shrink-0">
            <FeedIcon item={item} />
          </span>
          <div className="min-w-0 flex-1">
            <p className={cn(item.kind === "alert" && "font-medium")}>
              <Title item={item} link={showNightLink} />
            </p>
            {(item.detail || item.resolvedLabel) && (
              <p className="break-words text-muted-foreground">
                {item.detail}
                {item.resolvedLabel && (
                  <>
                    {item.detail && " "}
                    {item.resolvedLabel}.
                  </>
                )}
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
