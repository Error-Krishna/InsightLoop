import crypto from 'node:crypto';
import { and, asc, desc, eq, ilike, inArray, sql, type SQL } from 'drizzle-orm';
import type { ObjectId } from 'mongodb';
import type {
  InventoryBillDoc,
  InventoryItemDoc,
  InventoryWorkerDoc,
  OpenAssignmentDoc,
  StockMovementDoc,
  WarehouseDoc,
} from '../../modules/inventory/inventory.repository.js';
import type { TenantScope } from '../../types/tenant.js';
import { getScopeCompanyId } from '../../types/tenant.js';
import { fromNumeric, toMoneyString, toQtyString } from '../../utils/decimal.js';
import { resolveCompanyPgUuid, resolveMigratedEntityUuid } from '../migration/idMap.js';
import { withTenantPgSession } from '../postgres.js';
import { bills, companySequences, inventoryItems, materialAssignments, stockMovements, warehouses, workers } from '../schema/index.js';
import { buildIdMatchFilter, idToString, isPgErrorCode, resolveExternalIdMap, toIdLike } from './compat.js';

function mapItemRow(row: typeof inventoryItems.$inferSelect, legacyCompanyId: string): InventoryItemDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    type: row.type,
    name: row.name,
    unit: row.unit ?? undefined,
    selling_price: fromNumeric(row.sellingPrice),
    cost_price: fromNumeric(row.costPrice),
    quantity: fromNumeric(row.quantity),
    reorder_level: fromNumeric(row.reorderLevel),
    warehouse_id: row.warehouseId ?? null,
    image_url: row.imageUrl ?? null,
    sku: row.sku,
    cost_auto_calculated: row.costAutoCalculated,
    version: row.version ?? 1,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function mapWarehouseRow(row: typeof warehouses.$inferSelect, legacyCompanyId: string): WarehouseDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    name: row.name,
    location: row.location ?? undefined,
    version: row.version ?? 1,
    created_at: row.createdAt,
  };
}

function mapMovementRow(row: typeof stockMovements.$inferSelect, legacyCompanyId: string): StockMovementDoc {
  return {
    _id: toIdLike(row.id, row.legacyMongoId),
    company_id: legacyCompanyId,
    date: row.movementDate,
    type: row.type as StockMovementDoc['type'],
    item_id: toIdLike(row.itemId),
    item_name: row.itemName,
    quantity: fromNumeric(row.quantity),
    bill_id: row.billId ?? '',
    assignment_id: row.assignmentId ?? null,
    worker_id: row.workerId ?? null,
    notes: row.notes,
    created_at: row.createdAt,
  };
}

export class PgInventoryRepository {
  private static async requireCompanyUuid(scope: TenantScope): Promise<{ companyUuid: string; legacyCompanyId: string }> {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) {
      throw new Error(`Company not found in PostgreSQL for scope ${legacyCompanyId}`);
    }
    return { companyUuid, legacyCompanyId };
  }

  static async getNextSku(scope: TenantScope, forceResync = false): Promise<string> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      if (forceResync) {
        const existing = await tx
          .select({ sku: inventoryItems.sku })
          .from(inventoryItems)
          .where(and(eq(inventoryItems.companyId, companyUuid), sql`sku ~ '^SKU-[0-9]+$'`))
          .orderBy(desc(inventoryItems.sku))
          .limit(1);
        const maxExisting = existing[0] ? parseInt(existing[0].sku.slice(4), 10) || 0 : 0;
        await tx
          .insert(companySequences)
          .values({ companyId: companyUuid, sequenceKey: 'sku', seq: maxExisting })
          .onConflictDoUpdate({
            target: [companySequences.companyId, companySequences.sequenceKey],
            set: { seq: sql`GREATEST(${companySequences.seq}, ${maxExisting})`, updatedAt: new Date() },
          });
      }

      const [updated] = await tx
        .insert(companySequences)
        .values({ companyId: companyUuid, sequenceKey: 'sku', seq: 1 })
        .onConflictDoUpdate({
          target: [companySequences.companyId, companySequences.sequenceKey],
          set: { seq: sql`${companySequences.seq} + 1`, updatedAt: new Date() },
        })
        .returning({ seq: companySequences.seq });

      const seq = Number(updated?.seq ?? 1);
      return `SKU-${String(seq).padStart(5, '0')}`;
    });
  }

  static async insertItemWithRetry(
    scope: TenantScope,
    doc: Omit<InventoryItemDoc, '_id' | 'company_id'> & { company_id?: string },
    maxAttempts = 5
  ): Promise<InventoryItemDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const autoSku = !doc.sku;
    const whUuid = await resolveMigratedEntityUuid('warehouses', doc.warehouse_id ?? undefined);

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const sku = autoSku ? await this.getNextSku(scope, attempt > 0) : String(doc.sku);
      const id = crypto.randomUUID();
      try {
        const [inserted] = await withTenantPgSession(companyUuid, (tx) =>
          tx
            .insert(inventoryItems)
            .values({
              id,
              companyId: companyUuid,
              type: doc.type,
              name: doc.name,
              unit: doc.unit ?? null,
              sellingPrice: toMoneyString(doc.selling_price),
              costPrice: toMoneyString(doc.cost_price),
              quantity: toQtyString(doc.quantity),
              reorderLevel: toQtyString(doc.reorder_level ?? 0),
              warehouseId: whUuid,
              imageUrl: doc.image_url ?? null,
              sku,
              costAutoCalculated: Boolean(doc.cost_auto_calculated),
              createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
              updatedAt: doc.updated_at instanceof Date ? doc.updated_at : new Date(),
            })
            .returning()
        );
        return mapItemRow(inserted, legacyCompanyId);
      } catch (err: unknown) {
        if (isPgErrorCode(err, '23505') && autoSku && attempt < maxAttempts - 1) {
          continue;
        }
        if (isPgErrorCode(err, '23505') && autoSku) {
          throw new Error('Could not generate a unique SKU, please retry.', { cause: err });
        }
        throw err;
      }
    }
    throw new Error('Could not generate a unique SKU, please retry.');
  }

  static async findItems(scope: TenantScope, filter: Record<string, unknown> = {}): Promise<InventoryItemDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const clauses: SQL[] = [eq(inventoryItems.companyId, companyUuid)];
      if (typeof filter.type === 'string') clauses.push(eq(inventoryItems.type, filter.type));
      if (typeof filter.warehouse_id === 'string') {
        const whUuid = await resolveMigratedEntityUuid('warehouses', filter.warehouse_id);
        if (whUuid) clauses.push(eq(inventoryItems.warehouseId, whUuid));
      }
      const rows = await tx
        .select()
        .from(inventoryItems)
        .where(and(...clauses))
        .orderBy(desc(inventoryItems.updatedAt), desc(inventoryItems.id));
      return rows.map((r) => mapItemRow(r, legacyCompanyId));
    });
  }

  static async findItemById(scope: TenantScope, id: ObjectId | string): Promise<InventoryItemDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(inventoryItems)
        .where(and(eq(inventoryItems.companyId, companyUuid), buildIdMatchFilter(inventoryItems.id, inventoryItems.legacyMongoId, id)))
        .limit(1)
    );
    return rows[0] ? mapItemRow(rows[0], legacyCompanyId) : null;
  }

  static async insertItem(scope: TenantScope, doc: Omit<InventoryItemDoc, '_id' | 'company_id'> & { company_id?: string }): Promise<InventoryItemDoc> {
    return this.insertItemWithRetry(scope, doc, 1);
  }

  static async updateItem(
    scope: TenantScope,
    id: ObjectId | string,
    update: Partial<InventoryItemDoc>
  ): Promise<InventoryItemDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const whUuid =
      update.warehouse_id !== undefined
        ? update.warehouse_id
          ? await resolveMigratedEntityUuid('warehouses', update.warehouse_id)
          : null
        : undefined;
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(inventoryItems)
        .set({
          ...(update.name !== undefined ? { name: update.name } : {}),
          ...(update.type !== undefined ? { type: update.type } : {}),
          ...(update.unit !== undefined ? { unit: update.unit } : {}),
          ...(update.selling_price !== undefined ? { sellingPrice: toMoneyString(update.selling_price) } : {}),
          ...(update.cost_price !== undefined ? { costPrice: toMoneyString(update.cost_price) } : {}),
          ...(update.quantity !== undefined ? { quantity: toQtyString(update.quantity) } : {}),
          ...(update.reorder_level !== undefined ? { reorderLevel: toQtyString(update.reorder_level) } : {}),
          ...(whUuid !== undefined ? { warehouseId: whUuid } : {}),
          ...(update.image_url !== undefined ? { imageUrl: update.image_url } : {}),
          ...(update.sku !== undefined ? { sku: update.sku } : {}),
          ...(update.cost_auto_calculated !== undefined ? { costAutoCalculated: update.cost_auto_calculated } : {}),
          ...(update.version !== undefined ? { version: update.version } : {}),
          updatedAt: update.updated_at instanceof Date ? update.updated_at : new Date(),
        })
        .where(and(eq(inventoryItems.companyId, companyUuid), buildIdMatchFilter(inventoryItems.id, inventoryItems.legacyMongoId, id)))
        .returning()
    );
    return rows[0] ? mapItemRow(rows[0], legacyCompanyId) : null;
  }

  static async deleteItem(scope: TenantScope, id: ObjectId | string): Promise<boolean> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const deleted = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .delete(inventoryItems)
        .where(and(eq(inventoryItems.companyId, companyUuid), buildIdMatchFilter(inventoryItems.id, inventoryItems.legacyMongoId, id)))
        .returning({ id: inventoryItems.id })
    );
    return deleted.length > 0;
  }

  static async findWarehouses(scope: TenantScope): Promise<WarehouseDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx.select().from(warehouses).where(eq(warehouses.companyId, companyUuid)).orderBy(asc(warehouses.name))
    );
    return rows.map((r) => mapWarehouseRow(r, legacyCompanyId));
  }

  static async findWarehousesByIds(scope: TenantScope, ids: (ObjectId | string)[]): Promise<WarehouseDoc[]> {
    if (ids.length === 0) return [];
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const resolved = (await Promise.all(ids.map((id) => resolveMigratedEntityUuid('warehouses', idToString(id))))).filter(
      (v): v is string => Boolean(v)
    );
    if (resolved.length === 0) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx.select().from(warehouses).where(and(eq(warehouses.companyId, companyUuid), inArray(warehouses.id, resolved)))
    );
    return rows.map((r) => mapWarehouseRow(r, legacyCompanyId));
  }

  static async findWarehouseById(scope: TenantScope, id: ObjectId | string): Promise<WarehouseDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(warehouses)
        .where(and(eq(warehouses.companyId, companyUuid), buildIdMatchFilter(warehouses.id, warehouses.legacyMongoId, id)))
        .limit(1)
    );
    return rows[0] ? mapWarehouseRow(rows[0], legacyCompanyId) : null;
  }

  static async insertWarehouse(scope: TenantScope, doc: Omit<WarehouseDoc, '_id' | 'company_id'>): Promise<WarehouseDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const [inserted] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(warehouses)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          name: doc.name,
          location: doc.location ?? null,
          createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
          updatedAt: new Date(),
        })
        .returning()
    );
    return mapWarehouseRow(inserted, legacyCompanyId);
  }

  static async updateWarehouse(scope: TenantScope, id: ObjectId | string, update: Partial<WarehouseDoc>): Promise<WarehouseDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(warehouses)
        .set({
          ...(update.name !== undefined ? { name: update.name } : {}),
          ...(update.location !== undefined ? { location: update.location } : {}),
          ...(update.version !== undefined ? { version: update.version } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(warehouses.companyId, companyUuid), buildIdMatchFilter(warehouses.id, warehouses.legacyMongoId, id)))
        .returning()
    );
    return rows[0] ? mapWarehouseRow(rows[0], legacyCompanyId) : null;
  }

  static async deleteWarehouse(scope: TenantScope, id: ObjectId | string): Promise<boolean> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const deleted = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .delete(warehouses)
        .where(and(eq(warehouses.companyId, companyUuid), buildIdMatchFilter(warehouses.id, warehouses.legacyMongoId, id)))
        .returning({ id: warehouses.id })
    );
    return deleted.length > 0;
  }

  static async findOpenAssignments(scope: TenantScope): Promise<OpenAssignmentDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const { rows, maps } = await withTenantPgSession(companyUuid, async (tx) => {
      const found = await tx
        .select()
        .from(materialAssignments)
        .where(and(eq(materialAssignments.companyId, companyUuid), inArray(materialAssignments.status, ['open', 'completing'])))
        .orderBy(desc(materialAssignments.assignmentDate));
      const [workerMap, billMap, itemMap] = await Promise.all([
        resolveExternalIdMap(tx, workers, companyUuid, found.map((r) => r.workerId)),
        resolveExternalIdMap(tx, bills, companyUuid, found.map((r) => r.billId)),
        resolveExternalIdMap(tx, inventoryItems, companyUuid, found.map((r) => r.rawItemId)),
      ]);
      return { rows: found, maps: { workerMap, billMap, itemMap } };
    });
    return rows.map((r) => {
      const extWorkerId = maps.workerMap.get(r.workerId) ?? r.workerId;
      return {
        _id: toIdLike(r.id, r.legacyMongoId),
        company_id: legacyCompanyId,
        status: r.status,
        material_name: r.materialName,
        quantity: fromNumeric(r.quantity),
        worker_id: extWorkerId,
        worker: extWorkerId,
        bill_id: r.billId ? (maps.billMap.get(r.billId) ?? r.billId) : undefined,
        batches: r.batches ?? undefined,
        assignment_date: r.assignmentDate,
        raw_item_id: r.rawItemId ? (maps.itemMap.get(r.rawItemId) ?? r.rawItemId) : undefined,
        raw_item_name: r.rawItemName ?? undefined,
        raw_unit: r.rawUnit ?? undefined,
        raw_per_unit: r.rawPerUnit != null ? fromNumeric(r.rawPerUnit) : undefined,
        raw_issued_quantity: fromNumeric(r.rawIssuedQuantity),
        raw_returned_quantity: fromNumeric(r.rawReturnedQuantity),
        produced_quantity: fromNumeric(r.producedQuantity),
      };
    });
  }

  static async findWorkersByIds(scope: TenantScope, ids: (ObjectId | string)[]): Promise<InventoryWorkerDoc[]> {
    if (ids.length === 0) return [];
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const resolved = (await Promise.all(ids.map((id) => resolveMigratedEntityUuid('workers', idToString(id))))).filter(
      (v): v is string => Boolean(v)
    );
    if (resolved.length === 0) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select({ id: workers.id, legacyMongoId: workers.legacyMongoId, name: workers.name })
        .from(workers)
        .where(and(eq(workers.companyId, companyUuid), inArray(workers.id, resolved)))
    );
    return rows.map((r) => ({ _id: toIdLike(r.id, r.legacyMongoId), name: r.name }));
  }

  static async findBillById(scope: TenantScope, id: ObjectId | string): Promise<InventoryBillDoc | null> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select({ id: bills.id, legacyMongoId: bills.legacyMongoId, invoiceNumber: bills.invoiceNumber, orderStatus: bills.orderStatus, buyerName: bills.buyerName })
        .from(bills)
        .where(and(eq(bills.companyId, companyUuid), buildIdMatchFilter(bills.id, bills.legacyMongoId, id)))
        .limit(1)
    );
    if (!rows[0]) return null;
    return {
      _id: toIdLike(rows[0].id, rows[0].legacyMongoId),
      invoice_number: rows[0].invoiceNumber ?? undefined,
      order_status: rows[0].orderStatus ?? undefined,
      buyer: rows[0].buyerName ? { name: rows[0].buyerName } : undefined,
    };
  }

  static async findBillsByIds(scope: TenantScope, ids: (ObjectId | string)[]): Promise<InventoryBillDoc[]> {
    if (ids.length === 0) return [];
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const resolved = (await Promise.all(ids.map((id) => resolveMigratedEntityUuid('bills', idToString(id))))).filter(
      (v): v is string => Boolean(v)
    );
    if (resolved.length === 0) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select({ id: bills.id, legacyMongoId: bills.legacyMongoId, invoiceNumber: bills.invoiceNumber, orderStatus: bills.orderStatus, buyerName: bills.buyerName })
        .from(bills)
        .where(and(eq(bills.companyId, companyUuid), inArray(bills.id, resolved)))
    );
    return rows.map((r) => ({
      _id: toIdLike(r.id, r.legacyMongoId),
      invoice_number: r.invoiceNumber ?? undefined,
      order_status: r.orderStatus ?? undefined,
      buyer: r.buyerName ? { name: r.buyerName } : undefined,
    }));
  }

  static async findItemByNameAndType(scope: TenantScope, name: string, type: string): Promise<InventoryItemDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(inventoryItems)
        .where(and(eq(inventoryItems.companyId, companyUuid), eq(inventoryItems.type, type), ilike(inventoryItems.name, name.trim())))
        .limit(1)
    );
    return rows[0] ? mapItemRow(rows[0], legacyCompanyId) : null;
  }

  static async insertStockMovement(
    scope: TenantScope,
    doc: Omit<StockMovementDoc, '_id' | 'company_id'> & { company_id?: string }
  ): Promise<StockMovementDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const itemUuid = await resolveMigratedEntityUuid('inventory_items', idToString(doc.item_id));
    if (!itemUuid) throw new Error('Invalid inventory item for stock movement');
    const billUuid = doc.bill_id ? await resolveMigratedEntityUuid('bills', doc.bill_id) : null;
    const assignUuid = doc.assignment_id ? await resolveMigratedEntityUuid('material_assignments', doc.assignment_id) : null;
    const workerUuid = doc.worker_id ? await resolveMigratedEntityUuid('workers', doc.worker_id) : null;

    const [inserted] = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .insert(stockMovements)
        .values({
          id: crypto.randomUUID(),
          companyId: companyUuid,
          movementDate:
            doc.date instanceof Date ? doc.date : doc.date ? new Date(doc.date) : new Date(),
          type: doc.type,
          itemId: itemUuid,
          itemName: doc.item_name,
          quantity: toQtyString(doc.quantity),
          billId: billUuid,
          assignmentId: assignUuid,
          workerId: workerUuid,
          notes: doc.notes ?? '',
          createdAt: doc.created_at instanceof Date ? doc.created_at : new Date(),
        })
        .returning()
    );
    return mapMovementRow(inserted, legacyCompanyId);
  }

  static async findStockMovements(scope: TenantScope, billId?: string, limit = 200): Promise<StockMovementDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const billUuid = billId ? await resolveMigratedEntityUuid('bills', billId) : null;
    const { rows, maps } = await withTenantPgSession(companyUuid, async (tx) => {
      const clauses: SQL[] = [eq(stockMovements.companyId, companyUuid)];
      if (billUuid) clauses.push(eq(stockMovements.billId, billUuid));
      const found = await tx
        .select()
        .from(stockMovements)
        .where(and(...clauses))
        .orderBy(desc(stockMovements.movementDate), desc(stockMovements.createdAt))
        .limit(limit);
      const [itemMap, billMap, assignMap, workerMap] = await Promise.all([
        resolveExternalIdMap(tx, inventoryItems, companyUuid, found.map((r) => r.itemId)),
        resolveExternalIdMap(tx, bills, companyUuid, found.map((r) => r.billId)),
        resolveExternalIdMap(tx, materialAssignments, companyUuid, found.map((r) => r.assignmentId)),
        resolveExternalIdMap(tx, workers, companyUuid, found.map((r) => r.workerId)),
      ]);
      return { rows: found, maps: { itemMap, billMap, assignMap, workerMap } };
    });
    return rows.map((r) => {
      const extItemId = maps.itemMap.get(r.itemId) ?? r.itemId;
      return {
        _id: toIdLike(r.id, r.legacyMongoId),
        company_id: legacyCompanyId,
        date: r.movementDate,
        type: r.type as StockMovementDoc['type'],
        item_id: toIdLike(r.itemId, extItemId !== r.itemId ? extItemId : null),
        item_name: r.itemName,
        quantity: fromNumeric(r.quantity),
        bill_id: r.billId ? (maps.billMap.get(r.billId) ?? r.billId) : '',
        assignment_id: r.assignmentId ? (maps.assignMap.get(r.assignmentId) ?? r.assignmentId) : null,
        worker_id: r.workerId ? (maps.workerMap.get(r.workerId) ?? r.workerId) : null,
        notes: r.notes,
        created_at: r.createdAt,
      };
    });
  }

  static async deleteStockMovementById(scope: TenantScope, id: ObjectId | string): Promise<boolean> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const deleted = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .delete(stockMovements)
        .where(and(eq(stockMovements.companyId, companyUuid), buildIdMatchFilter(stockMovements.id, stockMovements.legacyMongoId, id)))
        .returning({ id: stockMovements.id })
    );
    return deleted.length > 0;
  }

  static async adjustStockById(scope: TenantScope, id: ObjectId | string, quantityChange: number): Promise<boolean> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const deltaStr = toQtyString(quantityChange);
    const updated = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(inventoryItems)
        .set({
          quantity: sql`${inventoryItems.quantity} + ${deltaStr}::numeric`,
          updatedAt: new Date(),
        })
        .where(and(eq(inventoryItems.companyId, companyUuid), buildIdMatchFilter(inventoryItems.id, inventoryItems.legacyMongoId, id)))
        .returning({ id: inventoryItems.id })
    );
    return updated.length > 0;
  }

  static async adjustStockConditional(
    scope: TenantScope,
    id: ObjectId | string,
    quantityChange: number,
    minQuantity: number
  ): Promise<boolean> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const deltaStr = toQtyString(quantityChange);
    const minStr = toQtyString(minQuantity);
    const updated = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .update(inventoryItems)
        .set({
          quantity: sql`${inventoryItems.quantity} + ${deltaStr}::numeric`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(inventoryItems.companyId, companyUuid),
            buildIdMatchFilter(inventoryItems.id, inventoryItems.legacyMongoId, id),
            sql`${inventoryItems.quantity} >= ${minStr}::numeric`
          )
        )
        .returning({ id: inventoryItems.id })
    );
    return updated.length > 0;
  }
}
