-- Migration 0001: Multi-Tenant Row-Level Security (RLS) & Least-Privilege Grants

DO $$
DECLARE
  tbl TEXT;
  strict_tenant_tables TEXT[] := ARRAY[
    'company_memberships',
    'company_sequences',
    'warehouses',
    'inventory_items',
    'bills',
    'bill_line_items',
    'bill_payments',
    'bill_costs',
    'bill_shipments',
    'workers',
    'material_assignments',
    'stock_movements',
    'pay_records',
    'financial_journal_entries',
    'financial_journal_lines',
    'business_action_proposals',
    'business_action_executions',
    'business_action_logs',
    'business_notes',
    'whatsapp_connections',
    'whatsapp_contacts',
    'whatsapp_conversations',
    'whatsapp_messages',
    'whatsapp_processing_jobs'
  ];
  nullable_tenant_tables TEXT[] := ARRAY[
    'whatsapp_webhook_events',
    'dead_letter_jobs',
    'media_assets'
  ];
BEGIN
  FOREACH tbl IN ARRAY strict_tenant_tables LOOP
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
  END LOOP;

  FOREACH tbl IN ARRAY nullable_tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS nullable_tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY nullable_tenant_isolation_policy ON %I USING (
        current_setting(''app.bypass_rls'', true) = ''on''
        OR company_id IS NULL
        OR company_id = NULLIF(current_setting(''app.current_company_id'', true), '''')::uuid
      ) WITH CHECK (
        current_setting(''app.bypass_rls'', true) = ''on''
        OR company_id IS NULL
        OR company_id = NULLIF(current_setting(''app.current_company_id'', true), '''')::uuid
      )',
      tbl
    );
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'insightloop_app') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO insightloop_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO insightloop_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO insightloop_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO insightloop_app';
  END IF;
END $$;
