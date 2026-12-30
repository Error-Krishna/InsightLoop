import crypto from 'node:crypto';
import { and, desc, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import type { ObjectId, Document } from 'mongodb';
import type { MaterialAssignmentDoc, PayRecordDoc, WorkerDoc } from '../../modules/workers/workers.repository.js';
import type { TenantScope } from '../../types/tenant.js';
import { getScopeCompanyId } from '../../types/tenant.js';
import { fromNumeric, toMoneyString, toQtyString } from '../../utils/decimal.js';
import { resolveCompanyPgUuid, resolveMigratedEntityUuid } from '../migration/idMap.js';
import { withTenantPgSession } from '../postgres.js';
import { bills, inventoryItems, materialAssignments, payRecords, workers } from '../schema/index.js';
import { buildIdMatchFilter, idToString, resolveExternalIdMap, toIdLike } from './compat.js';
import { PgBillsRepository } from './bills.pg.js';

function mapWorkerRow(row: typeof workers.$inferSelect, legacyCompanyId: string): WorkerDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    name: row.name,
    age: row.age ?? null,
    address: row.address ?? undefined,
    phone: row.phone ?? undefined,
    image_url: row.imageUrl ?? null,
    joining_date: row.joiningDate ?? undefined,
    is_active: row.isActive,
    version: row.version ?? 1,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

interface AssignmentExternalMaps {
  workers?: Map<string, string>;
  bills?: Map<string, string>;
  items?: Map<string, string>;
  payRecords?: Map<string, string>;
}

function mapAssignmentRow(
  row: typeof materialAssignments.$inferSelect,
  legacyCompanyId: string,
  maps?: AssignmentExternalMaps
): MaterialAssignmentDoc {
  const extWorkerId = maps?.workers?.get(row.workerId) ?? row.workerId;
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    worker_id: extWorkerId,
    worker: toIdLike(row.workerId, extWorkerId !== row.workerId ? extWorkerId : null),
    bill_id: row.billId ? (maps?.bills?.get(row.billId) ?? row.billId) : null,
    material_name: row.materialName,
    quantity: fromNumeric(row.quantity),
    price_per_unit: fromNumeric(row.pricePerUnit),
    unit: row.unit ?? undefined,
    status: row.status as MaterialAssignmentDoc['status'],
    wage_amount: fromNumeric(row.wageAmount),
    pay_record_id: row.payRecordId ? (maps?.payRecords?.get(row.payRecordId) ?? row.payRecordId) : null,
    synced_to_inventory: row.syncedToInventory,
    notes: row.notes ?? undefined,
    assignment_date: row.assignmentDate,
    completed_at: row.completedAt ?? null,
    wastage_quantity: row.wastageQuantity != null ? fromNumeric(row.wastageQuantity) : null,
    raw_item_id: row.rawItemId ? (maps?.items?.get(row.rawItemId) ?? row.rawItemId) : null,
    raw_item_name: row.rawItemName ?? undefined,
    raw_unit: row.rawUnit ?? undefined,
    raw_per_unit: row.rawPerUnit != null ? fromNumeric(row.rawPerUnit) : undefined,
    raw_issues: row.rawIssues ?? undefined,
    raw_issued_quantity: row.rawIssuedQuantity != null ? fromNumeric(row.rawIssuedQuantity) : 0,
    raw_returned_quantity: row.rawReturnedQuantity != null ? fromNumeric(row.rawReturnedQuantity) : 0,
    produced_quantity: row.producedQuantity != null ? fromNumeric(row.producedQuantity) : 0,
    finished_item_id: row.finishedItemId ? (maps?.items?.get(row.finishedItemId) ?? row.finishedItemId) : null,
    batches: (row.batches as MaterialAssignmentDoc['batches']) ?? undefined,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

interface PayRecordExternalMaps {
  workers?: Map<string, string>;
  bills?: Map<string, string>;
  assignments?: Map<string, string>;
}

function mapPayRecordRow(
  row: typeof payRecords.$inferSelect,
  legacyCompanyId: string,
  maps?: PayRecordExternalMaps
): PayRecordDoc {
  const extWorkerId = maps?.workers?.get(row.workerId) ?? row.workerId;
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    worker_id: extWorkerId,
    worker: toIdLike(row.workerId, extWorkerId !== row.workerId ? extWorkerId : null),
    product_name: row.productName ?? undefined,
    bill_id: row.billId ? (maps?.bills?.get(row.billId) ?? row.billId) : null,
    source_assignment_id: row.sourceAssignmentId
      ? (maps?.assignments?.get(row.sourceAssignmentId) ?? row.sourceAssignmentId)
      : null,
    units_produced: fromNumeric(row.unitsProduced),
    rate_per_unit: fromNumeric(row.ratePerUnit),
    amount_paid: fromNumeric(row.amountPaid),
    paid: row.paid,
    notes: row.notes ?? undefined,
    date: row.recordDate,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

export class PgWorkersRepository {
  private static async hydrateAssignments(
    companyUuid: string,
    legacyCompanyId: string,
    rows: typeof materialAssignments.$inferSelect[]
  ): Promise<MaterialAssignmentDoc[]> {
    if (rows.length === 0) return [];
    const maps = await withTenantPgSession(companyUuid, async (tx) => ({
      workers: await resolveExternalIdMap(tx, workers, companyUuid, rows.map((r) => r.workerId)),
      bills: await resolveExternalIdMap(tx, bills, companyUuid, rows.map((r) => r.billId)),
      items: await resolveExternalIdMap(
        tx,
        inventoryItems,
        companyUuid,
        rows.flatMap((r) => [r.rawItemId, r.finishedItemId])
      ),
      payRecords: await resolveExternalIdMap(tx, payRecords, companyUuid, rows.map((r) => r.payRecordId)),
    }));
    return rows.map((r) => mapAssignmentRow(r, legacyCompanyId, maps));
  }

  private static async hydratePayRecords(
    companyUuid: string,
    legacyCompanyId: string,
    rows: typeof payRecords.$inferSelect[]
  ): Promise<PayRecordDoc[]> {
    if (rows.length === 0) return [];
    const maps = await withTenantPgSession(companyUuid, async (tx) => ({
      workers: await resolveExternalIdMap(tx, workers, companyUuid, rows.map((r) => r.workerId)),
      bills: await resolveExternalIdMap(tx, bills, companyUuid, rows.map((r) => r.billId)),
      assignments: await resolveExternalIdMap(tx, materialAssignments, companyUuid, rows.map((r) => r.sourceAssignmentId)),
    }));
    return rows.map((r) => mapPayRecordRow(r, legacyCompanyId, maps));
  }
  private static async requireCompanyUuid(scope: TenantScope): Promise<{ companyUuid: string; legacyCompanyId: string }> {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${legacyCompanyId}`);
    return { companyUuid, legacyCompanyId };
  }

  static async findWorkers(scope: TenantScope, filter: Record<string, unknown> = {}): Promise<WorkerDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) => {
      const clauses: SQL[] = [eq(workers.companyId, companyUuid)];
      if (typeof filter.is_active === 'boolean') clauses.push(eq(workers.isActive, filter.is_active));
      return tx.select().from(workers).where(and(...clauses)).orderBy(desc(workers.createdAt));
    });
    return rows.map((r) => mapWorkerRow(r, legacyCompanyId));
  }

  static async findWorkerById(scope: TenantScope, id: ObjectId | string): Promise<WorkerDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(workers)
        .where(and(eq(workers.companyId, companyUuid), buildIdMatchFilter(workers.id, workers.legacyMongoId, id)))
        .limit(1)
    );
    return rows[0] ? mapWorkerRow(rows[0], legacyCompanyId) : null;
  }

  static async insertWorker(scope: TenantScope, doc: Omit<WorkerDoc, '_id' | 'company_id'>): Promise<WorkerDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const [inserted] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(workers)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          name: doc.name,
          age: doc.age ?? null,
          address: doc.address ?? null,
          phone: doc.phone ?? null,
          imageUrl: doc.image_url ?? null,
          joiningDate: doc.joining_date instanceof Date ? doc.joining_date : null,
          isActive: doc.is_active ?? true,
          createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
          updatedAt: doc.updated_at instanceof Date ? doc.updated_at : new Date(),
        })
        .returning()
    );
    return mapWorkerRow(inserted, legacyCompanyId);
  }

  static async updateWorker(scope: TenantScope, id: ObjectId | string, update: Partial<WorkerDoc>): Promise<WorkerDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(workers)
        .set({
          ...(update.name !== undefined ? { name: update.name } : {}),
          ...(update.age !== undefined ? { age: update.age } : {}),
          ...(update.address !== undefined ? { address: update.address } : {}),
          ...(update.phone !== undefined ? { phone: update.phone } : {}),
          ...(update.image_url !== undefined ? { imageUrl: update.image_url } : {}),
          ...(update.is_active !== undefined ? { isActive: update.is_active } : {}),
          ...(update.version !== undefined ? { version: update.version } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(workers.companyId, companyUuid), buildIdMatchFilter(workers.id, workers.legacyMongoId, id)))
        .returning()
    );
    return rows[0] ? mapWorkerRow(rows[0], legacyCompanyId) : null;
  }

  static async deleteWorker(scope: TenantScope, id: ObjectId | string): Promise<boolean> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const deleted = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .delete(workers)
        .where(and(eq(workers.companyId, companyUuid), buildIdMatchFilter(workers.id, workers.legacyMongoId, id)))
        .returning({ id: workers.id })
    );
    return deleted.length > 0;
  }

  static async findAssignments(scope: TenantScope, filter: Record<string, unknown> = {}): Promise<MaterialAssignmentDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const filterBillUuid =
      typeof filter.bill_id === 'string' ? await resolveMigratedEntityUuid('bills', filter.bill_id) : undefined;
    if (typeof filter.bill_id === 'string' && !filterBillUuid) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) => {
      const clauses: SQL[] = [eq(materialAssignments.companyId, companyUuid)];
      if (typeof filter.status === 'string') clauses.push(eq(materialAssignments.status, filter.status));
      if (filterBillUuid) {
        clauses.push(eq(materialAssignments.billId, filterBillUuid));
      }
      return tx.select().from(materialAssignments).where(and(...clauses)).orderBy(desc(materialAssignments.assignmentDate));
    });
    return this.hydrateAssignments(companyUuid, legacyCompanyId, rows);
  }

  static async findAssignmentsByWorker(scope: TenantScope, workerId: string): Promise<MaterialAssignmentDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const wUuid = await resolveMigratedEntityUuid('workers', workerId);
    if (!wUuid) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(materialAssignments)
        .where(and(eq(materialAssignments.companyId, companyUuid), eq(materialAssignments.workerId, wUuid)))
        .orderBy(desc(materialAssignments.assignmentDate))
    );
    return this.hydrateAssignments(companyUuid, legacyCompanyId, rows);
  }

  static async findAssignmentById(scope: TenantScope, id: ObjectId | string): Promise<MaterialAssignmentDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(materialAssignments)
        .where(
          and(
            eq(materialAssignments.companyId, companyUuid),
            buildIdMatchFilter(materialAssignments.id, materialAssignments.legacyMongoId, id)
          )
        )
        .limit(1)
    );
    const [hydrated] = await this.hydrateAssignments(companyUuid, legacyCompanyId, rows);
    return hydrated ?? null;
  }

  static async insertAssignment(
    scope: TenantScope,
    doc: Omit<MaterialAssignmentDoc, '_id' | 'company_id'> & { _id?: ObjectId | string }
  ): Promise<MaterialAssignmentDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const workerRaw = doc.worker_id || idToString(doc.worker);
    const wUuid = await resolveMigratedEntityUuid('workers', workerRaw);
    if (!wUuid) throw new Error('Invalid worker_id for material assignment');
    const billUuid = doc.bill_id ? await resolveMigratedEntityUuid('bills', doc.bill_id) : null;
    const rawItemUuid = doc.raw_item_id ? await resolveMigratedEntityUuid('inventory_items', doc.raw_item_id) : null;
    const finItemUuid = doc.finished_item_id ? await resolveMigratedEntityUuid('inventory_items', doc.finished_item_id) : null;
    const id = doc._id ? (await resolveMigratedEntityUuid('material_assignments', idToString(doc._id))) ?? crypto.randomUUID() : crypto.randomUUID();
    const rawStr = doc._id ? idToString(doc._id) : undefined;
    const payRecordUuid = doc.pay_record_id ? await resolveMigratedEntityUuid('pay_records', doc.pay_record_id) : null;

    const [inserted] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(materialAssignments)
        .values({
          id,
          legacyMongoId: rawStr && rawStr !== id ? rawStr : null,
          companyId: companyUuid,
          workerId: wUuid,
          billId: billUuid,
          finishedItemId: finItemUuid,
          rawItemId: rawItemUuid,
          materialName: doc.material_name,
          quantity: toQtyString(doc.quantity),
          pricePerUnit: toMoneyString(doc.price_per_unit ?? 0),
          unit: doc.unit ?? null,
          status: doc.status ?? 'open',
          wageAmount: toMoneyString(doc.wage_amount ?? 0),
          payRecordId: payRecordUuid,
          syncedToInventory: Boolean(doc.synced_to_inventory),
          notes: doc.notes ?? null,
          assignmentDate: doc.assignment_date instanceof Date ? doc.assignment_date : new Date(),
          completedAt: doc.completed_at ?? null,
          wastageQuantity: doc.wastage_quantity != null ? toQtyString(doc.wastage_quantity) : null,
          rawItemName: doc.raw_item_name ?? null,
          rawUnit: doc.raw_unit ?? null,
          rawPerUnit: doc.raw_per_unit != null ? String(doc.raw_per_unit.toFixed(4)) : null,
          rawIssues: (doc.raw_issues as typeof materialAssignments.$inferInsert['rawIssues']) ?? [],
          rawIssuedQuantity: toQtyString(doc.raw_issued_quantity ?? 0),
          rawReturnedQuantity: toQtyString(doc.raw_returned_quantity ?? 0),
          producedQuantity: toQtyString(doc.produced_quantity ?? 0),
          batches: (doc.batches as typeof materialAssignments.$inferInsert['batches']) ?? [],
          createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
          updatedAt: doc.updated_at instanceof Date ? doc.updated_at : new Date(),
        })
        .returning()
    );
    const [hydrated] = await this.hydrateAssignments(companyUuid, legacyCompanyId, [inserted]);
    return hydrated;
  }

  static async updateAssignment(
    scope: TenantScope,
    id: ObjectId | string,
    update: Partial<MaterialAssignmentDoc>
  ): Promise<MaterialAssignmentDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const finUuid =
      update.finished_item_id !== undefined
        ? update.finished_item_id
          ? await resolveMigratedEntityUuid('inventory_items', update.finished_item_id)
          : null
        : undefined;
    const payUuid =
      update.pay_record_id !== undefined
        ? update.pay_record_id
          ? await resolveMigratedEntityUuid('pay_records', update.pay_record_id)
          : null
        : undefined;
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(materialAssignments)
        .set({
          ...(update.status !== undefined ? { status: update.status } : {}),
          ...(update.wage_amount !== undefined ? { wageAmount: toMoneyString(update.wage_amount) } : {}),
          ...(update.synced_to_inventory !== undefined ? { syncedToInventory: update.synced_to_inventory } : {}),
          ...(update.completed_at !== undefined ? { completedAt: update.completed_at } : {}),
          ...(update.wastage_quantity !== undefined
            ? { wastageQuantity: update.wastage_quantity != null ? toQtyString(update.wastage_quantity) : null }
            : {}),
          ...(update.raw_returned_quantity !== undefined ? { rawReturnedQuantity: toQtyString(update.raw_returned_quantity) } : {}),
          ...(update.produced_quantity !== undefined ? { producedQuantity: toQtyString(update.produced_quantity) } : {}),
          ...(finUuid !== undefined ? { finishedItemId: finUuid } : {}),
          ...(payUuid !== undefined ? { payRecordId: payUuid } : {}),
          ...(update.notes !== undefined ? { notes: update.notes } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(materialAssignments.companyId, companyUuid),
            buildIdMatchFilter(materialAssignments.id, materialAssignments.legacyMongoId, id)
          )
        )
        .returning()
    );
    const [hydrated] = await this.hydrateAssignments(companyUuid, legacyCompanyId, rows);
    return hydrated ?? null;
  }

  static async addBatchToAssignment(
    scope: TenantScope,
    id: ObjectId | string,
    batch: Document
  ): Promise<MaterialAssignmentDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const jsonBatch = JSON.stringify([batch]);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(materialAssignments)
        .set({
          batches: sql`COALESCE(${materialAssignments.batches}, '[]'::jsonb) || ${jsonBatch}::jsonb`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(materialAssignments.companyId, companyUuid),
            buildIdMatchFilter(materialAssignments.id, materialAssignments.legacyMongoId, id)
          )
        )
        .returning()
    );
    const [hydrated] = await this.hydrateAssignments(companyUuid, legacyCompanyId, rows);
    return hydrated ?? null;
  }

  static async findOpenAssignmentsByWorker(scope: TenantScope, workerId: string): Promise<MaterialAssignmentDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const wUuid = await resolveMigratedEntityUuid('workers', workerId);
    if (!wUuid) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(materialAssignments)
        .where(
          and(
            eq(materialAssignments.companyId, companyUuid),
            eq(materialAssignments.workerId, wUuid),
            inArray(materialAssignments.status, ['open', 'completing'])
          )
        )
    );
    return this.hydrateAssignments(companyUuid, legacyCompanyId, rows);
  }

  static async findActiveAssignmentsForBill(scope: TenantScope, billId: string): Promise<MaterialAssignmentDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const billUuid = await resolveMigratedEntityUuid('bills', billId);
    if (!billUuid) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(materialAssignments)
        .where(
          and(
            eq(materialAssignments.companyId, companyUuid),
            eq(materialAssignments.billId, billUuid),
            ne(materialAssignments.status, 'cancelled')
          )
        )
    );
    return this.hydrateAssignments(companyUuid, legacyCompanyId, rows);
  }

  static async addRawIssue(
    scope: TenantScope,
    id: ObjectId | string,
    issue: Document,
    qty: number
  ): Promise<MaterialAssignmentDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const jsonIssue = JSON.stringify([issue]);
    const qtyStr = toQtyString(qty);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(materialAssignments)
        .set({
          rawIssues: sql`COALESCE(${materialAssignments.rawIssues}, '[]'::jsonb) || ${jsonIssue}::jsonb`,
          rawIssuedQuantity: sql`COALESCE(${materialAssignments.rawIssuedQuantity}, 0) + ${qtyStr}::numeric`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(materialAssignments.companyId, companyUuid),
            buildIdMatchFilter(materialAssignments.id, materialAssignments.legacyMongoId, id),
            eq(materialAssignments.status, 'open')
          )
        )
        .returning()
    );
    const [hydrated] = await this.hydrateAssignments(companyUuid, legacyCompanyId, rows);
    return hydrated ?? null;
  }

  static async addBatchWithRaceCheck(
    scope: TenantScope,
    id: ObjectId | string,
    batch: Document,
    targetQty: number,
    qty: number
  ): Promise<MaterialAssignmentDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const jsonBatch = JSON.stringify([batch]);
    const qtyStr = toQtyString(qty);
    const targetStr = toQtyString(targetQty);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(materialAssignments)
        .set({
          batches: sql`COALESCE(${materialAssignments.batches}, '[]'::jsonb) || ${jsonBatch}::jsonb`,
          producedQuantity: sql`COALESCE(${materialAssignments.producedQuantity}, 0) + ${qtyStr}::numeric`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(materialAssignments.companyId, companyUuid),
            buildIdMatchFilter(materialAssignments.id, materialAssignments.legacyMongoId, id),
            eq(materialAssignments.status, 'open'),
            sql`COALESCE(${materialAssignments.producedQuantity}, 0) + ${qtyStr}::numeric <= ${targetStr}::numeric`
          )
        )
        .returning()
    );
    const [hydrated] = await this.hydrateAssignments(companyUuid, legacyCompanyId, rows);
    return hydrated ?? null;
  }

  static async markBatchSynced(
    scope: TenantScope,
    id: ObjectId | string,
    batchId: string,
    finishedItemId?: string
  ): Promise<void> {
    await this.setBatchSyncedFlag(scope, id, batchId, true, finishedItemId);
  }

  static async claimCompletingAssignment(
    scope: TenantScope,
    id: ObjectId | string,
    rawReturnedQuantity: number
  ): Promise<MaterialAssignmentDoc | null> {
    return this.claimTransition(scope, id, 'completing', rawReturnedQuantity);
  }

  static async claimCancellingAssignment(
    scope: TenantScope,
    id: ObjectId | string,
    rawReturnedQuantity: number
  ): Promise<MaterialAssignmentDoc | null> {
    return this.claimTransition(scope, id, 'cancelling', rawReturnedQuantity);
  }

  private static async claimTransition(
    scope: TenantScope,
    id: ObjectId | string,
    targetStatus: 'completing' | 'cancelling',
    rawReturnedQuantity: number
  ): Promise<MaterialAssignmentDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(materialAssignments)
        .set({
          status: targetStatus,
          rawReturnedQuantity: toQtyString(rawReturnedQuantity),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(materialAssignments.companyId, companyUuid),
            buildIdMatchFilter(materialAssignments.id, materialAssignments.legacyMongoId, id),
            eq(materialAssignments.status, 'open')
          )
        )
        .returning()
    );
    const [hydrated] = await this.hydrateAssignments(companyUuid, legacyCompanyId, rows);
    return hydrated ?? null;
  }

  static async claimBatchSync(
    scope: TenantScope,
    id: ObjectId | string,
    batchId: string,
    finishedItemId?: string | null
  ): Promise<boolean> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const finUuid = finishedItemId ? await resolveMigratedEntityUuid('inventory_items', finishedItemId) : null;
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx
        .select()
        .from(materialAssignments)
        .where(
          and(
            eq(materialAssignments.companyId, companyUuid),
            buildIdMatchFilter(materialAssignments.id, materialAssignments.legacyMongoId, id)
          )
        )
        .for('update');
      const existing = rows[0];
      if (!existing || !Array.isArray(existing.batches)) return false;
      const targetIdx = existing.batches.findIndex(
        (b) => b.batch_id === batchId && b.synced_to_inventory === false
      );
      if (targetIdx === -1) return false;
      const nextBatches = existing.batches.map((b, idx) =>
        idx === targetIdx ? { ...b, synced_to_inventory: true } : b
      );
      await tx
        .update(materialAssignments)
        .set({
          batches: nextBatches,
          ...(finUuid ? { finishedItemId: finUuid } : {}),
          updatedAt: new Date(),
        })
        .where(eq(materialAssignments.id, existing.id));
      return true;
    });
  }

  static async unclaimBatchSync(scope: TenantScope, id: ObjectId | string, batchId: string): Promise<void> {
    await this.setBatchSyncedFlag(scope, id, batchId, false);
  }

  private static async setBatchSyncedFlag(
    scope: TenantScope,
    id: ObjectId | string,
    batchId: string,
    synced: boolean,
    finishedItemId?: string
  ): Promise<void> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const finUuid = finishedItemId ? await resolveMigratedEntityUuid('inventory_items', finishedItemId) : null;
    await withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx
        .select()
        .from(materialAssignments)
        .where(
          and(
            eq(materialAssignments.companyId, companyUuid),
            buildIdMatchFilter(materialAssignments.id, materialAssignments.legacyMongoId, id)
          )
        )
        .for('update');
      const existing = rows[0];
      if (!existing || !Array.isArray(existing.batches)) return;
      const nextBatches = existing.batches.map((b) =>
        b.batch_id === batchId ? { ...b, synced_to_inventory: synced } : b
      );
      await tx
        .update(materialAssignments)
        .set({
          batches: nextBatches,
          ...(finUuid ? { finishedItemId: finUuid } : {}),
          updatedAt: new Date(),
        })
        .where(eq(materialAssignments.id, existing.id));
    });
  }

  static async deleteAssignmentById(scope: TenantScope, id: ObjectId | string): Promise<void> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    await withTenantPgSession(companyUuid, (tx) =>
      tx
        .delete(materialAssignments)
        .where(
          and(
            eq(materialAssignments.companyId, companyUuid),
            buildIdMatchFilter(materialAssignments.id, materialAssignments.legacyMongoId, id)
          )
        )
    );
  }

  static async deleteAssignmentsByWorker(scope: TenantScope, workerId: string): Promise<void> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const wUuid = await resolveMigratedEntityUuid('workers', workerId);
    if (!wUuid) return;
    await withTenantPgSession(companyUuid, (tx) =>
      tx.delete(materialAssignments).where(and(eq(materialAssignments.companyId, companyUuid), eq(materialAssignments.workerId, wUuid)))
    );
  }

  static async findPayments(scope: TenantScope, filter: Record<string, unknown> = {}): Promise<PayRecordDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) => {
      const clauses: SQL[] = [eq(payRecords.companyId, companyUuid)];
      if (typeof filter.paid === 'boolean') clauses.push(eq(payRecords.paid, filter.paid));
      return tx.select().from(payRecords).where(and(...clauses)).orderBy(desc(payRecords.recordDate));
    });
    return this.hydratePayRecords(companyUuid, legacyCompanyId, rows);
  }

  static async findPaymentsByWorker(scope: TenantScope, workerId: string): Promise<PayRecordDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const wUuid = await resolveMigratedEntityUuid('workers', workerId);
    if (!wUuid) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(payRecords)
        .where(and(eq(payRecords.companyId, companyUuid), eq(payRecords.workerId, wUuid)))
        .orderBy(desc(payRecords.recordDate))
    );
    return this.hydratePayRecords(companyUuid, legacyCompanyId, rows);
  }

  static async findPaymentById(scope: TenantScope, id: ObjectId | string): Promise<PayRecordDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(payRecords)
        .where(and(eq(payRecords.companyId, companyUuid), buildIdMatchFilter(payRecords.id, payRecords.legacyMongoId, id)))
        .limit(1)
    );
    const [hydrated] = await this.hydratePayRecords(companyUuid, legacyCompanyId, rows);
    return hydrated ?? null;
  }

  static async insertPayment(scope: TenantScope, doc: Omit<PayRecordDoc, '_id' | 'company_id'>): Promise<PayRecordDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const workerRaw = doc.worker_id || idToString(doc.worker);
    const wUuid = await resolveMigratedEntityUuid('workers', workerRaw);
    if (!wUuid) throw new Error('Invalid worker_id for pay record');
    const billUuid = doc.bill_id ? await resolveMigratedEntityUuid('bills', doc.bill_id) : null;
    const assignUuid = doc.source_assignment_id
      ? await resolveMigratedEntityUuid('material_assignments', doc.source_assignment_id)
      : null;

    const [inserted] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(payRecords)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          workerId: wUuid,
          billId: billUuid,
          sourceAssignmentId: assignUuid,
          productName: doc.product_name ?? null,
          unitsProduced: toQtyString(doc.units_produced),
          ratePerUnit: toMoneyString(doc.rate_per_unit),
          amountPaid: toMoneyString(doc.amount_paid ?? 0),
          paid: Boolean(doc.paid),
          notes: doc.notes ?? null,
          recordDate: doc.date instanceof Date ? doc.date : new Date(),
          createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
          updatedAt: doc.updated_at instanceof Date ? doc.updated_at : new Date(),
        })
        .returning()
    );
    const [hydrated] = await this.hydratePayRecords(companyUuid, legacyCompanyId, [inserted]);
    return hydrated;
  }

  static async updatePayment(
    scope: TenantScope,
    id: ObjectId | string,
    update: Partial<PayRecordDoc>
  ): Promise<PayRecordDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(payRecords)
        .set({
          ...(update.amount_paid !== undefined ? { amountPaid: toMoneyString(update.amount_paid) } : {}),
          ...(update.paid !== undefined ? { paid: update.paid } : {}),
          ...(update.notes !== undefined ? { notes: update.notes } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(payRecords.companyId, companyUuid), buildIdMatchFilter(payRecords.id, payRecords.legacyMongoId, id)))
        .returning()
    );
    const [hydrated] = await this.hydratePayRecords(companyUuid, legacyCompanyId, rows);
    return hydrated ?? null;
  }

  static async deletePaymentsByWorker(scope: TenantScope, workerId: string): Promise<void> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const wUuid = await resolveMigratedEntityUuid('workers', workerId);
    if (!wUuid) return;
    await withTenantPgSession(companyUuid, (tx) =>
      tx.delete(payRecords).where(and(eq(payRecords.companyId, companyUuid), eq(payRecords.workerId, wUuid)))
    );
  }

  static async linkBillWorkerAssignment(scope: TenantScope, billId: string, assignmentId: string): Promise<void> {
    await PgBillsRepository.updateBillRaw(scope, billId, {
      $addToSet: { worker_assignment_ids: assignmentId },
    });
  }

  static async findBillById(scope: TenantScope, id: string): Promise<Document | null> {
    return PgBillsRepository.findBillById(scope, id);
  }

  static async aggregateWorkerAssignmentSummaries(scope: TenantScope, workerIds?: (ObjectId | string)[]): Promise<Document[]> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const resolvedIds = workerIds?.length
      ? (await Promise.all(workerIds.map((id) => resolveMigratedEntityUuid('workers', idToString(id))))).filter(
          (v): v is string => Boolean(v)
        )
      : null;
    return withTenantPgSession(companyUuid, async (tx) => {
      const clauses: SQL[] = [eq(materialAssignments.companyId, companyUuid), ne(materialAssignments.status, 'cancelled')];
      if (resolvedIds && resolvedIds.length > 0) {
        clauses.push(inArray(materialAssignments.workerId, resolvedIds));
      }
      const rows = await tx
        .select({
          workerId: materialAssignments.workerId,
          legacyWorkerId: workers.legacyMongoId,
          material_assigned: sql<number>`COALESCE(SUM(${materialAssignments.quantity}), 0)::float8`,
          material_delivered: sql<number>`COALESCE(SUM(COALESCE(${materialAssignments.producedQuantity}, 0)), 0)::float8`,
          raw_issued: sql<number>`COALESCE(SUM(${materialAssignments.rawIssuedQuantity}), 0)::float8`,
          raw_returned: sql<number>`COALESCE(SUM(${materialAssignments.rawReturnedQuantity}), 0)::float8`,
          open_assignments: sql<number>`COUNT(*) FILTER (WHERE ${materialAssignments.status} IN ('open', 'completing'))::int`,
          total_assigned_completed: sql<number>`COALESCE(SUM(${materialAssignments.quantity}) FILTER (WHERE ${materialAssignments.status} = 'completed'), 0)::float8`,
          total_wasted: sql<number>`COALESCE(SUM(${materialAssignments.wastageQuantity}) FILTER (WHERE ${materialAssignments.status} = 'completed'), 0)::float8`,
        })
        .from(materialAssignments)
        .leftJoin(workers, or(eq(workers.id, materialAssignments.workerId)))
        .where(and(...clauses))
        .groupBy(materialAssignments.workerId, workers.legacyMongoId);

      return rows.map((r) => ({
        _id: r.legacyWorkerId ?? r.workerId,
        material_assigned: r.material_assigned,
        material_delivered: r.material_delivered,
        raw_issued: r.raw_issued,
        raw_returned: r.raw_returned,
        open_assignments: r.open_assignments,
        total_assigned_completed: r.total_assigned_completed,
        total_wasted: r.total_wasted,
      }));
    });
  }

  static async aggregateWorkerPaymentSummaries(scope: TenantScope, workerIds?: (ObjectId | string)[]): Promise<Document[]> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const resolvedIds = workerIds?.length
      ? (await Promise.all(workerIds.map((id) => resolveMigratedEntityUuid('workers', idToString(id))))).filter(
          (v): v is string => Boolean(v)
        )
      : null;
    return withTenantPgSession(companyUuid, async (tx) => {
      const clauses: SQL[] = [eq(payRecords.companyId, companyUuid)];
      if (resolvedIds && resolvedIds.length > 0) {
        clauses.push(inArray(payRecords.workerId, resolvedIds));
      }
      const rows = await tx
        .select({
          workerId: payRecords.workerId,
          legacyWorkerId: workers.legacyMongoId,
          pending_amount: sql<number>`COALESCE(SUM(CASE WHEN ${payRecords.paid} = true OR COALESCE(${payRecords.amountPaid}, 0) >= (COALESCE(${payRecords.unitsProduced}, 0) * COALESCE(${payRecords.ratePerUnit}, 0)) THEN 0 ELSE (COALESCE(${payRecords.unitsProduced}, 0) * COALESCE(${payRecords.ratePerUnit}, 0)) - COALESCE(${payRecords.amountPaid}, 0) END), 0)::float8`,
        })
        .from(payRecords)
        .leftJoin(workers, eq(workers.id, payRecords.workerId))
        .where(and(...clauses))
        .groupBy(payRecords.workerId, workers.legacyMongoId);

      return rows.map((r) => ({
        _id: r.legacyWorkerId ?? r.workerId,
        pending_amount: r.pending_amount,
      }));
    });
  }
}
