"use client";

import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { THEME_STORAGE_KEY, type Theme } from "@/lib/theme";

const SYSTEM_DARK = "(prefers-color-scheme: dark)";
const listeners = new Set<() => void>();

function storedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY);
    return value === "dark" || value === "light" ? value : null;
  } catch {
    return null;
  }
}

function isDark() {
  return document.documentElement.classList.contains("dark");
}

function apply(dark: boolean) {
  document.documentElement.classList.toggle("dark", dark);
  listeners.forEach((listener) => listener());
}

/** Lo guardado manda; sin nada guardado, el sistema. */
function sync() {
  apply((storedTheme() ?? (matchMedia(SYSTEM_DARK).matches ? "dark" : "light")) === "dark");
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const media = matchMedia(SYSTEM_DARK);
  // Otra pestaña cambió el modo, o el sistema pasó a oscuro.
  window.addEventListener("storage", sync);
  media.addEventListener("change", sync);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", sync);
    media.removeEventListener("change", sync);
  };
}

function setTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Sin almacenamiento (modo privado): vale igual para esta visita.
  }
  apply(theme === "dark");
}

/** El botón del modo nocturno, en la barra. */
export default function ThemeToggle() {
  const dark = useSyncExternalStore(subscribe, isDark, () => false);
  const label = dark ? "Pasar a modo claro" : "Pasar a modo nocturno";

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      onClick={() => setTheme(dark ? "light" : "dark")}
    >
      {/* El ícono sale de la clase del <html>, así no parpadea al hidratar. */}
      <Moon className="dark:hidden" aria-hidden />
      <Sun className="hidden dark:block" aria-hidden />
    </Button>
  );
}
