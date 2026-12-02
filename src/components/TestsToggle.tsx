"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";

import { Switch } from "@/components/ui/switch";

/** "Pruebas": muestra u oculta las instancias de prueba (queda en la URL). */
export default function TestsToggle({ checked }: { checked: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  function toggle(next: boolean) {
    const params = new URLSearchParams(searchParams);
    if (next) params.set("pruebas", "1");
    else params.delete("pruebas");
    const query = params.toString();
    startTransition(() =>
      router.replace(query ? `${pathname}?${query}` : pathname, {
        scroll: false,
      }),
    );
  }

  return (
    <Switch
      checked={checked}
      onCheckedChange={toggle}
      label="Pruebas"
      pending={pending}
      title="Mostrar las instancias de prueba"
    />
  );
}
