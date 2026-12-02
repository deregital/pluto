import { hslToHex } from "@/lib/utils";

/** Gris para una instancia sin hue (o fuera de Vercel, en desarrollo). */
export const NEUTRAL_COLOR = "#8a94a6";

/**
 * El color de una instancia en Pluto: su `NEXT_PUBLIC_HUE`, igual que el
 * borde de su tarjeta en Instancias.
 */
export function instanceColor(hue: number | string | null | undefined) {
  const value = typeof hue === "string" ? Number.parseInt(hue, 10) : hue;
  return value === null || value === undefined || !Number.isFinite(value)
    ? NEUTRAL_COLOR
    : hslToHex(value, 100, 60);
}
