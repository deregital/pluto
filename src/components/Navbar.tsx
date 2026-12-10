import { Eclipse, LogOut } from "lucide-react";
import Link from "next/link";

import { signOutAction } from "@/app/actions/auth";
import NavLinks from "@/components/nav/NavLinks";
import ThemeToggle from "@/components/ThemeToggle";
import { Button } from "@/components/ui/button";
import { auth } from "@/server/auth";

export default async function Navbar() {
  const session = await auth();

  return (
    <header className="fixed top-0 left-0 z-10 flex h-16 w-full items-center justify-between gap-2 border-b bg-background px-3 shadow sm:px-8">
      <div className="flex min-w-0 items-center gap-2 sm:gap-6">
        <Link
          href="/"
          aria-label="Pluto, ir al inicio"
          className="flex shrink-0 items-center gap-2 rounded-md text-2xl font-bold tracking-tight"
        >
          <Eclipse aria-hidden />
          <span>Pluto</span>
        </Link>
        {session && <NavLinks />}
      </div>
      <div className="flex shrink-0 items-center gap-2 sm:gap-4">
        {session && (
          <p className="hidden max-w-48 truncate text-sm lg:block">
            {session.user?.name}
          </p>
        )}
        <ThemeToggle />
        {session && (
          <form action={signOutAction}>
            <Button type="submit" variant="outline" size="sm" title="Salir">
              <LogOut aria-hidden />
              <span className="sr-only sm:not-sr-only">Salir</span>
            </Button>
          </form>
        )}
      </div>
    </header>
  );
}
