CREATE TABLE "whatsapp_admin_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"normalized_phone" text NOT NULL,
	"display_name" text NOT NULL,
	"email" text,
	"role" text DEFAULT 'staff' NOT NULL,
	"permissions" jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_active_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_assistant_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"conversation_id" uuid,
	"actor_phone" text NOT NULL,
	"actor_name" text,
	"actor_role" text NOT NULL,
	"message_type" text DEFAULT 'text' NOT NULL,
	"input_text" text NOT NULL,
	"intent" text NOT NULL,
	"action_taken" text NOT NULL,
	"status" text DEFAULT 'completed' NOT NULL,
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_automation_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"mode" text DEFAULT 'auto_send' NOT NULL,
	"template_name" text DEFAULT 'bill_share' NOT NULL,
	"language_code" text DEFAULT 'en_US' NOT NULL,
	"attach_pdf" boolean DEFAULT true NOT NULL,
	"custom_note" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_outbox_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"bill_id" uuid,
	"conversation_id" uuid,
	"recipient_phone" text NOT NULL,
	"recipient_name" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"payload" jsonb NOT NULL,
	"provider_message_id" text,
	"message_id" uuid,
	"last_error" text,
	"next_attempt_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"waba_id" text NOT NULL,
	"meta_template_id" text,
	"name" text NOT NULL,
	"category" text DEFAULT 'UTILITY' NOT NULL,
	"language" text DEFAULT 'en_US' NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"rejected_reason" text,
	"components" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"usage_count" integer DEFAULT 0 NOT NULL,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD COLUMN "verified_name" text;--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD COLUMN "quality_rating" text;--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD COLUMN "messaging_limit_tier" text;--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD COLUMN "is_official_business_account" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD COLUMN "coexistence_status" text;--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD COLUMN "business_profile" jsonb;--> statement-breakpoint
ALTER TABLE "whatsapp_conversations" ADD COLUMN "automation_paused" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_conversations" ADD COLUMN "paused_by" text;--> statement-breakpoint
ALTER TABLE "whatsapp_conversations" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "whatsapp_conversations" ADD COLUMN "assigned_to" text;--> statement-breakpoint
ALTER TABLE "whatsapp_conversations" ADD COLUMN "needs_human" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_conversations" ADD COLUMN "is_admin_thread" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_conversations" ADD COLUMN "admin_session_context" jsonb;--> statement-breakpoint
ALTER TABLE "whatsapp_admin_users" ADD CONSTRAINT "whatsapp_admin_users_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_assistant_logs" ADD CONSTRAINT "whatsapp_assistant_logs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_assistant_logs" ADD CONSTRAINT "whatsapp_assistant_logs_conversation_id_whatsapp_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."whatsapp_conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_automation_rules" ADD CONSTRAINT "whatsapp_automation_rules_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_outbox_jobs" ADD CONSTRAINT "whatsapp_outbox_jobs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_outbox_jobs" ADD CONSTRAINT "whatsapp_outbox_jobs_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_outbox_jobs" ADD CONSTRAINT "whatsapp_outbox_jobs_conversation_id_whatsapp_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."whatsapp_conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_templates" ADD CONSTRAINT "whatsapp_templates_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_admin_users_company_phone_uidx" ON "whatsapp_admin_users" USING btree ("company_id","normalized_phone");--> statement-breakpoint
CREATE INDEX "whatsapp_admin_users_company_active_idx" ON "whatsapp_admin_users" USING btree ("company_id","is_active");--> statement-breakpoint
CREATE INDEX "whatsapp_assistant_logs_company_created_idx" ON "whatsapp_assistant_logs" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_automation_rules_company_event_uidx" ON "whatsapp_automation_rules" USING btree ("company_id","event_key");--> statement-breakpoint
CREATE INDEX "whatsapp_outbox_jobs_company_status_idx" ON "whatsapp_outbox_jobs" USING btree ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "whatsapp_outbox_jobs_company_bill_idx" ON "whatsapp_outbox_jobs" USING btree ("company_id","bill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_templates_company_name_lang_uidx" ON "whatsapp_templates" USING btree ("company_id","name","language");--> statement-breakpoint
CREATE INDEX "whatsapp_templates_company_status_idx" ON "whatsapp_templates" USING btree ("company_id","status");--> statement-breakpoint
DO $$
DECLARE
  tbl TEXT;
  new_tenant_tables TEXT[] := ARRAY[
    'whatsapp_templates',
    'whatsapp_automation_rules',
    'whatsapp_admin_users',
    'whatsapp_outbox_jobs',
    'whatsapp_assistant_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY new_tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I USING (
        current_setting(''app.bypass_rls'', true) = ''on''
        OR company_id = NULLIF(current_setting(''app.current_company_id'', true), '''')::uuid
      ) WITH CHECK (
        current_setting(''app.bypass_rls'', true) = ''on''
        OR company_id = NULLIF(current_setting(''app.current_company_id'', true), '''')::uuid
      )',
      tbl
    );
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'insightloop_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO insightloop_app', tbl);
    END IF;
  END LOOP;
END $$;