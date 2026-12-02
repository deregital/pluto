import { nightDayOf } from "@/lib/nights";

/**
 * Horas y fechas siempre en la hora de Argentina, calcule quien calcule: en
 * Vercel el servidor está en UTC y el navegador puede estar en cualquier lado.
 */
export const TIME_ZONE = "America/Argentina/Buenos_Aires";

const timeFormat = new Intl.DateTimeFormat("es-AR", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const clockFormat = new Intl.DateTimeFormat("es-AR", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const dayParts = new Intl.DateTimeFormat("es-AR", {
  timeZone: TIME_ZONE,
  weekday: "short",
  day: "numeric",
  month: "numeric",
});
const longDayFormat = new Intl.DateTimeFormat("es-AR", {
  timeZone: TIME_ZONE,
  weekday: "long",
  day: "numeric",
  month: "long",
});
const isoDateParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** "23:45". */
export function formatTime(date: Date) {
  return timeFormat.format(date);
}

/** "23:45:10". */
export function formatClock(date: Date) {
  return clockFormat.format(date);
}

/** "vie 27/11". */
export function formatDay(date: Date) {
  const parts = Object.fromEntries(
    dayParts.formatToParts(date).map((part) => [part.type, part.value]),
  );
  return `${parts.weekday} ${parts.day}/${parts.month}`;
}

/** "viernes 27 de noviembre". */
export function formatLongDay(date: Date) {
  return longDayFormat.format(date);
}

/** "2026-11-27": el día en Argentina. */
export function isoDate(date: Date) {
  return isoDateParts.format(date);
}

/** El día de la noche ("2026-11-27"): lo que empieza de madrugada es de la anterior. */
export function nightDateKey(startsAt: Date) {
  return isoDate(nightDayOf(startsAt));
}

/** "2026-11-27" → el mediodía de ese día en Argentina, para mostrarlo. */
export function nightDateToDate(nightDate: string) {
  return new Date(`${nightDate}T12:00:00-03:00`);
}

/** "vie 27/11" a partir de "2026-11-27". */
export function formatNightDate(nightDate: string) {
  return formatDay(nightDateToDate(nightDate));
}

export function formatAgo(date: Date | null, now: Date) {
  if (!date) return "nunca";
  const minutes = Math.max(
    0,
    Math.round((now.getTime() - date.getTime()) / 60_000),
  );
  if (minutes < 1) return "recién";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return `hace ${Math.floor(hours / 24)} días`;
  return `hace ${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

export function formatIn(date: Date, now: Date) {
  const minutes = Math.max(
    0,
    Math.round((date.getTime() - now.getTime()) / 60_000),
  );
  if (minutes < 60) return `en ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `en ${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

/** "1 h 5 min", "45 min". */
export function formatDuration(minutes: number) {
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60) return `${rounded} min`;
  const hours = Math.floor(rounded / 60);
  return `${hours} h${rounded % 60 ? ` ${rounded % 60} min` : ""}`;
}
