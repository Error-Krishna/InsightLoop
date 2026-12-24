import crypto from 'node:crypto';
import { roundPy, type UserRole } from '@insightloop/shared';
import { getScopeCompanyId, type TenantScope } from '../../types/tenant.js';
import { ValidationError } from '../../utils/errors.js';
import { AuthRepository } from '../auth/auth.repository.js';
import { BillsRepository } from '../bills/bills.repository.js';
import { BillsService } from '../bills/bills.service.js';
import { InventoryRepository } from '../inventory/inventory.repository.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { ProfileService, type UpdateProfileInput, type UpdateSettingsInput } from '../profile/profile.service.js';
import { WorkersRepository } from '../workers/workers.repository.js';
import { WorkersService } from '../workers/workers.service.js';
import {
  ApprovalsRepository,
  type BusinessActionProposalDoc,
  type ProposalOperationItem,
} from './approvals.repository.js';

const pick = <T>(next: T | null | undefined, fallback: T): T => next ?? fallback;

export interface ExecutedRecordRef {
  action_id: string;
  type: string;
  record_id: string;
}

export class BusinessActionExecutor {
  static async executeProposal(
    scope: TenantScope,
    proposal: BusinessActionProposalDoc,
    actorEmail: string,
    actorRole: UserRole = 'owner',
    actorUserId?: string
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
        actorEmail,
        actorRole,
        actorUserId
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
    actorEmail: string,
    actorRole: UserRole,
    actorUserId?: string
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

    if (op.action_code === 'ADD_NOTE' || op.action_code === 'ANALYTICS_QUERY' || op.action_code === 'EXPORT_REPORT' || op.action_code === 'NAVIGATE_PAGE' || op.action_code === 'DOWNLOAD_BILL_PDF') {
      return {
        action_id: op.action_id,
        type: 'info_note',
        record_id: op.bill_id || proposal.source_id,
      };
    }

    const crudRef = await this.executeOperationalCrudOperation(
      scope,
      op,
      eventDate,
      noteText,
      actorEmail,
      actorRole,
      actorUserId
    );
    if (crudRef) {
      return crudRef;
    }

    throw new ValidationError(
      `Action code "${op.action_code}" requires unsupported target workflow or clarification.`
    );
  }

  private static async executeOperationalCrudOperation(
    scope: TenantScope,
    op: ProposalOperationItem,
    eventDate: Date,
    noteText: string,
    actorEmail: string,
    actorRole: UserRole,
    actorUserId?: string
  ): Promise<ExecutedRecordRef | null> {
    if (op.action_code === 'UPDATE_BILL' && op.bill_id) {
      const existing = (await BillsRepository.findBillById(scope, op.bill_id))!;
      const buyer = existing.buyer!;
      const sourceLines = op.products?.length ? op.products : existing.products!;
      const updated = await BillsService.updateBill(scope, op.bill_id, {
        bill_type: existing.bill_type,
        buyer: {
          name: pick(op.buyer_name, buyer.name),
          phone: pick(op.buyer_phone, buyer.phone),
          address: pick(op.buyer_address, buyer.address),
          gst_number: pick(op.gst_number, buyer.gst_number) || undefined,
        },
        products: sourceLines.map((p) => ({
          name: p.name,
          quantity: p.quantity,
          unit: p.unit || 'pcs',
          rate: p.rate,
          description: '',
          inventory_item_id: p.inventory_item_id ?? null,
        })),
        discount: existing.discount,
        gst_percentage: pick(op.gst_percentage, existing.gst_percentage),
      });
      return { action_id: op.action_id, type: 'bill', record_id: updated.id as string };
    }

    if (op.action_code === 'CONVERT_BILL_TO_PAKKA' && op.bill_id) {
      const converted = await BillsService.convertToPakka(scope, op.bill_id, {
        gst_number: pick(op.gst_number, '') || '',
        gst_percentage: pick(op.gst_percentage, 18),
      });
      return { action_id: op.action_id, type: 'bill', record_id: converted.id as string };
    }

    if (op.action_code === 'DELETE_BILL' && op.bill_id) {
      await BillsService.deleteBill(scope, op.bill_id);
      return { action_id: op.action_id, type: 'bill_deleted', record_id: op.bill_id };
    }

    if (op.action_code === 'CREATE_SHIPMENT' && op.bill_id) {
      const updated = await BillsService.createShipment(scope, op.bill_id, {
        ship_all: Boolean(op.ship_all),
        items: (op.products ?? []).map((p) => ({ product_name: p.name, quantity: p.quantity })),
        date: eventDate.toISOString(),
        notes: noteText,
      });
      return { action_id: op.action_id, type: 'bill_shipment', record_id: updated.id as string };
    }

    if (op.action_code === 'SEND_BILL_WHATSAPP' && op.bill_id) {
      await BillsService.shareWhatsApp(scope, op.bill_id, op.buyer_phone);
      return { action_id: op.action_id, type: 'whatsapp_bill_share', record_id: op.bill_id };
    }

    if (op.action_code === 'CREATE_WORKER') {
      const created = await WorkersService.createWorker(scope, {
        name: pick(op.worker_name, ''),
        age: pick(op.worker_age, 0),
        address: pick(op.worker_address, ''),
        phone: pick(op.worker_phone, ''),
        is_active: pick(op.worker_is_active, true),
      });
      return { action_id: op.action_id, type: 'worker', record_id: created.id };
    }

    if (op.action_code === 'UPDATE_WORKER' && op.worker_id) {
      const existing = (await WorkersRepository.findWorkerById(scope, op.worker_id))!;
      const updated = await WorkersService.updateWorker(scope, op.worker_id, {
        name: pick(op.worker_name, existing.name),
        age: pick(op.worker_age, pick(existing.age ?? undefined, 0)),
        address: pick(op.worker_address, pick(existing.address ?? undefined, '')),
        phone: pick(op.worker_phone, pick(existing.phone ?? undefined, '')),
        is_active: pick(op.worker_is_active, existing.is_active),
      });
      return { action_id: op.action_id, type: 'worker', record_id: updated.id };
    }

    if (op.action_code === 'DELETE_WORKER' && op.worker_id) {
      await WorkersService.deleteWorker(scope, op.worker_id);
      return { action_id: op.action_id, type: 'worker_deleted', record_id: op.worker_id };
    }

    if (op.action_code === 'ASSIGN_MATERIAL' && op.worker_id && op.bill_id && op.raw_item_id) {
      const created = await WorkersService.createMaterial(scope, op.worker_id, {
        bill_id: op.bill_id,
        material_name: op.material_name || 'Production Task',
        quantity: Math.round(Number(op.quantity) || 1),
        raw_item_id: op.raw_item_id,
        raw_per_unit: op.raw_per_unit ?? 1,
        issue_quantity: op.issue_quantity,
        price_per_unit: op.price_per_unit,
        wage_amount: op.wage_amount ?? 0,
        date: eventDate.toISOString(),
        notes: noteText,
      });
      return { action_id: op.action_id, type: 'material_assignment', record_id: created.id as string };
    }

    if (op.action_code === 'COMPLETE_ASSIGNMENT' && op.assignment_id) {
      if (op.quantity && op.quantity > 0) {
        await WorkersService.addBatch(scope, op.assignment_id, {
          quantity: Math.round(op.quantity),
          date: eventDate.toISOString(),
          notes: noteText,
        });
      }
      const completed = await WorkersService.completeAssignment(scope, op.assignment_id, {
        raw_returned_quantity: op.raw_returned_quantity ?? 0,
      });
      return { action_id: op.action_id, type: 'material_assignment', record_id: String(completed.id) };
    }

    if (op.action_code === 'CANCEL_ASSIGNMENT' && op.assignment_id) {
      const cancelled = await WorkersService.cancelAssignment(scope, op.assignment_id);
      return { action_id: op.action_id, type: 'material_assignment', record_id: cancelled.id as string };
    }

    if (op.action_code === 'CREATE_INVENTORY_ITEM' && op.inventory_type) {
      const created = await InventoryService.createItem(scope, op.inventory_type, {
        name: pick(op.inventory_name, ''),
        unit: pick(op.inventory_unit, 'pcs'),
        selling_price: pick(op.selling_price, 0),
        cost_price: pick(op.cost_price, 0),
        quantity: pick(op.quantity, 0),
        reorder_level: pick(op.reorder_level, 0),
        warehouse_id: pick(op.warehouse_id, null),
      });
      return { action_id: op.action_id, type: `inventory_${op.inventory_type}`, record_id: created.id };
    }

    if (op.action_code === 'UPDATE_INVENTORY_ITEM' && op.inventory_item_id) {
      const existing = (await InventoryRepository.findItemById(scope, op.inventory_item_id))!;
      const updated = await InventoryService.updateItem(scope, existing.type, op.inventory_item_id, {
        name: pick(op.inventory_name, existing.name),
        unit: pick(op.inventory_unit, existing.unit),
        selling_price: pick(op.selling_price, existing.selling_price),
        cost_price: pick(op.cost_price, existing.cost_price),
        quantity: pick(op.quantity, existing.quantity),
        reorder_level: pick(op.reorder_level, existing.reorder_level),
        warehouse_id: op.warehouse_id !== undefined ? op.warehouse_id : existing.warehouse_id,
      });
      return { action_id: op.action_id, type: `inventory_${existing.type}`, record_id: updated.id };
    }

    if (op.action_code === 'DELETE_INVENTORY_ITEM' && op.inventory_item_id) {
      const existing = (await InventoryRepository.findItemById(scope, op.inventory_item_id))!;
      await InventoryService.deleteItem(scope, existing.type, op.inventory_item_id);
      return { action_id: op.action_id, type: 'inventory_deleted', record_id: op.inventory_item_id };
    }

    if (op.action_code === 'CREATE_WAREHOUSE') {
      const created = await InventoryService.createWarehouse(scope, {
        name: pick(op.warehouse_name, ''),
        location: pick(op.warehouse_location, ''),
      });
      return { action_id: op.action_id, type: 'warehouse', record_id: created.id };
    }

    if (op.action_code === 'UPDATE_WAREHOUSE' && op.warehouse_id) {
      const existing = (await InventoryRepository.findWarehouseById(scope, op.warehouse_id))!;
      const updated = await InventoryService.updateWarehouse(scope, op.warehouse_id, {
        name: pick(op.warehouse_name, existing.name),
        location: pick(op.warehouse_location, existing.location),
      });
      return { action_id: op.action_id, type: 'warehouse', record_id: updated.id };
    }

    if (op.action_code === 'DELETE_WAREHOUSE' && op.warehouse_id) {
      await InventoryService.deleteWarehouse(scope, op.warehouse_id);
      return { action_id: op.action_id, type: 'warehouse_deleted', record_id: op.warehouse_id };
    }

    if (op.action_code === 'REVERSE_LEDGER_GROUP' && op.ledger_group_id) {
      const reversal = await LedgerService.reverseGroup(
        scope,
        op.ledger_group_id,
        actorEmail,
        op.reason || noteText
      );
      return { action_id: op.action_id, type: 'ledger_reversal', record_id: reversal.reversal_group_id };
    }

    if (op.action_code === 'UPDATE_PROFILE_SETTINGS' && op.settings_patch) {
      const resolvedUser = actorUserId || (await AuthRepository.findUserByEmail(actorEmail))?._id.toString();
      if (!resolvedUser) throw new ValidationError('Unable to resolve user identity for settings update.');
      const patch = op.settings_patch;
      const profileKeys = new Set([
        'name', 'phone', 'location', 'username', 'company_name', 'company_email', 'company_phone',
        'address', 'gst_number', 'bank_name', 'ifsc_code', 'bank_account_number', 'branch_name',
      ]);
      const profilePatch: UpdateProfileInput = {};
      const settingsPatch: UpdateSettingsInput = {};
      for (const [k, v] of Object.entries(patch)) {
        if (profileKeys.has(k)) {
          (profilePatch as Record<string, unknown>)[k] = v;
        } else {
          (settingsPatch as Record<string, unknown>)[k] = v;
        }
      }
      if (Object.keys(profilePatch).length > 0) {
        await ProfileService.updateProfile(resolvedUser, scope, profilePatch, actorRole);
      }
      if (Object.keys(settingsPatch).length > 0) {
        await ProfileService.updateSettings(resolvedUser, scope, settingsPatch);
      }
      return { action_id: op.action_id, type: 'profile_settings', record_id: getScopeCompanyId(scope) };
    }

    return null;
  }
}
