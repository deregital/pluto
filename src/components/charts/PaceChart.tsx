"use client";

import { useState } from "react";

import ChartTooltip from "@/components/charts/ChartTooltip";
import { useElementWidth } from "@/components/charts/useElementWidth";

type Series = {
  key: string;
  label: string;
  today: boolean;
  points: { minutes: number; share: number }[];
};

const MARGIN = { left: 40, right: 12, top: 10, bottom: 24 };
const HEIGHT = 200;

function duration(minutes: number) {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h${minutes % 60 ? ` ${minutes % 60}` : ""}`;
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Ritmo de entrada comparado: qué porcentaje de las entradas ya estaba
 * adentro a cada altura de la noche, contado desde que abrió la puerta. Esta
 * noche va en color; las anteriores, en gris de fondo.
 */
export default function PaceChart({ series }: { series: Series[] }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const today = series.find((item) => item.today) ?? null;
  const others = series.filter((item) => !item.today);
  const maxMinutes = Math.max(
    60,
    ...series.flatMap((item) => item.points.map((point) => point.minutes)),
  );
  const maxShare = Math.min(
    1,
    Math.max(
      0.2,
      Math.ceil(
        Math.max(...series.flatMap((item) => item.points.map((p) => p.share))) *
          10,
      ) / 10,
    ),
  );

  const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right);
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const x = (minutes: number) => MARGIN.left + (minutes / maxMinutes) * plotWidth;
  const y = (share: number) => MARGIN.top + plotHeight - (share / maxShare) * plotHeight;
  const path = (points: Series["points"]) =>
    points
      .map((point, index) => `${index === 0 ? "M" : "L"}${x(point.minutes)},${y(point.share)}`)
      .join(" ");

  const yTicks = [0, maxShare / 2, maxShare];
  const hourStep = maxMinutes > 240 ? 120 : 60;
  const xTicks = Array.from(
    { length: Math.floor(maxMinutes / hourStep) + 1 },
    (_, index) => index * hourStep,
  );

  const at = (item: Series | null, minutes: number) =>
    item?.points.find((point) => point.minutes === minutes)?.share ?? null;
  const othersAt = (minutes: number) =>
    median(
      others
        .map((item) => at(item, minutes))
        .filter((value): value is number => value !== null),
    );

  function onPointer(event: React.PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const minutes =
      ((event.clientX - bounds.left - MARGIN.left) / plotWidth) * maxMinutes;
    if (minutes < 0 || minutes > maxMinutes) return setHover(null);
    setHover(Math.round(minutes / 5) * 5);
  }

  const todayAt = hover !== null ? at(today, hover) : null;
  const othersValue = hover !== null ? othersAt(hover) : null;

  return (
    <div ref={ref} className="relative w-full">
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label="Porcentaje de las entradas adentro según los minutos desde que abrió la puerta, este evento y los anteriores"
        onPointerMove={onPointer}
        onPointerLeave={() => setHover(null)}
        className="block touch-pan-y"
      >
        {yTicks.map((tick) => (
          <g key={tick}>
            <line
              x1={MARGIN.left}
              x2={width - MARGIN.right}
              y1={y(tick)}
              y2={y(tick)}
              stroke="var(--viz-grid)"
            />
            <text
              x={MARGIN.left - 6}
              y={y(tick)}
              dy="0.32em"
              textAnchor="end"
              fontSize={11}
              fill="var(--viz-axis)"
            >
              {Math.round(tick * 100)} %
            </text>
          </g>
        ))}
        {xTicks.map((tick) => (
          <text
            key={tick}
            x={x(tick)}
            y={HEIGHT - 6}
            textAnchor={tick === 0 ? "start" : "middle"}
            fontSize={11}
            fill="var(--viz-axis)"
          >
            {tick === 0 ? "Abre" : `+${duration(tick)}`}
          </text>
        ))}
        {others.map((item) => (
          <path
            key={item.key}
            d={path(item.points)}
            fill="none"
            stroke="var(--viz-reference)"
            strokeWidth={1.5}
            strokeLinejoin="round"
          />
        ))}
        {today && (
          <path
            d={path(today.points)}
            fill="none"
            stroke="var(--viz-series)"
            strokeWidth={2.5}
            strokeLinejoin="round"
          />
        )}
        {hover !== null && (
          <g pointerEvents="none">
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1={MARGIN.top}
              y2={MARGIN.top + plotHeight}
              stroke="var(--viz-axis)"
              strokeDasharray="3 3"
            />
            {todayAt !== null && (
              <circle
                cx={x(hover)}
                cy={y(todayAt)}
                r={4.5}
                fill="var(--viz-series)"
                stroke="var(--background)"
                strokeWidth={2}
              />
            )}
          </g>
        )}
      </svg>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="h-0.5 w-4 rounded-full"
            style={{ backgroundColor: "var(--viz-series)" }}
          />
          Este evento
        </li>
        {others.length > 0 && (
          <li className="flex items-center gap-1.5">
            <span
              aria-hidden
              className="h-0.5 w-4 rounded-full"
              style={{ backgroundColor: "var(--viz-reference)" }}
            />
            {others.length === 1
              ? "El evento anterior"
              : `Los ${others.length} eventos anteriores`}
          </li>
        )}
      </ul>
      {hover !== null && (todayAt !== null || othersValue !== null) && (
        <ChartTooltip x={x(hover)} width={width}>
          <p className="font-medium">
            {hover === 0 ? "Al abrir" : `A ${duration(hover)} de abrir`}
          </p>
          {todayAt !== null && (
            <p>
              Este evento:{" "}
              <span className="tabular-nums">{Math.round(todayAt * 100)} %</span>
            </p>
          )}
          {othersValue !== null && (
            <p>
              Otros eventos:{" "}
              <span className="tabular-nums">
                {Math.round(othersValue * 100)} %
              </span>
            </p>
          )}
        </ChartTooltip>
      )}
    </div>
  );
}
