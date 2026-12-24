CREATE TABLE "companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_company_id" text NOT NULL,
	"legacy_mongo_id" text,
	"name" text NOT NULL,
	"business_type" text,
	"workspace_settings" jsonb,
	"address" text,
	"email" text,
	"phone" text,
	"gst_number" text,
	"logo_url" text,
	"stamp_url" text,
	"signature_url" text,
	"bank_account_number" text,
	"ifsc_code" text,
	"bank_name" text,
	"branch_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "company_memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text DEFAULT 'owner' NOT NULL,
	"is_default" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "company_sequences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"sequence_key" text NOT NULL,
	"seq" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid,
	"legacy_company_id" text,
	"name" text,
	"email" text NOT NULL,
	"username" text,
	"password_hash" text,
	"phone" text,
	"location" text,
	"profile_pic" text,
	"role" text DEFAULT 'owner' NOT NULL,
	"subscription" text DEFAULT 'free' NOT NULL,
	"notifications" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "bill_costs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"cost_type" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"description" text,
	"cost_date" timestamp with time zone DEFAULT now() NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_costs_non_negative_chk" CHECK (amount >= 0)
);
--> statement-breakpoint
CREATE TABLE "bill_line_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"inventory_item_id" uuid,
	"line_index" integer NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"quantity" numeric(14, 3) DEFAULT '0.000' NOT NULL,
	"rate" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"unit" text,
	"total" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"amount" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"discount" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"tax" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"tax_rate" numeric(6, 2) DEFAULT '0.00' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bill_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"payment_mode" text,
	"payment_date" timestamp with time zone DEFAULT now() NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_payments_positive_amount_chk" CHECK (amount > 0)
);
--> statement-breakpoint
CREATE TABLE "bill_shipments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"shipment_id" text NOT NULL,
	"shipment_date" timestamp with time zone DEFAULT now() NOT NULL,
	"notes" text,
	"items" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"bill_type" text NOT NULL,
	"invoice_number" text,
	"order_status" text,
	"workflow" text,
	"buyer_name" text,
	"buyer_address" text,
	"buyer_gst_number" text,
	"buyer_phone" text,
	"subtotal" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"gst_percentage" numeric(6, 2) DEFAULT '0.00' NOT NULL,
	"gst_amount" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"discount" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"grand_total" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"profit_suggested_amount" numeric(14, 2),
	"profit_confirmed" boolean DEFAULT false NOT NULL,
	"profit_confirmed_at" timestamp with time zone,
	"profit_confirmed_amount" numeric(14, 2),
	"shipment_confirmed" boolean DEFAULT false NOT NULL,
	"shipment_confirmed_at" timestamp with time zone,
	"ready_to_deliver" jsonb,
	"worker_assignment_ids" jsonb,
	"bill_date" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"unit" text,
	"selling_price" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"cost_price" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"quantity" numeric(14, 3) DEFAULT '0.000' NOT NULL,
	"reorder_level" numeric(14, 3) DEFAULT '0.000' NOT NULL,
	"warehouse_id" uuid,
	"image_url" text,
	"sku" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_items_non_negative_qty_chk" CHECK (quantity >= 0)
);
--> statement-breakpoint
CREATE TABLE "material_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"worker_id" uuid NOT NULL,
	"bill_id" uuid,
	"finished_item_id" uuid,
	"raw_item_id" uuid,
	"material_name" text NOT NULL,
	"quantity" numeric(14, 3) DEFAULT '0.000' NOT NULL,
	"price_per_unit" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"unit" text,
	"status" text DEFAULT 'open' NOT NULL,
	"wage_amount" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"pay_record_id" uuid,
	"synced_to_inventory" boolean DEFAULT false NOT NULL,
	"notes" text,
	"assignment_date" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"wastage_quantity" numeric(14, 3),
	"raw_item_name" text,
	"raw_unit" text,
	"raw_per_unit" numeric(14, 4),
	"raw_issues" jsonb,
	"raw_issued_quantity" numeric(14, 3) DEFAULT '0.000',
	"raw_returned_quantity" numeric(14, 3) DEFAULT '0.000',
	"produced_quantity" numeric(14, 3) DEFAULT '0.000',
	"batches" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"movement_date" timestamp with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"item_id" uuid NOT NULL,
	"item_name" text NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"bill_id" uuid,
	"assignment_id" uuid,
	"worker_id" uuid,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "warehouses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"location" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"age" integer,
	"address" text,
	"phone" text,
	"image_url" text,
	"joining_date" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_action_executions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"action_id" text NOT NULL,
	"result_type" text NOT NULL,
	"result_record_id" text NOT NULL,
	"journal_group_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_action_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"actor_email" text NOT NULL,
	"actor_role" text NOT NULL,
	"before_snapshot" jsonb,
	"after_snapshot" jsonb,
	"result_refs" jsonb,
	"correlation_id" text NOT NULL,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_action_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"status" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"conversation_id" text,
	"source_channel" text NOT NULL,
	"actor_label" text NOT NULL,
	"original_text" text NOT NULL,
	"intent" text NOT NULL,
	"confidence" numeric(5, 4) DEFAULT '0.0000' NOT NULL,
	"missing_fields" jsonb NOT NULL,
	"clarification_question" text,
	"rationale" text NOT NULL,
	"warnings" jsonb NOT NULL,
	"operations" jsonb NOT NULL,
	"executed_record_ids" jsonb NOT NULL,
	"journal_group_id" uuid,
	"approved_by" text,
	"rejected_by" text,
	"rejection_reason" text,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "financial_journal_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"journal_group_id" uuid NOT NULL,
	"idempotency_key" text,
	"event_date" timestamp with time zone NOT NULL,
	"classification" text NOT NULL,
	"lines_json" jsonb NOT NULL,
	"total_debit" numeric(14, 2) NOT NULL,
	"total_credit" numeric(14, 2) NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"proposal_id" uuid,
	"action_id" text,
	"bill_id" uuid,
	"pay_record_id" uuid,
	"reversal_of_group_id" uuid,
	"notes" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_entry_balanced_chk" CHECK (total_debit >= 0 AND total_credit >= 0 AND total_debit = total_credit)
);
--> statement-breakpoint
CREATE TABLE "financial_journal_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"journal_group_id" uuid NOT NULL,
	"line_index" integer NOT NULL,
	"account_code" text NOT NULL,
	"account_name" text NOT NULL,
	"debit" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"credit" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"narration" text,
	CONSTRAINT "journal_line_single_side_chk" CHECK (debit >= 0 AND credit >= 0 AND NOT (debit > 0 AND credit > 0))
);
--> statement-breakpoint
CREATE TABLE "pay_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"worker_id" uuid NOT NULL,
	"bill_id" uuid,
	"source_assignment_id" uuid,
	"product_name" text,
	"units_produced" numeric(14, 3) DEFAULT '0.000' NOT NULL,
	"rate_per_unit" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"amount_paid" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"paid" boolean DEFAULT false NOT NULL,
	"notes" text,
	"record_date" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_records_non_negative_paid_chk" CHECK (amount_paid >= 0)
);
--> statement-breakpoint
CREATE TABLE "business_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"original_text" text NOT NULL,
	"channel" text NOT NULL,
	"author_email" text NOT NULL,
	"source_message_id" text,
	"source_phone" text,
	"interpretation_version" integer DEFAULT 0 NOT NULL,
	"interpretation_status" text NOT NULL,
	"ai_intent" text,
	"ai_confidence" numeric(5, 4),
	"ai_rationale" text,
	"clarification_question" text,
	"error_message" text,
	"proposal_ids" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dead_letter_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid,
	"queue" text NOT NULL,
	"job_id" text,
	"payload" jsonb,
	"failed_reason" text,
	"attempts_made" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid,
	"storage_key" text NOT NULL,
	"bucket" text DEFAULT 'r2' NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"sha256" text NOT NULL,
	"source" text DEFAULT 'r2' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "migration_id_mappings" (
	"collection_name" text NOT NULL,
	"mongo_id" text NOT NULL,
	"legacy_string_id" text,
	"pg_uuid" uuid NOT NULL,
	"company_id" uuid,
	"migrated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "migration_id_mappings_collection_name_mongo_id_pk" PRIMARY KEY("collection_name","mongo_id")
);
--> statement-breakpoint
CREATE TABLE "whatsapp_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"onboarding_mode" text NOT NULL,
	"waba_id" text NOT NULL,
	"phone_number_id" text NOT NULL,
	"display_number" text NOT NULL,
	"encrypted_access_token" text NOT NULL,
	"permissions" jsonb NOT NULL,
	"status" text NOT NULL,
	"connected_by" text NOT NULL,
	"last_webhook_at" timestamp with time zone,
	"last_send_at" timestamp with time zone,
	"last_receive_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"normalized_phone" text NOT NULL,
	"display_name" text,
	"linked_customer_name" text,
	"linked_worker_id" uuid,
	"opt_in_status" text,
	"opt_in_source" text,
	"opt_in_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"normalized_phone" text NOT NULL,
	"display_name" text,
	"last_message_preview" text DEFAULT '' NOT NULL,
	"last_message_direction" text DEFAULT 'inbound' NOT NULL,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_customer_message_at" timestamp with time zone,
	"last_intent" text,
	"last_processing_status" text,
	"unread_count" integer DEFAULT 0 NOT NULL,
	"has_customer_match" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"conversation_id" uuid,
	"provider" text NOT NULL,
	"provider_message_id" text,
	"direction" text NOT NULL,
	"from_phone" text NOT NULL,
	"to_phone" text NOT NULL,
	"contact_name" text,
	"type" text NOT NULL,
	"text_body" text,
	"media_ref" jsonb,
	"bill_id" uuid,
	"correlation_id" text,
	"provider_status" text NOT NULL,
	"processing_status" text NOT NULL,
	"failure_reason" text,
	"ai_classification" jsonb,
	"linked_proposal_id" uuid,
	"linked_note_id" uuid,
	"message_timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_processing_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid NOT NULL,
	"job_type" text NOT NULL,
	"status" text NOT NULL,
	"payload" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legacy_mongo_id" text,
	"company_id" uuid,
	"provider" text NOT NULL,
	"event_key" text NOT NULL,
	"event_type" text NOT NULL,
	"phone_number_id" text,
	"waba_id" text,
	"processing_state" text NOT NULL,
	"retries" integer DEFAULT 0 NOT NULL,
	"safe_diagnostic" text,
	"raw_payload" jsonb,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "company_memberships" ADD CONSTRAINT "company_memberships_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_memberships" ADD CONSTRAINT "company_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_sequences" ADD CONSTRAINT "company_sequences_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_costs" ADD CONSTRAINT "bill_costs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_costs" ADD CONSTRAINT "bill_costs_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_line_items" ADD CONSTRAINT "bill_line_items_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_line_items" ADD CONSTRAINT "bill_line_items_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_line_items" ADD CONSTRAINT "bill_line_items_inventory_item_id_inventory_items_id_fk" FOREIGN KEY ("inventory_item_id") REFERENCES "public"."inventory_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_shipments" ADD CONSTRAINT "bill_shipments_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_shipments" ADD CONSTRAINT "bill_shipments_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_assignments" ADD CONSTRAINT "material_assignments_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_assignments" ADD CONSTRAINT "material_assignments_worker_id_workers_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."workers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_assignments" ADD CONSTRAINT "material_assignments_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_assignments" ADD CONSTRAINT "material_assignments_finished_item_id_inventory_items_id_fk" FOREIGN KEY ("finished_item_id") REFERENCES "public"."inventory_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_assignments" ADD CONSTRAINT "material_assignments_raw_item_id_inventory_items_id_fk" FOREIGN KEY ("raw_item_id") REFERENCES "public"."inventory_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_id_inventory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inventory_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_assignment_id_material_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."material_assignments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_worker_id_workers_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."workers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workers" ADD CONSTRAINT "workers_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_action_executions" ADD CONSTRAINT "business_action_executions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_action_executions" ADD CONSTRAINT "business_action_executions_proposal_id_business_action_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."business_action_proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_action_logs" ADD CONSTRAINT "business_action_logs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_action_logs" ADD CONSTRAINT "business_action_logs_proposal_id_business_action_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."business_action_proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_action_proposals" ADD CONSTRAINT "business_action_proposals_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_journal_entries" ADD CONSTRAINT "financial_journal_entries_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_journal_entries" ADD CONSTRAINT "financial_journal_entries_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_journal_entries" ADD CONSTRAINT "financial_journal_entries_pay_record_id_pay_records_id_fk" FOREIGN KEY ("pay_record_id") REFERENCES "public"."pay_records"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_journal_lines" ADD CONSTRAINT "financial_journal_lines_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_journal_lines" ADD CONSTRAINT "financial_journal_lines_entry_id_financial_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."financial_journal_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_records" ADD CONSTRAINT "pay_records_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_records" ADD CONSTRAINT "pay_records_worker_id_workers_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."workers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_records" ADD CONSTRAINT "pay_records_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_records" ADD CONSTRAINT "pay_records_source_assignment_id_material_assignments_id_fk" FOREIGN KEY ("source_assignment_id") REFERENCES "public"."material_assignments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_notes" ADD CONSTRAINT "business_notes_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dead_letter_jobs" ADD CONSTRAINT "dead_letter_jobs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD CONSTRAINT "whatsapp_connections_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_contacts" ADD CONSTRAINT "whatsapp_contacts_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_contacts" ADD CONSTRAINT "whatsapp_contacts_linked_worker_id_workers_id_fk" FOREIGN KEY ("linked_worker_id") REFERENCES "public"."workers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_conversations" ADD CONSTRAINT "whatsapp_conversations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_conversations" ADD CONSTRAINT "whatsapp_conversations_contact_id_whatsapp_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."whatsapp_contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_conversation_id_whatsapp_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."whatsapp_conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_processing_jobs" ADD CONSTRAINT "whatsapp_processing_jobs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_webhook_events" ADD CONSTRAINT "whatsapp_webhook_events_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "companies_legacy_company_id_uidx" ON "companies" USING btree ("legacy_company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "companies_legacy_mongo_id_uidx" ON "companies" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "company_memberships_company_user_uidx" ON "company_memberships" USING btree ("company_id","user_id");--> statement-breakpoint
CREATE INDEX "company_memberships_user_idx" ON "company_memberships" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "company_sequences_company_key_uidx" ON "company_sequences" USING btree ("company_id","sequence_key");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_uidx" ON "users" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "users_legacy_mongo_id_uidx" ON "users" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "users_company_id_idx" ON "users" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "bill_costs_company_bill_idx" ON "bill_costs" USING btree ("company_id","bill_id");--> statement-breakpoint
CREATE INDEX "bill_line_items_bill_line_idx" ON "bill_line_items" USING btree ("bill_id","line_index");--> statement-breakpoint
CREATE INDEX "bill_line_items_company_idx" ON "bill_line_items" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "bill_payments_company_bill_idx" ON "bill_payments" USING btree ("company_id","bill_id");--> statement-breakpoint
CREATE INDEX "bill_shipments_company_bill_idx" ON "bill_shipments" USING btree ("company_id","bill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bills_legacy_mongo_id_uidx" ON "bills" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "bills_company_invoice_number_uidx" ON "bills" USING btree ("company_id","invoice_number") WHERE invoice_number IS NOT NULL;--> statement-breakpoint
CREATE INDEX "bills_company_created_idx" ON "bills" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "bills_company_type_created_idx" ON "bills" USING btree ("company_id","bill_type","created_at");--> statement-breakpoint
CREATE INDEX "bills_company_profit_idx" ON "bills" USING btree ("company_id","profit_confirmed","profit_confirmed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_items_legacy_mongo_id_uidx" ON "inventory_items" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_items_company_sku_uidx" ON "inventory_items" USING btree ("company_id","sku");--> statement-breakpoint
CREATE INDEX "inventory_items_company_type_idx" ON "inventory_items" USING btree ("company_id","type");--> statement-breakpoint
CREATE INDEX "inventory_items_company_type_updated_idx" ON "inventory_items" USING btree ("company_id","type","updated_at");--> statement-breakpoint
CREATE INDEX "inventory_items_company_warehouse_idx" ON "inventory_items" USING btree ("company_id","warehouse_id");--> statement-breakpoint
CREATE UNIQUE INDEX "material_assignments_legacy_mongo_id_uidx" ON "material_assignments" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "material_assignments_company_worker_idx" ON "material_assignments" USING btree ("company_id","worker_id");--> statement-breakpoint
CREATE INDEX "material_assignments_company_bill_status_idx" ON "material_assignments" USING btree ("company_id","bill_id","status");--> statement-breakpoint
CREATE INDEX "material_assignments_company_status_date_idx" ON "material_assignments" USING btree ("company_id","status","assignment_date");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movements_legacy_mongo_id_uidx" ON "stock_movements" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "stock_movements_company_bill_date_idx" ON "stock_movements" USING btree ("company_id","bill_id","movement_date");--> statement-breakpoint
CREATE INDEX "stock_movements_company_item_idx" ON "stock_movements" USING btree ("company_id","item_id","movement_date");--> statement-breakpoint
CREATE UNIQUE INDEX "warehouses_legacy_mongo_id_uidx" ON "warehouses" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "warehouses_company_name_idx" ON "warehouses" USING btree ("company_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "workers_legacy_mongo_id_uidx" ON "workers" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "workers_company_active_created_idx" ON "workers" USING btree ("company_id","is_active","created_at");--> statement-breakpoint
CREATE INDEX "workers_company_created_idx" ON "workers" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "business_action_executions_legacy_mongo_id_uidx" ON "business_action_executions" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "business_action_executions_company_prop_action_uidx" ON "business_action_executions" USING btree ("company_id","proposal_id","action_id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_action_logs_legacy_mongo_id_uidx" ON "business_action_logs" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "business_action_logs_company_prop_ts_idx" ON "business_action_logs" USING btree ("company_id","proposal_id","timestamp");--> statement-breakpoint
CREATE INDEX "business_action_logs_company_ts_idx" ON "business_action_logs" USING btree ("company_id","timestamp");--> statement-breakpoint
CREATE UNIQUE INDEX "business_action_proposals_legacy_mongo_id_uidx" ON "business_action_proposals" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "business_action_proposals_company_status_created_idx" ON "business_action_proposals" USING btree ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "business_action_proposals_company_source_idx" ON "business_action_proposals" USING btree ("company_id","source_type","source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_journal_entries_legacy_mongo_id_uidx" ON "financial_journal_entries" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "financial_journal_entries_company_idem_uidx" ON "financial_journal_entries" USING btree ("company_id","idempotency_key") WHERE idempotency_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX "financial_journal_entries_company_group_idx" ON "financial_journal_entries" USING btree ("company_id","journal_group_id");--> statement-breakpoint
CREATE INDEX "financial_journal_entries_company_event_date_idx" ON "financial_journal_entries" USING btree ("company_id","event_date");--> statement-breakpoint
CREATE INDEX "financial_journal_entries_company_source_idx" ON "financial_journal_entries" USING btree ("company_id","source_type","source_id");--> statement-breakpoint
CREATE INDEX "financial_journal_lines_entry_idx" ON "financial_journal_lines" USING btree ("entry_id","line_index");--> statement-breakpoint
CREATE INDEX "financial_journal_lines_company_group_idx" ON "financial_journal_lines" USING btree ("company_id","journal_group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pay_records_legacy_mongo_id_uidx" ON "pay_records" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "pay_records_company_worker_idx" ON "pay_records" USING btree ("company_id","worker_id");--> statement-breakpoint
CREATE INDEX "pay_records_company_date_idx" ON "pay_records" USING btree ("company_id","record_date");--> statement-breakpoint
CREATE UNIQUE INDEX "business_notes_legacy_mongo_id_uidx" ON "business_notes" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "business_notes_company_created_idx" ON "business_notes" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "business_notes_company_source_msg_idx" ON "business_notes" USING btree ("company_id","source_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_messages_legacy_mongo_id_uidx" ON "contact_messages" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "contact_messages_created_idx" ON "contact_messages" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "dead_letter_jobs_queue_created_idx" ON "dead_letter_jobs" USING btree ("queue","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "media_assets_storage_key_uidx" ON "media_assets" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX "media_assets_company_idx" ON "media_assets" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "migration_id_mappings_pg_uuid_idx" ON "migration_id_mappings" USING btree ("pg_uuid");--> statement-breakpoint
CREATE INDEX "migration_id_mappings_legacy_str_idx" ON "migration_id_mappings" USING btree ("collection_name","legacy_string_id");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_connections_legacy_mongo_id_uidx" ON "whatsapp_connections" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_connections_company_uidx" ON "whatsapp_connections" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_connections_active_provider_phone_uidx" ON "whatsapp_connections" USING btree ("provider","phone_number_id") WHERE status IN ('CONNECTED', 'PENDING_SETUP', 'DEGRADED', 'REAUTH_REQUIRED');--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_contacts_legacy_mongo_id_uidx" ON "whatsapp_contacts" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_contacts_company_phone_uidx" ON "whatsapp_contacts" USING btree ("company_id","normalized_phone");--> statement-breakpoint
CREATE INDEX "whatsapp_contacts_company_updated_idx" ON "whatsapp_contacts" USING btree ("company_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_conversations_legacy_mongo_id_uidx" ON "whatsapp_conversations" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_conversations_company_phone_uidx" ON "whatsapp_conversations" USING btree ("company_id","normalized_phone");--> statement-breakpoint
CREATE INDEX "whatsapp_conversations_company_last_msg_idx" ON "whatsapp_conversations" USING btree ("company_id","last_message_at");--> statement-breakpoint
CREATE INDEX "whatsapp_conversations_company_unread_idx" ON "whatsapp_conversations" USING btree ("company_id","unread_count");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_messages_legacy_mongo_id_uidx" ON "whatsapp_messages" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_messages_company_provider_msg_uidx" ON "whatsapp_messages" USING btree ("company_id","provider","provider_message_id") WHERE provider_message_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "whatsapp_messages_company_bill_created_idx" ON "whatsapp_messages" USING btree ("company_id","bill_id","created_at");--> statement-breakpoint
CREATE INDEX "whatsapp_messages_company_created_idx" ON "whatsapp_messages" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "whatsapp_messages_company_conv_ts_idx" ON "whatsapp_messages" USING btree ("company_id","conversation_id","message_timestamp");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_processing_jobs_legacy_mongo_id_uidx" ON "whatsapp_processing_jobs" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "whatsapp_processing_jobs_status_next_idx" ON "whatsapp_processing_jobs" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "whatsapp_processing_jobs_company_created_idx" ON "whatsapp_processing_jobs" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_webhook_events_legacy_mongo_id_uidx" ON "whatsapp_webhook_events" USING btree ("legacy_mongo_id") WHERE legacy_mongo_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_webhook_events_event_key_uidx" ON "whatsapp_webhook_events" USING btree ("event_key");--> statement-breakpoint
CREATE INDEX "whatsapp_webhook_events_company_received_idx" ON "whatsapp_webhook_events" USING btree ("company_id","received_at");