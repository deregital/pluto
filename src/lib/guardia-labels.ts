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

export const formatPercent = (value: number) => `${Math.round(value * 100)} %`;

/** Lo que el tablero muestra de la proyección, ya en palabras. */
export type ProjectionView = {
  /** "1.250 a 1.400". */
  rangeLabel: string;
  /** "1.320". */
  midLabel: string;
  /** "51 % a 65 % en otras noches". */
  attendanceLabel: string;
  verdict: "better" | "usual" | "slower" | null;
  /** "+6 puntos que otras noches a esta hora". */
  paceLabel: string | null;
  /** "Según 8 noches anteriores". */
  basisLabel: string;
  /** "Entre 00:58 y 01:10". */
  halfInsideLabel: string | null;
  /** "Entre 02:30 y 02:50". */
  lastEntriesLabel: string | null;
  rhythmAbove: boolean;
};

function between(range: { from: Date; to: Date } | null) {
  if (!range) return null;
  const from = formatTime(range.from);
  const to = formatTime(range.to);
  return from === to ? `A las ${from}` : `Entre las ${from} y las ${to}`;
}

export function describeProjection(
  projection: NightProjection,
): ProjectionView {
  const { expected, attendance, pace } = projection;
  const low = formatPercent(attendance.low);
  const high = formatPercent(attendance.high);
  const points = pace ? Math.round(pace.delta * 100) : null;
  return {
    rangeLabel:
      expected.low === expected.high
        ? formatNumber(expected.mid)
        : `${formatNumber(expected.low)} a ${formatNumber(expected.high)}`,
    midLabel: formatNumber(expected.mid),
    attendanceLabel:
      low === high
        ? `${low} en otras noches`
        : `${low} a ${high} en otras noches`,
    verdict: pace ? paceVerdict(pace.delta) : null,
    paceLabel:
      pace && points !== null
        ? points === 0
          ? `Igual que otras noches a ${formatDuration(pace.minutesOpen)} de abrir`
          : `${points > 0 ? "+" : "−"}${Math.abs(points)} puntos contra otras noches a ${formatDuration(pace.minutesOpen)} de abrir`
        : null,
    basisLabel:
      projection.basis === 1
        ? "Según 1 noche anterior"
        : `Según ${projection.basis} noches anteriores`,
    halfInsideLabel: between(projection.halfInside),
    lastEntriesLabel: between(projection.lastEntries),
    rhythmAbove: projection.rhythmAbove,
  };
}

export type HighlightsView = {
  openedLabel: string | null;
  peak15Entries: number | null;
  /** "00:40". */
  peak15From: string | null;
  peak15Label: string | null;
  busiestMinuteLabel: string | null;
  halfInsideLabel: string | null;
};

export function describeHighlights(
  highlights: NightHighlights,
): HighlightsView {
  return {
    openedLabel: highlights.openedAt ? formatTime(highlights.openedAt) : null,
    peak15Entries: highlights.peak15?.entries || null,
    peak15From: highlights.peak15?.entries
      ? formatTime(highlights.peak15.startsAt)
      : null,
    peak15Label:
      highlights.peak15 && highlights.peak15.entries > 0
        ? `${formatNumber(highlights.peak15.entries)} desde las ${formatTime(highlights.peak15.startsAt)}`
        : null,
    busiestMinuteLabel:
      highlights.busiestMinute && highlights.busiestMinute.entries > 0
        ? `${formatNumber(highlights.busiestMinute.entries)} a las ${formatTime(highlights.busiestMinute.at)}`
        : null,
    halfInsideLabel: highlights.halfInsideAt
      ? `${formatTime(highlights.halfInsideAt)}${highlights.halfInsideAfter !== null ? ` (${formatDuration(highlights.halfInsideAfter)} después de abrir)` : ""}`
      : null,
  };
}
