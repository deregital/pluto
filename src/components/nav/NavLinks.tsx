"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import LinkPending from "@/components/LinkPending";
import { SECTIONS } from "@/components/nav/sections";
import { cn } from "@/lib/utils";

/** Los links de la barra: en el celular sólo el ícono, con su nombre para el lector. */
export default function NavLinks() {
  const pathname = usePathname();

  return (
    <nav aria-label="Secciones" className="flex min-w-0 items-center gap-1">
      {SECTIONS.map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            title={label}
            className={cn(
              "flex h-9 items-center gap-2 rounded-md px-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:px-3",
              active && "bg-secondary text-foreground",
            )}
          >
            <LinkPending>
              <Icon className="size-4 shrink-0" aria-hidden />
            </LinkPending>
            <span className="sr-only md:not-sr-only">{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
