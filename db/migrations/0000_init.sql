CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"domain" text,
	"industry" text NOT NULL,
	"employees" integer NOT NULL,
	"country" text NOT NULL,
	"named_account" boolean DEFAULT false NOT NULL,
	"duplicate_of" text
);
--> statement-breakpoint
CREATE TABLE "action_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"partner_user_id" text NOT NULL,
	"recommendation_id" text,
	"registration_id" text,
	"action" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"inputs" jsonb NOT NULL,
	"rule_version" integer,
	"evidence" jsonb,
	"reversible_until" timestamp with time zone,
	"reversed_at" timestamp with time zone,
	"reversed_by" text
);
--> statement-breakpoint
CREATE TABLE "conflict_evaluations" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"registration_id" text NOT NULL,
	"rule_version" integer NOT NULL,
	"outcome" text NOT NULL,
	"fired_rules" jsonb NOT NULL,
	"inputs" jsonb NOT NULL,
	"evaluated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conflict_rule_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"version" integer NOT NULL,
	"rules" jsonb NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"authored_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_events" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"partner_user_id" text NOT NULL,
	"signal_type" text NOT NULL,
	"recommendation_id" text,
	"sent_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_gaps" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"question" text NOT NULL,
	"surface" text NOT NULL,
	"asked_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "crm_mappings" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"entity_type" text NOT NULL,
	"relay_id" text NOT NULL,
	"system" text NOT NULL,
	"external_id" text NOT NULL,
	"synced_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"partner_user_id" text NOT NULL,
	"recommendation_id" text,
	"registration_id" text,
	"surface" text NOT NULL,
	"kind" text NOT NULL,
	"body" jsonb NOT NULL,
	"sent_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "enablement_assets" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"topics" jsonb NOT NULL,
	"approved" boolean NOT NULL,
	"version" integer NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "opportunities" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"account_id" text NOT NULL,
	"name" text NOT NULL,
	"stage" text NOT NULL,
	"amount" double precision NOT NULL,
	"close_date" timestamp with time zone NOT NULL,
	"is_direct" boolean NOT NULL,
	"owner_name" text NOT NULL,
	"renewal_date" timestamp with time zone,
	"expansion_headroom" double precision,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"operation" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"result" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "overlap_records" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"account_id" text NOT NULL,
	"source" text NOT NULL,
	"partner_status" text NOT NULL,
	"vendor_status" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "partner_users" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"surface_preference" text NOT NULL,
	"slack_team_id" text,
	"slack_user_id" text,
	"timezone" text NOT NULL,
	"role" text NOT NULL,
	"opted_out_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "partners" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"tier" text NOT NULL,
	"cam_assigned" boolean NOT NULL,
	"cam_name" text,
	"region" text NOT NULL,
	"onboarded_at" timestamp with time zone,
	"name_variant_of" text
);
--> statement-breakpoint
CREATE TABLE "quarantine" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"entity_type" text NOT NULL,
	"relay_id" text NOT NULL,
	"external_id" text,
	"divergence" jsonb NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" text
);
--> statement-breakpoint
CREATE TABLE "recommendation_responses" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"recommendation_id" text NOT NULL,
	"response" text NOT NULL,
	"raw_text" text,
	"surface" text NOT NULL,
	"responded_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recommendations" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"partner_user_id" text NOT NULL,
	"signal_id" text NOT NULL,
	"subject_ref" text NOT NULL,
	"claim" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"suggested_action" text NOT NULL,
	"partner_value" text NOT NULL,
	"confidence" double precision NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"surface" text NOT NULL,
	"generated_by" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "registrations" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"partner_user_id" text,
	"account_id" text NOT NULL,
	"signal_id" text,
	"recommendation_id" text,
	"source" text NOT NULL,
	"status" text NOT NULL,
	"deal_value" double precision NOT NULL,
	"expected_close_date" timestamp with time zone NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone NOT NULL,
	"submitted_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"decision_reason" text,
	"protection_expires_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signal_suppressions" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"partner_user_id" text,
	"signal_type" text NOT NULL,
	"paused_until" timestamp with time zone,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signals" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"type" text NOT NULL,
	"subject_ref" text NOT NULL,
	"claim_basis" jsonb NOT NULL,
	"evidence_refs" jsonb NOT NULL,
	"fired_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"abstain_reason" text
);
--> statement-breakpoint
CREATE TABLE "sync_watermarks" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"system" text NOT NULL,
	"entity_type" text NOT NULL,
	"watermark" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_users" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "accounts_tenant_idx" ON "accounts" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "accounts_domain_idx" ON "accounts" USING btree ("tenant_id","domain");--> statement-breakpoint
CREATE INDEX "audit_subject_idx" ON "audit_log" USING btree ("tenant_id","subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "conflict_eval_reg_idx" ON "conflict_evaluations" USING btree ("tenant_id","registration_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rule_version_unique" ON "conflict_rule_versions" USING btree ("tenant_id","version");--> statement-breakpoint
CREATE INDEX "contact_events_user_idx" ON "contact_events" USING btree ("tenant_id","partner_user_id","sent_at");--> statement-breakpoint
CREATE UNIQUE INDEX "crm_mappings_unique" ON "crm_mappings" USING btree ("tenant_id","entity_type","relay_id","system");--> statement-breakpoint
CREATE INDEX "deliveries_user_idx" ON "deliveries" USING btree ("tenant_id","partner_user_id");--> statement-breakpoint
CREATE INDEX "opps_account_idx" ON "opportunities" USING btree ("tenant_id","account_id","stage");--> statement-breakpoint
CREATE UNIQUE INDEX "outbox_idempotency_unique" ON "outbox" USING btree ("tenant_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "outbox_pending_idx" ON "outbox" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "overlap_partner_idx" ON "overlap_records" USING btree ("tenant_id","partner_id");--> statement-breakpoint
CREATE INDEX "partner_users_partner_idx" ON "partner_users" USING btree ("tenant_id","partner_id");--> statement-breakpoint
CREATE INDEX "partners_tenant_idx" ON "partners" USING btree ("tenant_id","tier");--> statement-breakpoint
CREATE INDEX "recs_partner_idx" ON "recommendations" USING btree ("tenant_id","partner_id","status");--> statement-breakpoint
CREATE INDEX "registrations_account_idx" ON "registrations" USING btree ("tenant_id","account_id","status");--> statement-breakpoint
CREATE INDEX "registrations_partner_idx" ON "registrations" USING btree ("tenant_id","partner_id","status");--> statement-breakpoint
CREATE INDEX "suppressions_idx" ON "signal_suppressions" USING btree ("tenant_id","partner_id","signal_type");--> statement-breakpoint
CREATE INDEX "signals_partner_idx" ON "signals" USING btree ("tenant_id","partner_id","type");--> statement-breakpoint
CREATE UNIQUE INDEX "watermark_unique" ON "sync_watermarks" USING btree ("tenant_id","system","entity_type");