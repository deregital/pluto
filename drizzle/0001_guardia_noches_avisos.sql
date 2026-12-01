CREATE TABLE "guardia_alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"rule" text NOT NULL,
	"severity" text NOT NULL,
	"instance_id" text,
	"night_key" text,
	"title" text NOT NULL,
	"detail" text,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "instance_settings" (
	"instance_id" text PRIMARY KEY NOT NULL,
	"color" text,
	"is_test" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "nights" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"instance_id" text NOT NULL,
	"tenant_slug" text,
	"tenant_name" text NOT NULL,
	"night_date" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"event_count" integer NOT NULL,
	"record" jsonb NOT NULL,
	"closed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nights_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "instances" ADD COLUMN "history_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "nights" ADD CONSTRAINT "nights_instance_id_instances_id_fk" FOREIGN KEY ("instance_id") REFERENCES "public"."instances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "guardia_alerts_open_key" ON "guardia_alerts" USING btree ("key") WHERE "guardia_alerts"."kind" = 'alert' and "guardia_alerts"."resolved_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "guardia_alerts_notice_key" ON "guardia_alerts" USING btree ("key") WHERE "guardia_alerts"."kind" = 'notice';--> statement-breakpoint
CREATE INDEX "guardia_alerts_last_seen_idx" ON "guardia_alerts" USING btree ("last_seen_at");--> statement-breakpoint
CREATE INDEX "guardia_alerts_night_idx" ON "guardia_alerts" USING btree ("night_key");--> statement-breakpoint
CREATE INDEX "nights_tenant_starts_at_idx" ON "nights" USING btree ("instance_id","tenant_slug","starts_at");