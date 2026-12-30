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
ALTER TABLE "mobile_push_queue" ADD CONSTRAINT "mobile_push_queue_device_id_mobile_push_subscriptions_device_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."mobile_push_subscriptions"("device_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mobile_push_queue" ADD CONSTRAINT "mobile_push_queue_job_id_clip_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."clip_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mobile_push_subscriptions" ADD CONSTRAINT "mobile_push_subscriptions_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mobile_push_due_idx" ON "mobile_push_queue" USING btree ("due_at");
--> statement-breakpoint
CREATE INDEX "mobile_push_job_idx" ON "mobile_push_queue" USING btree ("job_id");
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
