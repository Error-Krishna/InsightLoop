CREATE TABLE "storage_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid,
	"storage_key" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"sha256" text NOT NULL,
	"data" bytea NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "storage_objects" ADD CONSTRAINT "storage_objects_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "storage_objects_storage_key_uidx" ON "storage_objects" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX "storage_objects_company_idx" ON "storage_objects" USING btree ("company_id");--> statement-breakpoint
ALTER TABLE "storage_objects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "storage_objects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS nullable_tenant_isolation_policy ON "storage_objects";--> statement-breakpoint
CREATE POLICY nullable_tenant_isolation_policy ON "storage_objects" USING (
  current_setting('app.bypass_rls', true) = 'on'
  OR company_id IS NULL
  OR company_id = NULLIF(current_setting('app.current_company_id', true), '')::uuid
) WITH CHECK (
  current_setting('app.bypass_rls', true) = 'on'
  OR company_id IS NULL
  OR company_id = NULLIF(current_setting('app.current_company_id', true), '')::uuid
);--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'insightloop_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "storage_objects" TO insightloop_app;
  END IF;
END $$;