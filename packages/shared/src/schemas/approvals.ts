import { z } from 'zod';
import { ACCOUNTING_CLASSIFICATIONS, ACTION_CODES } from '../constants.js';

export const ProposalProductLineSchema = z.object({
  name: z.string().trim().min(1),
  inventory_item_id: z.string().trim().nullable().optional(),
  quantity: z.number().positive(),
  unit: z.string().trim().min(1).default('pcs'),
  size: z.string().trim().nullable().optional(),
  rate: z.number().nonnegative(),
});

const optStr = () => z.string().trim().nullable().optional().transform((v) => v ?? undefined);

export const ProposalOperationEditSchema = z.object({
  action_id: z.string().trim().min(1),
  action_code: z.enum(ACTION_CODES),
  classification: z.enum(ACCOUNTING_CLASSIFICATIONS).nullable().optional().transform((v) => v ?? undefined),
  bill_type: z.enum(['kacha', 'pakka']).nullable().optional().transform((v) => v ?? undefined),
  buyer_name: optStr(),
  buyer_phone: optStr(),
  buyer_address: optStr(),
  gst_number: z.string().trim().nullable().optional(),
  gst_percentage: z.number().min(0).max(100).nullable().optional().transform((v) => v ?? undefined),
  products: z.array(ProposalProductLineSchema).nullable().optional().transform((v) => v ?? undefined),
  bill_id: z.string().trim().nullable().optional(),
  bill_number: z.string().trim().nullable().optional(),
  worker_id: z.string().trim().nullable().optional(),
  worker_name: z.string().trim().nullable().optional(),
  worker_phone: optStr(),
  worker_address: optStr(),
  worker_age: z.number().int().min(0).max(120).nullable().optional().transform((v) => v ?? undefined),
  worker_is_active: z.boolean().nullable().optional().transform((v) => v ?? undefined),
  pay_record_id: z.string().trim().nullable().optional(),
  inventory_item_id: z.string().trim().nullable().optional(),
  inventory_type: z.enum(['finished', 'semi_finished', 'raw']).nullable().optional().transform((v) => v ?? undefined),
  inventory_name: optStr(),
  inventory_unit: optStr(),
  quantity: z.number().nonnegative().nullable().optional().transform((v) => v ?? undefined),
  selling_price: z.number().nonnegative().nullable().optional().transform((v) => v ?? undefined),
  cost_price: z.number().nonnegative().nullable().optional().transform((v) => v ?? undefined),
  reorder_level: z.number().nonnegative().nullable().optional().transform((v) => v ?? undefined),
  warehouse_id: z.string().trim().nullable().optional(),
  warehouse_name: optStr(),
  warehouse_location: optStr(),
  assignment_id: z.string().trim().nullable().optional(),
  material_name: optStr(),
  raw_item_id: z.string().trim().nullable().optional(),
  raw_per_unit: z.number().positive().nullable().optional().transform((v) => v ?? undefined),
  issue_quantity: z.number().nonnegative().nullable().optional().transform((v) => v ?? undefined),
  price_per_unit: z.number().nonnegative().nullable().optional().transform((v) => v ?? undefined),
  wage_amount: z.number().nonnegative().nullable().optional().transform((v) => v ?? undefined),
  raw_returned_quantity: z.number().nonnegative().nullable().optional().transform((v) => v ?? undefined),
  ship_all: z.boolean().nullable().optional().transform((v) => v ?? undefined),
  ledger_group_id: z.string().trim().nullable().optional(),
  reason: optStr(),
  report_type: optStr(),
  navigate_to: optStr(),
  settings_patch: z.record(z.string(), z.unknown()).nullable().optional().transform((v) => v ?? undefined),
  amount: z.number().nonnegative().nullable().optional().transform((v) => v ?? undefined),
  date: optStr(),
  account_name: optStr(),
  destination_account: optStr(),
  expense_category: z.enum(['transportation', 'misc', 'other']).nullable().optional().transform((v) => v ?? undefined),
  notes: z.string().trim().max(1000).nullable().optional().transform((v) => v ?? undefined),
  before_summary: z.string().trim().nullable().optional(),
  after_summary: z.string().trim().nullable().optional(),
});

export type ProposalOperationEdit = z.infer<typeof ProposalOperationEditSchema>;

export const EditProposalSchema = z.object({
  version: z.number().int().positive(),
  operations: z.array(ProposalOperationEditSchema).min(1),
});

export type EditProposalInput = z.infer<typeof EditProposalSchema>;

export const ApproveProposalSchema = z.object({
  version: z.number().int().positive(),
});

export type ApproveProposalInput = z.infer<typeof ApproveProposalSchema>;

export const RejectProposalSchema = z.object({
  version: z.number().int().positive().optional(),
  reason: z.string().trim().max(500).optional().default(''),
});

export type RejectProposalInput = z.infer<typeof RejectProposalSchema>;
