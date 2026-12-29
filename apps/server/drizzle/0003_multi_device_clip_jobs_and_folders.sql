CREATE TABLE "clip_job_checkpoints" (
	"job_id" text NOT NULL,
	"step_key" text NOT NULL,
	"step_name" text NOT NULL,
	"media_id" text,
	"checkpoint" jsonb NOT NULL,
	"storage_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clip_job_checkpoints_job_id_step_key_pk" PRIMARY KEY("job_id","step_key")
);
--> statement-breakpoint
CREATE TABLE "clip_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"url" text NOT NULL,
	"canonical_url" text NOT NULL,
	"pool" text NOT NULL,
	"target_runner" text DEFAULT 'auto' NOT NULL,
	"target_device_id" text,
	"overwrite_doc_id" text,
	"folder_path" text,
	"custom_instruction" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"lease_id" text,
	"lease_owner_id" text,
	"lease_expires_at" timestamp with time zone,
	"human_takeover" boolean DEFAULT false NOT NULL,
	"failed_device_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cleaned_result" jsonb,
	"degraded_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"doc_id" text,
	"gate_reason" text,
	"failed_stage" text,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_egress_policies" (
	"id" text PRIMARY KEY NOT NULL,
	"host_pattern" text NOT NULL,
	"pool" text DEFAULT 'article' NOT NULL,
	"mode" text DEFAULT 'direct' NOT NULL,
	"proxy_group" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "runner_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "runner_order" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "folder_path" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "previous_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "clip_job_checkpoints" ADD CONSTRAINT "clip_job_checkpoints_job_id_clip_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."clip_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clip_jobs" ADD CONSTRAINT "clip_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "clip_jobs_user_canonical_idx" ON "clip_jobs" USING btree ("user_id","canonical_url");--> statement-breakpoint
CREATE INDEX "clip_jobs_status_pool_created_idx" ON "clip_jobs" USING btree ("status","pool","created_at");--> statement-breakpoint
CREATE INDEX "clip_jobs_user_status_idx" ON "clip_jobs" USING btree ("user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "site_egress_policies_host_pool_idx" ON "site_egress_policies" USING btree ("host_pattern","pool");--> statement-breakpoint
CREATE INDEX "documents_user_source_url_idx" ON "documents" USING btree ("user_id","source_url");--> statement-breakpoint
UPDATE "devices" SET "runner_enabled" = false, "runner_order" = NULL WHERE "platform" NOT IN ('desktop_win', 'desktop_mac', 'desktop_linux');--> statement-breakpoint
WITH ranked AS (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "user_id" ORDER BY "created_at" ASC, "id" ASC) AS rn
  FROM "devices"
  WHERE "platform" IN ('desktop_win', 'desktop_mac', 'desktop_linux')
)
UPDATE "devices" AS d SET "runner_order" = ranked.rn FROM ranked WHERE d."id" = ranked."id";