import { CalendarDays, type LucideIcon, Radar, Server } from "lucide-react";

/**
 * Las secciones de Pluto: el menú de inicio y la barra de arriba salen de
 * esta lista. Una sección nueva se suma acá.
 */
export type Section = {
  href: string;
  /** El nombre corto, para la barra. */
  label: string;
  title: string;
  description: string;
  icon: LucideIcon;
};

export const SECTIONS: Section[] = [
  {
    href: "/guardia",
    label: "Guardia",
    title: "Guardia virtual",
    description:
      "Las noches de hoy en vivo: quién entra, cómo viene contra otras noches y los avisos de la puerta.",
    icon: Radar,
  },
  {
    href: "/calendario",
    label: "Calendario",
    title: "Calendario de eventos",
    description:
      "Todas las noches de todas las productoras, por mes o fin de semana, con sus entradas y lo recaudado.",
    icon: CalendarDays,
  },
  {
    href: "/instancias",
    label: "Instancias",
    title: "Administración de instancias",
    description:
      "Crear, editar y redeployar instancias, sus dominios y favicons, y marcar las de prueba.",
    icon: Server,
  },
];
