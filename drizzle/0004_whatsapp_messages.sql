CREATE TABLE "whatsapp_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"send_key" text NOT NULL,
	"destino" text NOT NULL,
	"kind" text NOT NULL,
	"night_key" text,
	"alert_id" integer,
	"nivel" text,
	"titulo" text,
	"texto" text,
	"guardia_id" text,
	"responde_a" text,
	"hermes_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "whatsapp_messages_send_key_unique" UNIQUE("send_key")
);
--> statement-breakpoint
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_alert_id_guardia_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."guardia_alerts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "whatsapp_messages_night_idx" ON "whatsapp_messages" USING btree ("night_key");--> statement-breakpoint
CREATE INDEX "whatsapp_messages_alert_idx" ON "whatsapp_messages" USING btree ("alert_id");--> statement-breakpoint
CREATE INDEX "whatsapp_messages_destino_created_idx" ON "whatsapp_messages" USING btree ("destino","created_at");