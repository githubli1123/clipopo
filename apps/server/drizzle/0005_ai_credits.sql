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
ALTER TABLE "credit_accounts" ADD CONSTRAINT "credit_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_job_id_clip_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."clip_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_user_id_credit_accounts_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."credit_accounts"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_ledger_user_idx" ON "credit_ledger" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "credit_ledger_due_idx" ON "credit_ledger" USING btree ("deadline") WHERE "credit_ledger"."state" = 'reserved';