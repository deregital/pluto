"use client";

import { useState } from "react";

import ChartTooltip from "@/components/charts/ChartTooltip";
import { useElementWidth } from "@/components/charts/useElementWidth";

const numberFormat = new Intl.NumberFormat("es-AR");
const n = (value: number) => numberFormat.format(value);

type Bucket = { label: string; entries: number; inside: number };

const MARGIN = { left: 44, right: 8 };
const TOP_HEIGHT = 150;
const GAP = 18;
const BARS_HEIGHT = 64;
const AXIS_HEIGHT = 22;
const BAR_GAP = 2;

function niceMax(value: number) {
  if (value <= 5) return 5;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  for (const step of steps) {
    if (value <= step * magnitude) return step * magnitude;
  }
  return 10 * magnitude;
}

/**
 * Cómo fue entrando la gente: arriba, cuántos había adentro; abajo, cuántos
 * pasaron la puerta en cada tramo. Comparten el eje de la hora, cada uno con
 * su escala (no es un gráfico de dos ejes: son dos gráficos alineados).
 */
export default function EntryCurveChart({
  buckets,
  bucketMinutes,
}: {
  buckets: Bucket[];
  bucketMinutes: number;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right);
  const step = plotWidth / Math.max(1, buckets.length);
  const insideMax = niceMax(Math.max(1, ...buckets.map((b) => b.inside)));
  const entriesMax = Math.max(1, ...buckets.map((b) => b.entries));
  const barsTop = TOP_HEIGHT + GAP;
  const height = barsTop + BARS_HEIGHT + AXIS_HEIGHT;

  const x = (index: number) => MARGIN.left + index * step + step / 2;
  const yInside = (value: number) =>
    TOP_HEIGHT - (value / insideMax) * (TOP_HEIGHT - 8);

  const line = buckets
    .map((bucket, index) => `${index === 0 ? "M" : "L"}${x(index)},${yInside(bucket.inside)}`)
    .join(" ");
  const area = buckets.length
    ? `${line} L${x(buckets.length - 1)},${TOP_HEIGHT} L${x(0)},${TOP_HEIGHT} Z`
    : "";
  const ticks = [0, insideMax / 2, insideMax];
  const labelEvery = Math.max(1, Math.ceil(buckets.length / Math.max(2, Math.floor(plotWidth / 56))));
  const barWidth = Math.max(1, step - BAR_GAP);
  const hovered = hover !== null ? buckets[hover] : null;

  function onPointer(event: React.PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const index = Math.floor((event.clientX - bounds.left - MARGIN.left) / step);
    setHover(index >= 0 && index < buckets.length ? index : null);
  }

  return (
    <div ref={ref} className="relative w-full">
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`Personas adentro y que entraron cada ${bucketMinutes} minutos`}
        onPointerMove={onPointer}
        onPointerLeave={() => setHover(null)}
        className="block touch-pan-y"
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={MARGIN.left}
              x2={width - MARGIN.right}
              y1={yInside(tick)}
              y2={yInside(tick)}
              stroke="var(--viz-grid)"
            />
            <text
              x={MARGIN.left - 6}
              y={yInside(tick)}
              dy="0.32em"
              textAnchor="end"
              fontSize={11}
              fill="var(--viz-axis)"
            >
              {n(Math.round(tick))}
            </text>
          </g>
        ))}
        <path d={area} fill="var(--viz-series)" fillOpacity={0.12} />
        <path
          d={line}
          fill="none"
          stroke="var(--viz-series)"
          strokeWidth={2}
          strokeLinejoin="round"
        />

        <line
          x1={MARGIN.left}
          x2={width - MARGIN.right}
          y1={barsTop + BARS_HEIGHT - 0.5}
          y2={barsTop + BARS_HEIGHT - 0.5}
          stroke="var(--viz-grid)"
        />
        <text
          x={MARGIN.left - 6}
          y={barsTop + 6}
          textAnchor="end"
          fontSize={11}
          fill="var(--viz-axis)"
        >
          {n(entriesMax)}
        </text>
        {buckets.map((bucket, index) => {
          const barHeight =
            bucket.entries === 0
              ? 0
              : Math.max(2, (bucket.entries / entriesMax) * (BARS_HEIGHT - 4));
          return barHeight > 0 ? (
            <rect
              key={index}
              x={MARGIN.left + index * step + BAR_GAP / 2}
              y={barsTop + BARS_HEIGHT - barHeight}
              width={barWidth}
              height={barHeight}
              rx={Math.min(2, barWidth / 2)}
              fill="var(--viz-series)"
              fillOpacity={hover === null || hover === index ? 0.85 : 0.45}
            />
          ) : null;
        })}

        {buckets.map((bucket, index) =>
          index % labelEvery === 0 ? (
            <text
              key={index}
              x={x(index)}
              y={height - 6}
              textAnchor="middle"
              fontSize={11}
              fill="var(--viz-axis)"
            >
              {bucket.label}
            </text>
          ) : null,
        )}

        {hovered && hover !== null && (
          <g pointerEvents="none">
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1={0}
              y2={barsTop + BARS_HEIGHT}
              stroke="var(--viz-axis)"
              strokeDasharray="3 3"
            />
            <circle
              cx={x(hover)}
              cy={yInside(hovered.inside)}
              r={4.5}
              fill="var(--viz-series)"
              stroke="var(--background)"
              strokeWidth={2}
            />
          </g>
        )}
      </svg>
      <p className="pointer-events-none absolute left-11 top-0 text-xs text-muted-foreground">
        Adentro
      </p>
      <p
        className="pointer-events-none absolute left-11 text-xs text-muted-foreground"
        style={{ top: barsTop - 14 }}
      >
        Entraron cada {bucketMinutes} min
      </p>
      {hovered && hover !== null && (
        <ChartTooltip x={x(hover)} width={width}>
          <p className="font-medium">Desde las {hovered.label}</p>
          <p>
            <span className="tabular-nums">{n(hovered.entries)}</span> entraron
          </p>
          <p>
            <span className="tabular-nums">{n(hovered.inside)}</span> adentro
          </p>
        </ChartTooltip>
      )}
    </div>
  );
}
