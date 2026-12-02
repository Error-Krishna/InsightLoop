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

export const ProposalOperationEditSchema = z.object({
  action_id: z.string().trim().min(1),
  action_code: z.enum(ACTION_CODES),
  classification: z.enum(ACCOUNTING_CLASSIFICATIONS).optional(),
  bill_type: z.enum(['kacha', 'pakka']).optional(),
  buyer_name: z.string().trim().optional(),
  buyer_phone: z.string().trim().optional(),
  buyer_address: z.string().trim().optional(),
  gst_number: z.string().trim().nullable().optional(),
  gst_percentage: z.number().min(0).max(100).optional(),
  products: z.array(ProposalProductLineSchema).optional(),
  bill_id: z.string().trim().nullable().optional(),
  worker_id: z.string().trim().nullable().optional(),
  pay_record_id: z.string().trim().nullable().optional(),
  amount: z.number().nonnegative().optional(),
  date: z.string().trim().optional(),
  account_name: z.string().trim().optional(),
  destination_account: z.string().trim().optional(),
  expense_category: z.enum(['transportation', 'misc', 'other']).optional(),
  notes: z.string().trim().max(1000).optional(),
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
