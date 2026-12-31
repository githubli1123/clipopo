CREATE TABLE "blobs" (
	"user_id" text NOT NULL,
	"hash" text NOT NULL,
	"byte_size" integer NOT NULL,
	"mime_type" text NOT NULL,
	"storage_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blobs_user_id_hash_pk" PRIMARY KEY("user_id","hash")
);
--> statement-breakpoint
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
CREATE TABLE "credit_accounts" (
	"user_id" text PRIMARY KEY NOT NULL,
	"granted" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "grant_nonnegative" CHECK ("credit_accounts"."granted" >= 0)
);
--> statement-breakpoint
CREATE TABLE "credit_ledger" (
	"job_id" text NOT NULL,
	"step_key" text NOT NULL,
	"user_id" text NOT NULL,
	"attempt_id" text NOT NULL,
	"input_hash" text NOT NULL,
	"service" text NOT NULL,
	"state" text NOT NULL,
	"estimated" integer NOT NULL,
	"consumed" integer DEFAULT 0 NOT NULL,
	"usage" integer,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	CONSTRAINT "credit_ledger_job_id_step_key_pk" PRIMARY KEY("job_id","step_key"),
	CONSTRAINT "credit_ledger_values" CHECK ("credit_ledger"."estimated" > 0 AND "credit_ledger"."consumed" BETWEEN 0 AND "credit_ledger"."estimated" AND
    (("credit_ledger"."state" IN ('reserved','released') AND "credit_ledger"."consumed" = 0 AND "credit_ledger"."usage" IS NULL)
    OR ("credit_ledger"."state" = 'settled' AND "credit_ledger"."usage" IS NOT NULL AND (("credit_ledger"."usage" > 0 AND "credit_ledger"."consumed" > 0) OR ("credit_ledger"."usage" = 0 AND "credit_ledger"."consumed" = 0)))))
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"platform" text NOT NULL,
	"runner_enabled" boolean DEFAULT true NOT NULL,
	"runner_order" integer,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"content_md" text NOT NULL,
	"folder_path" text,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_url" text,
	"author" text,
	"published_at" text,
	"clip_rule" text,
	"word_count" integer DEFAULT 0 NOT NULL,
	"asset_hashes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"media_manifest" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"previous_snapshot" jsonb,
	"version" integer DEFAULT 1 NOT NULL,
	"sync_seq" bigint NOT NULL,
	"last_mutation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "documents_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "mobile_push_queue" (
	"device_id" text NOT NULL,
	"job_id" text NOT NULL,
	"status" text NOT NULL,
	"ticket_id" text,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mobile_push_queue_device_id_job_id_pk" PRIMARY KEY("device_id","job_id")
);
--> statement-breakpoint
CREATE TABLE "mobile_push_subscriptions" (
	"device_id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mobile_push_subscriptions_token_unique" UNIQUE("token")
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
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"sync_seq" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "blobs" ADD CONSTRAINT "blobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clip_failure_reports" ADD CONSTRAINT "clip_failure_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clip_job_checkpoints" ADD CONSTRAINT "clip_job_checkpoints_job_id_clip_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."clip_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clip_jobs" ADD CONSTRAINT "clip_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_accounts" ADD CONSTRAINT "credit_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_job_id_clip_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."clip_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_user_id_credit_accounts_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."credit_accounts"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mobile_push_queue" ADD CONSTRAINT "mobile_push_queue_device_id_mobile_push_subscriptions_device_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."mobile_push_subscriptions"("device_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mobile_push_queue" ADD CONSTRAINT "mobile_push_queue_job_id_clip_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."clip_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mobile_push_subscriptions" ADD CONSTRAINT "mobile_push_subscriptions_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "clip_failure_reports_user_client_idx" ON "clip_failure_reports" USING btree ("user_id","client_report_id");--> statement-breakpoint
CREATE INDEX "clip_failure_reports_user_fp_seen_idx" ON "clip_failure_reports" USING btree ("user_id","fingerprint","last_seen_at");--> statement-breakpoint
CREATE INDEX "clip_failure_reports_domain_seen_idx" ON "clip_failure_reports" USING btree ("domain","last_seen_at");--> statement-breakpoint
CREATE INDEX "clip_failure_reports_last_seen_idx" ON "clip_failure_reports" USING btree ("last_seen_at");--> statement-breakpoint
CREATE INDEX "clip_jobs_user_canonical_idx" ON "clip_jobs" USING btree ("user_id","canonical_url");--> statement-breakpoint
CREATE INDEX "clip_jobs_status_pool_created_idx" ON "clip_jobs" USING btree ("status","pool","created_at");--> statement-breakpoint
CREATE INDEX "clip_jobs_user_status_idx" ON "clip_jobs" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "credit_ledger_user_idx" ON "credit_ledger" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "credit_ledger_due_idx" ON "credit_ledger" USING btree ("deadline") WHERE "credit_ledger"."state" = 'reserved';--> statement-breakpoint
CREATE INDEX "devices_user_id_idx" ON "devices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "documents_user_sync_seq_idx" ON "documents" USING btree ("user_id","sync_seq");--> statement-breakpoint
CREATE INDEX "documents_user_source_url_idx" ON "documents" USING btree ("user_id","source_url");--> statement-breakpoint
CREATE INDEX "mobile_push_due_idx" ON "mobile_push_queue" USING btree ("due_at");--> statement-breakpoint
CREATE INDEX "mobile_push_job_idx" ON "mobile_push_queue" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "site_egress_policies_host_pool_idx" ON "site_egress_policies" USING btree ("host_pattern","pool");
--> statement-breakpoint
CREATE FUNCTION queue_clip_job_notification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM mobile_push_queue WHERE job_id = NEW.id;
  IF NEW.status IN ('completed', 'failed', 'waiting_human') THEN
    INSERT INTO mobile_push_queue (device_id, job_id, status)
    SELECT s.device_id, NEW.id, NEW.status
      FROM mobile_push_subscriptions s JOIN devices d ON d.id = s.device_id
     WHERE d.user_id = NEW.user_id AND d.platform = 'mobile' AND s.expires_at > now() FOR KEY SHARE OF s;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER notify_clip_job_change AFTER UPDATE OF status ON clip_jobs
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION queue_clip_job_notification();
