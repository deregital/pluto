"use client";

import { Loader2 } from "lucide-react";
import { useLinkStatus } from "next/link";

/**
 * Va adentro de un `<Link>`: mientras carga la página a la que lleva, muestra
 * una ruedita en lugar del ícono (o del texto, si no hay ícono).
 */
export default function LinkPending({
  children,
}: {
  children: React.ReactNode;
}) {
  const { pending } = useLinkStatus();
  return pending ? (
    <Loader2 className="size-4 shrink-0 animate-spin" aria-label="Cargando" />
  ) : (
    <>{children}</>
  );
}
