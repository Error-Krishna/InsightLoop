import crypto from 'node:crypto';
import {
  floatToExactDecimal,
  roundPy,
  type AccountingClassification,
  type JournalEntryLine,
} from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { appMetrics } from '../../utils/metrics.js';
import { LedgerRepository, type FinancialJournalEntryDoc } from './ledger.repository.js';

export interface RecordJournalEntryInput {
  journalGroupId?: string;
  idempotencyKey: string;
  eventDate: Date;
  classification: AccountingClassification;
  lines: JournalEntryLine[];
  sourceType: string;
  sourceId: string;
  proposalId?: string | null;
  actionId?: string | null;
  billId?: string | null;
  payRecordId?: string | null;
  notes?: string;
  createdBy: string;
}

export class LedgerService {
  static validateBalancedLines(lines: JournalEntryLine[]): { totalDebit: number; totalCredit: number } {
    if (!Array.isArray(lines) || lines.length < 2) {
      throw new ValidationError('A double-entry journal must contain at least 2 lines.');
    }

    let debitDec = floatToExactDecimal(0);
    let creditDec = floatToExactDecimal(0);

    for (const line of lines) {
      const d = floatToExactDecimal(line.debit);
      const c = floatToExactDecimal(line.credit);
      if (d.isNegative() || c.isNegative()) {
        throw new ValidationError('Journal debit and credit amounts must be non-negative.');
      }
      if (d.isZero() && c.isZero()) {
        throw new ValidationError('Each journal line must have a non-zero debit or credit.');
      }
      if (!d.isZero() && !c.isZero()) {
        throw new ValidationError('A single journal line cannot specify both debit and credit.');
      }
      debitDec = debitDec.plus(d);
      creditDec = creditDec.plus(c);
    }

    const roundedDebit = roundPy(debitDec.toNumber(), 2);
    const roundedCredit = roundPy(creditDec.toNumber(), 2);
    if (roundedDebit <= 0 || roundedDebit !== roundedCredit) {
      throw new ValidationError(
        `Unbalanced financial journal: total debit (${roundedDebit}) must equal total credit (${roundedCredit}).`
      );
    }
    return { totalDebit: roundedDebit, totalCredit: roundedCredit };
  }

  static async recordEntry(scope: TenantScope, input: RecordJournalEntryInput) {
    const { totalDebit, totalCredit } = this.validateBalancedLines(input.lines);
    const journalGroupId = input.journalGroupId || crypto.randomUUID();
    const { entry } = await LedgerRepository.insertEntryIdempotent(scope, {
      journal_group_id: journalGroupId,
      idempotency_key: input.idempotencyKey,
      event_date: input.eventDate,
      classification: input.classification,
      lines: input.lines.map((l) => ({
        ...l,
        debit: roundPy(l.debit, 2),
        credit: roundPy(l.credit, 2),
      })),
      total_debit: totalDebit,
      total_credit: totalCredit,
      source_type: input.sourceType,
      source_id: input.sourceId,
      proposal_id: input.proposalId ?? null,
      action_id: input.actionId ?? null,
      bill_id: input.billId ?? null,
      pay_record_id: input.payRecordId ?? null,
      reversal_of_group_id: null,
      notes: input.notes ?? '',
      created_by: input.createdBy,
      created_at: new Date(),
    });

    return entry;
  }

  static async listEntries(scope: TenantScope, limit = 100) {
    const rows = await LedgerRepository.listEntries(scope, limit);
    return rows.map((r) => ({
      id: r._id.toString(),
      journal_group_id: r.journal_group_id,
      event_date: r.event_date.toISOString(),
      classification: r.classification,
      lines: r.lines,
      total_debit: r.total_debit,
      total_credit: r.total_credit,
      source_type: r.source_type,
      source_id: r.source_id,
      proposal_id: r.proposal_id ?? null,
      bill_id: r.bill_id ?? null,
      pay_record_id: r.pay_record_id ?? null,
      reversal_of_group_id: r.reversal_of_group_id ?? null,
      notes: r.notes ?? '',
      created_by: r.created_by,
      created_at: r.created_at.toISOString(),
    }));
  }

  static async reverseGroup(scope: TenantScope, groupId: string, actorEmail: string, reason: string) {
    const entries = await LedgerRepository.findByGroupId(scope, groupId);
    if (entries.length === 0) {
      throw new NotFoundError('Journal group not found.');
    }

    const existingReversals = await LedgerRepository.findReversalsForGroup(scope, groupId);
    if (existingReversals.length > 0) {
      throw new ConflictError('Journal group has already been reversed.');
    }

    const reversalGroupId = crypto.randomUUID();
    const reversed: FinancialJournalEntryDoc[] = [];

    for (const original of entries) {
      const flippedLines: JournalEntryLine[] = original.lines.map((l) => ({
        account_type: l.account_type,
        account_label: l.account_label,
        debit: l.credit,
        credit: l.debit,
        party_ref: l.party_ref ?? null,
      }));
      const { totalDebit, totalCredit } = this.validateBalancedLines(flippedLines);
      const { entry } = await LedgerRepository.insertEntryIdempotent(scope, {
        journal_group_id: reversalGroupId,
        idempotency_key: `reversal:${groupId}:${original._id.toString()}`,
        event_date: new Date(),
        classification: original.classification,
        lines: flippedLines,
        total_debit: totalDebit,
        total_credit: totalCredit,
        source_type: 'ledger_reversal',
        source_id: groupId,
        proposal_id: original.proposal_id ?? null,
        action_id: original.action_id ?? null,
        bill_id: original.bill_id ?? null,
        pay_record_id: original.pay_record_id ?? null,
        reversal_of_group_id: groupId,
        notes: `Reversal: ${reason}`,
        created_by: actorEmail,
        created_at: new Date(),
      });
      reversed.push(entry);
    }

    return {
      reversal_group_id: reversalGroupId,
      reversed_entries: reversed.length,
    };
  }

  static async reconcile(scope: TenantScope) {
    const entries = await LedgerRepository.listEntries(scope, 500);
    const reversedGroups = new Set(
      entries.map((e) => e.reversal_of_group_id).filter((g): g is string => Boolean(g))
    );

    const activeEntries = entries.filter(
      (e) => !e.reversal_of_group_id && !reversedGroups.has(e.journal_group_id)
    );

    const billLedgerTotals = new Map<string, number>();
    const payLedgerTotals = new Map<string, number>();
    let ledgerBalancedCount = 0;
    const unbalancedGroups: string[] = [];

    const groupSums = new Map<string, { debit: number; credit: number }>();
    for (const e of activeEntries) {
      const g = groupSums.get(e.journal_group_id) || { debit: 0, credit: 0 };
      g.debit = roundPy(g.debit + e.total_debit, 2);
      g.credit = roundPy(g.credit + e.total_credit, 2);
      groupSums.set(e.journal_group_id, g);

      if (e.bill_id && e.classification === 'INVOICE_RECEIPT') {
        billLedgerTotals.set(
          e.bill_id,
          roundPy((billLedgerTotals.get(e.bill_id) || 0) + e.total_debit, 2)
        );
      }
      if (e.pay_record_id && (e.classification === 'WORKER_SETTLEMENT' || e.classification === 'WORKER_WAGE_EXPENSE')) {
        payLedgerTotals.set(
          e.pay_record_id,
          roundPy((payLedgerTotals.get(e.pay_record_id) || 0) + e.total_credit, 2)
        );
      }
    }

    for (const [gid, sums] of groupSums.entries()) {
      if (sums.debit === sums.credit) {
        ledgerBalancedCount += 1;
      } else {
        unbalancedGroups.push(gid);
      }
    }

    const billMismatches: { bill_id: string; ledger_amount: number; bill_payments_total: number }[] = [];
    for (const [billId, ledgerAmt] of billLedgerTotals.entries()) {
      const bill = await LedgerRepository.findBillById(scope, billId);
      const payments = Array.isArray(bill?.payments) ? bill.payments : [];
      const billPaid = roundPy(
        payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0),
        2
      );
      if (!bill || billPaid < ledgerAmt) {
        billMismatches.push({ bill_id: billId, ledger_amount: ledgerAmt, bill_payments_total: billPaid });
      }
    }

    const workerMismatches: { pay_record_id: string; ledger_amount: number; pay_record_paid: number }[] = [];
    for (const [payId, ledgerAmt] of payLedgerTotals.entries()) {
      const pr = await LedgerRepository.findPayRecordById(scope, payId);
      const paidAmt = roundPy(Number(pr?.amount_paid) || 0, 2);
      if (!pr || paidAmt < ledgerAmt) {
        workerMismatches.push({ pay_record_id: payId, ledger_amount: ledgerAmt, pay_record_paid: paidAmt });
      }
    }

    const exceptionCount = unbalancedGroups.length + billMismatches.length + workerMismatches.length;
    if (exceptionCount > 0) {
      appMetrics.ledgerReconciliationExceptionsTotal += exceptionCount;
    }

    return {
      ok: exceptionCount === 0,
      active_entries_count: activeEntries.length,
      balanced_groups_count: ledgerBalancedCount,
      unbalanced_groups: unbalancedGroups,
      bill_mismatches: billMismatches,
      worker_mismatches: workerMismatches,
    };
  }
}
