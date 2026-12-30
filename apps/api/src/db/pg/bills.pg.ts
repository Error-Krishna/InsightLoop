import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { ObjectId, Document } from 'mongodb';
import type { BillDoc } from '../../modules/bills/bills.repository.js';
import type { MaterialAssignmentDoc } from '../../modules/workers/workers.repository.js';
import type { TenantScope } from '../../types/tenant.js';
import { getScopeCompanyId } from '../../types/tenant.js';
import { fromNumeric, toMoneyString, toQtyString } from '../../utils/decimal.js';
import { resolveCompanyPgUuid, resolveMigratedEntityUuid } from '../migration/idMap.js';
import { withTenantPgSession, type PgTx } from '../postgres.js';
import {
  billCosts,
  billLineItems,
  billPayments,
  bills,
  billShipments,
  companySequences,
  materialAssignments,
  payRecords,
  workers,
} from '../schema/index.js';
import { buildIdMatchFilter, isPgErrorCode, resolveExternalIdMap, toIdLike } from './compat.js';
import { PgAuthRepository } from './tenants.pg.js';
import { PgInventoryRepository } from './inventory.pg.js';

export class PgBillsRepository {
  private static async requireCompanyUuid(scope: TenantScope): Promise<{ companyUuid: string; legacyCompanyId: string }> {
    const legacyCompanyId = getScopeCompanyId(scope);
    const companyUuid = await resolveCompanyPgUuid(legacyCompanyId);
    if (!companyUuid) throw new Error(`Company not found in PG: ${legacyCompanyId}`);
    return { companyUuid, legacyCompanyId };
  }

  private static async hydrateBills(
    tx: PgTx,
    billRows: typeof bills.$inferSelect[],
    legacyCompanyId: string
  ): Promise<BillDoc[]> {
    if (billRows.length === 0) return [];
    const billIds = billRows.map((b) => b.id);

    const [lines, payments, costs, shipments] = await Promise.all([
      tx
        .select()
        .from(billLineItems)
        .where(inArray(billLineItems.billId, billIds))
        .orderBy(asc(billLineItems.lineIndex)),
      tx
        .select()
        .from(billPayments)
        .where(inArray(billPayments.billId, billIds))
        .orderBy(asc(billPayments.createdAt)),
      tx
        .select()
        .from(billCosts)
        .where(inArray(billCosts.billId, billIds))
        .orderBy(asc(billCosts.createdAt)),
      tx
        .select()
        .from(billShipments)
        .where(inArray(billShipments.billId, billIds))
        .orderBy(asc(billShipments.createdAt)),
    ]);

    const linesByBill = new Map<string, typeof lines>();
    for (const l of lines) {
      const arr = linesByBill.get(l.billId) ?? [];
      arr.push(l);
      linesByBill.set(l.billId, arr);
    }
    const paymentsByBill = new Map<string, typeof payments>();
    for (const p of payments) {
      const arr = paymentsByBill.get(p.billId) ?? [];
      arr.push(p);
      paymentsByBill.set(p.billId, arr);
    }
    const costsByBill = new Map<string, typeof costs>();
    for (const c of costs) {
      const arr = costsByBill.get(c.billId) ?? [];
      arr.push(c);
      costsByBill.set(c.billId, arr);
    }
    const shipmentsByBill = new Map<string, typeof shipments>();
    for (const s of shipments) {
      const arr = shipmentsByBill.get(s.billId) ?? [];
      arr.push(s);
      shipmentsByBill.set(s.billId, arr);
    }

    return billRows.map((row) => {
      const bCosts = costsByBill.get(row.id) ?? [];
      return {
        _id: toIdLike(row.id, row.legacyMongoId),
        company_id: legacyCompanyId,
        bill_type: row.billType,
        invoice_number: row.invoiceNumber ?? undefined,
        order_status: row.orderStatus ?? undefined,
        workflow: (row.workflow as 'order_first' | undefined) ?? undefined,
        buyer: {
          name: row.buyerName ?? undefined,
          address: row.buyerAddress ?? undefined,
          gst_number: row.buyerGstNumber ?? undefined,
          phone: row.buyerPhone ?? undefined,
        },
        products: (linesByBill.get(row.id) ?? []).map((l) => ({
          name: l.name,
          description: l.description ?? undefined,
          quantity: fromNumeric(l.quantity),
          rate: fromNumeric(l.rate),
          unit: l.unit ?? undefined,
          total: fromNumeric(l.total),
          amount: fromNumeric(l.amount),
          discount: fromNumeric(l.discount),
          tax: fromNumeric(l.tax),
          tax_rate: fromNumeric(l.taxRate),
          inventory_item_id: l.inventoryItemId ?? null,
        })),
        subtotal: fromNumeric(row.subtotal),
        gst_percentage: fromNumeric(row.gstPercentage),
        gst_amount: fromNumeric(row.gstAmount),
        discount: fromNumeric(row.discount),
        grand_total: fromNumeric(row.grandTotal),
        profit_suggested_amount:
          row.profitSuggestedAmount != null ? fromNumeric(row.profitSuggestedAmount) : null,
        profit_confirmed: row.profitConfirmed,
        profit_confirmed_at: row.profitConfirmedAt ?? null,
        profit_confirmed_amount:
          row.profitConfirmedAmount != null ? fromNumeric(row.profitConfirmedAmount) : null,
        shipment_confirmed: row.shipmentConfirmed,
        shipment_confirmed_at: row.shipmentConfirmedAt ?? null,
        payments: (paymentsByBill.get(row.id) ?? []).map((p) => ({
          amount: fromNumeric(p.amount),
          payment_mode: p.paymentMode ?? undefined,
          date: p.paymentDate,
          notes: p.notes ?? undefined,
        })),
        transportation_costs: bCosts
          .filter((c) => c.costType === 'transportation')
          .map((c) => ({
            amount: fromNumeric(c.amount),
            description: c.description ?? undefined,
            date: c.costDate,
            notes: c.notes ?? undefined,
          })),
        misc_costs: bCosts
          .filter((c) => c.costType === 'misc')
          .map((c) => ({
            amount: fromNumeric(c.amount),
            description: c.description ?? undefined,
            date: c.costDate,
            notes: c.notes ?? undefined,
          })),
        ready_to_deliver: row.readyToDeliver ?? undefined,
        shipments: (shipmentsByBill.get(row.id) ?? []).map((s) => ({
          shipment_id: s.shipmentId,
          date: s.shipmentDate,
          notes: s.notes ?? undefined,
          items: s.items,
        })),
        worker_assignment_ids: row.workerAssignmentIds ?? [],
        version: row.version ?? 1,
        date: row.billDate ?? row.createdAt,
        created_at: row.createdAt,
        updated_at: row.updatedAt,
      };
    });
  }

  static async getNextInvoiceNumber(scope: TenantScope, forceResync = false): Promise<string> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const year = new Date().getFullYear();
    const seqKey = `invoice_${year}`;
    const prefix = `INV-${year}-`;

    return withTenantPgSession(companyUuid, async (tx) => {
      if (forceResync) {
        const last = await tx
          .select({ invoiceNumber: bills.invoiceNumber })
          .from(bills)
          .where(and(eq(bills.companyId, companyUuid), sql`invoice_number LIKE ${prefix + '%'}`))
          .orderBy(desc(bills.invoiceNumber))
          .limit(1);
        const maxNum = last[0]?.invoiceNumber ? parseInt(last[0].invoiceNumber.slice(prefix.length), 10) || 0 : 0;
        await tx
          .insert(companySequences)
          .values({ companyId: companyUuid, sequenceKey: seqKey, seq: maxNum })
          .onConflictDoUpdate({
            target: [companySequences.companyId, companySequences.sequenceKey],
            set: { seq: sql`GREATEST(${companySequences.seq}, ${maxNum})`, updatedAt: new Date() },
          });
      }

      const [updated] = await tx
        .insert(companySequences)
        .values({ companyId: companyUuid, sequenceKey: seqKey, seq: 1 })
        .onConflictDoUpdate({
          target: [companySequences.companyId, companySequences.sequenceKey],
          set: { seq: sql`${companySequences.seq} + 1`, updatedAt: new Date() },
        })
        .returning({ seq: companySequences.seq });

      const seq = Number(updated?.seq ?? 1);
      return `${prefix}${String(seq).padStart(5, '0')}`;
    });
  }

  static async insertBillWithRetry(
    scope: TenantScope,
    docFactory: (invoiceNumber: string) => Omit<BillDoc, '_id' | 'company_id'>,
    maxAttempts = 5
  ): Promise<BillDoc> {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const invoiceNumber = await this.getNextInvoiceNumber(scope, attempt > 0);
      try {
        return await this.insertBill(scope, { ...docFactory(invoiceNumber), invoice_number: invoiceNumber });
      } catch (err: unknown) {
        if (isPgErrorCode(err, '23505') && attempt < maxAttempts - 1) continue;
        if (isPgErrorCode(err, '23505')) {
          throw new Error('Could not generate a unique invoice number, please retry.', { cause: err });
        }
        throw err;
      }
    }
    throw new Error('Could not generate a unique invoice number, please retry.');
  }

  static async findBills(scope: TenantScope, filter: Record<string, unknown> = {}): Promise<BillDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const clauses: SQL[] = [eq(bills.companyId, companyUuid)];
      if (typeof filter.bill_type === 'string') clauses.push(eq(bills.billType, filter.bill_type));
      if (typeof filter.order_status === 'string') clauses.push(eq(bills.orderStatus, filter.order_status));
      const rows = await tx
        .select()
        .from(bills)
        .where(and(...clauses))
        .orderBy(desc(bills.createdAt));
      return this.hydrateBills(tx, rows, legacyCompanyId);
    });
  }

  static async findBillById(scope: TenantScope, id: ObjectId | string): Promise<BillDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const rows = await tx
        .select()
        .from(bills)
        .where(and(eq(bills.companyId, companyUuid), buildIdMatchFilter(bills.id, bills.legacyMongoId, id)))
        .limit(1);
      if (!rows[0]) return null;
      const hydrated = await this.hydrateBills(tx, rows, legacyCompanyId);
      return hydrated[0] ?? null;
    });
  }

  static async insertBill(scope: TenantScope, doc: Omit<BillDoc, '_id' | 'company_id'>): Promise<BillDoc> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const billUuid = crypto.randomUUID();
    const now = new Date();
    const buyer = (doc.buyer ?? {}) as Record<string, string | undefined>;
    const products = Array.isArray(doc.products) ? doc.products : [];
    const payments = Array.isArray(doc.payments) ? doc.payments : [];
    const transportCosts = Array.isArray(doc.transportation_costs) ? doc.transportation_costs : [];
    const miscCosts = Array.isArray(doc.misc_costs) ? doc.misc_costs : [];
    const shipments = Array.isArray(doc.shipments) ? doc.shipments : [];

    return withTenantPgSession(companyUuid, async (tx) => {
      const [inserted] = await tx
        .insert(bills)
        .values({
          id: billUuid,
          companyId: companyUuid,
          billType: doc.bill_type,
          invoiceNumber: doc.invoice_number ?? null,
          orderStatus: doc.order_status ?? null,
          workflow: doc.workflow ?? null,
          buyerName: buyer.name ?? null,
          buyerAddress: buyer.address ?? null,
          buyerGstNumber: buyer.gst_number ?? null,
          buyerPhone: buyer.phone ?? null,
          subtotal: toMoneyString(doc.subtotal ?? 0),
          gstPercentage: toMoneyString(doc.gst_percentage ?? 0),
          gstAmount: toMoneyString(doc.gst_amount ?? 0),
          discount: toMoneyString(doc.discount ?? 0),
          grandTotal: toMoneyString(doc.grand_total ?? 0),
          profitSuggestedAmount:
            doc.profit_suggested_amount != null ? toMoneyString(doc.profit_suggested_amount) : null,
          profitConfirmed: Boolean(doc.profit_confirmed),
          profitConfirmedAt: doc.profit_confirmed_at instanceof Date ? doc.profit_confirmed_at : null,
          profitConfirmedAmount:
            doc.profit_confirmed_amount != null ? toMoneyString(doc.profit_confirmed_amount) : null,
          shipmentConfirmed: Boolean(doc.shipment_confirmed),
          shipmentConfirmedAt: doc.shipment_confirmed_at instanceof Date ? doc.shipment_confirmed_at : null,
          readyToDeliver: doc.ready_to_deliver as typeof bills.$inferInsert['readyToDeliver'],
          workerAssignmentIds: doc.worker_assignment_ids ?? [],
          billDate: doc.date instanceof Date ? doc.date : (doc.created_at instanceof Date ? doc.created_at : now),
          createdAt: doc.created_at instanceof Date ? doc.created_at : now,
          updatedAt: doc.updated_at instanceof Date ? doc.updated_at : now,
        })
        .returning();

      if (products.length > 0) {
        const lineValues: typeof billLineItems.$inferInsert[] = [];
        for (let idx = 0; idx < products.length; idx++) {
          const p = products[idx];
          const itemUuid = p.inventory_item_id
            ? await resolveMigratedEntityUuid('inventory_items', p.inventory_item_id)
            : null;
          lineValues.push({
            companyId: companyUuid,
            billId: billUuid,
            inventoryItemId: itemUuid,
            lineIndex: idx,
            name: p.name,
            description: p.description ?? null,
            quantity: toQtyString(p.quantity),
            rate: toMoneyString(p.rate),
            unit: p.unit ?? null,
            total: toMoneyString(p.total ?? p.amount ?? 0),
            amount: toMoneyString(p.amount ?? p.total ?? 0),
            discount: toMoneyString(p.discount ?? 0),
            tax: toMoneyString(p.tax ?? 0),
            taxRate: toMoneyString(p.tax_rate ?? 0),
          });
        }
        await tx.insert(billLineItems).values(lineValues);
      }

      if (payments.length > 0) {
        await tx.insert(billPayments).values(
          payments.map((p) => ({
            companyId: companyUuid,
            billId: billUuid,
            amount: toMoneyString(p.amount),
            paymentMode: p.payment_mode ?? null,
            paymentDate: p.date ? new Date(p.date) : now,
            notes: p.notes ?? null,
            createdAt: now,
          }))
        );
      }

      const allCosts = [
        ...transportCosts.map((c) => ({ ...c, costType: 'transportation' })),
        ...miscCosts.map((c) => ({ ...c, costType: 'misc' })),
      ];
      if (allCosts.length > 0) {
        await tx.insert(billCosts).values(
          allCosts.map((c) => ({
            companyId: companyUuid,
            billId: billUuid,
            costType: c.costType,
            amount: toMoneyString(c.amount),
            description: c.description ?? null,
            costDate: c.date ? new Date(c.date) : now,
            notes: c.notes ?? null,
            createdAt: now,
          }))
        );
      }

      if (shipments.length > 0) {
        await tx.insert(billShipments).values(
          shipments.map((s) => ({
            companyId: companyUuid,
            billId: billUuid,
            shipmentId: s.shipment_id,
            shipmentDate: s.date ? new Date(s.date) : now,
            notes: s.notes ?? null,
            items: s.items,
            createdAt: now,
          }))
        );
      }

      const [hydrated] = await this.hydrateBills(tx, [inserted], legacyCompanyId);
      return hydrated;
    });
  }

  static async updateBill(scope: TenantScope, id: ObjectId | string, update: Partial<BillDoc>): Promise<BillDoc | null> {
    return this.updateBillRaw(scope, id, { $set: update });
  }

  static async updateBillRaw(scope: TenantScope, id: ObjectId | string, updateOps: Document): Promise<BillDoc | null> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    return withTenantPgSession(companyUuid, async (tx) => {
      const existingRows = await tx
        .select()
        .from(bills)
        .where(and(eq(bills.companyId, companyUuid), buildIdMatchFilter(bills.id, bills.legacyMongoId, id)))
        .for('update');
      const existing = existingRows[0];
      if (!existing) return null;

      const setObj = (updateOps.$set ?? updateOps) as Record<string, unknown>;
      const pushObj = (updateOps.$push ?? {}) as Record<string, unknown>;
      const addToSetObj = (updateOps.$addToSet ?? {}) as Record<string, unknown>;

      const billUpdates: Partial<typeof bills.$inferInsert> = { updatedAt: new Date() };
      if (setObj.bill_type !== undefined) billUpdates.billType = String(setObj.bill_type);
      if (setObj.invoice_number !== undefined) billUpdates.invoiceNumber = String(setObj.invoice_number);
      if (setObj.order_status !== undefined) billUpdates.orderStatus = String(setObj.order_status);
      if (setObj.buyer !== undefined && typeof setObj.buyer === 'object' && setObj.buyer !== null) {
        const buyer = setObj.buyer as Record<string, string | undefined>;
        billUpdates.buyerName = buyer.name ?? null;
        billUpdates.buyerAddress = buyer.address ?? null;
        billUpdates.buyerGstNumber = buyer.gst_number ?? null;
        billUpdates.buyerPhone = buyer.phone ?? null;
      }
      if (setObj.subtotal !== undefined) billUpdates.subtotal = toMoneyString(setObj.subtotal as number);
      if (setObj.gst_percentage !== undefined) billUpdates.gstPercentage = toMoneyString(setObj.gst_percentage as number);
      if (setObj.gst_amount !== undefined) billUpdates.gstAmount = toMoneyString(setObj.gst_amount as number);
      if (setObj.discount !== undefined) billUpdates.discount = toMoneyString(setObj.discount as number);
      if (setObj.grand_total !== undefined) billUpdates.grandTotal = toMoneyString(setObj.grand_total as number);
      if (setObj.profit_suggested_amount !== undefined) {
        billUpdates.profitSuggestedAmount =
          setObj.profit_suggested_amount != null ? toMoneyString(setObj.profit_suggested_amount as number) : null;
      }
      if (setObj.profit_confirmed !== undefined) billUpdates.profitConfirmed = Boolean(setObj.profit_confirmed);
      if (setObj.profit_confirmed_at !== undefined) {
        billUpdates.profitConfirmedAt = setObj.profit_confirmed_at as Date | null;
      }
      if (setObj.profit_confirmed_amount !== undefined) {
        billUpdates.profitConfirmedAmount =
          setObj.profit_confirmed_amount != null ? toMoneyString(setObj.profit_confirmed_amount as number) : null;
      }
      if (setObj.shipment_confirmed !== undefined) billUpdates.shipmentConfirmed = Boolean(setObj.shipment_confirmed);
      if (setObj.shipment_confirmed_at !== undefined) {
        billUpdates.shipmentConfirmedAt = setObj.shipment_confirmed_at as Date | null;
      }
      if (setObj.version !== undefined) {
        billUpdates.version = Number(setObj.version);
      }
      if (setObj.ready_to_deliver !== undefined) {
        billUpdates.readyToDeliver = setObj.ready_to_deliver as typeof bills.$inferInsert['readyToDeliver'];
      }
      if (setObj.worker_assignment_ids !== undefined) {
        billUpdates.workerAssignmentIds = setObj.worker_assignment_ids as string[];
      }

      if (addToSetObj.worker_assignment_ids) {
        const current = new Set(existing.workerAssignmentIds ?? []);
        current.add(String(addToSetObj.worker_assignment_ids));
        billUpdates.workerAssignmentIds = Array.from(current);
      }

      if (pushObj.ready_to_deliver) {
        const nextReady = [...(existing.readyToDeliver ?? []), pushObj.ready_to_deliver as NonNullable<typeof bills.$inferInsert['readyToDeliver']>[number]];
        billUpdates.readyToDeliver = nextReady;
      }

      const [updated] = await tx.update(bills).set(billUpdates).where(eq(bills.id, existing.id)).returning();

      if (Array.isArray(setObj.products)) {
        await tx.delete(billLineItems).where(eq(billLineItems.billId, existing.id));
        const prods = setObj.products as NonNullable<BillDoc['products']>;
        if (prods.length > 0) {
          await tx.insert(billLineItems).values(
            prods.map((p, idx) => ({
              companyId: companyUuid,
              billId: existing.id,
              inventoryItemId: p.inventory_item_id ?? null,
              lineIndex: idx,
              name: p.name,
              description: p.description ?? null,
              quantity: toQtyString(p.quantity),
              rate: toMoneyString(p.rate),
              unit: p.unit ?? null,
              total: toMoneyString(p.total ?? p.amount ?? 0),
              amount: toMoneyString(p.amount ?? p.total ?? 0),
              discount: toMoneyString(p.discount ?? 0),
              tax: toMoneyString(p.tax ?? 0),
              taxRate: toMoneyString(p.tax_rate ?? 0),
            }))
          );
        }
      }

      const pushPayment = pushObj.payments as { amount: number; payment_mode?: string; date?: Date | string; notes?: string } | undefined;
      if (pushPayment) {
        await tx.insert(billPayments).values({
          companyId: companyUuid,
          billId: existing.id,
          amount: toMoneyString(pushPayment.amount),
          paymentMode: pushPayment.payment_mode ?? null,
          paymentDate: pushPayment.date ? new Date(pushPayment.date) : new Date(),
          notes: pushPayment.notes ?? null,
        });
      }

      const pushTrans = pushObj.transportation_costs as { amount: number; description?: string; date?: Date | string; notes?: string } | undefined;
      if (pushTrans) {
        await tx.insert(billCosts).values({
          companyId: companyUuid,
          billId: existing.id,
          costType: 'transportation',
          amount: toMoneyString(pushTrans.amount),
          description: pushTrans.description ?? null,
          costDate: pushTrans.date ? new Date(pushTrans.date) : new Date(),
          notes: pushTrans.notes ?? null,
        });
      }

      const pushMisc = pushObj.misc_costs as { amount: number; description?: string; date?: Date | string; notes?: string } | undefined;
      if (pushMisc) {
        await tx.insert(billCosts).values({
          companyId: companyUuid,
          billId: existing.id,
          costType: 'misc',
          amount: toMoneyString(pushMisc.amount),
          description: pushMisc.description ?? null,
          costDate: pushMisc.date ? new Date(pushMisc.date) : new Date(),
          notes: pushMisc.notes ?? null,
        });
      }

      const pushShip = pushObj.shipments as {
        shipment_id: string;
        date?: Date | string;
        notes?: string;
        items: { product_name: string; quantity: number; finished_item_id: string }[];
      } | undefined;
      if (pushShip) {
        await tx.insert(billShipments).values({
          companyId: companyUuid,
          billId: existing.id,
          shipmentId: pushShip.shipment_id,
          shipmentDate: pushShip.date ? new Date(pushShip.date) : new Date(),
          notes: pushShip.notes ?? null,
          items: pushShip.items,
        });
      }

      const [hydrated] = await this.hydrateBills(tx, [updated], legacyCompanyId);
      return hydrated;
    });
  }

  static async deleteBill(scope: TenantScope, id: ObjectId | string): Promise<boolean> {
    const { companyUuid } = await this.requireCompanyUuid(scope);
    const deleted = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .delete(bills)
        .where(and(eq(bills.companyId, companyUuid), buildIdMatchFilter(bills.id, bills.legacyMongoId, id)))
        .returning({ id: bills.id })
    );
    return deleted.length > 0;
  }

  static async findLinkedPayRecords(
    scope: TenantScope,
    billIdStr: string,
    workerAssignmentIds: string[]
  ): Promise<Document[]> {
    return this.findLinkedPayRecordsForBills(scope, [billIdStr], workerAssignmentIds);
  }

  static async findLinkedPayRecordsForBills(
    scope: TenantScope,
    billIds: string[],
    allWorkerAssignmentIds: string[] = []
  ): Promise<Document[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const bUuids = (await Promise.all(billIds.map((b) => resolveMigratedEntityUuid('bills', b)))).filter(
      (v) => Boolean(v)
    ) as string[];
    const aUuids = (
      await Promise.all(allWorkerAssignmentIds.map((a) => resolveMigratedEntityUuid('material_assignments', a)))
    ).filter((v): v is string => Boolean(v));
    if (bUuids.length === 0 && aUuids.length === 0) return [];

    const { rows, extMaps } = await withTenantPgSession(companyUuid, async (tx) => {
      const orClauses: SQL[] = [];
      if (bUuids.length > 0) orClauses.push(inArray(payRecords.billId, bUuids));
      if (aUuids.length > 0) orClauses.push(inArray(payRecords.sourceAssignmentId, aUuids));
      const matched = await tx
        .select()
        .from(payRecords)
        .where(and(eq(payRecords.companyId, companyUuid), or(...orClauses)));
      const [workerMap, billMap, assignMap] = await Promise.all([
        resolveExternalIdMap(tx, workers, companyUuid, matched.map((r) => r.workerId)),
        resolveExternalIdMap(tx, bills, companyUuid, matched.map((r) => r.billId)),
        resolveExternalIdMap(tx, materialAssignments, companyUuid, matched.map((r) => r.sourceAssignmentId)),
      ]);
      return { rows: matched, extMaps: { workerMap, billMap, assignMap } };
    });
    return rows.map((r) => ({
      _id: toIdLike(r.id, r.legacyMongoId),
      company_id: legacyCompanyId,
      worker_id: extMaps.workerMap.get(r.workerId) ?? r.workerId,
      bill_id: r.billId ? (extMaps.billMap.get(r.billId) ?? r.billId) : null,
      source_assignment_id: r.sourceAssignmentId ? (extMaps.assignMap.get(r.sourceAssignmentId) ?? r.sourceAssignmentId) : null,
      units_produced: fromNumeric(r.unitsProduced),
      rate_per_unit: fromNumeric(r.ratePerUnit),
      amount_paid: fromNumeric(r.amountPaid),
      paid: r.paid,
      date: r.recordDate,
    }));
  }

  static async findLinkedAssignments(scope: TenantScope, billIdStr: string): Promise<MaterialAssignmentDoc[]> {
    return this.findLinkedAssignmentsForBills(scope, [billIdStr]);
  }

  static async findLinkedAssignmentsForBills(
    scope: TenantScope,
    billIds: string[]
  ): Promise<MaterialAssignmentDoc[]> {
    const { companyUuid, legacyCompanyId } = await this.requireCompanyUuid(scope);
    const bUuids = (await Promise.all(billIds.map((b) => resolveMigratedEntityUuid('bills', b)))).filter(
      (v) => Boolean(v)
    ) as string[];
    if (bUuids.length === 0) return [];
    const rows = await withTenantPgSession(companyUuid, (tx) =>
      tx
        .select()
        .from(materialAssignments)
        .where(and(eq(materialAssignments.companyId, companyUuid), inArray(materialAssignments.billId, bUuids)))
    );
    return rows.map((row) => ({
      _id: toIdLike(row.id, row.legacyMongoId),
      company_id: legacyCompanyId,
      worker_id: row.workerId,
      worker: toIdLike(row.workerId),
      bill_id: row.billId ?? null,
      material_name: row.materialName,
      quantity: fromNumeric(row.quantity),
      price_per_unit: fromNumeric(row.pricePerUnit),
      unit: row.unit ?? undefined,
      status: row.status as MaterialAssignmentDoc['status'],
      wage_amount: fromNumeric(row.wageAmount),
      pay_record_id: row.payRecordId ?? null,
      synced_to_inventory: row.syncedToInventory,
      notes: row.notes ?? undefined,
      assignment_date: row.assignmentDate,
      completed_at: row.completedAt ?? null,
      wastage_quantity: row.wastageQuantity != null ? fromNumeric(row.wastageQuantity) : null,
      raw_item_id: row.rawItemId ?? null,
      raw_item_name: row.rawItemName ?? undefined,
      raw_unit: row.rawUnit ?? undefined,
      raw_per_unit: row.rawPerUnit != null ? fromNumeric(row.rawPerUnit) : undefined,
      raw_issues: row.rawIssues ?? undefined,
      raw_issued_quantity: fromNumeric(row.rawIssuedQuantity),
      raw_returned_quantity: fromNumeric(row.rawReturnedQuantity),
      produced_quantity: fromNumeric(row.producedQuantity),
      finished_item_id: row.finishedItemId ?? null,
      batches: (row.batches as MaterialAssignmentDoc['batches']) ?? undefined,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    }));
  }

  static async findInventoryItemById(scope: TenantScope, id: ObjectId | string): Promise<Document | null> {
    return PgInventoryRepository.findItemById(scope, id);
  }

  static async adjustInventoryStockById(scope: TenantScope, id: ObjectId | string, quantityChange: number): Promise<boolean> {
    return PgInventoryRepository.adjustStockById(scope, id, quantityChange);
  }

  static async adjustInventoryStockConditional(
    scope: TenantScope,
    id: ObjectId | string,
    quantityChange: number,
    minQuantity: number
  ): Promise<boolean> {
    return PgInventoryRepository.adjustStockConditional(scope, id, quantityChange, minQuantity);
  }

  static async findCompany(scope: TenantScope): Promise<Document | null> {
    return PgAuthRepository.findCompany({ company_id: getScopeCompanyId(scope) });
  }
}
