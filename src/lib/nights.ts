/**
 * Cómo se reparte una noche en el calendario. Las fiestas cruzan la
 * medianoche: lo que empieza antes de las 6 de la mañana es de la noche
 * anterior.
 */
export const NIGHT_DAY_STARTS_AT_HOUR = 6;

/**
 * Una noche dura como mucho esto. Un fin más lejano casi siempre es una
 * fecha mal cargada (termina en enero en vez de diciembre), y no puede dejar
 * la noche "En curso" ni repetida durante semanas.
 */
export const MAX_NIGHT_HOURS = 24;

const HOUR_MS = 3_600_000;

/** El día al que pertenece la noche (en la zona horaria de quien lo calcula). */
export function nightDayOf(startsAt: Date) {
  return new Date(startsAt.getTime() - NIGHT_DAY_STARTS_AT_HOUR * HOUR_MS);
}

/** El fin de la noche, como mucho MAX_NIGHT_HOURS después de que empieza. */
export function nightEnd(startsAt: Date, endsAt: Date) {
  return new Date(
    Math.min(endsAt.getTime(), startsAt.getTime() + MAX_NIGHT_HOURS * HOUR_MS),
  );
}

/** Si el fin cargado está más lejos de lo que dura una noche. */
export function hasSuspiciousEnd(startsAt: Date, endsAt: Date) {
  return endsAt.getTime() - startsAt.getTime() > MAX_NIGHT_HOURS * HOUR_MS;
}
