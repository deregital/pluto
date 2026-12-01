import {
  type NightHighlights,
  type NightProjection,
  paceVerdict,
} from "@/lib/night-record";
import { formatDuration, formatTime } from "@/lib/time";

const numberFormat = new Intl.NumberFormat("es-AR");
export const formatNumber = (value: number) => numberFormat.format(value);

const currencyFormat = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 0,
});
export const formatMoney = (value: number) => currencyFormat.format(value);

/** La proyección, ya en palabras. */
export type ProjectionView = {
  /** "1.250 a 1.400". */
  rangeLabel: string;
  verdict: "better" | "usual" | "slower" | null;
  /** "+6 pts" contra otras noches a la misma altura. */
  deltaLabel: string | null;
  /** "00:58 a 01:10", sólo si todavía no pasó. */
  halfInsideLabel: string | null;
  lastEntriesLabel: string | null;
  basis: number;
};

function between(range: { from: Date; to: Date } | null) {
  if (!range) return null;
  const from = formatTime(range.from);
  const to = formatTime(range.to);
  return from === to ? from : `${from} a ${to}`;
}

export function describeProjection(
  projection: NightProjection,
): ProjectionView {
  const { expected, pace } = projection;
  const points = pace ? Math.round(pace.delta * 100) : null;
  return {
    rangeLabel:
      expected.low === expected.high
        ? formatNumber(expected.mid)
        : `${formatNumber(expected.low)} a ${formatNumber(expected.high)}`,
    verdict: pace ? paceVerdict(pace.delta) : null,
    deltaLabel:
      points === null || points === 0
        ? null
        : `${points > 0 ? "+" : "−"}${Math.abs(points)} pts`,
    halfInsideLabel: between(projection.halfInside),
    lastEntriesLabel: between(projection.lastEntries),
    basis: projection.basis,
  };
}

export type HighlightsView = {
  openedLabel: string | null;
  peak15Entries: number | null;
  /** "00:40". */
  peak15From: string | null;
  /** "00:44 (46 min después de abrir)". */
  halfInsideLabel: string | null;
};

export function describeHighlights(
  highlights: NightHighlights,
): HighlightsView {
  const peak = highlights.peak15?.entries ? highlights.peak15 : null;
  return {
    openedLabel: highlights.openedAt ? formatTime(highlights.openedAt) : null,
    peak15Entries: peak?.entries ?? null,
    peak15From: peak ? formatTime(peak.startsAt) : null,
    halfInsideLabel: highlights.halfInsideAt
      ? `${formatTime(highlights.halfInsideAt)}${highlights.halfInsideAfter !== null ? ` (${formatDuration(highlights.halfInsideAfter)} después de abrir)` : ""}`
      : null,
  };
}
