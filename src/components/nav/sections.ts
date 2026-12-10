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
    description: "Los eventos de hoy, en vivo.",
    icon: Radar,
  },
  {
    href: "/calendario",
    label: "Calendario",
    title: "Calendario de eventos",
    description: "Todos los eventos de todas las productoras.",
    icon: CalendarDays,
  },
  {
    href: "/instancias",
    label: "Instancias",
    title: "Administración de instancias",
    description: "Crear, editar y redeployar.",
    icon: Server,
  },
];
