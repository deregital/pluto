"use client";

const TOOLTIP_WIDTH = 176;

/**
 * El cartelito del valor que se señala. Se queda adentro del gráfico: cerca
 * del borde derecho se pasa al otro lado de la línea.
 */
export default function ChartTooltip({
  x,
  width,
  children,
}: {
  x: number;
  width: number;
  children: React.ReactNode;
}) {
  const right = x + 12;
  const left =
    right + TOOLTIP_WIDTH <= width
      ? right
      : Math.max(0, x - 12 - TOOLTIP_WIDTH);
  return (
    <div
      role="status"
      className="pointer-events-none absolute top-0 z-10 w-44 rounded-md border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-md"
      style={{ left }}
    >
      {children}
    </div>
  );
}
