const numberFormat = new Intl.NumberFormat("es-AR");
const n = (value: number) => numberFormat.format(value);

export type AttendanceRow = {
  key: string;
  label: string;
  valid: number;
  entered: number;
  href?: string;
};

/**
 * De las entradas de cada fila, cuántas pasaron la puerta: la barra entera son
 * las entradas y la parte de color, las que entraron. Los números van siempre
 * escritos al lado.
 */
export default function AttendanceBars({
  rows,
  limit,
}: {
  rows: AttendanceRow[];
  limit?: number;
}) {
  const max = Math.max(1, ...rows.map((row) => row.valid));
  const shown = limit ? rows.slice(0, limit) : rows;

  return (
    <ul className="flex flex-col gap-3">
      {shown.map((row) => {
        const percent =
          row.valid > 0 ? Math.round((row.entered / row.valid) * 100) : 0;
        const label = row.href ? (
          <a
            href={row.href}
            target="_blank"
            rel="noreferrer"
            className="truncate underline-offset-4 hover:underline"
            title={row.label}
          >
            {row.label}
          </a>
        ) : (
          <span className="truncate" title={row.label}>
            {row.label}
          </span>
        );
        return (
          <li key={row.key} className="min-w-0">
            <div className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
              {label}
              <span className="shrink-0 tabular-nums">
                {n(row.entered)}
                <span className="text-muted-foreground">
                  {" "}
                  de {n(row.valid)} · {percent} %
                </span>
              </span>
            </div>
            <div
              className="mt-1 h-2 rounded-full"
              style={{
                width: `${Math.max(2, (row.valid / max) * 100)}%`,
                backgroundColor: "var(--viz-track)",
              }}
              role="img"
              aria-label={`${row.label}: entraron ${n(row.entered)} de ${n(row.valid)}`}
            >
              <div
                className="h-full rounded-full"
                style={{
                  width: `${row.valid > 0 ? Math.min(100, (row.entered / row.valid) * 100) : 0}%`,
                  backgroundColor: "var(--viz-series)",
                }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
