import { z } from 'zod';
import {
  ACCOUNTING_CLASSIFICATIONS,
  ACTION_CODES,
  NOTE_INTENTS,
  WHATSAPP_MESSAGE_INTENTS,
} from '../constants.js';

export const CreateBusinessNoteSchema = z.object({
  text: z.string().trim().min(1, 'Note text is required.').max(4000),
});

export type CreateBusinessNoteInput = z.infer<typeof CreateBusinessNoteSchema>;

export const LlmMessageClassificationSchema = z.object({
  intent: z.enum(WHATSAPP_MESSAGE_INTENTS),
  confidence: z.number().min(0).max(1),
  reason: z.string().trim().max(500),
  suggestedBillNumber: z.string().trim().max(64).nullable().optional(),
});

export type LlmMessageClassification = z.infer<typeof LlmMessageClassificationSchema>;

export const LlmExtractedOrderItemSchema = z.object({
  productText: z.string().trim().min(1).max(200),
  quantity: z.number().positive(),
  unit: z.string().trim().min(1).max(40).default('pcs'),
  size: z.string().trim().max(120).nullable().optional(),
  rate: z.number().nonnegative().nullable().optional(),
});

export type LlmExtractedOrderItem = z.infer<typeof LlmExtractedOrderItemSchema>;

export const LlmOrderExtractionSchema = z.object({
  intent: z.enum(['CREATE_ORDER_DRAFT', 'AMEND_ORDER_DRAFT', 'UNKNOWN']),
  confidence: z.number().min(0).max(1),
  customerNameHint: z.string().trim().max(160).nullable().optional(),
  customerPhone: z.string().trim().max(32).nullable().optional(),
  items: z.array(LlmExtractedOrderItemSchema).max(50).nullable().optional().transform((v) => v ?? []),
  requestedDeliveryDate: z.string().trim().max(64).nullable().optional(),
  missingFields: z.array(z.string().trim().max(64)).nullable().optional().transform((v) => v ?? []),
  clarificationQuestion: z.string().trim().max(500).nullable().optional(),
  rationale: z.string().trim().max(600).nullable().optional().transform((v) => v ?? ''),
  requiresOwnerApproval: z.boolean().nullable().optional().transform(() => true as const),
});

export type LlmOrderExtraction = z.infer<typeof LlmOrderExtractionSchema>;

export const LlmNotebookOperationSchema = z.object({
  actionCode: z.enum(ACTION_CODES),
  classification: z.enum(ACCOUNTING_CLASSIFICATIONS).nullable().optional().transform((v) => v ?? 'INFO_NOTE'),
  partyNameHint: z.string().trim().max(160).nullable().optional(),
  partyPhoneHint: z.string().trim().max(32).nullable().optional(),
  workerNameHint: z.string().trim().max(160).nullable().optional(),
  billNumberHint: z.string().trim().max(64).nullable().optional(),
  amount: z.number().nonnegative().nullable().optional(),
  date: z.string().trim().max(64).nullable().optional(),
  accountHint: z.string().trim().max(80).nullable().optional(),
  expenseCategory: z.enum(['transportation', 'misc', 'other']).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

export type LlmNotebookOperation = z.infer<typeof LlmNotebookOperationSchema>;

export const LlmNotebookInterpretationSchema = z.object({
  intent: z.enum(NOTE_INTENTS),
  confidence: z.number().min(0).max(1),
  operations: z.array(LlmNotebookOperationSchema).max(10).nullable().optional().transform((v) => v ?? []),
  missingFields: z.array(z.string().trim().max(64)).nullable().optional().transform((v) => v ?? []),
  clarificationQuestion: z.string().trim().max(500).nullable().optional(),
  rationale: z.string().trim().max(600).nullable().optional().transform((v) => v ?? ''),
  requiresOwnerApproval: z.boolean().nullable().optional().transform(() => true as const),
});

export type LlmNotebookInterpretation = z.infer<typeof LlmNotebookInterpretationSchema>;
