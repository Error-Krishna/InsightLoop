import crypto from 'node:crypto';
import { roundPy } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { ValidationError } from '../../utils/errors.js';
import { BillsService } from '../bills/bills.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { WorkersRepository } from '../workers/workers.repository.js';
import { WorkersService } from '../workers/workers.service.js';
import {
  ApprovalsRepository,
  type BusinessActionProposalDoc,
  type ProposalOperationItem,
} from './approvals.repository.js';

export interface ExecutedRecordRef {
  action_id: string;
  type: string;
  record_id: string;
}

export class BusinessActionExecutor {
  static async executeProposal(
    scope: TenantScope,
    proposal: BusinessActionProposalDoc,
    actorEmail: string
  ): Promise<{ executedRecords: ExecutedRecordRef[]; journalGroupId: string | null }> {
    const proposalId = proposal._id.toString();
    const journalGroupId = proposal.journal_group_id || crypto.randomUUID();
    const executedRecords: ExecutedRecordRef[] = [];

    for (const op of proposal.operations) {
      const ref = await this.executeSingleOperation(
        scope,
        proposal,
        proposalId,
        journalGroupId,
        op,
        actorEmail
      );
      if (ref) {
        executedRecords.push(ref);
      }
    }

    return {
      executedRecords,
      journalGroupId: executedRecords.some((r) => r.type.startsWith('ledger') || r.type.includes('payment') || r.type.includes('receipt') || r.type.includes('expense') || r.type.includes('transfer'))
        ? journalGroupId
        : null,
    };
  }

  private static async executeSingleOperation(
    scope: TenantScope,
    proposal: BusinessActionProposalDoc,
    proposalId: string,
    journalGroupId: string,
    op: ProposalOperationItem,
    actorEmail: string
  ): Promise<ExecutedRecordRef | null> {
    const existingExec = await ApprovalsRepository.insertExecutionIdempotent(scope, {
      proposal_id: proposalId,
      action_id: op.action_id,
      result_type: op.action_code,
      result_record_id: 'pending',
      journal_group_id: journalGroupId,
      created_at: new Date(),
    });

    if (!existingExec.inserted) {
      return {
        action_id: op.action_id,
        type: existingExec.execution.result_type,
        record_id: existingExec.execution.result_record_id,
      };
    }

    const eventDate = op.date ? new Date(op.date) : new Date();
    const cashLabel = op.account_name || 'Cash / Bank Account';
    const noteText = op.notes || `Approved via ${proposal.source_channel} proposal ${proposalId}`;

    if (op.action_code === 'CREATE_ORDER_DRAFT' || op.action_code === 'CONFIRM_ORDER') {
      if (!op.products || op.products.length === 0) {
        throw new ValidationError('Order execution requires at least one validated product line.');
      }
      const createdBill = await BillsService.createBill(scope, op.bill_type || 'kacha', {
        buyer: {
          name: op.buyer_name || 'Customer',
          phone: op.buyer_phone || '',
          address: op.buyer_address || '',
          gst_number: op.gst_number ?? undefined,
        },
        gst_number: op.gst_number ?? undefined,
        gst_percentage: op.gst_percentage ?? 0,
        products: op.products.map((p) => ({
          name: p.name,
          quantity: p.quantity,
          unit: p.unit,
          rate: p.rate,
        })),
      });
      return {
        action_id: op.action_id,
        type: 'bill',
        record_id: createdBill.id as string,
      };
    }

    if (op.action_code === 'RECORD_CUSTOMER_RECEIPT') {
      const amount = roundPy(Number(op.amount) || 0, 2);
      if (amount <= 0) {
        throw new ValidationError('Customer receipt amount must be greater than zero.');
      }

      if (op.classification === 'INVOICE_RECEIPT' && op.bill_id) {
        const updatedBill = await BillsService.recordPayment(scope, op.bill_id, {
          amount,
          date: eventDate.toISOString(),
          notes: noteText,
        });
        await LedgerService.recordEntry(scope, {
          journalGroupId,
          idempotencyKey: `${proposalId}:${op.action_id}:ledger`,
          eventDate,
          classification: 'INVOICE_RECEIPT',
          lines: [
            {
              account_type: 'CASH_BANK',
              account_label: cashLabel,
              debit: amount,
              credit: 0,
              party_ref: op.buyer_name ?? null,
            },
            {
              account_type: 'CUSTOMER_RECEIVABLE',
              account_label: `Receivable - ${op.buyer_name || 'Customer'}`,
              debit: 0,
              credit: amount,
              party_ref: op.bill_id,
            },
          ],
          sourceType: proposal.source_type,
          sourceId: proposal.source_id,
          proposalId,
          actionId: op.action_id,
          billId: op.bill_id,
          notes: noteText,
          createdBy: actorEmail,
        });
        return {
          action_id: op.action_id,
          type: 'bill_payment',
          record_id: updatedBill.id as string,
        };
      }

      if (op.classification === 'CUSTOMER_ADVANCE') {
        const entry = await LedgerService.recordEntry(scope, {
          journalGroupId,
          idempotencyKey: `${proposalId}:${op.action_id}:ledger`,
          eventDate,
          classification: 'CUSTOMER_ADVANCE',
          lines: [
            {
              account_type: 'CASH_BANK',
              account_label: cashLabel,
              debit: amount,
              credit: 0,
              party_ref: op.buyer_name ?? null,
            },
            {
              account_type: 'CUSTOMER_ADVANCE_LIABILITY',
              account_label: `Customer Advance - ${op.buyer_name || 'Customer'}`,
              debit: 0,
              credit: amount,
              party_ref: op.buyer_phone ?? null,
            },
          ],
          sourceType: proposal.source_type,
          sourceId: proposal.source_id,
          proposalId,
          actionId: op.action_id,
          notes: noteText,
          createdBy: actorEmail,
        });
        return {
          action_id: op.action_id,
          type: 'ledger_customer_advance',
          record_id: entry._id.toString(),
        };
      }

      throw new ValidationError(
        'Customer receipt requires either a linked invoice or explicit Customer Advance classification.'
      );
    }

    if (op.action_code === 'RECORD_WORKER_PAYMENT') {
      const amount = roundPy(Number(op.amount) || 0, 2);
      if (amount <= 0) {
        throw new ValidationError('Worker payment amount must be greater than zero.');
      }

      if (op.classification === 'WORKER_ADVANCE') {
        const entry = await LedgerService.recordEntry(scope, {
          journalGroupId,
          idempotencyKey: `${proposalId}:${op.action_id}:ledger`,
          eventDate,
          classification: 'WORKER_ADVANCE',
          lines: [
            {
              account_type: 'WORKER_ADVANCE_ASSET',
              account_label: `Worker Advance - ${op.worker_name || 'Worker'}`,
              debit: amount,
              credit: 0,
              party_ref: op.worker_id ?? null,
            },
            {
              account_type: 'CASH_BANK',
              account_label: cashLabel,
              debit: 0,
              credit: amount,
              party_ref: op.worker_id ?? null,
            },
          ],
          sourceType: proposal.source_type,
          sourceId: proposal.source_id,
          proposalId,
          actionId: op.action_id,
          notes: noteText,
          createdBy: actorEmail,
        });
        return {
          action_id: op.action_id,
          type: 'ledger_worker_advance',
          record_id: entry._id.toString(),
        };
      }

      if (op.pay_record_id) {
        const existingPay = await WorkersRepository.findPaymentById(scope, op.pay_record_id);
        if (!existingPay) {
          throw new ValidationError('Referenced worker payment record no longer exists.');
        }
        const totalOwed = roundPy(
          (Number(existingPay.units_produced) || 0) * (Number(existingPay.rate_per_unit) || 0),
          2
        );
        const remaining = roundPy(Math.max(totalOwed - (Number(existingPay.amount_paid) || 0), 0), 2);
        const appliedAmount = Math.min(amount, remaining || amount);

        const updatedPay =
          appliedAmount >= remaining
            ? await WorkersService.markPaymentPaid(scope, op.pay_record_id)
            : await WorkersService.recordPartialPayment(scope, op.pay_record_id, appliedAmount);

        await LedgerService.recordEntry(scope, {
          journalGroupId,
          idempotencyKey: `${proposalId}:${op.action_id}:ledger`,
          eventDate,
          classification: 'WORKER_SETTLEMENT',
          lines: [
            {
              account_type: 'WORKER_PAYABLE',
              account_label: `Worker Payable - ${op.worker_name || 'Worker'}`,
              debit: appliedAmount,
              credit: 0,
              party_ref: op.worker_id ?? null,
            },
            {
              account_type: 'CASH_BANK',
              account_label: cashLabel,
              debit: 0,
              credit: appliedAmount,
              party_ref: op.worker_id ?? null,
            },
          ],
          sourceType: proposal.source_type,
          sourceId: proposal.source_id,
          proposalId,
          actionId: op.action_id,
          payRecordId: op.pay_record_id,
          notes: noteText,
          createdBy: actorEmail,
        });

        return {
          action_id: op.action_id,
          type: 'worker_payment_settlement',
          record_id: updatedPay.id,
        };
      }

      if (op.worker_id && op.classification === 'WORKER_WAGE_EXPENSE') {
        const createdPay = await WorkersService.createPayment(scope, op.worker_id, {
          amount,
          amount_paid: amount,
          notes: noteText,
          date: eventDate.toISOString(),
        });
        await LedgerService.recordEntry(scope, {
          journalGroupId,
          idempotencyKey: `${proposalId}:${op.action_id}:ledger`,
          eventDate,
          classification: 'WORKER_WAGE_EXPENSE',
          lines: [
            {
              account_type: 'WORKER_PAYABLE',
              account_label: `Standalone Wage - ${op.worker_name || 'Worker'}`,
              debit: amount,
              credit: 0,
              party_ref: op.worker_id,
            },
            {
              account_type: 'CASH_BANK',
              account_label: cashLabel,
              debit: 0,
              credit: amount,
              party_ref: op.worker_id,
            },
          ],
          sourceType: proposal.source_type,
          sourceId: proposal.source_id,
          proposalId,
          actionId: op.action_id,
          payRecordId: createdPay.id,
          notes: noteText,
          createdBy: actorEmail,
        });
        return {
          action_id: op.action_id,
          type: 'worker_payment',
          record_id: createdPay.id,
        };
      }

      throw new ValidationError(
        'Worker payment requires an existing pay_record, standalone wage confirmation with worker_id, or Worker Advance classification.'
      );
    }

    if (op.action_code === 'RECORD_EXPENSE') {
      const amount = roundPy(Number(op.amount) || 0, 2);
      if (amount <= 0) {
        throw new ValidationError('Expense amount must be greater than zero.');
      }
      if (!op.bill_id) {
        throw new ValidationError('Bill expense requires a linked bill_id.');
      }
      const updated =
        op.expense_category === 'transportation'
          ? await BillsService.addTransportationCost(scope, op.bill_id, { amount, notes: noteText })
          : await BillsService.addMiscCost(scope, op.bill_id, { amount, notes: noteText });

      await LedgerService.recordEntry(scope, {
        journalGroupId,
        idempotencyKey: `${proposalId}:${op.action_id}:ledger`,
        eventDate,
        classification: 'BILL_EXPENSE',
        lines: [
          {
            account_type: 'EXPENSE_CLEARING',
            account_label: `${op.expense_category || 'misc'} expense - ${op.bill_number || op.bill_id}`,
            debit: amount,
            credit: 0,
            party_ref: op.bill_id,
          },
          {
            account_type: 'CASH_BANK',
            account_label: cashLabel,
            debit: 0,
            credit: amount,
            party_ref: op.bill_id,
          },
        ],
        sourceType: proposal.source_type,
        sourceId: proposal.source_id,
        proposalId,
        actionId: op.action_id,
        billId: op.bill_id,
        notes: noteText,
        createdBy: actorEmail,
      });

      return {
        action_id: op.action_id,
        type: 'bill_expense',
        record_id: updated.id as string,
      };
    }

    if (op.action_code === 'RECORD_TRANSFER') {
      const amount = roundPy(Number(op.amount) || 0, 2);
      if (amount <= 0) {
        throw new ValidationError('Transfer amount must be greater than zero.');
      }
      const entry = await LedgerService.recordEntry(scope, {
        journalGroupId,
        idempotencyKey: `${proposalId}:${op.action_id}:ledger`,
        eventDate,
        classification: 'ACCOUNT_TRANSFER',
        lines: [
          {
            account_type: 'CASH_BANK',
            account_label: op.destination_account || 'Destination Cash / Bank',
            debit: amount,
            credit: 0,
          },
          {
            account_type: 'CASH_BANK',
            account_label: cashLabel,
            debit: 0,
            credit: amount,
          },
        ],
        sourceType: proposal.source_type,
        sourceId: proposal.source_id,
        proposalId,
        actionId: op.action_id,
        notes: noteText,
        createdBy: actorEmail,
      });
      return {
        action_id: op.action_id,
        type: 'ledger_transfer',
        record_id: entry._id.toString(),
      };
    }

    if (op.action_code === 'ADD_NOTE') {
      return {
        action_id: op.action_id,
        type: 'info_note',
        record_id: proposal.source_id,
      };
    }

    throw new ValidationError(
      `Action code "${op.action_code}" requires unsupported target workflow or clarification.`
    );
  }
}
