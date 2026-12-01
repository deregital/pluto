/**
 * Un color por instalación, para reconocerla de un vistazo en el calendario y
 * en la guardia. Son los ocho colores de series de la paleta validada (se
 * distinguen con daltonismo), en un orden fijo: a cada instalación nueva le
 * toca el primero que menos se usa. Siempre van con el nombre al lado.
 */
export const INSTANCE_COLORS = [
  { id: "blue", label: "Azul", hex: "#257de0" },
  { id: "orange", label: "Naranja", hex: "#f47230" },
  { id: "aqua", label: "Turquesa", hex: "#00b894" },
  { id: "yellow", label: "Amarillo", hex: "#f2a600" },
  { id: "magenta", label: "Rosa", hex: "#ee7fac" },
  { id: "green", label: "Verde", hex: "#008a17" },
  { id: "violet", label: "Violeta", hex: "#6a4ce2" },
  { id: "red", label: "Rojo", hex: "#ec4647" },
] as const;

export type InstanceColorId = (typeof INSTANCE_COLORS)[number]["id"];

/** Gris para lo que no tiene color (por ejemplo, sin base configurada). */
export const NEUTRAL_COLOR = "#8a94a6";

export function isInstanceColor(value: unknown): value is InstanceColorId {
  return INSTANCE_COLORS.some((color) => color.id === value);
}

export function colorHex(id: string | null | undefined) {
  return INSTANCE_COLORS.find((color) => color.id === id)?.hex ?? NEUTRAL_COLOR;
}

/**
 * Les da color a las que no tienen: el que menos se usa, en el orden de la
 * paleta. Las que ya tienen no cambian, así nadie cambia de color de un día
 * para el otro.
 */
export function assignColors(
  ids: string[],
  current: Map<string, string | null>,
): Map<string, InstanceColorId> {
  const result = new Map<string, InstanceColorId>();
  const uses = new Map<InstanceColorId, number>(
    INSTANCE_COLORS.map((color) => [color.id, 0]),
  );
  for (const id of ids) {
    const color = current.get(id);
    if (isInstanceColor(color)) {
      result.set(id, color);
      uses.set(color, (uses.get(color) ?? 0) + 1);
    }
  }
  for (const id of ids) {
    if (result.has(id)) continue;
    const [color] = [...uses.entries()].sort((a, b) => a[1] - b[1])[0];
    result.set(id, color);
    uses.set(color, (uses.get(color) ?? 0) + 1);
  }
  return result;
}
