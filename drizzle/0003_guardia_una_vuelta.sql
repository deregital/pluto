-- Las vueltas que murieron sin cerrar (una función que se cortó) quedan
-- abiertas para siempre y frenarían el índice único: se cierran como cortadas.
UPDATE "sync_runs" SET "finished_at" = "started_at", "failures" = '[{"instanceId":"","name":"Pluto","error":"La vuelta se cortó antes de terminar."}]'::jsonb WHERE "finished_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "sync_runs_one_open_per_kind" ON "sync_runs" USING btree ("kind") WHERE "sync_runs"."finished_at" is null;--> statement-breakpoint
CREATE INDEX "sync_runs_kind_finished_at_idx" ON "sync_runs" USING btree ("kind","finished_at");
