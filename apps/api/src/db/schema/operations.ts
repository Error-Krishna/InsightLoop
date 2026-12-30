import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { companies } from './tenants.js';

export const warehouses = pgTable(
  'warehouses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    location: text('location'),
    version: integer('version').notNull().default(1),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedBy: text('archived_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('warehouses_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('warehouses_company_name_idx').on(t.companyId, t.name),
  ]
);

export const inventoryItems = pgTable(
  'inventory_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    type: text('type').notNull(),
    name: text('name').notNull(),
    unit: text('unit'),
    sellingPrice: numeric('selling_price', { precision: 14, scale: 2 }).notNull().default('0.00'),
    costPrice: numeric('cost_price', { precision: 14, scale: 2 }).notNull().default('0.00'),
    quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull().default('0.000'),
    reorderLevel: numeric('reorder_level', { precision: 14, scale: 3 }).notNull().default('0.000'),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'set null' }),
    imageUrl: text('image_url'),
    sku: text('sku').notNull(),
    costAutoCalculated: boolean('cost_auto_calculated').notNull().default(false),
    version: integer('version').notNull().default(1),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedBy: text('archived_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('inventory_items_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    uniqueIndex('inventory_items_company_sku_uidx').on(t.companyId, t.sku),
    index('inventory_items_company_type_idx').on(t.companyId, t.type),
    index('inventory_items_company_type_updated_idx').on(t.companyId, t.type, t.updatedAt),
    index('inventory_items_company_warehouse_idx').on(t.companyId, t.warehouseId),
    check('inventory_items_non_negative_qty_chk', sql`quantity >= 0`),
  ]
);

export const bills = pgTable(
  'bills',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    billType: text('bill_type').notNull(),
    invoiceNumber: text('invoice_number'),
    orderStatus: text('order_status'),
    workflow: text('workflow'),
    buyerName: text('buyer_name'),
    buyerAddress: text('buyer_address'),
    buyerGstNumber: text('buyer_gst_number'),
    buyerPhone: text('buyer_phone'),
    subtotal: numeric('subtotal', { precision: 14, scale: 2 }).notNull().default('0.00'),
    gstPercentage: numeric('gst_percentage', { precision: 6, scale: 2 }).notNull().default('0.00'),
    gstAmount: numeric('gst_amount', { precision: 14, scale: 2 }).notNull().default('0.00'),
    discount: numeric('discount', { precision: 14, scale: 2 }).notNull().default('0.00'),
    grandTotal: numeric('grand_total', { precision: 14, scale: 2 }).notNull().default('0.00'),
    profitSuggestedAmount: numeric('profit_suggested_amount', { precision: 14, scale: 2 }),
    profitConfirmed: boolean('profit_confirmed').notNull().default(false),
    profitConfirmedAt: timestamp('profit_confirmed_at', { withTimezone: true }),
    profitConfirmedAmount: numeric('profit_confirmed_amount', { precision: 14, scale: 2 }),
    shipmentConfirmed: boolean('shipment_confirmed').notNull().default(false),
    shipmentConfirmedAt: timestamp('shipment_confirmed_at', { withTimezone: true }),
    readyToDeliver: jsonb('ready_to_deliver').$type<
      { inventory_item_id?: string; item_name?: string; quantity: number; date?: string; notes?: string }[]
    >(),
    workerAssignmentIds: jsonb('worker_assignment_ids').$type<string[]>(),
    billDate: timestamp('bill_date', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedBy: text('archived_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('bills_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    uniqueIndex('bills_company_invoice_number_uidx')
      .on(t.companyId, t.invoiceNumber)
      .where(sql`invoice_number IS NOT NULL`),
    index('bills_company_created_idx').on(t.companyId, t.createdAt),
    index('bills_company_type_created_idx').on(t.companyId, t.billType, t.createdAt),
    index('bills_company_profit_idx').on(t.companyId, t.profitConfirmed, t.profitConfirmedAt),
  ]
);

export const billLineItems = pgTable(
  'bill_line_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    billId: uuid('bill_id')
      .notNull()
      .references(() => bills.id, { onDelete: 'cascade' }),
    inventoryItemId: uuid('inventory_item_id').references(() => inventoryItems.id, { onDelete: 'set null' }),
    lineIndex: integer('line_index').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull().default('0.000'),
    rate: numeric('rate', { precision: 14, scale: 2 }).notNull().default('0.00'),
    unit: text('unit'),
    total: numeric('total', { precision: 14, scale: 2 }).notNull().default('0.00'),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull().default('0.00'),
    discount: numeric('discount', { precision: 14, scale: 2 }).notNull().default('0.00'),
    tax: numeric('tax', { precision: 14, scale: 2 }).notNull().default('0.00'),
    taxRate: numeric('tax_rate', { precision: 6, scale: 2 }).notNull().default('0.00'),
  },
  (t) => [
    index('bill_line_items_bill_line_idx').on(t.billId, t.lineIndex),
    index('bill_line_items_company_idx').on(t.companyId),
  ]
);

export const billPayments = pgTable(
  'bill_payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    billId: uuid('bill_id')
      .notNull()
      .references(() => bills.id, { onDelete: 'cascade' }),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    paymentMode: text('payment_mode'),
    paymentDate: timestamp('payment_date', { withTimezone: true }).defaultNow().notNull(),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('bill_payments_company_bill_idx').on(t.companyId, t.billId),
    check('bill_payments_positive_amount_chk', sql`amount > 0`),
  ]
);

export const billCosts = pgTable(
  'bill_costs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    billId: uuid('bill_id')
      .notNull()
      .references(() => bills.id, { onDelete: 'cascade' }),
    costType: text('cost_type').notNull(), // 'transportation' | 'misc'
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    description: text('description'),
    costDate: timestamp('cost_date', { withTimezone: true }).defaultNow().notNull(),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('bill_costs_company_bill_idx').on(t.companyId, t.billId),
    check('bill_costs_non_negative_chk', sql`amount >= 0`),
  ]
);

export const billShipments = pgTable(
  'bill_shipments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    billId: uuid('bill_id')
      .notNull()
      .references(() => bills.id, { onDelete: 'cascade' }),
    shipmentId: text('shipment_id').notNull(),
    shipmentDate: timestamp('shipment_date', { withTimezone: true }).defaultNow().notNull(),
    notes: text('notes'),
    items: jsonb('items')
      .$type<{ product_name: string; quantity: number; finished_item_id: string }[]>()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('bill_shipments_company_bill_idx').on(t.companyId, t.billId)]
);

export const workers = pgTable(
  'workers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    age: integer('age'),
    address: text('address'),
    phone: text('phone'),
    imageUrl: text('image_url'),
    joiningDate: timestamp('joining_date', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    version: integer('version').notNull().default(1),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedBy: text('archived_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('workers_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('workers_company_active_created_idx').on(t.companyId, t.isActive, t.createdAt),
    index('workers_company_created_idx').on(t.companyId, t.createdAt),
  ]
);

export const materialAssignments = pgTable(
  'material_assignments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    workerId: uuid('worker_id')
      .notNull()
      .references(() => workers.id, { onDelete: 'restrict' }),
    billId: uuid('bill_id').references(() => bills.id, { onDelete: 'set null' }),
    finishedItemId: uuid('finished_item_id').references(() => inventoryItems.id, { onDelete: 'set null' }),
    rawItemId: uuid('raw_item_id').references(() => inventoryItems.id, { onDelete: 'set null' }),
    materialName: text('material_name').notNull(),
    quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull().default('0.000'),
    pricePerUnit: numeric('price_per_unit', { precision: 14, scale: 2 }).notNull().default('0.00'),
    unit: text('unit'),
    status: text('status').notNull().default('open'),
    wageAmount: numeric('wage_amount', { precision: 14, scale: 2 }).notNull().default('0.00'),
    payRecordId: uuid('pay_record_id'),
    syncedToInventory: boolean('synced_to_inventory').notNull().default(false),
    notes: text('notes'),
    assignmentDate: timestamp('assignment_date', { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    wastageQuantity: numeric('wastage_quantity', { precision: 14, scale: 3 }),
    rawItemName: text('raw_item_name'),
    rawUnit: text('raw_unit'),
    rawPerUnit: numeric('raw_per_unit', { precision: 14, scale: 4 }),
    rawIssues: jsonb('raw_issues').$type<
      { issue_id: string; quantity: number; date: string; notes?: string }[]
    >(),
    rawIssuedQuantity: numeric('raw_issued_quantity', { precision: 14, scale: 3 }).default('0.000'),
    rawReturnedQuantity: numeric('raw_returned_quantity', { precision: 14, scale: 3 }).default('0.000'),
    producedQuantity: numeric('produced_quantity', { precision: 14, scale: 3 }).default('0.000'),
    batches: jsonb('batches').$type<
      {
        batch_id?: string;
        batch_number?: string;
        quantity: number;
        delivered_at?: string;
        date?: string;
        notes?: string;
        synced_to_inventory?: boolean;
      }[]
    >(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('material_assignments_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('material_assignments_company_worker_idx').on(t.companyId, t.workerId),
    index('material_assignments_company_bill_status_idx').on(t.companyId, t.billId, t.status),
    index('material_assignments_company_status_date_idx').on(t.companyId, t.status, t.assignmentDate),
  ]
);

export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    legacyMongoId: text('legacy_mongo_id'),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    movementDate: timestamp('movement_date', { withTimezone: true }).defaultNow().notNull(),
    type: text('type').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => inventoryItems.id, { onDelete: 'restrict' }),
    itemName: text('item_name').notNull(),
    quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
    billId: uuid('bill_id').references(() => bills.id, { onDelete: 'set null' }),
    assignmentId: uuid('assignment_id').references(() => materialAssignments.id, { onDelete: 'set null' }),
    workerId: uuid('worker_id').references(() => workers.id, { onDelete: 'set null' }),
    notes: text('notes').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('stock_movements_legacy_mongo_id_uidx')
      .on(t.legacyMongoId)
      .where(sql`legacy_mongo_id IS NOT NULL`),
    index('stock_movements_company_bill_date_idx').on(t.companyId, t.billId, t.movementDate),
    index('stock_movements_company_item_idx').on(t.companyId, t.itemId, t.movementDate),
  ]
);
