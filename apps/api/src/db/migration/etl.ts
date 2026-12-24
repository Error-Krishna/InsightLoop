import fs from 'node:fs/promises';
import path from 'node:path';
import type { AbstractCursor, Db, Document } from 'mongodb';
import { eq, sql } from 'drizzle-orm';
import {
  billCosts,
  billLineItems,
  billPayments,
  bills,
  billShipments,
  businessActionExecutions,
  businessActionLogs,
  businessActionProposals,
  businessNotes,
  companies,
  companyMemberships,
  companySequences,
  contactMessages,
  deadLetterJobs,
  financialJournalEntries,
  financialJournalLines,
  inventoryItems,
  materialAssignments,
  migrationIdMappings,
  payRecords,
  stockMovements,
  users,
  warehouses,
  whatsappConnections,
  whatsappContacts,
  whatsappConversations,
  whatsappMessages,
  whatsappProcessingJobs,
  whatsappWebhookEvents,
  workers,
} from '../schema/index.js';
import { withSystemBypassRls } from '../postgres.js';
import { deterministicPgUuid } from './idMap.js';
import { assertBalancedJournalLines, toMoneyString, toPaisa, fromPaisa, toQtyString } from '../../utils/decimal.js';
import { logger } from '../../utils/logger.js';

export interface MigrationAnomaly {
  collection: string;
  mongoId: string;
  reason: string;
  details?: string;
}

export interface CollectionInventory {
  collection: string;
  mongoCount: number;
}

export interface ReconciliationCheck {
  collection: string;
  pgTable: string;
  mongoCount: number;
  pgCount: number;
  match: boolean;
}

export interface ReconciliationReport {
  passed: boolean;
  checkedAt: string;
  tableCounts: ReconciliationCheck[];
  financialParity: {
    mongoBillsGrandTotal: string;
    pgBillsGrandTotal: string;
    billsTotalMatch: boolean;
    mongoBillsPaidTotal: string;
    pgBillsPaidTotal: string;
    billsPaidMatch: boolean;
    mongoWorkerPayTotal: string;
    pgWorkerPayTotal: string;
    workerPayMatch: boolean;
    pgJournalTotalDebits: string;
    pgJournalTotalCredits: string;
    pgJournalBalanced: boolean;
  };
  orphanChecks: {
    unmappedCompanyReferences: number;
    unbalancedJournalEntries: number;
  };
}

export interface MigrationCheckpoint {
  startedAt: string;
  updatedAt: string;
  completedCollections: string[];
  lastIds: Record<string, string>;
  anomalies: MigrationAnomaly[];
}

export interface MigrationRunReport {
  durationMs: number;
  batchSize: number;
  migratedCounts: Record<string, number>;
  anomalies: MigrationAnomaly[];
  checkpointPath: string | null;
  reconciliation: ReconciliationReport;
}

export interface BackfillOptions {
  db: Db;
  batchSize?: number;
  checkpointPath?: string;
  resume?: boolean;
  retryAttempts?: number;
  dryRun?: boolean;
}

const INVENTORY_COLLECTIONS = [
  'company',
  'user',
  'warehouses',
  'workers',
  'inventory_items',
  'bills',
  'material_assignments',
  'pay_records',
  'stock_movements',
  'business_notes',
  'business_action_proposals',
  'business_action_executions',
  'business_action_logs',
  'financial_journal_entries',
  'whatsapp_connections',
  'whatsapp_contacts',
  'whatsapp_conversations',
  'whatsapp_messages',
  'whatsapp_webhook_events',
  'whatsapp_processing_jobs',
  'contact_message',
  'dead_letter_jobs',
] as const;

export function normalizeLegacyDate(value: unknown, fallback?: Date): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? (fallback ?? null) : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const raw = value.trim();
    const hasTz = /[zZ]$|[+-]\d{2}:\d{2}$/.test(raw);
    const parsed = new Date(hasTz ? raw : `${raw}+05:30`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return fallback ?? null;
}

export function extractRawId(val: unknown): string | null {
  if (!val) return null;
  if (typeof val === 'string') return val.trim() || null;
  if (typeof val === 'object') {
    const obj = val as { _id?: unknown; toHexString?: () => string; toString?: () => string };
    if (typeof obj.toHexString === 'function') return obj.toHexString();
    if (obj._id) return extractRawId(obj._id);
    if (typeof obj.toString === 'function') {
      const s = obj.toString();
      return s === '[object Object]' ? null : s;
    }
  }
  return null;
}

async function processCursorBatches<T extends Document>(
  cursor: AbstractCursor<T>,
  batchSize: number,
  handler: (batch: T[]) => Promise<void>
): Promise<number> {
  cursor.batchSize(batchSize);
  let total = 0;
  let batch: T[] = [];
  for await (const doc of cursor) {
    batch.push(doc);
    total += 1;
    if (batch.length >= batchSize) {
      await handler(batch);
      batch = [];
    }
  }
  if (batch.length > 0) {
    await handler(batch);
  }
  return total;
}

async function withRetries<T>(fn: () => Promise<T>, maxAttempts: number): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err: unknown) {
      attempt += 1;
      if (attempt >= maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, 150 * attempt));
    }
  }
}

export async function collectMongoInventory(db: Db): Promise<CollectionInventory[]> {
  const counts = await Promise.all(
    INVENTORY_COLLECTIONS.map(async (collection) => ({
      collection,
      mongoCount: await db.collection(collection).countDocuments(),
    }))
  );
  return counts;
}

async function loadCheckpoint(checkpointPath?: string, resume?: boolean): Promise<MigrationCheckpoint | null> {
  if (!checkpointPath || !resume) return null;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- reason: checkpointPath is explicitly provided by caller/CLI for migration resume state
    const raw = await fs.readFile(checkpointPath, 'utf8');
    return JSON.parse(raw) as MigrationCheckpoint;
  } catch {
    // SILENT-FALLBACK-REASON: Missing checkpoint file begins fresh run cleanly
    return null;
  }
}

async function saveCheckpoint(checkpointPath: string | undefined, state: MigrationCheckpoint): Promise<void> {
  if (!checkpointPath) return;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- reason: checkpointPath directory created explicitly for migration checkpoint persistence
  await fs.mkdir(path.dirname(checkpointPath), { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- reason: checkpointPath file written explicitly for migration resume state
  await fs.writeFile(checkpointPath, JSON.stringify(state, null, 2), 'utf8');
}

export async function runMongoToPgBackfill(options: BackfillOptions): Promise<MigrationRunReport> {
  const startedAtMs = Date.now();
  const db = options.db;
  const batchSize = Math.max(10, options.batchSize ?? 250);
  const retryAttempts = Math.max(1, options.retryAttempts ?? 3);

  const loadedCheckpoint = await loadCheckpoint(options.checkpointPath, options.resume);
  const checkpoint: MigrationCheckpoint = loadedCheckpoint ?? {
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    completedCollections: [],
    lastIds: {},
    anomalies: [],
  };

  const completedSet = new Set(checkpoint.completedCollections);
  const anomalies: MigrationAnomaly[] = [...checkpoint.anomalies];
  const migratedCounts: Record<string, number> = {};

  // Shared company lookup caches populated/refreshed from Mongo & PG
  const companyMongoIdToPgUuid = new Map<string, string>();
  const companyLegacyIdToPgUuid = new Map<string, string>();
  const workerMongoIdToPgUuid = new Map<string, string>();
  const billMongoIdToPgUuid = new Map<string, string>();
  const itemMongoIdToPgUuid = new Map<string, string>();
  const warehouseMongoIdToPgUuid = new Map<string, string>();
  const assignmentMongoIdToPgUuid = new Map<string, string>();
  const payRecordMongoIdToPgUuid = new Map<string, string>();
  const proposalMongoIdToPgUuid = new Map<string, string>();
  const contactMongoIdToPgUuid = new Map<string, string>();
  const conversationMongoIdToPgUuid = new Map<string, string>();

  const recordMappingRows = async (
    rows: { collectionName: string; mongoId: string; legacyStringId?: string | null; pgUuid: string; companyId?: string | null }[]
  ) => {
    if (rows.length === 0 || options.dryRun) return;
    await withSystemBypassRls(async (tx) => {
      await tx
        .insert(migrationIdMappings)
        .values(rows.map((r) => ({ ...r, legacyStringId: r.legacyStringId ?? null, companyId: r.companyId ?? null })))
        .onConflictDoNothing();
    });
  };

  const resolveCompanyUuid = (legacyCompanyId: unknown, companyMongoId?: unknown): string | null => {
    const legStr = typeof legacyCompanyId === 'string' ? legacyCompanyId.trim() : '';
    if (legStr && companyLegacyIdToPgUuid.has(legStr)) {
      return companyLegacyIdToPgUuid.get(legStr)!;
    }
    const mongoStr = extractRawId(companyMongoId);
    if (mongoStr && companyMongoIdToPgUuid.has(mongoStr)) {
      return companyMongoIdToPgUuid.get(mongoStr)!;
    }
    return null;
  };

  const markCollectionComplete = async (collection: string, lastId?: string) => {
    if (!completedSet.has(collection)) {
      completedSet.add(collection);
      checkpoint.completedCollections.push(collection);
    }
    if (lastId) {
      checkpoint.lastIds[collection] = lastId;
    }
    checkpoint.updatedAt = new Date().toISOString();
    checkpoint.anomalies = anomalies;
    await saveCheckpoint(options.checkpointPath, checkpoint);
  };

  // Pre-seed maps if resuming so dependent collections still have all FK lookups
  if (completedSet.size > 0 && !options.dryRun) {
    await withSystemBypassRls(async (tx) => {
      const existingCompanies = await tx
        .select({ id: companies.id, legacyCompanyId: companies.legacyCompanyId, legacyMongoId: companies.legacyMongoId })
        .from(companies);
      for (const c of existingCompanies) {
        companyLegacyIdToPgUuid.set(c.legacyCompanyId, c.id);
        if (c.legacyMongoId) companyMongoIdToPgUuid.set(c.legacyMongoId, c.id);
      }
      const existingMappings = await tx.select().from(migrationIdMappings);
      for (const m of existingMappings) {
        if (m.collectionName === 'workers') workerMongoIdToPgUuid.set(m.mongoId, m.pgUuid);
        if (m.collectionName === 'bills') billMongoIdToPgUuid.set(m.mongoId, m.pgUuid);
        if (m.collectionName === 'inventory_items') itemMongoIdToPgUuid.set(m.mongoId, m.pgUuid);
        if (m.collectionName === 'warehouses') warehouseMongoIdToPgUuid.set(m.mongoId, m.pgUuid);
        if (m.collectionName === 'material_assignments') assignmentMongoIdToPgUuid.set(m.mongoId, m.pgUuid);
        if (m.collectionName === 'pay_records') payRecordMongoIdToPgUuid.set(m.mongoId, m.pgUuid);
        if (m.collectionName === 'business_action_proposals') proposalMongoIdToPgUuid.set(m.mongoId, m.pgUuid);
        if (m.collectionName === 'whatsapp_contacts') contactMongoIdToPgUuid.set(m.mongoId, m.pgUuid);
        if (m.collectionName === 'whatsapp_conversations') conversationMongoIdToPgUuid.set(m.mongoId, m.pgUuid);
      }
    });
  }

  // 1. Companies
  migratedCounts.company = await processCursorBatches(
    db.collection('company').find().sort({ _id: 1 }),
    batchSize,
    async (batch) => {
      const rows = batch.map((doc) => {
        const mongoId = doc._id.toString();
        const legacyCompanyId = String(doc.company_id || mongoId);
        const pgUuid = deterministicPgUuid('company', legacyCompanyId);
        companyMongoIdToPgUuid.set(mongoId, pgUuid);
        companyLegacyIdToPgUuid.set(legacyCompanyId, pgUuid);
        return {
          id: pgUuid,
          legacyCompanyId,
          legacyMongoId: mongoId,
          name: String(doc.name || 'Unnamed Company'),
          businessType: (doc.business_type as string | undefined) ?? null,
          workspaceSettings: (doc.workspace_settings as Record<string, boolean> | undefined) ?? null,
          address: (doc.address as string | undefined) ?? null,
          email: (doc.email as string | undefined) ?? null,
          phone: (doc.phone as string | undefined) ?? null,
          gstNumber: (doc.gst_number as string | undefined) ?? null,
          logoUrl: (doc.logo_url as string | undefined) ?? null,
          stampUrl: (doc.stamp_url as string | undefined) ?? null,
          signatureUrl: (doc.signature_url as string | undefined) ?? null,
          bankAccountNumber: (doc.bank_account_number as string | undefined) ?? null,
          ifscCode: (doc.ifsc_code as string | undefined) ?? null,
          bankName: (doc.bank_name as string | undefined) ?? null,
          branchName: (doc.branch_name as string | undefined) ?? null,
          createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
          updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
        };
      });
      if (!completedSet.has('company') && !options.dryRun) {
        await withRetries(
          () =>
            withSystemBypassRls(async (tx) => {
              for (const row of rows) {
                await tx
                  .insert(companies)
                  .values(row)
                  .onConflictDoUpdate({
                    target: companies.legacyCompanyId,
                    set: {
                      name: row.name,
                      businessType: row.businessType,
                      workspaceSettings: row.workspaceSettings,
                      updatedAt: row.updatedAt,
                    },
                  });
              }
            }),
          retryAttempts
        );
        await recordMappingRows(
          rows.map((r) => ({
            collectionName: 'company',
            mongoId: r.legacyMongoId,
            legacyStringId: r.legacyCompanyId,
            pgUuid: r.id,
            companyId: r.id,
          }))
        );
      }
    }
  );
  if (!completedSet.has('company')) await markCollectionComplete('company');

  // 2. Users + company_memberships
  if (!completedSet.has('user')) {
    migratedCounts.user = await processCursorBatches(
      db.collection('user').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const userRows: typeof users.$inferInsert[] = [];
        const membershipRows: typeof companyMemberships.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const email = String(doc.email || '').trim().toLowerCase();
          if (!email) {
            anomalies.push({ collection: 'user', mongoId, reason: 'MISSING_EMAIL' });
            continue;
          }
          const companyUuid = resolveCompanyUuid(doc.company_id, doc.company);
          if (!companyUuid && (doc.company_id || doc.company)) {
            anomalies.push({
              collection: 'user',
              mongoId,
              reason: 'ORPHAN_COMPANY_FK',
              details: `company=${String(doc.company ?? '')}, company_id=${String(doc.company_id ?? '')}`,
            });
          }
          const pgUuid = deterministicPgUuid('user', mongoId);
          userRows.push({
            id: pgUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            legacyCompanyId: (doc.company_id as string | undefined) ?? null,
            name: (doc.name as string | undefined) ?? null,
            email,
            username: (doc.username as string | undefined) ?? null,
            passwordHash: (doc.password as string | undefined) ?? null,
            phone: (doc.phone as string | undefined) ?? null,
            location: (doc.location as string | undefined) ?? null,
            profilePic: (doc.profile_pic as string | undefined) ?? null,
            role: String(doc.role || 'owner'),
            subscription: String(doc.subscription || 'free'),
            notifications: (doc.notifications as Record<string, boolean> | undefined) ?? null,
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            lastLogin: normalizeLegacyDate(doc.last_login),
          });
          if (companyUuid) {
            membershipRows.push({
              companyId: companyUuid,
              userId: pgUuid,
              role: String(doc.role || 'owner'),
              isDefault: true,
              createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            });
          }
        }
        if (!options.dryRun && userRows.length > 0) {
          await withRetries(
            () =>
              withSystemBypassRls(async (tx) => {
                for (const u of userRows) {
                  await tx
                    .insert(users)
                    .values(u)
                    .onConflictDoUpdate({
                      target: users.email,
                      set: {
                        companyId: u.companyId,
                        passwordHash: u.passwordHash,
                        role: u.role,
                        lastLogin: u.lastLogin,
                      },
                    });
                }
                if (membershipRows.length > 0) {
                  await tx.insert(companyMemberships).values(membershipRows).onConflictDoNothing();
                }
              }),
            retryAttempts
          );
          await recordMappingRows(
            userRows.map((u) => ({
              collectionName: 'user',
              mongoId: u.legacyMongoId!,
              legacyStringId: u.email,
              pgUuid: u.id!,
              companyId: u.companyId ?? null,
            }))
          );
        }
      }
    );
    await markCollectionComplete('user');
  }

  // 3. Warehouses
  if (!completedSet.has('warehouses')) {
    migratedCounts.warehouses = await processCursorBatches(
      db.collection('warehouses').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof warehouses.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          if (!companyUuid) {
            anomalies.push({ collection: 'warehouses', mongoId, reason: 'ORPHAN_COMPANY_FK' });
            continue;
          }
          const pgUuid = deterministicPgUuid('warehouses', mongoId);
          warehouseMongoIdToPgUuid.set(mongoId, pgUuid);
          rows.push({
            id: pgUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            name: String(doc.name || 'Warehouse'),
            location: (doc.location as string | undefined) ?? null,
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () =>
              withSystemBypassRls(async (tx) => {
                for (const row of rows) {
                  await tx
                    .insert(warehouses)
                    .values(row)
                    .onConflictDoUpdate({
                      target: warehouses.id,
                      set: { name: row.name, location: row.location, updatedAt: row.updatedAt },
                    });
                }
              }),
            retryAttempts
          );
          await recordMappingRows(
            rows.map((r) => ({ collectionName: 'warehouses', mongoId: r.legacyMongoId!, pgUuid: r.id!, companyId: r.companyId }))
          );
        }
      }
    );
    await markCollectionComplete('warehouses');
  }

  // 4. Workers
  if (!completedSet.has('workers')) {
    migratedCounts.workers = await processCursorBatches(
      db.collection('workers').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof workers.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          if (!companyUuid) {
            anomalies.push({ collection: 'workers', mongoId, reason: 'ORPHAN_COMPANY_FK' });
            continue;
          }
          const pgUuid = deterministicPgUuid('workers', mongoId);
          workerMongoIdToPgUuid.set(mongoId, pgUuid);
          rows.push({
            id: pgUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            name: String(doc.name || 'Worker'),
            age: typeof doc.age === 'number' ? Math.round(doc.age) : null,
            address: (doc.address as string | undefined) ?? null,
            phone: (doc.phone as string | undefined) ?? null,
            imageUrl: (doc.image_url as string | undefined) ?? null,
            joiningDate: normalizeLegacyDate(doc.joining_date),
            isActive: doc.is_active !== false,
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () =>
              withSystemBypassRls(async (tx) => {
                for (const r of rows) {
                  await tx
                    .insert(workers)
                    .values(r)
                    .onConflictDoUpdate({
                      target: workers.id,
                      set: { name: r.name, phone: r.phone, isActive: r.isActive, updatedAt: r.updatedAt },
                    });
                }
              }),
            retryAttempts
          );
          await recordMappingRows(
            rows.map((r) => ({ collectionName: 'workers', mongoId: r.legacyMongoId!, pgUuid: r.id!, companyId: r.companyId }))
          );
        }
      }
    );
    await markCollectionComplete('workers');
  }

  // 5. Inventory Items
  if (!completedSet.has('inventory_items')) {
    migratedCounts.inventory_items = await processCursorBatches(
      db.collection('inventory_items').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof inventoryItems.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          if (!companyUuid) {
            anomalies.push({ collection: 'inventory_items', mongoId, reason: 'ORPHAN_COMPANY_FK' });
            continue;
          }
          const rawQty = Number(doc.quantity ?? 0);
          let safeQty = rawQty;
          if (rawQty < 0) {
            anomalies.push({
              collection: 'inventory_items',
              mongoId,
              reason: 'NEGATIVE_INVENTORY_CLAMPED',
              details: `original_quantity=${rawQty}`,
            });
            safeQty = 0;
          }
          const pgUuid = deterministicPgUuid('inventory_items', mongoId);
          itemMongoIdToPgUuid.set(mongoId, pgUuid);
          const whStr = extractRawId(doc.warehouse_id);
          const warehouseId = whStr ? (warehouseMongoIdToPgUuid.get(whStr) ?? null) : null;
          rows.push({
            id: pgUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            type: String(doc.type || 'raw'),
            name: String(doc.name || 'Item'),
            unit: (doc.unit as string | undefined) ?? null,
            sellingPrice: toMoneyString(doc.selling_price as number),
            costPrice: toMoneyString(doc.cost_price as number),
            quantity: toQtyString(safeQty),
            reorderLevel: toQtyString(doc.reorder_level as number),
            warehouseId,
            imageUrl: (doc.image_url as string | undefined) ?? null,
            sku: String(doc.sku || `SKU-MIG-${mongoId.slice(-8)}`),
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () =>
              withSystemBypassRls(async (tx) => {
                for (const r of rows) {
                  await tx
                    .insert(inventoryItems)
                    .values(r)
                    .onConflictDoUpdate({
                      target: inventoryItems.id,
                      set: {
                        quantity: r.quantity,
                        sellingPrice: r.sellingPrice,
                        costPrice: r.costPrice,
                        updatedAt: r.updatedAt,
                      },
                    });
                }
              }),
            retryAttempts
          );
          await recordMappingRows(
            rows.map((r) => ({
              collectionName: 'inventory_items',
              mongoId: r.legacyMongoId!,
              legacyStringId: r.sku,
              pgUuid: r.id!,
              companyId: r.companyId,
            }))
          );
        }
      }
    );
    await markCollectionComplete('inventory_items');
  }

  // 6. Bills + child line items, payments, costs, shipments
  if (!completedSet.has('bills')) {
    migratedCounts.bills = await processCursorBatches(
      db.collection('bills').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const billRows: typeof bills.$inferInsert[] = [];
        const lineRows: typeof billLineItems.$inferInsert[] = [];
        const paymentRows: typeof billPayments.$inferInsert[] = [];
        const costRows: typeof billCosts.$inferInsert[] = [];
        const shipmentRows: typeof billShipments.$inferInsert[] = [];

        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          if (!companyUuid) {
            anomalies.push({ collection: 'bills', mongoId, reason: 'ORPHAN_COMPANY_FK' });
            continue;
          }
          const pgUuid = deterministicPgUuid('bills', mongoId);
          billMongoIdToPgUuid.set(mongoId, pgUuid);
          const buyer = (doc.buyer as Record<string, string> | undefined) ?? {};
          billRows.push({
            id: pgUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            billType: String(doc.bill_type || doc.type || 'kacha'),
            invoiceNumber: (doc.invoice_number as string | undefined) ?? null,
            orderStatus: (doc.order_status as string | undefined) ?? null,
            workflow: (doc.workflow as string | undefined) ?? null,
            buyerName: buyer.name ?? null,
            buyerAddress: buyer.address ?? null,
            buyerGstNumber: buyer.gst_number ?? null,
            buyerPhone: buyer.phone ?? null,
            subtotal: toMoneyString(doc.subtotal as number),
            gstPercentage: toMoneyString(doc.gst_percentage as number),
            gstAmount: toMoneyString(doc.gst_amount as number),
            discount: toMoneyString(doc.discount as number),
            grandTotal: toMoneyString(doc.grand_total as number),
            profitSuggestedAmount:
              doc.profit_suggested_amount != null ? toMoneyString(doc.profit_suggested_amount as number) : null,
            profitConfirmed: Boolean(doc.profit_confirmed),
            profitConfirmedAt: normalizeLegacyDate(doc.profit_confirmed_at),
            profitConfirmedAmount:
              doc.profit_confirmed_amount != null ? toMoneyString(doc.profit_confirmed_amount as number) : null,
            shipmentConfirmed: Boolean(doc.shipment_confirmed),
            shipmentConfirmedAt: normalizeLegacyDate(doc.shipment_confirmed_at),
            readyToDeliver: (doc.ready_to_deliver as typeof bills.$inferInsert['readyToDeliver']) ?? null,
            workerAssignmentIds: Array.isArray(doc.worker_assignment_ids)
              ? doc.worker_assignment_ids.map(String)
              : null,
            billDate: normalizeLegacyDate(doc.date ?? doc.created_at),
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });

          const products = Array.isArray(doc.products) ? doc.products : [];
          products.forEach((p: Record<string, unknown>, idx: number) => {
            const invStr = extractRawId(p.inventory_item_id);
            const inventoryItemId = invStr ? (itemMongoIdToPgUuid.get(invStr) ?? null) : null;
            lineRows.push({
              companyId: companyUuid,
              billId: pgUuid,
              inventoryItemId,
              lineIndex: idx,
              name: String(p.name || 'Item'),
              description: (p.description as string | undefined) ?? null,
              quantity: toQtyString(p.quantity as number),
              rate: toMoneyString(p.rate as number),
              unit: (p.unit as string | undefined) ?? null,
              total: toMoneyString((p.total ?? p.amount) as number),
              amount: toMoneyString((p.amount ?? p.total) as number),
              discount: toMoneyString(p.discount as number),
              tax: toMoneyString(p.tax as number),
              taxRate: toMoneyString(p.tax_rate as number),
            });
          });

          const payments = Array.isArray(doc.payments) ? doc.payments : [];
          for (const pay of payments as Record<string, unknown>[]) {
            const amtPaisa = toPaisa(pay.amount as number);
            if (amtPaisa <= 0n) {
              anomalies.push({
                collection: 'bills',
                mongoId,
                reason: 'NON_POSITIVE_BILL_PAYMENT_SKIPPED',
                details: `amount=${String(pay.amount)}`,
              });
              continue;
            }
            paymentRows.push({
              companyId: companyUuid,
              billId: pgUuid,
              amount: fromPaisa(amtPaisa),
              paymentMode: (pay.payment_mode as string | undefined) ?? null,
              paymentDate: normalizeLegacyDate(pay.date, new Date())!,
              notes: (pay.notes as string | undefined) ?? null,
              createdAt: normalizeLegacyDate(pay.date ?? doc.created_at, new Date())!,
            });
          }

          for (const c of (Array.isArray(doc.transportation_costs) ? doc.transportation_costs : []) as Record<
            string,
            unknown
          >[]) {
            costRows.push({
              companyId: companyUuid,
              billId: pgUuid,
              costType: 'transportation',
              amount: toMoneyString(c.amount as number),
              description: (c.description as string | undefined) ?? null,
              costDate: normalizeLegacyDate(c.date, new Date())!,
              notes: (c.notes as string | undefined) ?? null,
              createdAt: normalizeLegacyDate(c.date ?? doc.created_at, new Date())!,
            });
          }
          for (const c of (Array.isArray(doc.misc_costs) ? doc.misc_costs : []) as Record<string, unknown>[]) {
            costRows.push({
              companyId: companyUuid,
              billId: pgUuid,
              costType: 'misc',
              amount: toMoneyString(c.amount as number),
              description: (c.description as string | undefined) ?? null,
              costDate: normalizeLegacyDate(c.date, new Date())!,
              notes: (c.notes as string | undefined) ?? null,
              createdAt: normalizeLegacyDate(c.date ?? doc.created_at, new Date())!,
            });
          }

          for (const s of (Array.isArray(doc.shipments) ? doc.shipments : []) as Record<string, unknown>[]) {
            shipmentRows.push({
              companyId: companyUuid,
              billId: pgUuid,
              shipmentId: String(s.shipment_id || mongoId),
              shipmentDate: normalizeLegacyDate(s.date, new Date())!,
              notes: (s.notes as string | undefined) ?? null,
              items: Array.isArray(s.items) ? (s.items as typeof billShipments.$inferInsert['items']) : [],
              createdAt: normalizeLegacyDate(s.date ?? doc.created_at, new Date())!,
            });
          }
        }

        if (!options.dryRun && billRows.length > 0) {
          await withRetries(
            () =>
              withSystemBypassRls(async (tx) => {
                for (const b of billRows) {
                  await tx
                    .insert(bills)
                    .values(b)
                    .onConflictDoUpdate({
                      target: bills.id,
                      set: {
                        orderStatus: b.orderStatus,
                        grandTotal: b.grandTotal,
                        profitConfirmed: b.profitConfirmed,
                        profitConfirmedAmount: b.profitConfirmedAmount,
                        updatedAt: b.updatedAt,
                      },
                    });
                  await tx.delete(billLineItems).where(eq(billLineItems.billId, b.id!));
                  await tx.delete(billPayments).where(eq(billPayments.billId, b.id!));
                  await tx.delete(billCosts).where(eq(billCosts.billId, b.id!));
                  await tx.delete(billShipments).where(eq(billShipments.billId, b.id!));
                }
                if (lineRows.length > 0) await tx.insert(billLineItems).values(lineRows);
                if (paymentRows.length > 0) await tx.insert(billPayments).values(paymentRows);
                if (costRows.length > 0) await tx.insert(billCosts).values(costRows);
                if (shipmentRows.length > 0) await tx.insert(billShipments).values(shipmentRows);
              }),
            retryAttempts
          );
          await recordMappingRows(
            billRows.map((b) => ({
              collectionName: 'bills',
              mongoId: b.legacyMongoId!,
              legacyStringId: b.invoiceNumber ?? null,
              pgUuid: b.id!,
              companyId: b.companyId,
            }))
          );
        }
      }
    );
    await markCollectionComplete('bills');
  }

  // 7. Material Assignments
  if (!completedSet.has('material_assignments')) {
    migratedCounts.material_assignments = await processCursorBatches(
      db.collection('material_assignments').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof materialAssignments.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          const rawWorker = extractRawId(doc.worker_id) ?? extractRawId(doc.worker);
          const workerUuid = rawWorker ? workerMongoIdToPgUuid.get(rawWorker) : undefined;
          if (!companyUuid || !workerUuid) {
            anomalies.push({
              collection: 'material_assignments',
              mongoId,
              reason: !companyUuid ? 'ORPHAN_COMPANY_FK' : 'ORPHAN_WORKER_FK',
              details: `worker=${String(rawWorker ?? 'null')}`,
            });
            continue;
          }
          const pgUuid = deterministicPgUuid('material_assignments', mongoId);
          assignmentMongoIdToPgUuid.set(mongoId, pgUuid);
          const billStr = extractRawId(doc.bill_id);
          const finStr = extractRawId(doc.finished_item_id);
          const rawStr = extractRawId(doc.raw_item_id);
          const payStr = extractRawId(doc.pay_record_id);

          rows.push({
            id: pgUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            workerId: workerUuid,
            billId: billStr ? (billMongoIdToPgUuid.get(billStr) ?? null) : null,
            finishedItemId: finStr ? (itemMongoIdToPgUuid.get(finStr) ?? null) : null,
            rawItemId: rawStr ? (itemMongoIdToPgUuid.get(rawStr) ?? null) : null,
            materialName: String(doc.material_name || 'Material'),
            quantity: toQtyString(doc.quantity as number),
            pricePerUnit: toMoneyString(doc.price_per_unit as number),
            unit: (doc.unit as string | undefined) ?? null,
            status: String(doc.status || 'open'),
            wageAmount: toMoneyString(doc.wage_amount as number),
            payRecordId: payStr ? deterministicPgUuid('pay_records', payStr) : null,
            syncedToInventory: Boolean(doc.synced_to_inventory),
            notes: (doc.notes as string | undefined) ?? null,
            assignmentDate: normalizeLegacyDate(doc.assignment_date ?? doc.created_at, new Date())!,
            completedAt: normalizeLegacyDate(doc.completed_at),
            wastageQuantity: doc.wastage_quantity != null ? toQtyString(doc.wastage_quantity as number) : null,
            rawItemName: (doc.raw_item_name as string | undefined) ?? null,
            rawUnit: (doc.raw_unit as string | undefined) ?? null,
            rawPerUnit: doc.raw_per_unit != null ? String(Number(doc.raw_per_unit).toFixed(4)) : null,
            rawIssues: Array.isArray(doc.raw_issues)
              ? (doc.raw_issues as typeof materialAssignments.$inferInsert['rawIssues'])
              : null,
            rawIssuedQuantity: toQtyString(doc.raw_issued_quantity as number),
            rawReturnedQuantity: toQtyString(doc.raw_returned_quantity as number),
            producedQuantity: toQtyString(doc.produced_quantity as number),
            batches: Array.isArray(doc.batches)
              ? (doc.batches as typeof materialAssignments.$inferInsert['batches'])
              : null,
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () =>
              withSystemBypassRls(async (tx) => {
                for (const r of rows) {
                  await tx
                    .insert(materialAssignments)
                    .values(r)
                    .onConflictDoUpdate({
                      target: materialAssignments.id,
                      set: { status: r.status, wageAmount: r.wageAmount, producedQuantity: r.producedQuantity, updatedAt: r.updatedAt },
                    });
                }
              }),
            retryAttempts
          );
          await recordMappingRows(
            rows.map((r) => ({ collectionName: 'material_assignments', mongoId: r.legacyMongoId!, pgUuid: r.id!, companyId: r.companyId }))
          );
        }
      }
    );
    await markCollectionComplete('material_assignments');
  }

  // 8. Pay Records
  if (!completedSet.has('pay_records')) {
    migratedCounts.pay_records = await processCursorBatches(
      db.collection('pay_records').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof payRecords.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          const rawWorker = extractRawId(doc.worker_id) ?? extractRawId(doc.worker);
          const workerUuid = rawWorker ? workerMongoIdToPgUuid.get(rawWorker) : undefined;
          if (!companyUuid || !workerUuid) {
            anomalies.push({
              collection: 'pay_records',
              mongoId,
              reason: !companyUuid ? 'ORPHAN_COMPANY_FK' : 'ORPHAN_WORKER_FK',
              details: `worker=${String(rawWorker ?? 'null')}`,
            });
            continue;
          }
          const pgUuid = deterministicPgUuid('pay_records', mongoId);
          payRecordMongoIdToPgUuid.set(mongoId, pgUuid);
          const billStr = extractRawId(doc.bill_id);
          const assignStr = extractRawId(doc.source_assignment_id);

          rows.push({
            id: pgUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            workerId: workerUuid,
            billId: billStr ? (billMongoIdToPgUuid.get(billStr) ?? null) : null,
            sourceAssignmentId: assignStr ? (assignmentMongoIdToPgUuid.get(assignStr) ?? null) : null,
            productName: (doc.product_name as string | undefined) ?? null,
            unitsProduced: toQtyString(doc.units_produced as number),
            ratePerUnit: toMoneyString(doc.rate_per_unit as number),
            amountPaid: toMoneyString(Math.max(0, Number(doc.amount_paid ?? 0))),
            paid: Boolean(doc.paid),
            notes: (doc.notes as string | undefined) ?? null,
            recordDate: normalizeLegacyDate(doc.date ?? doc.created_at, new Date())!,
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () =>
              withSystemBypassRls(async (tx) => {
                for (const r of rows) {
                  await tx
                    .insert(payRecords)
                    .values(r)
                    .onConflictDoUpdate({
                      target: payRecords.id,
                      set: { amountPaid: r.amountPaid, paid: r.paid, updatedAt: r.updatedAt },
                    });
                }
              }),
            retryAttempts
          );
          await recordMappingRows(
            rows.map((r) => ({ collectionName: 'pay_records', mongoId: r.legacyMongoId!, pgUuid: r.id!, companyId: r.companyId }))
          );
        }
      }
    );
    await markCollectionComplete('pay_records');
  }

  // 9. Stock Movements
  if (!completedSet.has('stock_movements')) {
    migratedCounts.stock_movements = await processCursorBatches(
      db.collection('stock_movements').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof stockMovements.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          const itemStr = extractRawId(doc.item_id);
          const itemUuid = itemStr ? itemMongoIdToPgUuid.get(itemStr) : undefined;
          if (!companyUuid || !itemUuid) {
            anomalies.push({
              collection: 'stock_movements',
              mongoId,
              reason: !companyUuid ? 'ORPHAN_COMPANY_FK' : 'ORPHAN_ITEM_FK',
            });
            continue;
          }
          const pgUuid = deterministicPgUuid('stock_movements', mongoId);
          const billStr = extractRawId(doc.bill_id);
          const assignStr = extractRawId(doc.assignment_id);
          const workerStr = extractRawId(doc.worker_id);
          rows.push({
            id: pgUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            movementDate: normalizeLegacyDate(doc.date ?? doc.created_at, new Date())!,
            type: String(doc.type || 'production_in'),
            itemId: itemUuid,
            itemName: String(doc.item_name || 'Item'),
            quantity: toQtyString(doc.quantity as number),
            billId: billStr ? (billMongoIdToPgUuid.get(billStr) ?? null) : null,
            assignmentId: assignStr ? (assignmentMongoIdToPgUuid.get(assignStr) ?? null) : null,
            workerId: workerStr ? (workerMongoIdToPgUuid.get(workerStr) ?? null) : null,
            notes: String(doc.notes || ''),
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () =>
              withSystemBypassRls(async (tx) => {
                await tx.insert(stockMovements).values(rows).onConflictDoNothing();
              }),
            retryAttempts
          );
          await recordMappingRows(
            rows.map((r) => ({ collectionName: 'stock_movements', mongoId: r.legacyMongoId!, pgUuid: r.id!, companyId: r.companyId }))
          );
        }
      }
    );
    await markCollectionComplete('stock_movements');
  }

  // 10. Business Notes & Approvals
  if (!completedSet.has('business_notes')) {
    migratedCounts.business_notes = await processCursorBatches(
      db.collection('business_notes').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof businessNotes.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          if (!companyUuid) {
            anomalies.push({ collection: 'business_notes', mongoId, reason: 'ORPHAN_COMPANY_FK' });
            continue;
          }
          rows.push({
            id: deterministicPgUuid('business_notes', mongoId),
            legacyMongoId: mongoId,
            companyId: companyUuid,
            originalText: String(doc.original_text || ''),
            channel: String(doc.channel || 'website'),
            authorEmail: String(doc.author_email || ''),
            sourceMessageId: (doc.source_message_id as string | undefined) ?? null,
            sourcePhone: (doc.source_phone as string | undefined) ?? null,
            interpretationVersion: Number(doc.interpretation_version ?? 0),
            interpretationStatus: String(doc.interpretation_status || 'RECEIVED'),
            aiIntent: (doc.ai_intent as string | undefined) ?? null,
            aiConfidence: doc.ai_confidence != null ? Number(doc.ai_confidence).toFixed(4) : null,
            aiRationale: (doc.ai_rationale as string | undefined) ?? null,
            clarificationQuestion: (doc.clarification_question as string | undefined) ?? null,
            errorMessage: (doc.error_message as string | undefined) ?? null,
            proposalIds: Array.isArray(doc.proposal_ids) ? doc.proposal_ids.map(String) : [],
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(businessNotes).values(rows).onConflictDoNothing()),
            retryAttempts
          );
        }
      }
    );
    await markCollectionComplete('business_notes');
  }

  if (!completedSet.has('business_action_proposals')) {
    migratedCounts.business_action_proposals = await processCursorBatches(
      db.collection('business_action_proposals').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof businessActionProposals.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          if (!companyUuid) {
            anomalies.push({ collection: 'business_action_proposals', mongoId, reason: 'ORPHAN_COMPANY_FK' });
            continue;
          }
          const pgUuid = deterministicPgUuid('business_action_proposals', mongoId);
          proposalMongoIdToPgUuid.set(mongoId, pgUuid);
          rows.push({
            id: pgUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            version: Number(doc.version ?? 1),
            status: String(doc.status || 'PENDING_APPROVAL'),
            sourceType: String(doc.source_type || 'business_note'),
            sourceId: String(doc.source_id || mongoId),
            conversationId: (doc.conversation_id as string | undefined) ?? null,
            sourceChannel: String(doc.source_channel || 'website'),
            actorLabel: String(doc.actor_label || ''),
            originalText: String(doc.original_text || ''),
            intent: String(doc.intent || 'ADD_NOTE'),
            confidence: Number(doc.confidence ?? 0).toFixed(4),
            missingFields: Array.isArray(doc.missing_fields) ? doc.missing_fields.map(String) : [],
            clarificationQuestion: (doc.clarification_question as string | undefined) ?? null,
            rationale: String(doc.rationale || ''),
            warnings: Array.isArray(doc.warnings) ? doc.warnings.map(String) : [],
            operations: Array.isArray(doc.operations)
              ? (doc.operations as typeof businessActionProposals.$inferInsert['operations'])
              : [],
            executedRecordIds: Array.isArray(doc.executed_record_ids)
              ? (doc.executed_record_ids as typeof businessActionProposals.$inferInsert['executedRecordIds'])
              : [],
            journalGroupId: doc.journal_group_id
              ? deterministicPgUuid('journal_groups', String(doc.journal_group_id))
              : null,
            approvedBy: (doc.approved_by as string | undefined) ?? null,
            rejectedBy: (doc.rejected_by as string | undefined) ?? null,
            rejectionReason: (doc.rejection_reason as string | undefined) ?? null,
            failureReason: (doc.failure_reason as string | undefined) ?? null,
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(businessActionProposals).values(rows).onConflictDoNothing()),
            retryAttempts
          );
          await recordMappingRows(
            rows.map((r) => ({
              collectionName: 'business_action_proposals',
              mongoId: r.legacyMongoId!,
              pgUuid: r.id!,
              companyId: r.companyId,
            }))
          );
        }
      }
    );
    await markCollectionComplete('business_action_proposals');
  }

  if (!completedSet.has('business_action_executions')) {
    migratedCounts.business_action_executions = await processCursorBatches(
      db.collection('business_action_executions').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof businessActionExecutions.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          const propUuid = proposalMongoIdToPgUuid.get(String(doc.proposal_id || ''));
          if (!companyUuid || !propUuid) {
            anomalies.push({ collection: 'business_action_executions', mongoId, reason: 'ORPHAN_FK' });
            continue;
          }
          rows.push({
            id: deterministicPgUuid('business_action_executions', mongoId),
            legacyMongoId: mongoId,
            companyId: companyUuid,
            proposalId: propUuid,
            actionId: String(doc.action_id || 'action-0'),
            resultType: String(doc.result_type || ''),
            resultRecordId: String(doc.result_record_id || ''),
            journalGroupId: doc.journal_group_id
              ? deterministicPgUuid('journal_groups', String(doc.journal_group_id))
              : null,
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(businessActionExecutions).values(rows).onConflictDoNothing()),
            retryAttempts
          );
        }
      }
    );
    await markCollectionComplete('business_action_executions');
  }

  if (!completedSet.has('business_action_logs')) {
    migratedCounts.business_action_logs = await processCursorBatches(
      db.collection('business_action_logs').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof businessActionLogs.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          const propUuid = proposalMongoIdToPgUuid.get(String(doc.proposal_id || ''));
          if (!companyUuid || !propUuid) {
            anomalies.push({ collection: 'business_action_logs', mongoId, reason: 'ORPHAN_FK' });
            continue;
          }
          rows.push({
            id: deterministicPgUuid('business_action_logs', mongoId),
            legacyMongoId: mongoId,
            companyId: companyUuid,
            proposalId: propUuid,
            eventType: String(doc.event_type || 'CREATED'),
            actorEmail: String(doc.actor_email || 'system'),
            actorRole: String(doc.actor_role || 'system'),
            beforeSnapshot: doc.before_snapshot ?? null,
            afterSnapshot: doc.after_snapshot ?? null,
            resultRefs: doc.result_refs ?? null,
            correlationId: String(doc.correlation_id || mongoId),
            timestamp: normalizeLegacyDate(doc.timestamp, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(businessActionLogs).values(rows).onConflictDoNothing()),
            retryAttempts
          );
        }
      }
    );
    await markCollectionComplete('business_action_logs');
  }

  // 11. Financial Journal Entries & Normalized Lines (Double-Entry Validation Enforced)
  if (!completedSet.has('financial_journal_entries')) {
    migratedCounts.financial_journal_entries = await processCursorBatches(
      db.collection('financial_journal_entries').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const entryRows: typeof financialJournalEntries.$inferInsert[] = [];
        const lineRows: typeof financialJournalLines.$inferInsert[] = [];

        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          if (!companyUuid) {
            anomalies.push({ collection: 'financial_journal_entries', mongoId, reason: 'ORPHAN_COMPANY_FK' });
            continue;
          }
          const lines = Array.isArray(doc.lines) ? doc.lines : [];
          let balanced;
          try {
            balanced = assertBalancedJournalLines(
              lines as readonly { debit: number | string; credit: number | string }[]
            );
          } catch (err: unknown) {
            logger.warn({ err, mongoId }, 'Skipped unbalanced journal entry during ETL backfill; recorded anomaly');
            anomalies.push({
              collection: 'financial_journal_entries',
              mongoId,
              reason: 'UNBALANCED_JOURNAL_ENTRY',
              details: err instanceof Error ? err.message : String(err),
            });
            continue;
          }

          const entryUuid = deterministicPgUuid('financial_journal_entries', mongoId);
          const groupUuid = deterministicPgUuid('journal_groups', String(doc.journal_group_id || mongoId));
          const billStr = extractRawId(doc.bill_id);
          const payStr = extractRawId(doc.pay_record_id);
          const propStr = extractRawId(doc.proposal_id);

          entryRows.push({
            id: entryUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            journalGroupId: groupUuid,
            idempotencyKey: (doc.idempotency_key as string | undefined) ?? null,
            eventDate: normalizeLegacyDate(doc.event_date ?? doc.created_at, new Date())!,
            classification: String(doc.classification || 'INFO_NOTE'),
            linesJson: lines as typeof financialJournalEntries.$inferInsert['linesJson'],
            totalDebit: balanced.totalDebit,
            totalCredit: balanced.totalCredit,
            sourceType: String(doc.source_type || 'manual'),
            sourceId: String(doc.source_id || mongoId),
            proposalId: propStr ? (proposalMongoIdToPgUuid.get(propStr) ?? deterministicPgUuid('business_action_proposals', propStr)) : null,
            actionId: (doc.action_id as string | undefined) ?? null,
            billId: billStr ? (billMongoIdToPgUuid.get(billStr) ?? null) : null,
            payRecordId: payStr ? (payRecordMongoIdToPgUuid.get(payStr) ?? null) : null,
            reversalOfGroupId: doc.reversal_of_group_id
              ? deterministicPgUuid('journal_groups', String(doc.reversal_of_group_id))
              : null,
            notes: (doc.notes as string | undefined) ?? null,
            createdBy: String(doc.created_by || 'system'),
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
          });

          lines.forEach((line: Record<string, unknown>, idx: number) => {
            lineRows.push({
              companyId: companyUuid,
              entryId: entryUuid,
              journalGroupId: groupUuid,
              lineIndex: idx,
              accountCode: String(line.account_type || line.account_code || 'CASH_BANK'),
              accountName: String(line.account_label || line.account_name || 'Account'),
              debit: toMoneyString(line.debit as number),
              credit: toMoneyString(line.credit as number),
              narration: ((line.party_ref ?? line.narration) as string | undefined) ?? null,
            });
          });
        }

        if (!options.dryRun && entryRows.length > 0) {
          await withRetries(
            () =>
              withSystemBypassRls(async (tx) => {
                for (const e of entryRows) {
                  await tx.insert(financialJournalEntries).values(e).onConflictDoNothing();
                }
                for (const l of lineRows) {
                  await tx.insert(financialJournalLines).values(l).onConflictDoNothing();
                }
              }),
            retryAttempts
          );
          await recordMappingRows(
            entryRows.map((e) => ({
              collectionName: 'financial_journal_entries',
              mongoId: e.legacyMongoId!,
              legacyStringId: e.idempotencyKey ?? null,
              pgUuid: e.id!,
              companyId: e.companyId,
            }))
          );
        }
      }
    );
    await markCollectionComplete('financial_journal_entries');
  }

  // 12. WhatsApp Connections, Contacts, Conversations, Messages, Webhooks, Processing Jobs
  if (!completedSet.has('whatsapp_connections')) {
    migratedCounts.whatsapp_connections = await processCursorBatches(
      db.collection('whatsapp_connections').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof whatsappConnections.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          if (!companyUuid) {
            anomalies.push({ collection: 'whatsapp_connections', mongoId, reason: 'ORPHAN_COMPANY_FK' });
            continue;
          }
          rows.push({
            id: deterministicPgUuid('whatsapp_connections', mongoId),
            legacyMongoId: mongoId,
            companyId: companyUuid,
            provider: String(doc.provider || 'meta'),
            onboardingMode: String(doc.onboarding_mode || 'manual'),
            wabaId: String(doc.waba_id || ''),
            phoneNumberId: String(doc.phone_number_id || ''),
            displayNumber: String(doc.display_number || ''),
            encryptedAccessToken: String(doc.encrypted_access_token || ''),
            permissions: Array.isArray(doc.permissions) ? doc.permissions.map(String) : [],
            status: String(doc.status || 'PENDING_SETUP'),
            connectedBy: String(doc.connected_by || ''),
            lastWebhookAt: normalizeLegacyDate(doc.last_webhook_at),
            lastSendAt: normalizeLegacyDate(doc.last_send_at),
            lastReceiveAt: normalizeLegacyDate(doc.last_receive_at),
            lastError: (doc.last_error as string | undefined) ?? null,
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(whatsappConnections).values(rows).onConflictDoNothing()),
            retryAttempts
          );
        }
      }
    );
    await markCollectionComplete('whatsapp_connections');
  }

  if (!completedSet.has('whatsapp_contacts')) {
    migratedCounts.whatsapp_contacts = await processCursorBatches(
      db.collection('whatsapp_contacts').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof whatsappContacts.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          if (!companyUuid) {
            anomalies.push({ collection: 'whatsapp_contacts', mongoId, reason: 'ORPHAN_COMPANY_FK' });
            continue;
          }
          const pgUuid = deterministicPgUuid('whatsapp_contacts', mongoId);
          contactMongoIdToPgUuid.set(mongoId, pgUuid);
          const workerStr = extractRawId(doc.linked_worker_id);
          rows.push({
            id: pgUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            normalizedPhone: String(doc.normalized_phone || ''),
            displayName: (doc.display_name as string | undefined) ?? null,
            linkedCustomerName: (doc.linked_customer_name as string | undefined) ?? null,
            linkedWorkerId: workerStr ? (workerMongoIdToPgUuid.get(workerStr) ?? null) : null,
            optInStatus: (doc.opt_in_status as string | undefined) ?? null,
            optInSource: (doc.opt_in_source as string | undefined) ?? null,
            optInAt: normalizeLegacyDate(doc.opt_in_at),
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(whatsappContacts).values(rows).onConflictDoNothing()),
            retryAttempts
          );
          await recordMappingRows(
            rows.map((r) => ({ collectionName: 'whatsapp_contacts', mongoId: r.legacyMongoId!, pgUuid: r.id!, companyId: r.companyId }))
          );
        }
      }
    );
    await markCollectionComplete('whatsapp_contacts');
  }

  if (!completedSet.has('whatsapp_conversations')) {
    migratedCounts.whatsapp_conversations = await processCursorBatches(
      db.collection('whatsapp_conversations').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof whatsappConversations.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          const contactUuid = contactMongoIdToPgUuid.get(String(doc.contact_id || ''));
          if (!companyUuid || !contactUuid) {
            anomalies.push({ collection: 'whatsapp_conversations', mongoId, reason: 'ORPHAN_FK' });
            continue;
          }
          const pgUuid = deterministicPgUuid('whatsapp_conversations', mongoId);
          conversationMongoIdToPgUuid.set(mongoId, pgUuid);
          rows.push({
            id: pgUuid,
            legacyMongoId: mongoId,
            companyId: companyUuid,
            contactId: contactUuid,
            normalizedPhone: String(doc.normalized_phone || ''),
            displayName: (doc.display_name as string | undefined) ?? null,
            lastMessagePreview: String(doc.last_message_preview || ''),
            lastMessageDirection: String(doc.last_message_direction || 'inbound'),
            lastMessageAt: normalizeLegacyDate(doc.last_message_at, new Date())!,
            lastCustomerMessageAt: normalizeLegacyDate(doc.last_customer_message_at),
            lastIntent: (doc.last_intent as string | undefined) ?? null,
            lastProcessingStatus: (doc.last_processing_status as string | undefined) ?? null,
            unreadCount: Number(doc.unread_count ?? 0),
            hasCustomerMatch: Boolean(doc.has_customer_match),
            status: String(doc.status || 'open'),
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(whatsappConversations).values(rows).onConflictDoNothing()),
            retryAttempts
          );
          await recordMappingRows(
            rows.map((r) => ({ collectionName: 'whatsapp_conversations', mongoId: r.legacyMongoId!, pgUuid: r.id!, companyId: r.companyId }))
          );
        }
      }
    );
    await markCollectionComplete('whatsapp_conversations');
  }

  if (!completedSet.has('whatsapp_messages')) {
    migratedCounts.whatsapp_messages = await processCursorBatches(
      db.collection('whatsapp_messages').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof whatsappMessages.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          if (!companyUuid) {
            anomalies.push({ collection: 'whatsapp_messages', mongoId, reason: 'ORPHAN_COMPANY_FK' });
            continue;
          }
          const convStr = extractRawId(doc.conversation_id);
          const billStr = extractRawId(doc.bill_id);
          rows.push({
            id: deterministicPgUuid('whatsapp_messages', mongoId),
            legacyMongoId: mongoId,
            companyId: companyUuid,
            conversationId: convStr ? (conversationMongoIdToPgUuid.get(convStr) ?? null) : null,
            provider: String(doc.provider || 'meta'),
            providerMessageId: (doc.provider_message_id as string | undefined) ?? null,
            direction: String(doc.direction || 'inbound'),
            fromPhone: String(doc.from_phone || ''),
            toPhone: String(doc.to_phone || ''),
            contactName: (doc.contact_name as string | undefined) ?? null,
            type: String(doc.type || 'text'),
            textBody: (doc.text as string | undefined) ?? null,
            mediaRef: (doc.media_ref as typeof whatsappMessages.$inferInsert['mediaRef']) ?? null,
            billId: billStr ? (billMongoIdToPgUuid.get(billStr) ?? null) : null,
            correlationId: (doc.correlation_id as string | undefined) ?? null,
            providerStatus: String(doc.provider_status || 'unknown'),
            processingStatus: String(doc.processing_status || 'COMPLETED'),
            failureReason: (doc.failure_reason as string | undefined) ?? null,
            aiClassification: (doc.ai_classification as typeof whatsappMessages.$inferInsert['aiClassification']) ?? null,
            linkedProposalId: doc.linked_proposal_id
              ? (proposalMongoIdToPgUuid.get(String(doc.linked_proposal_id)) ?? null)
              : null,
            linkedNoteId: doc.linked_note_id
              ? deterministicPgUuid('business_notes', String(doc.linked_note_id))
              : null,
            messageTimestamp: normalizeLegacyDate(doc.timestamp ?? doc.created_at, new Date())!,
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(whatsappMessages).values(rows).onConflictDoNothing()),
            retryAttempts
          );
        }
      }
    );
    await markCollectionComplete('whatsapp_messages');
  }

  if (!completedSet.has('whatsapp_webhook_events')) {
    migratedCounts.whatsapp_webhook_events = await processCursorBatches(
      db.collection('whatsapp_webhook_events').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof whatsappWebhookEvents.$inferInsert[] = batch.map((doc) => ({
          id: deterministicPgUuid('whatsapp_webhook_events', doc._id.toString()),
          legacyMongoId: doc._id.toString(),
          companyId: doc.company_id ? resolveCompanyUuid(doc.company_id) : null,
          provider: String(doc.provider || 'meta'),
          eventKey: String(doc.event_key || doc._id.toString()),
          eventType: String(doc.event_type || 'webhook'),
          phoneNumberId: (doc.phone_number_id as string | undefined) ?? null,
          wabaId: (doc.waba_id as string | undefined) ?? null,
          processingState: String(doc.processing_state || 'COMPLETED'),
          retries: Number(doc.retries ?? 0),
          safeDiagnostic: (doc.safe_diagnostic as string | undefined) ?? null,
          rawPayload: (doc.raw_payload as Record<string, unknown> | undefined) ?? null,
          receivedAt: normalizeLegacyDate(doc.received_at, new Date())!,
          processedAt: normalizeLegacyDate(doc.processed_at),
        }));
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(whatsappWebhookEvents).values(rows).onConflictDoNothing()),
            retryAttempts
          );
        }
      }
    );
    await markCollectionComplete('whatsapp_webhook_events');
  }

  if (!completedSet.has('whatsapp_processing_jobs')) {
    migratedCounts.whatsapp_processing_jobs = await processCursorBatches(
      db.collection('whatsapp_processing_jobs').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof whatsappProcessingJobs.$inferInsert[] = [];
        for (const doc of batch) {
          const mongoId = doc._id.toString();
          const companyUuid = resolveCompanyUuid(doc.company_id);
          if (!companyUuid) continue;
          rows.push({
            id: deterministicPgUuid('whatsapp_processing_jobs', mongoId),
            legacyMongoId: mongoId,
            companyId: companyUuid,
            jobType: String(doc.job_type || 'message'),
            status: String(doc.status || 'COMPLETED'),
            payload: (doc.payload as Record<string, unknown> | undefined) ?? null,
            attempts: Number(doc.attempts ?? 0),
            nextAttemptAt: normalizeLegacyDate(doc.next_attempt_at),
            lastError: (doc.last_error as string | undefined) ?? null,
            createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
            updatedAt: normalizeLegacyDate(doc.updated_at ?? doc.created_at, new Date())!,
          });
        }
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(whatsappProcessingJobs).values(rows).onConflictDoNothing()),
            retryAttempts
          );
        }
      }
    );
    await markCollectionComplete('whatsapp_processing_jobs');
  }

  // 13. Global Contact Messages & Dead-Letter Jobs & Counters -> company_sequences
  if (!completedSet.has('contact_message')) {
    migratedCounts.contact_message = await processCursorBatches(
      db.collection('contact_message').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof contactMessages.$inferInsert[] = batch.map((doc) => ({
          id: deterministicPgUuid('contact_message', doc._id.toString()),
          legacyMongoId: doc._id.toString(),
          name: String(doc.name || ''),
          email: String(doc.email || ''),
          message: String(doc.message || ''),
          createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
        }));
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(contactMessages).values(rows).onConflictDoNothing()),
            retryAttempts
          );
        }
      }
    );
    await markCollectionComplete('contact_message');
  }

  if (!completedSet.has('dead_letter_jobs')) {
    migratedCounts.dead_letter_jobs = await processCursorBatches(
      db.collection('dead_letter_jobs').find().sort({ _id: 1 }),
      batchSize,
      async (batch) => {
        const rows: typeof deadLetterJobs.$inferInsert[] = batch.map((doc) => ({
          id: deterministicPgUuid('dead_letter_jobs', doc._id.toString()),
          legacyMongoId: doc._id.toString(),
          companyId: null,
          queue: String(doc.queue || 'unknown'),
          jobId: (doc.job_id as string | undefined) ?? null,
          payload: (doc.payload as Record<string, unknown> | undefined) ?? null,
          failedReason: (doc.failed_reason as string | undefined) ?? null,
          attemptsMade: Number(doc.attempts_made ?? 0),
          createdAt: normalizeLegacyDate(doc.created_at, new Date())!,
        }));
        if (!options.dryRun && rows.length > 0) {
          await withRetries(
            () => withSystemBypassRls((tx) => tx.insert(deadLetterJobs).values(rows).onConflictDoNothing()),
            retryAttempts
          );
        }
      }
    );
    await markCollectionComplete('dead_letter_jobs');
  }

  if (!completedSet.has('counters')) {
    migratedCounts.counters = await processCursorBatches(
      db.collection('counters').find(),
      batchSize,
      async (batch) => {
        const seqRows: typeof companySequences.$inferInsert[] = [];
        for (const doc of batch) {
          const rawKey = String(doc._id || '');
          const skuMatch = /^sku_(.+)$/.exec(rawKey);
          const invMatch = /^invoice_(.+)_(\d{4})$/.exec(rawKey);
          if (skuMatch) {
            const companyUuid = resolveCompanyUuid(skuMatch[1]);
            if (companyUuid) {
              seqRows.push({ companyId: companyUuid, sequenceKey: 'sku', seq: Number(doc.seq ?? 0) });
            }
          } else if (invMatch) {
            const companyUuid = resolveCompanyUuid(invMatch[1]);
            if (companyUuid) {
              seqRows.push({ companyId: companyUuid, sequenceKey: `invoice_${invMatch[2]}`, seq: Number(doc.seq ?? 0) });
            }
          }
        }
        if (!options.dryRun && seqRows.length > 0) {
          await withRetries(
            () =>
              withSystemBypassRls(async (tx) => {
                for (const s of seqRows) {
                  await tx
                    .insert(companySequences)
                    .values(s)
                    .onConflictDoUpdate({
                      target: [companySequences.companyId, companySequences.sequenceKey],
                      set: { seq: sql`GREATEST(${companySequences.seq}, ${s.seq})`, updatedAt: new Date() },
                    });
                }
              }),
            retryAttempts
          );
        }
      }
    );
    await markCollectionComplete('counters');
  }

  const reconciliation = options.dryRun
    ? {
        passed: true,
        checkedAt: new Date().toISOString(),
        tableCounts: [],
        financialParity: {
          mongoBillsGrandTotal: '0.00',
          pgBillsGrandTotal: '0.00',
          billsTotalMatch: true,
          mongoBillsPaidTotal: '0.00',
          pgBillsPaidTotal: '0.00',
          billsPaidMatch: true,
          mongoWorkerPayTotal: '0.00',
          pgWorkerPayTotal: '0.00',
          workerPayMatch: true,
          pgJournalTotalDebits: '0.00',
          pgJournalTotalCredits: '0.00',
          pgJournalBalanced: true,
        },
        orphanChecks: {
          unmappedCompanyReferences: 0,
          unbalancedJournalEntries: anomalies.filter((a) => a.reason === 'UNBALANCED_JOURNAL_ENTRY').length,
        },
      }
    : await reconcileMongoVsPostgres(db, anomalies);

  return {
    durationMs: Date.now() - startedAtMs,
    batchSize,
    migratedCounts,
    anomalies,
    checkpointPath: options.checkpointPath ?? null,
    reconciliation,
  };
}

export async function reconcileMongoVsPostgres(
  db: Db,
  knownAnomalies: MigrationAnomaly[] = []
): Promise<ReconciliationReport> {
  const skippedByCollection = new Map<string, number>();
  for (const a of knownAnomalies) {
    if (
      a.reason === 'ORPHAN_COMPANY_FK' ||
      a.reason === 'ORPHAN_WORKER_FK' ||
      a.reason === 'ORPHAN_ITEM_FK' ||
      a.reason === 'ORPHAN_FK' ||
      a.reason === 'UNBALANCED_JOURNAL_ENTRY' ||
      a.reason === 'MISSING_EMAIL'
    ) {
      skippedByCollection.set(a.collection, (skippedByCollection.get(a.collection) ?? 0) + 1);
    }
  }

  const pairs = [
    { collection: 'company', pgTable: 'companies', table: companies },
    { collection: 'user', pgTable: 'users', table: users },
    { collection: 'warehouses', pgTable: 'warehouses', table: warehouses },
    { collection: 'workers', pgTable: 'workers', table: workers },
    { collection: 'inventory_items', pgTable: 'inventory_items', table: inventoryItems },
    { collection: 'bills', pgTable: 'bills', table: bills },
    { collection: 'material_assignments', pgTable: 'material_assignments', table: materialAssignments },
    { collection: 'pay_records', pgTable: 'pay_records', table: payRecords },
    { collection: 'stock_movements', pgTable: 'stock_movements', table: stockMovements },
    { collection: 'business_notes', pgTable: 'business_notes', table: businessNotes },
    { collection: 'business_action_proposals', pgTable: 'business_action_proposals', table: businessActionProposals },
    { collection: 'financial_journal_entries', pgTable: 'financial_journal_entries', table: financialJournalEntries },
    { collection: 'whatsapp_messages', pgTable: 'whatsapp_messages', table: whatsappMessages },
    { collection: 'contact_message', pgTable: 'contact_messages', table: contactMessages },
  ] as const;

  const tableCounts: ReconciliationCheck[] = [];
  await withSystemBypassRls(async (tx) => {
    for (const pair of pairs) {
      const mongoCount = await db.collection(pair.collection).countDocuments();
      const [res] = await tx.select({ count: sql<number>`COUNT(*)::int` }).from(pair.table);
      const pgCount = Number(res?.count ?? 0);
      const expected = Math.max(0, mongoCount - (skippedByCollection.get(pair.collection) ?? 0));
      tableCounts.push({
        collection: pair.collection,
        pgTable: pair.pgTable,
        mongoCount,
        pgCount,
        match: pgCount === expected,
      });
    }
  });

  // Financial parity checks using exact paisa BigInt sums
  let mongoBillsTotalPaisa = 0n;
  let mongoBillsPaidPaisa = 0n;
  for await (const b of db.collection('bills').find()) {
    mongoBillsTotalPaisa += toPaisa(b.grand_total as number);
    const payments = Array.isArray(b.payments) ? b.payments : [];
    for (const p of payments as Record<string, unknown>[]) {
      const amt = toPaisa(p.amount as number);
      if (amt > 0n) mongoBillsPaidPaisa += amt;
    }
  }

  let mongoWorkerPayPaisa = 0n;
  for await (const pr of db.collection('pay_records').find()) {
    mongoWorkerPayPaisa += toPaisa(Math.max(0, Number(pr.amount_paid ?? 0)));
  }

  let pgBillsGrandTotal = '0.00';
  let pgBillsPaidTotal = '0.00';
  let pgWorkerPayTotal = '0.00';
  let pgJournalTotalDebits = '0.00';
  let pgJournalTotalCredits = '0.00';

  await withSystemBypassRls(async (tx) => {
    const [bTotals] = await tx
      .select({ total: sql<string>`COALESCE(SUM(grand_total), 0)::text` })
      .from(bills);
    const [bpTotals] = await tx
      .select({ total: sql<string>`COALESCE(SUM(amount), 0)::text` })
      .from(billPayments);
    const [prTotals] = await tx
      .select({ total: sql<string>`COALESCE(SUM(amount_paid), 0)::text` })
      .from(payRecords);
    const [jTotals] = await tx
      .select({
        debits: sql<string>`COALESCE(SUM(total_debit), 0)::text`,
        credits: sql<string>`COALESCE(SUM(total_credit), 0)::text`,
      })
      .from(financialJournalEntries);

    pgBillsGrandTotal = toMoneyString(bTotals?.total);
    pgBillsPaidTotal = toMoneyString(bpTotals?.total);
    pgWorkerPayTotal = toMoneyString(prTotals?.total);
    pgJournalTotalDebits = toMoneyString(jTotals?.debits);
    pgJournalTotalCredits = toMoneyString(jTotals?.credits);
  });

  const mongoBillsGrandTotal = fromPaisa(mongoBillsTotalPaisa);
  const mongoBillsPaidTotal = fromPaisa(mongoBillsPaidPaisa);
  const mongoWorkerPayTotal = fromPaisa(mongoWorkerPayPaisa);

  const billsTotalMatch = mongoBillsGrandTotal === pgBillsGrandTotal;
  const billsPaidMatch = mongoBillsPaidTotal === pgBillsPaidTotal;
  const workerPayMatch = mongoWorkerPayTotal === pgWorkerPayTotal;
  const pgJournalBalanced = pgJournalTotalDebits === pgJournalTotalCredits;

  const countsAllMatch = tableCounts.every((t) => t.match);
  const passed = countsAllMatch && billsTotalMatch && billsPaidMatch && workerPayMatch && pgJournalBalanced;

  logger.info(
    { passed, billsTotalMatch, billsPaidMatch, workerPayMatch, pgJournalBalanced },
    'Completed MongoDB-to-PostgreSQL reconciliation check'
  );

  return {
    passed,
    checkedAt: new Date().toISOString(),
    tableCounts,
    financialParity: {
      mongoBillsGrandTotal,
      pgBillsGrandTotal,
      billsTotalMatch,
      mongoBillsPaidTotal,
      pgBillsPaidTotal,
      billsPaidMatch,
      mongoWorkerPayTotal,
      pgWorkerPayTotal,
      workerPayMatch,
      pgJournalTotalDebits,
      pgJournalTotalCredits,
      pgJournalBalanced,
    },
    orphanChecks: {
      unmappedCompanyReferences: knownAnomalies.filter((a) => a.reason === 'ORPHAN_COMPANY_FK').length,
      unbalancedJournalEntries: knownAnomalies.filter((a) => a.reason === 'UNBALANCED_JOURNAL_ENTRY').length,
    },
  };
}
