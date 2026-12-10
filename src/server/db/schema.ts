import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type { NightRecord } from "@/lib/night-record";

/**
 * Base propia de Pluto para la guardia. Guarda lo que Pluto lee de cada
 * instalación (la agenda), el resumen de cada noche, los avisos de la guardia
 * y qué instalaciones son de prueba. Nunca datos
 * personales de compradores: las instalaciones sólo le devuelven totales.
 */

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" });

/** Un proyecto de Vercel que corre Planeta Nocturno. */
export const instances = pgTable("instances", {
  /** Id del proyecto de Vercel (o la URL, con PLUTO_CALENDAR_INSTANCE_URLS). */
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** Por dónde se le pregunta: el dominio raíz en las multi-tenant. */
  baseUrl: text("base_url").notNull(),
  mode: text("mode", { enum: ["single", "multi"] }),
  commitSha: text("commit_sha"),
  commitRef: text("commit_ref"),
  deploymentId: text("deployment_id"),
  lastSyncedAt: timestamptz("last_synced_at"),
  lastError: text("last_error"),
  lastErrorAt: timestamptz("last_error_at"),
  /** La última vez que se leyeron sus noches anteriores (el historial). */
  historySyncedAt: timestamptz("history_synced_at"),
  /** Su `NEXT_PUBLIC_HUE` en Vercel: el color con que se la reconoce en Pluto. */
  hue: integer("hue"),
  createdAt: timestamptz("created_at").defaultNow().notNull(),
  updatedAt: timestamptz("updated_at").defaultNow().notNull(),
});

/** Una productora de una instalación; `slug` es null en las de una sola. */
export const tenants = pgTable(
  "tenants",
  {
    id: serial("id").primaryKey(),
    instanceId: text("instance_id")
      .notNull()
      .references(() => instances.id, { onDelete: "cascade" }),
    slug: text("slug"),
    name: text("name").notNull(),
    url: text("url").notNull(),
    firstSeenAt: timestamptz("first_seen_at").defaultNow().notNull(),
    lastSeenAt: timestamptz("last_seen_at").defaultNow().notNull(),
  },
  (table) => [
    unique("tenants_instance_slug_unique")
      .on(table.instanceId, table.slug)
      .nullsNotDistinct(),
  ],
);

/** Un evento que Pluto vio en la agenda de una productora. */
export const agendaEvents = pgTable(
  "agenda_events",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** Id del evento en la base de la productora. */
    eventId: uuid("event_id").notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    startsAt: timestamptz("starts_at").notNull(),
    endsAt: timestamptz("ends_at").notNull(),
    locationName: text("location_name"),
    locationAddress: text("location_address"),
    coverImageUrl: text("cover_image_url"),
    /** Publicado en la ticketera; las de invitación nunca lo están. */
    isActive: boolean("is_active").notNull(),
    inviteCondition: text("invite_condition").notNull(),
    firstSeenAt: timestamptz("first_seen_at").defaultNow().notNull(),
    lastSeenAt: timestamptz("last_seen_at").defaultNow().notNull(),
    /**
     * Cuándo dejó de aparecer en la ventana de la agenda: lo borraron o le
     * cambiaron la fecha. Vuelve a null si reaparece.
     */
    goneAt: timestamptz("gone_at"),
  },
  (table) => [
    unique("agenda_events_tenant_event_unique").on(
      table.tenantId,
      table.eventId,
    ),
    index("agenda_events_starts_at_idx").on(table.startsAt),
  ],
);

/**
 * Lo que decidimos nosotros de cada instalación. Va aparte de `instances`
 * porque se puede cargar antes de que la agenda la lea por primera vez.
 */
export const instanceSettings = pgTable("instance_settings", {
  /** El mismo id que `instances.id` (el proyecto de Vercel). */
  instanceId: text("instance_id").primaryKey(),
  /**
   * Ya no se usa (el color sale del hue de la instancia). Se borra en una
   * migración aparte, cuando ningún deploy la lea.
   */
  color: text("color"),
  /** De prueba: no cuenta en los totales y se esconde salvo que se pida. */
  isTest: boolean("is_test").default(false).notNull(),
  updatedAt: timestamptz("updated_at").defaultNow().notNull(),
});

/**
 * Una noche de una productora: sus eventos que empiezan el mismo día. Guarda
 * su último resumen (sólo totales) para comparar con las noches siguientes.
 */
export const nights = pgTable(
  "nights",
  {
    id: serial("id").primaryKey(),
    /** `instancia|productora|aaaa-mm-dd`, la fecha de la noche en Argentina. */
    key: text("key").notNull(),
    instanceId: text("instance_id")
      .notNull()
      .references(() => instances.id, { onDelete: "cascade" }),
    tenantSlug: text("tenant_slug"),
    tenantName: text("tenant_name").notNull(),
    nightDate: text("night_date").notNull(),
    startsAt: timestamptz("starts_at").notNull(),
    endsAt: timestamptz("ends_at").notNull(),
    eventCount: integer("event_count").notNull(),
    record: jsonb("record").$type<NightRecord>().notNull(),
    /** Cuándo quedaron sus números finales; null mientras sigue abierta. */
    closedAt: timestamptz("closed_at"),
    updatedAt: timestamptz("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique("nights_key_unique").on(table.key),
    index("nights_tenant_starts_at_idx").on(
      table.instanceId,
      table.tenantSlug,
      table.startsAt,
    ),
  ],
);

/**
 * Lo que la guardia vio pasar. Un `alert` pide atención y queda abierto
 * mientras dure; un `notice` es un hecho de la noche (un hito, un cambio).
 */
export const guardiaAlerts = pgTable(
  "guardia_alerts",
  {
    id: serial("id").primaryKey(),
    /** Regla y sujeto: hay a lo sumo un aviso abierto por clave. */
    key: text("key").notNull(),
    kind: text("kind", { enum: ["alert", "notice"] }).notNull(),
    rule: text("rule").notNull(),
    severity: text("severity", {
      enum: ["critical", "warning", "info"],
    }).notNull(),
    instanceId: text("instance_id"),
    nightKey: text("night_key"),
    title: text("title").notNull(),
    detail: text("detail"),
    firstSeenAt: timestamptz("first_seen_at").notNull(),
    lastSeenAt: timestamptz("last_seen_at").notNull(),
    resolvedAt: timestamptz("resolved_at"),
  },
  (table) => [
    uniqueIndex("guardia_alerts_open_key")
      .on(table.key)
      .where(sql`${table.kind} = 'alert' and ${table.resolvedAt} is null`),
    uniqueIndex("guardia_alerts_notice_key")
      .on(table.key)
      .where(sql`${table.kind} = 'notice'`),
    index("guardia_alerts_last_seen_idx").on(table.lastSeenAt),
    index("guardia_alerts_night_idx").on(table.nightKey),
  ],
);

/**
 * Lo que la guardia mandó (o intentó mandar) por WhatsApp a Hermes, y las
 * guardias que abrió allá. Con esto el ritmo (los resúmenes, un "sigue" cada
 * 15 minutos), el "resuelto", qué entradas usadas dos veces ya se avisaron y
 * la guardia de cada noche sobreviven entre vueltas, y el id de Hermes queda
 * para que un diagnóstico después pueda responder citando la alerta. Sólo
 * totales y estados, nunca datos de compradores.
 */
export const whatsappMessages = pgTable(
  "whatsapp_messages",
  {
    id: serial("id").primaryKey(),
    /** Destino, tipo y sujeto: cada envío se hace una sola vez. */
    sendKey: text("send_key").notNull(),
    /** `guardia` (el grupo de verdad) o `guardia-test`. */
    destino: text("destino").notNull(),
    kind: text("kind", {
      enum: [
        "pre-apertura",
        "resumen",
        "alerta",
        "sigue",
        "resuelto",
        "escaneo-doble",
        "cierre",
        "guardia",
        "fin-guardia",
      ],
    }).notNull(),
    nightKey: text("night_key"),
    alertId: integer("alert_id").references(() => guardiaAlerts.id, {
      onDelete: "set null",
    }),
    /** El cuerpo tal cual se mandó: un reintento manda exactamente lo mismo. */
    nivel: text("nivel", { enum: ["info", "alerta", "critico"] }),
    titulo: text("titulo"),
    texto: text("texto"),
    /** La guardia de Hermes con la que salió (o la que se cerró). */
    guardiaId: text("guardia_id"),
    respondeA: text("responde_a"),
    /** El id de Hermes: `m_…` de un mensaje, `g_…` de una guardia abierta. */
    hermesId: text("hermes_id"),
    status: text("status", { enum: ["pending", "sent", "failed"] })
      .default("pending")
      .notNull(),
    /** El `codigo` de Hermes (o `sin_respuesta`) del último intento fallido. */
    error: text("error"),
    attempts: integer("attempts").default(1).notNull(),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
    sentAt: timestamptz("sent_at"),
  },
  (table) => [
    unique("whatsapp_messages_send_key_unique").on(table.sendKey),
    index("whatsapp_messages_night_idx").on(table.nightKey),
    index("whatsapp_messages_alert_idx").on(table.alertId),
    index("whatsapp_messages_destino_created_idx").on(
      table.destino,
      table.createdAt,
    ),
  ],
);

export type SyncFailure = { instanceId: string; name: string; error: string };

/**
 * Cada vuelta de la agenda, del historial y de control: para ver si corren y
 * qué falló. También es el turno: la base no deja dos abiertas del mismo
 * tipo, así que dos vueltas nunca se pisan (ver `runs.ts`).
 */
export const syncRuns = pgTable(
  "sync_runs",
  {
    id: serial("id").primaryKey(),
    kind: text("kind", { enum: ["agenda", "history", "vuelta"] }).notNull(),
    startedAt: timestamptz("started_at").notNull(),
    finishedAt: timestamptz("finished_at"),
    instancesOk: integer("instances_ok").default(0).notNull(),
    instancesFailed: integer("instances_failed").default(0).notNull(),
    eventsSeen: integer("events_seen").default(0).notNull(),
    failures: jsonb("failures").$type<SyncFailure[]>().default([]).notNull(),
  },
  (table) => [
    index("sync_runs_started_at_idx").on(table.startedAt),
    uniqueIndex("sync_runs_one_open_per_kind")
      .on(table.kind)
      .where(sql`${table.finishedAt} is null`),
    index("sync_runs_kind_finished_at_idx").on(table.kind, table.finishedAt),
  ],
);
