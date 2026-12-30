import os from 'node:os';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import { closeMongo } from '../src/db/mongo.js';
import { closePostgres, connectPostgres, withSystemBypassRls } from '../src/db/postgres.js';
import { setLlmExecutorForTests } from '../src/modules/ai-intelligence/llm.client.js';
import { EntityResolverService } from '../src/modules/ai-intelligence/entityResolver.service.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { BillsService } from '../src/modules/bills/bills.service.js';
import { InventoryService } from '../src/modules/inventory/inventory.service.js';
import { LedgerService } from '../src/modules/ledger/ledger.service.js';
import { StorageService } from '../src/modules/storage/storage.service.js';
import { WorkersService } from '../src/modules/workers/workers.service.js';

const PG_TEST_URL =
  process.env.TEST_DATABASE_URL || 'postgresql://insightloop_app:insightloop_dev_pw@127.0.0.1:5432/insightloop_test';

async function cleanPg(): Promise<void> {
  const adminCandidates = [
    process.env.TEST_PG_ADMIN_URL,
    `postgresql://${os.userInfo().username}@127.0.0.1:5432/insightloop_test`,
    'postgresql://postgres:postgres@127.0.0.1:5432/insightloop_test',
  ].filter(Boolean) as string[];
  for (const url of adminCandidates) {
    const adminSql = postgres(url, { max: 1 });
    try {
      await adminSql.unsafe('TRUNCATE TABLE audit_logs CASCADE');
      break;
    } catch {
      // try next admin candidate
    } finally {
      await adminSql.end({ timeout: 2 });
    }
  }
  await withSystemBypassRls(async (tx) => {
    await tx.execute(sql`DELETE FROM approval_rules`);
    await tx.execute(sql`DELETE FROM login_history`);
    await tx.execute(sql`DELETE FROM password_reset_tokens`);
    await tx.execute(sql`DELETE FROM user_sessions`);
    await tx.execute(sql`DELETE FROM user_roles`);
    await tx.execute(sql`DELETE FROM roles`);
    await tx.execute(sql`DELETE FROM system_settings`);
    await tx.execute(sql`DELETE FROM whatsapp_assistant_logs`);
    await tx.execute(sql`DELETE FROM whatsapp_outbox_jobs`);
    await tx.execute(sql`DELETE FROM whatsapp_admin_users`);
    await tx.execute(sql`DELETE FROM whatsapp_automation_rules`);
    await tx.execute(sql`DELETE FROM whatsapp_templates`);
    await tx.execute(sql`DELETE FROM whatsapp_processing_jobs`);
    await tx.execute(sql`DELETE FROM whatsapp_webhook_events`);
    await tx.execute(sql`DELETE FROM whatsapp_messages`);
    await tx.execute(sql`DELETE FROM whatsapp_conversations`);
    await tx.execute(sql`DELETE FROM whatsapp_contacts`);
    await tx.execute(sql`DELETE FROM whatsapp_connections`);
    await tx.execute(sql`DELETE FROM storage_objects`);
    await tx.execute(sql`DELETE FROM migration_id_mappings`);
    await tx.execute(sql`DELETE FROM financial_journal_lines`);
    await tx.execute(sql`DELETE FROM financial_journal_entries`);
    await tx.execute(sql`DELETE FROM business_action_executions`);
    await tx.execute(sql`DELETE FROM business_action_logs`);
    await tx.execute(sql`DELETE FROM business_action_proposals`);
    await tx.execute(sql`DELETE FROM business_notes`);
    await tx.execute(sql`DELETE FROM contact_messages`);
    await tx.execute(sql`DELETE FROM pay_records`);
    await tx.execute(sql`DELETE FROM stock_movements`);
    await tx.execute(sql`DELETE FROM material_assignments`);
    await tx.execute(sql`DELETE FROM bill_shipments`);
    await tx.execute(sql`DELETE FROM bill_costs`);
    await tx.execute(sql`DELETE FROM bill_payments`);
    await tx.execute(sql`DELETE FROM bill_line_items`);
    await tx.execute(sql`DELETE FROM bills`);
    await tx.execute(sql`DELETE FROM inventory_items`);
    await tx.execute(sql`DELETE FROM warehouses`);
    await tx.execute(sql`DELETE FROM workers`);
    await tx.execute(sql`DELETE FROM company_sequences`);
    await tx.execute(sql`DELETE FROM company_memberships`);
    await tx.execute(sql`DELETE FROM users`);
    await tx.execute(sql`DELETE FROM companies`);
  });
}

describe('Unified AI Notebook & ERP Operations Agent (PostgreSQL 17)', () => {
  const prevEnv = {
    DATABASE_URL: env.DATABASE_URL,
    DB_BACKEND: env.DB_BACKEND,
    PG_MODULES: env.PG_MODULES,
    STORAGE_DRIVER: env.STORAGE_DRIVER,
    MONGODB_URI: env.MONGODB_URI,
    MONGODB_DB_NAME: env.MONGODB_DB_NAME,
  };

  let tokenA = '';
  let companyIdA = '';
  let tokenB = '';

  beforeAll(async () => {
    await closeMongo(true);
    env.DATABASE_URL = PG_TEST_URL;
    env.DB_BACKEND = 'postgres';
    env.STORAGE_DRIVER = 'postgres';
    env.MONGODB_URI = '';
    env.MONGODB_DB_NAME = '';
    StorageService.resetDriver();
    await connectPostgres();
  });

  afterAll(async () => {
    setLlmExecutorForTests(null);
    await cleanPg();
    await closePostgres();
    env.DATABASE_URL = prevEnv.DATABASE_URL;
    env.DB_BACKEND = prevEnv.DB_BACKEND;
    env.PG_MODULES = prevEnv.PG_MODULES;
    env.STORAGE_DRIVER = prevEnv.STORAGE_DRIVER;
    env.MONGODB_URI = prevEnv.MONGODB_URI;
    env.MONGODB_DB_NAME = prevEnv.MONGODB_DB_NAME;
    StorageService.resetDriver();
  });

  beforeEach(async () => {
    setLlmExecutorForTests(null);
    await cleanPg();
    const signupA = await AuthService.bootstrap({
      owner_name: 'Owner A',
      owner_email: 'owner-agent@company-a.test',
      password: 'Password123!',
      company_name: 'Agent Co A',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financial_year_start_month: 4,
    });
    tokenA = signupA.tokens.access;
    companyIdA = signupA.user.company_id;

    // Seed isolated company B in PG directly to test cross-tenant RLS boundary
    const { PgAuthRepository } = await import('../src/db/pg/tenants.pg.js');
    const { generateTokens } = await import('../src/utils/jwt.js');
    const compBId = crypto.randomUUID();
    const compBOid = await PgAuthRepository.createCompany({
      company_id: compBId,
      name: 'Agent Co B',
      email: 'owner-b@company-b.test',
    });
    const userBOid = await PgAuthRepository.createUser({
      name: 'Owner B',
      email: 'owner-b@company-b.test',
      company: compBOid,
      company_id: compBId,
      role: 'owner',
    });
    tokenB = generateTokens(
      { _id: userBOid, email: 'owner-b@company-b.test', name: 'Owner B', role: 'owner' },
      compBId
    ).access;
  });

  it('asks clarifying follow-up questions instead of assuming missing details, enforces tenant isolation, and executes worker/warehouse/inventory CRUD upon approval', async () => {
    // 1. User says "Create a worker" without name -> NEEDS_CLARIFICATION, 0 workers created
    setLlmExecutorForTests(async ({ userPrompt }) => {
      if (userPrompt.includes('Suresh Patel')) {
        return {
          intent: 'WORKER_MANAGEMENT',
          confidence: 0.95,
          operations: [
            {
              actionCode: 'CREATE_WORKER',
              classification: 'OPERATIONAL_CRUD',
              workerNameHint: 'Suresh Patel',
              workerPhone: '9811122233',
              workerAddress: 'Surat',
            },
          ],
          missingFields: [],
          clarificationQuestion: null,
          rationale: 'Create worker Suresh Patel with clarified details',
          requiresOwnerApproval: true,
        };
      }
      return {
        intent: 'WORKER_MANAGEMENT',
        confidence: 0.72,
        operations: [
          {
            actionCode: 'CREATE_WORKER',
            classification: 'OPERATIONAL_CRUD',
          },
        ],
        missingFields: ['worker_name'],
        clarificationQuestion: 'What is the worker name, phone number, and address?',
        rationale: 'Missing worker details',
        requiresOwnerApproval: true,
      };
    });

    const firstRes = await request(app)
      .post('/api/v1/business-notes')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'Create a worker' });
    expect(firstRes.status).toBe(201);
    expect(firstRes.body.note.interpretation_status).toBe('NEEDS_CLARIFICATION');
    expect(firstRes.body.proposal.status).toBe('NEEDS_CLARIFICATION');
    expect(firstRes.body.proposal.clarification_question).toContain('worker');

    const workersBefore = await request(app).get('/api/v1/workers').set('Authorization', `Bearer ${tokenA}`);
    expect(workersBefore.body).toHaveLength(0);

    const noteId = firstRes.body.note.id as string;

    // Cross-tenant follow-up attempt blocked cleanly (404)
    const crossTenantFollowup = await request(app)
      .post(`/api/v1/business-notes/${noteId}/followup`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ answer: 'Worker name is Hijack' });
    expect(crossTenantFollowup.status).toBe(404);

    // 2. Owner answers follow-up -> supersedes incomplete proposal and advances to PENDING_APPROVAL
    const followupRes = await request(app)
      .post(`/api/v1/business-notes/${noteId}/followup`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ answer: 'Name is Suresh Patel, phone 9811122233, address Surat' });
    expect(followupRes.status).toBe(200);
    expect(followupRes.body.note.interpretation_status).toBe('PROPOSAL_CREATED');
    expect(followupRes.body.proposal.status).toBe('PENDING_APPROVAL');
    expect(followupRes.body.proposal.operations[0].followup_history).toHaveLength(2);

    // Still 0 workers until human clicks Approve
    const workersStillZero = await request(app).get('/api/v1/workers').set('Authorization', `Bearer ${tokenA}`);
    expect(workersStillZero.body).toHaveLength(0);

    // 3. Approve -> worker created
    const approveWorker = await request(app)
      .post(`/api/v1/business-actions/${followupRes.body.proposal.id}/approve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: followupRes.body.proposal.version });
    expect(approveWorker.status).toBe(200);
    expect(approveWorker.body.status).toBe('EXECUTED');

    const workersAfter = await request(app).get('/api/v1/workers').set('Authorization', `Bearer ${tokenA}`);
    expect(workersAfter.body).toHaveLength(1);
    expect(workersAfter.body[0].name).toBe('Suresh Patel');

    // 4. Update worker + Delete worker via agent proposals
    setLlmExecutorForTests(async ({ userPrompt }) => {
      if (userPrompt.includes('Update worker Suresh Patel')) {
        return {
          intent: 'WORKER_MANAGEMENT',
          confidence: 0.94,
          operations: [
            {
              actionCode: 'UPDATE_WORKER',
              classification: 'OPERATIONAL_CRUD',
              workerNameHint: 'Suresh Patel',
              workerAddress: 'Ahmedabad',
            },
          ],
          missingFields: [],
          rationale: 'Update worker address',
          requiresOwnerApproval: true,
        };
      }
      return {
        intent: 'WORKER_MANAGEMENT',
        confidence: 0.95,
        operations: [
          {
            actionCode: 'DELETE_WORKER',
            classification: 'OPERATIONAL_CRUD',
            workerNameHint: 'Suresh Patel',
          },
        ],
        missingFields: [],
        rationale: 'Delete worker Suresh Patel',
        requiresOwnerApproval: true,
      };
    });

    const updNote = await request(app)
      .post('/api/v1/business-notes')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'Update worker Suresh Patel address to Ahmedabad' });
    expect(updNote.body.proposal.status).toBe('PENDING_APPROVAL');
    const updApprove = await request(app)
      .post(`/api/v1/business-actions/${updNote.body.proposal.id}/approve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: 1 });
    expect(updApprove.status).toBe(200);

    const delNote = await request(app)
      .post('/api/v1/business-notes')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'Delete worker Suresh Patel' });
    expect(delNote.body.proposal.warnings.some((w: string) => w.includes('Destructive'))).toBe(true);
    const delApprove = await request(app)
      .post(`/api/v1/business-actions/${delNote.body.proposal.id}/approve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: 1 });
    expect(delApprove.status).toBe(200);

    const workersFinal = await request(app).get('/api/v1/workers').set('Authorization', `Bearer ${tokenA}`);
    expect(workersFinal.body).toHaveLength(0);
  });

  it('executes bills CRUD, pakka conversion, shipment, assignment workflow, warehouse/inventory CRUD, ledger reversal, profile settings, and instant reads/exports/PDF downloads', async () => {
    // 1. Instant read / export / navigate directly inside unified notebook
    const exportNote = await request(app)
      .post('/api/v1/business-notes')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'Export business trends' });
    expect(exportNote.status).toBe(201);
    expect(exportNote.body.assistant_reply.action).toBe('download');
    expect(exportNote.body.assistant_reply.file_url).toContain('/media/exports/');

    const analyticsNote = await request(app)
      .post('/api/v1/business-notes')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'Show me revenue trends' });
    expect(analyticsNote.status).toBe(201);
    expect(analyticsNote.body.assistant_reply.action).toBe('display');

    const navNote = await request(app)
      .post('/api/v1/business-notes')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'Go to workers' });
    expect(navNote.status).toBe(201);
    expect(navNote.body.assistant_reply).toMatchObject({ action: 'navigate', url: '/workers' });

    // 2. Create Warehouse + Update Warehouse + Create Raw Inventory + Create Finished Inventory
    setLlmExecutorForTests(async ({ userPrompt }) => {
      if (userPrompt.includes('Create Main Godown')) {
        return {
          intent: 'WAREHOUSE_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'CREATE_WAREHOUSE', classification: 'OPERATIONAL_CRUD', warehouseNameHint: 'Main Godown', warehouseLocation: 'Ring Road' }],
          missingFields: [],
          rationale: 'Create warehouse',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Rename Main Godown')) {
        return {
          intent: 'WAREHOUSE_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'UPDATE_WAREHOUSE', classification: 'OPERATIONAL_CRUD', warehouseNameHint: 'Main Godown', warehouseLocation: 'Textile Market' }],
          missingFields: [],
          rationale: 'Update warehouse location',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Add raw Cotton Yarn')) {
        return {
          intent: 'INVENTORY_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'CREATE_INVENTORY_ITEM', classification: 'OPERATIONAL_CRUD', inventoryType: 'raw', inventoryNameHint: 'Cotton Yarn', inventoryUnit: 'kg', quantity: 200, costPrice: 150, warehouseNameHint: 'Main Godown' }],
          missingFields: [],
          rationale: 'Create raw Cotton Yarn stock',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Update Cotton Yarn')) {
        return {
          intent: 'INVENTORY_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'UPDATE_INVENTORY_ITEM', classification: 'OPERATIONAL_CRUD', inventoryType: 'raw', inventoryNameHint: 'Cotton Yarn', quantity: 250, costPrice: 160 }],
          missingFields: [],
          rationale: 'Update Cotton Yarn quantity & cost',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Create bill for Lotus Traders')) {
        return {
          intent: 'BILL_MANAGEMENT',
          confidence: 0.95,
          operations: [{
            actionCode: 'CREATE_ORDER_DRAFT',
            classification: 'OPERATIONAL_CRUD',
            billType: 'kacha',
            partyNameHint: 'Lotus Traders',
            partyPhoneHint: '9988776655',
            products: [{ productText: 'Silk Saree', quantity: 10, unit: 'pcs', rate: 800 }],
          }],
          missingFields: [],
          rationale: 'Create kacha bill for Lotus Traders',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Download PDF')) {
        return {
          intent: 'BILL_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'DOWNLOAD_BILL_PDF', classification: 'ANALYTICS_READ', partyNameHint: 'Lotus Traders' }],
          missingFields: [],
          rationale: 'Fetch PDF link for Lotus Traders bill',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Convert Lotus Traders')) {
        return {
          intent: 'BILL_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'CONVERT_BILL_TO_PAKKA', classification: 'OPERATIONAL_CRUD', partyNameHint: 'Lotus Traders', gstNumber: '24AAACL1234A1Z5', gstPercentage: 5 }],
          missingFields: [],
          rationale: 'Convert to pakka bill',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Update Lotus Traders')) {
        return {
          intent: 'BILL_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'UPDATE_BILL', classification: 'OPERATIONAL_CRUD', partyNameHint: 'Lotus Traders', buyerAddress: 'Ring Road Surat' }],
          missingFields: [],
          rationale: 'Update bill address',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Ship Lotus Traders')) {
        return {
          intent: 'BILL_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'CREATE_SHIPMENT', classification: 'OPERATIONAL_CRUD', partyNameHint: 'Lotus Traders', shipAll: true }],
          missingFields: [],
          rationale: 'Ship all order items',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Create worker Karan')) {
        return {
          intent: 'WORKER_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'CREATE_WORKER', classification: 'OPERATIONAL_CRUD', workerNameHint: 'Karan Loom', workerPhone: '9123456789' }],
          missingFields: [],
          rationale: 'Create worker Karan Loom',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Assign Cotton Yarn')) {
        return {
          intent: 'ASSIGNMENT_MANAGEMENT',
          confidence: 0.95,
          operations: [{
            actionCode: 'ASSIGN_MATERIAL',
            classification: 'OPERATIONAL_CRUD',
            workerNameHint: 'Karan Loom',
            partyNameHint: 'Lotus Traders',
            inventoryNameHint: 'Cotton Yarn',
            materialName: 'Silk Saree',
            quantity: 10,
            rawPerUnit: 2,
            pricePerUnit: 120,
          }],
          missingFields: [],
          rationale: 'Assign raw Cotton Yarn to Karan Loom',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Complete Karan assignment')) {
        return {
          intent: 'ASSIGNMENT_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'COMPLETE_ASSIGNMENT', classification: 'OPERATIONAL_CRUD', workerNameHint: 'Karan Loom', quantity: 10, rawReturnedQuantity: 1 }],
          missingFields: [],
          rationale: 'Complete assignment cleanly',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Update company profile')) {
        return {
          intent: 'SETTINGS_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'UPDATE_PROFILE_SETTINGS', classification: 'OPERATIONAL_CRUD', settingsPatch: { company_phone: '9876500000', ai_notebook_enabled: true } }],
          missingFields: [],
          rationale: 'Update company phone and settings',
          requiresOwnerApproval: true,
        };
      }
      return {
        intent: 'ADD_NOTE',
        confidence: 0.8,
        operations: [{ actionCode: 'ADD_NOTE', classification: 'INFO_NOTE', notes: userPrompt }],
        missingFields: [],
        rationale: 'Note saved',
        requiresOwnerApproval: true,
      };
    });

    const runAndApprove = async (text: string) => {
      const noteRes = await request(app)
        .post('/api/v1/business-notes')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ text });
      expect(noteRes.status).toBe(201);
      expect(noteRes.body.proposal.status).toBe('PENDING_APPROVAL');
      const appRes = await request(app)
        .post(`/api/v1/business-actions/${noteRes.body.proposal.id}/approve`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ version: 1 });
      expect(appRes.status).toBe(200);
      expect(appRes.body.status).toBe('EXECUTED');
      return appRes.body;
    };

    await runAndApprove('Create Main Godown');
    await runAndApprove('Rename Main Godown location');
    const rawCreated = await runAndApprove('Add raw Cotton Yarn');
    expect(rawCreated.executed_record_ids[0].type).toBe('inventory_raw');
    await runAndApprove('Update Cotton Yarn stock');

    const billCreated = await runAndApprove('Create bill for Lotus Traders');
    const createdBillId = billCreated.executed_record_ids[0].record_id as string;

    // Instant PDF download resolution without mutating anything
    const pdfQuery = await request(app)
      .post('/api/v1/business-notes')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'Download PDF for Lotus Traders bill' });
    expect(pdfQuery.status).toBe(201);
    expect(pdfQuery.body.assistant_reply).toMatchObject({
      action: 'download_pdf',
      bill_id: createdBillId,
      file_url: `/bills/${createdBillId}/pdf`,
    });

    await runAndApprove('Update Lotus Traders address');
    await runAndApprove('Convert Lotus Traders bill to pakka');
    await runAndApprove('Create worker Karan Loom');
    await runAndApprove('Assign Cotton Yarn to Karan Loom');
    await runAndApprove('Complete Karan assignment');
    await runAndApprove('Ship Lotus Traders order');
    await runAndApprove('Update company profile phone');

    // Verify ledger reverse group via proposal + execution
    const entry = await LedgerService.recordEntry(
      { companyId: companyIdA },
      {
        journalGroupId: 'grp-agent-rev-1',
        idempotencyKey: 'agent-rev-1',
        eventDate: new Date(),
        classification: 'CUSTOMER_ADVANCE',
        lines: [
          { account_type: 'CASH_BANK', account_label: 'Cash', debit: 100, credit: 0 },
          { account_type: 'CUSTOMER_ADVANCE_LIABILITY', account_label: 'Adv', debit: 0, credit: 100 },
        ],
        sourceType: 'business_note',
        sourceId: 'note-manual',
        proposalId: 'prop-manual',
        actionId: 'act-manual',
        notes: 'Test ledger entry',
        createdBy: 'owner-agent@company-a.test',
      }
    );
    expect(entry.journal_group_id).toBeTruthy();

    setLlmExecutorForTests(async () => ({
      intent: 'LEDGER_MANAGEMENT',
      confidence: 0.96,
      operations: [
        {
          actionCode: 'REVERSE_LEDGER_GROUP',
          classification: 'OPERATIONAL_CRUD',
          ledgerGroupId: entry.journal_group_id,
          reason: 'Duplicate entry',
        },
      ],
      missingFields: [],
      rationale: 'Reverse journal group',
      requiresOwnerApproval: true,
    }));
    const revExec = await runAndApprove('Reverse ledger group grp-agent-rev-1 because Duplicate entry');
    expect(revExec.executed_record_ids[0].type).toBe('ledger_reversal');

    // Update user profile name + Delete warehouse/bill/inventory & Cancel assignment
    setLlmExecutorForTests(async ({ userPrompt }) => {
      if (userPrompt.includes('Update owner name')) {
        return {
          intent: 'SETTINGS_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'UPDATE_PROFILE_SETTINGS', classification: 'OPERATIONAL_CRUD', settingsPatch: { name: 'Owner Updated' } }],
          missingFields: [],
          rationale: 'Update owner display name',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Cancel assignment for Karan')) {
        return {
          intent: 'ASSIGNMENT_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'CANCEL_ASSIGNMENT', classification: 'OPERATIONAL_CRUD', workerNameHint: 'Karan Loom' }],
          missingFields: [],
          rationale: 'Cancel open assignment',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Delete Cotton Yarn')) {
        return {
          intent: 'INVENTORY_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'DELETE_INVENTORY_ITEM', classification: 'OPERATIONAL_CRUD', inventoryType: 'raw', inventoryNameHint: 'Cotton Yarn' }],
          missingFields: [],
          rationale: 'Delete Cotton Yarn item',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Delete Main Godown')) {
        return {
          intent: 'WAREHOUSE_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'DELETE_WAREHOUSE', classification: 'OPERATIONAL_CRUD', warehouseNameHint: 'Main Godown' }],
          missingFields: [],
          rationale: 'Delete Main Godown',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Delete Lotus Traders bill')) {
        return {
          intent: 'BILL_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'DELETE_BILL', classification: 'OPERATIONAL_CRUD', partyNameHint: 'Lotus Traders' }],
          missingFields: [],
          rationale: 'Delete Lotus Traders bill',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Assign extra Cotton Yarn')) {
        return {
          intent: 'ASSIGNMENT_MANAGEMENT',
          confidence: 0.95,
          operations: [{
            actionCode: 'ASSIGN_MATERIAL',
            classification: 'OPERATIONAL_CRUD',
            workerNameHint: 'Karan Loom',
            partyNameHint: 'Lotus Traders',
            inventoryNameHint: 'Cotton Yarn',
            materialName: 'Silk Saree',
            quantity: 2,
          }],
          missingFields: [],
          rationale: 'Assign extra material',
          requiresOwnerApproval: true,
        };
      }
      return {
        intent: 'BILL_MANAGEMENT',
        confidence: 0.95,
        operations: [{ actionCode: 'SEND_BILL_WHATSAPP', classification: 'OPERATIONAL_CRUD', partyNameHint: 'Lotus Traders', partyPhoneHint: '9988776655' }],
        missingFields: [],
        rationale: 'Share bill via WhatsApp',
        requiresOwnerApproval: true,
      };
    });

    await runAndApprove('Update owner name');
    // Assign & cancel open assignment (after bill reopened or extra qty on another bill -> create a small draft bill first!)
    setLlmExecutorForTests(async ({ userPrompt }) => {
      if (userPrompt.includes('Create draft bill B2')) {
        return {
          intent: 'BILL_MANAGEMENT',
          confidence: 0.95,
          operations: [{
            actionCode: 'CREATE_ORDER_DRAFT',
            classification: 'OPERATIONAL_CRUD',
            billType: 'kacha',
            partyNameHint: 'Beta Client',
            partyPhoneHint: '9000000001',
            products: [{ productText: 'Silk Saree', quantity: 4, unit: 'pcs', rate: 500 }],
          }],
          missingFields: [],
          rationale: 'Create draft B2',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Assign B2')) {
        return {
          intent: 'ASSIGNMENT_MANAGEMENT',
          confidence: 0.95,
          operations: [{
            actionCode: 'ASSIGN_MATERIAL',
            classification: 'OPERATIONAL_CRUD',
            workerNameHint: 'Karan Loom',
            partyNameHint: 'Beta Client',
            inventoryNameHint: 'Cotton Yarn',
            materialName: 'Silk Saree',
            quantity: 2,
          }],
          missingFields: [],
          rationale: 'Assign B2',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Cancel B2 assignment')) {
        return {
          intent: 'ASSIGNMENT_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'CANCEL_ASSIGNMENT', classification: 'OPERATIONAL_CRUD', workerNameHint: 'Karan Loom' }],
          missingFields: [],
          rationale: 'Cancel open assignment',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Send B2 WhatsApp')) {
        return {
          intent: 'BILL_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'SEND_BILL_WHATSAPP', classification: 'OPERATIONAL_CRUD', partyNameHint: 'Beta Client', partyPhoneHint: '9000000001' }],
          missingFields: [],
          rationale: 'Share B2 on WhatsApp',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Create unused Silk Ribbon')) {
        return {
          intent: 'INVENTORY_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'CREATE_INVENTORY_ITEM', classification: 'OPERATIONAL_CRUD', inventoryType: 'raw', inventoryNameHint: 'Silk Ribbon', inventoryUnit: 'm', quantity: 5 }],
          missingFields: [],
          rationale: 'Create unused inventory item',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Create Spare Godown')) {
        return {
          intent: 'WAREHOUSE_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'CREATE_WAREHOUSE', classification: 'OPERATIONAL_CRUD', warehouseNameHint: 'Spare Godown', warehouseLocation: 'Annex' }],
          missingFields: [],
          rationale: 'Create unused warehouse',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Delete Silk Ribbon')) {
        return {
          intent: 'INVENTORY_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'DELETE_INVENTORY_ITEM', classification: 'OPERATIONAL_CRUD', inventoryType: 'raw', inventoryNameHint: 'Silk Ribbon' }],
          missingFields: [],
          rationale: 'Delete unused Silk Ribbon',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Delete Cotton Yarn')) {
        return {
          intent: 'INVENTORY_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'DELETE_INVENTORY_ITEM', classification: 'OPERATIONAL_CRUD', inventoryType: 'raw', inventoryNameHint: 'Cotton Yarn' }],
          missingFields: [],
          rationale: 'Attempt delete used Cotton Yarn',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Delete Spare Godown')) {
        return {
          intent: 'WAREHOUSE_MANAGEMENT',
          confidence: 0.95,
          operations: [{ actionCode: 'DELETE_WAREHOUSE', classification: 'OPERATIONAL_CRUD', warehouseNameHint: 'Spare Godown' }],
          missingFields: [],
          rationale: 'Delete Spare Godown',
          requiresOwnerApproval: true,
        };
      }
      return {
        intent: 'BILL_MANAGEMENT',
        confidence: 0.95,
        operations: [{ actionCode: 'DELETE_BILL', classification: 'OPERATIONAL_CRUD', partyNameHint: 'Beta Client' }],
        missingFields: [],
        rationale: 'Delete Beta Client bill',
        requiresOwnerApproval: true,
      };
    });

    await runAndApprove('Create draft bill B2');
    await runAndApprove('Assign B2 to Karan');
    await runAndApprove('Cancel B2 assignment');

    // SEND_BILL_WHATSAPP respects WhatsApp In-Development guard cleanly (400/503 without fake success)
    const waNote = await request(app).post('/api/v1/business-notes').set('Authorization', `Bearer ${tokenA}`).send({ text: 'Send B2 WhatsApp' });
    const waApprove = await request(app)
      .post(`/api/v1/business-actions/${waNote.body.proposal.id}/approve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: 1 });
    expect([400, 503]).toContain(waApprove.status);

    await runAndApprove('Delete Beta Client bill B2');

    // Deleting inventory item with stock movement history fails cleanly with 400 (never 500)
    const usedInvNote = await request(app).post('/api/v1/business-notes').set('Authorization', `Bearer ${tokenA}`).send({ text: 'Delete Cotton Yarn' });
    const usedInvApprove = await request(app)
      .post(`/api/v1/business-actions/${usedInvNote.body.proposal.id}/approve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ version: 1 });
    expect(usedInvApprove.status).toBe(400);

    // Unused inventory item & warehouse delete cleanly
    await runAndApprove('Create unused Silk Ribbon');
    await runAndApprove('Delete Silk Ribbon');
    await runAndApprove('Create Spare Godown');
    await runAndApprove('Delete Spare Godown');
  });

  it('never guesses on ambiguous entities, missing fields, or LLM read/PDF intents without enough data', async () => {
    // 1. Direct LLM read / export / navigate responses
    setLlmExecutorForTests(async ({ userPrompt }) => {
      if (userPrompt.includes('Query profit')) {
        return {
          intent: 'ANALYTICS_OR_EXPORT',
          confidence: 0.92,
          operations: [{ actionCode: 'ANALYTICS_QUERY', classification: 'ANALYTICS_READ', reportType: 'profit_analysis' }],
          missingFields: [],
          rationale: 'Show profit analysis',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Export payroll')) {
        return {
          intent: 'ANALYTICS_OR_EXPORT',
          confidence: 0.92,
          operations: [{ actionCode: 'EXPORT_REPORT', classification: 'ANALYTICS_READ', reportType: 'salary_payments' }],
          missingFields: [],
          rationale: 'Export salary payments CSV',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Open settings')) {
        return {
          intent: 'NAVIGATION',
          confidence: 0.92,
          operations: [{ actionCode: 'NAVIGATE_PAGE', classification: 'ANALYTICS_READ', navigateTo: '/settings' }],
          missingFields: [],
          rationale: 'Navigate to settings',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Ambiguous bill')) {
        return {
          intent: 'BILL_MANAGEMENT',
          confidence: 0.9,
          operations: [{ actionCode: 'DOWNLOAD_BILL_PDF', classification: 'ANALYTICS_READ', billNumberHint: 'INV-MISSING' }],
          missingFields: [],
          rationale: 'Download PDF',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('batch-two')) {
        return {
          intent: 'LEDGER_MANAGEMENT',
          confidence: 0.8,
          operations: [
            { actionCode: 'CREATE_WAREHOUSE', classification: 'OPERATIONAL_CRUD' },
            { actionCode: 'UPDATE_WAREHOUSE', classification: 'OPERATIONAL_CRUD' },
            { actionCode: 'ASSIGN_MATERIAL', classification: 'OPERATIONAL_CRUD' },
            { actionCode: 'REVERSE_LEDGER_GROUP', classification: 'OPERATIONAL_CRUD' },
            { actionCode: 'UPDATE_PROFILE_SETTINGS', classification: 'OPERATIONAL_CRUD' },
          ],
          missingFields: [],
          clarificationQuestion: null,
          rationale: 'Incomplete multi-op batch 2',
          requiresOwnerApproval: true,
        };
      }
      return {
        intent: 'INVENTORY_MANAGEMENT',
        confidence: 0.8,
        operations: [
          { actionCode: 'CREATE_INVENTORY_ITEM', classification: 'OPERATIONAL_CRUD', inventoryNameHint: 'Silk Thread' },
          { actionCode: 'CONVERT_BILL_TO_PAKKA', classification: 'OPERATIONAL_CRUD' },
          { actionCode: 'UPDATE_BILL', classification: 'OPERATIONAL_CRUD' },
          { actionCode: 'CREATE_SHIPMENT', classification: 'OPERATIONAL_CRUD' },
          { actionCode: 'UPDATE_WORKER', classification: 'OPERATIONAL_CRUD' },
          { actionCode: 'UPDATE_INVENTORY_ITEM', classification: 'OPERATIONAL_CRUD' },
        ],
        missingFields: [],
        clarificationQuestion: null,
        rationale: 'Incomplete multi-op batch 1',
        requiresOwnerApproval: true,
      };
    });

    const profitRes = await request(app).post('/api/v1/business-notes').set('Authorization', `Bearer ${tokenA}`).send({ text: 'Query profit' });
    expect(profitRes.body.assistant_reply.action).toBe('display');

    const payrollRes = await request(app).post('/api/v1/business-notes').set('Authorization', `Bearer ${tokenA}`).send({ text: 'Export payroll' });
    expect(payrollRes.body.assistant_reply.action).toBe('download');

    const navRes = await request(app).post('/api/v1/business-notes').set('Authorization', `Bearer ${tokenA}`).send({ text: 'Open settings' });
    expect(navRes.body.assistant_reply).toMatchObject({ action: 'navigate', url: '/settings' });

    const missingPdfRes = await request(app).post('/api/v1/business-notes').set('Authorization', `Bearer ${tokenA}`).send({ text: 'Ambiguous bill PDF' });
    expect(missingPdfRes.body.note.interpretation_status).toBe('NEEDS_CLARIFICATION');
    expect(missingPdfRes.body.proposal.clarification_question).toContain('Before I proceed, please clarify');

    const multiMissing1 = await request(app).post('/api/v1/business-notes').set('Authorization', `Bearer ${tokenA}`).send({ text: 'Do incomplete stuff batch-one' });
    expect(multiMissing1.body.proposal.status).toBe('NEEDS_CLARIFICATION');
    expect(multiMissing1.body.proposal.missing_fields).toEqual(
      expect.arrayContaining(['inventory_type', 'inventory_unit', 'bill_id', 'gst_number', 'gst_percentage', 'worker_id'])
    );

    const multiMissing2 = await request(app).post('/api/v1/business-notes').set('Authorization', `Bearer ${tokenA}`).send({ text: 'Do incomplete stuff batch-two' });
    expect(multiMissing2.body.proposal.status).toBe('NEEDS_CLARIFICATION');
    expect(multiMissing2.body.proposal.missing_fields).toEqual(
      expect.arrayContaining(['warehouse_name', 'ledger_group_id', 'reason', 'settings_patch'])
    );

    // 2. Multi-turn follow-up loop (asks twice -> then succeeds) + ambiguous resolver branches
    await InventoryService.createWarehouse({ companyId: companyIdA }, { name: 'Depot Alpha', location: 'East' });
    await InventoryService.createWarehouse({ companyId: companyIdA }, { name: 'Depot Beta', location: 'West' });
    const rawItem = await InventoryService.createItem({ companyId: companyIdA }, 'raw', { name: 'Thread Red', unit: 'kg', cost_price: 50, quantity: 100 });
    await InventoryService.createItem({ companyId: companyIdA }, 'semi_finished', { name: 'Thread Semi', unit: 'kg', selling_price: 90, quantity: 20 });
    const billOne = await BillsService.createBill({ companyId: companyIdA }, 'kacha', {
      buyer: { name: 'Ambig Buyer', phone: '9777711111' },
      products: [{ name: 'Cloth Roll', quantity: 5, rate: 200, unit: 'pcs' }],
    });
    await BillsService.createBill({ companyId: companyIdA }, 'pakka', {
      buyer: { name: 'Ambig Buyer', phone: '9777711111', gst_number: '24AAACA1234A1Z5' },
      gst_percentage: 5,
      products: [{ name: 'Cloth Roll', quantity: 3, rate: 250, unit: 'pcs' }],
    });
    const workerOne = await WorkersService.createWorker({ companyId: companyIdA }, { name: 'Multi Worker', phone: '9666611111' });
    await WorkersService.createMaterial({ companyId: companyIdA }, workerOne.id, { bill_id: billOne.id, material_name: 'Cloth Roll', quantity: 2, raw_item_id: rawItem.id });
    await WorkersService.createMaterial({ companyId: companyIdA }, workerOne.id, { bill_id: billOne.id, material_name: 'Cloth Roll', quantity: 2, raw_item_id: rawItem.id });

    expect((await EntityResolverService.resolveInventoryItemByHint({ companyId: companyIdA }, '')).matched).toBe(false);
    expect((await EntityResolverService.resolveInventoryItemByHint({ companyId: companyIdA }, 'Thread')).ambiguous).toBe(true);
    expect((await EntityResolverService.resolveInventoryItemByHint({ companyId: companyIdA }, 'Thread Semi', 'semi_finished')).itemType).toBe('semi_finished');
    expect((await EntityResolverService.resolveWarehouseByHint({ companyId: companyIdA }, '')).matched).toBe(false);
    expect((await EntityResolverService.resolveWarehouseByHint({ companyId: companyIdA }, 'Depot')).ambiguous).toBe(true);
    expect((await EntityResolverService.resolveWarehouseByHint({ companyId: companyIdA }, 'Depot Unknown')).matched).toBe(false);
    expect((await EntityResolverService.resolveBillAnyStatus({ companyId: companyIdA }, 'INV-NOPE')).matched).toBe(false);
    expect((await EntityResolverService.resolveBillAnyStatus({ companyId: companyIdA }, undefined, undefined, undefined)).matched).toBe(false);
    expect((await EntityResolverService.resolveBillAnyStatus({ companyId: companyIdA }, billOne.invoice_number)).billType).toBe('kacha');
    expect((await EntityResolverService.resolveBillAnyStatus({ companyId: companyIdA }, undefined, undefined, '9777711111')).ambiguous).toBe(true);
    expect((await EntityResolverService.resolveOpenAssignment({ companyId: companyIdA }, workerOne.id, 'None')).matched).toBe(false);
    expect((await EntityResolverService.resolveOpenAssignment({ companyId: companyIdA }, workerOne.id)).ambiguous).toBe(true);

    // Trigger notebook update checks with unmatched warehouse/inventory/assignment/raw + product rate=null
    setLlmExecutorForTests(async ({ userPrompt }) => {
      if (userPrompt.includes('Turn2')) {
        return {
          intent: 'BILL_MANAGEMENT',
          confidence: 0.9,
          operations: [{
            actionCode: 'CREATE_ORDER_DRAFT',
            classification: 'OPERATIONAL_CRUD',
            partyNameHint: 'Quick Client',
            products: [{ productText: 'Silk', quantity: 2, unit: 'pcs', rate: 300 }],
          }],
          missingFields: [],
          rationale: 'Now complete after 2 follow-ups',
          requiresOwnerApproval: true,
        };
      }
      if (userPrompt.includes('Turn1')) {
        return {
          intent: 'BILL_MANAGEMENT',
          confidence: 0.85,
          operations: [{
            actionCode: 'CREATE_ORDER_DRAFT',
            classification: 'OPERATIONAL_CRUD',
            partyNameHint: 'Quick Client',
            products: [{ productText: 'Silk', quantity: 2, unit: 'pcs', rate: null }],
          }],
          missingFields: [],
          rationale: 'Rate still missing',
          requiresOwnerApproval: true,
        };
      }
      return {
        intent: 'WAREHOUSE_MANAGEMENT',
        confidence: 0.8,
        operations: [
          { actionCode: 'UPDATE_WAREHOUSE', classification: 'OPERATIONAL_CRUD', warehouseNameHint: 'Missing WH' },
          { actionCode: 'UPDATE_INVENTORY_ITEM', classification: 'OPERATIONAL_CRUD', inventoryNameHint: 'Thread', quantity: 10 },
          { actionCode: 'ASSIGN_MATERIAL', classification: 'OPERATIONAL_CRUD', workerNameHint: 'Multi Worker', billNumberHint: billOne.invoice_number, inventoryNameHint: 'Missing Raw', materialName: 'Cloth Roll', quantity: 1 },
          { actionCode: 'COMPLETE_ASSIGNMENT', classification: 'OPERATIONAL_CRUD', workerNameHint: 'Multi Worker' },
        ],
        missingFields: [],
        rationale: 'Need clarification on ambiguous/missing targets',
        requiresOwnerApproval: true,
      };
    });

    const multiTurn1 = await request(app).post('/api/v1/business-notes').set('Authorization', `Bearer ${tokenA}`).send({ text: 'Run ambiguous updates' });
    expect(multiTurn1.body.note.interpretation_status).toBe('NEEDS_CLARIFICATION');
    const f1 = await request(app).post(`/api/v1/business-notes/${multiTurn1.body.note.id}/followup`).set('Authorization', `Bearer ${tokenA}`).send({ answer: 'Turn1: Quick Client 2 Silk' });
    expect(f1.body.note.interpretation_status).toBe('NEEDS_CLARIFICATION');
    const f2 = await request(app).post(`/api/v1/business-notes/${multiTurn1.body.note.id}/followup`).set('Authorization', `Bearer ${tokenA}`).send({ answer: 'Turn2: rate is 300' });
    expect(f2.body.proposal.status).toBe('PENDING_APPROVAL');
    expect(f2.body.proposal.operations[0].followup_history.length).toBeGreaterThanOrEqual(4);
  });
});
