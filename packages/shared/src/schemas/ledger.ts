import { z } from 'zod';
import { LEDGER_ACCOUNT_TYPES } from '../constants.js';

export const JournalEntryLineSchema = z.object({
  account_type: z.enum(LEDGER_ACCOUNT_TYPES),
  account_label: z.string().trim().min(1).max(120),
  debit: z.number().nonnegative(),
  credit: z.number().nonnegative(),
  party_ref: z.string().trim().nullable().optional(),
});

export type JournalEntryLine = z.infer<typeof JournalEntryLineSchema>;

export const LedgerReversalSchema = z.object({
  reason: z.string().trim().min(3, 'Reversal reason is required.').max(500),
});

export type LedgerReversalInput = z.infer<typeof LedgerReversalSchema>;
