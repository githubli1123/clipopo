CREATE TABLE "clip_failure_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"device_id" text,
	"client_report_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"task_kind" text NOT NULL,
	"outcome" text NOT NULL,
	"domain" text NOT NULL,
	"sanitized_url" text NOT NULL,
	"failed_stage" text NOT NULL,
	"error_code" text NOT NULL,
	"error_message" text NOT NULL,
	"degraded_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"clip_rule" text,
	"platform" text NOT NULL,
	"app_version" text NOT NULL,
	"trace_summary" jsonb NOT NULL,
	"payload_hash" text,
	"payload_bytes" integer DEFAULT 0 NOT NULL,
	"payload_storage_key" text,
	"occurrence_count" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clip_failure_reports" ADD CONSTRAINT "clip_failure_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "clip_failure_reports_user_client_idx" ON "clip_failure_reports" USING btree ("user_id","client_report_id");--> statement-breakpoint
CREATE INDEX "clip_failure_reports_user_fp_seen_idx" ON "clip_failure_reports" USING btree ("user_id","fingerprint","last_seen_at");--> statement-breakpoint
CREATE INDEX "clip_failure_reports_domain_seen_idx" ON "clip_failure_reports" USING btree ("domain","last_seen_at");--> statement-breakpoint
CREATE INDEX "clip_failure_reports_last_seen_idx" ON "clip_failure_reports" USING btree ("last_seen_at");